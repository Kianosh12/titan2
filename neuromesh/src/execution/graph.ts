/**
 * Execution graph operations (Stage 3).
 *
 * Pure functions over an immutable graph value: build, validate, order,
 * settle a result against the node's task version, and produce the next graph
 * for a declared change set. Graph changes are applied in one step, so a
 * revision is atomic: either the whole new version exists or nothing moved.
 */
import {
  EXECUTION_CONTRACT_VERSION,
  type ExecutionGraph,
  type ExecutionNode,
  type GraphChange,
  type NodeObservation,
  type SettleOutcome,
} from './contracts.js';

export interface GraphIssue {
  path: string;
  message: string;
}

function cloneNode(node: ExecutionNode): ExecutionNode {
  return {
    node_id: node.node_id,
    agent_id: node.agent_id,
    objective: node.objective,
    depends_on: [...node.depends_on],
    task_version: node.task_version,
    required_capabilities: [...node.required_capabilities],
    required_tools: [...node.required_tools],
    attempt: node.attempt,
  };
}

export function cloneGraph(graph: ExecutionGraph): ExecutionGraph {
  return {
    contract_version: graph.contract_version,
    mission_id: graph.mission_id,
    graph_version: graph.graph_version,
    parent_version: graph.parent_version,
    nodes: graph.nodes.map(cloneNode),
    created_at: graph.created_at,
  };
}

export interface CreateGraphInput {
  mission_id: string;
  nodes: ExecutionNode[];
  created_at: string;
  graph_version?: number;
}

export function createExecutionNode(input: {
  node_id: string;
  agent_id: string;
  objective: string;
  depends_on?: string[];
  required_capabilities?: string[];
  required_tools?: string[];
}): ExecutionNode {
  return {
    node_id: input.node_id,
    agent_id: input.agent_id,
    objective: input.objective,
    depends_on: [...(input.depends_on ?? [])],
    task_version: 1,
    required_capabilities: [...(input.required_capabilities ?? [])],
    required_tools: [...(input.required_tools ?? [])],
    attempt: 0,
  };
}

export function createExecutionGraph(input: CreateGraphInput): ExecutionGraph {
  return {
    contract_version: EXECUTION_CONTRACT_VERSION,
    mission_id: input.mission_id,
    graph_version: input.graph_version ?? 1,
    parent_version: null,
    nodes: input.nodes.map(cloneNode),
    created_at: input.created_at,
  };
}

/** Cycles, dangling dependencies, duplicate ids and empty nodes. */
export function validateGraph(graph: ExecutionGraph): GraphIssue[] {
  const issues: GraphIssue[] = [];
  if (!graph.mission_id) issues.push({ path: 'mission_id', message: 'a graph belongs to exactly one mission' });
  if (!Number.isInteger(graph.graph_version) || graph.graph_version < 1) {
    issues.push({ path: 'graph_version', message: 'graph_version must be a positive integer' });
  }
  if (graph.nodes.length === 0) issues.push({ path: 'nodes', message: 'an execution graph needs at least one node' });
  const ids = new Set<string>();
  for (const node of graph.nodes) {
    if (ids.has(node.node_id)) issues.push({ path: `nodes.${node.node_id}`, message: 'duplicate node id' });
    ids.add(node.node_id);
    if (!node.agent_id) issues.push({ path: `nodes.${node.node_id}.agent_id`, message: 'a node must name an agent' });
    if (!Number.isInteger(node.task_version) || node.task_version < 1) {
      issues.push({ path: `nodes.${node.node_id}.task_version`, message: 'task_version must be a positive integer' });
    }
    for (const dep of node.depends_on) {
      if (!ids.has(dep) && !graph.nodes.some((n) => n.node_id === dep)) {
        issues.push({ path: `nodes.${node.node_id}.depends_on`, message: `unknown dependency '${dep}'` });
      }
      if (dep === node.node_id) issues.push({ path: `nodes.${node.node_id}.depends_on`, message: 'a node cannot depend on itself' });
    }
  }
  const cycle = findCycle(graph);
  if (cycle.length > 0) issues.push({ path: 'nodes', message: `dependency cycle: ${cycle.join(' -> ')}` });
  return issues;
}

function findCycle(graph: ExecutionGraph): string[] {
  const byId = new Map(graph.nodes.map((node) => [node.node_id, node]));
  const state = new Map<string, 'visiting' | 'done'>();
  const stack: string[] = [];
  const visit = (id: string): string[] => {
    const mark = state.get(id);
    if (mark === 'done') return [];
    if (mark === 'visiting') {
      const at = stack.indexOf(id);
      return [...stack.slice(at >= 0 ? at : 0), id];
    }
    state.set(id, 'visiting');
    stack.push(id);
    for (const dep of byId.get(id)?.depends_on ?? []) {
      const found = visit(dep);
      if (found.length > 0) return found;
    }
    stack.pop();
    state.set(id, 'done');
    return [];
  };
  for (const node of graph.nodes) {
    const found = visit(node.node_id);
    if (found.length > 0) return found;
  }
  return [];
}

/** Stable topological order; ties keep the graph's own node order. */
export function topoOrder(graph: ExecutionGraph): ExecutionNode[] {
  const remaining = new Map(graph.nodes.map((node) => [node.node_id, node]));
  const done = new Set<string>();
  const ordered: ExecutionNode[] = [];
  for (;;) {
    const ready = graph.nodes.filter(
      (node) => remaining.has(node.node_id) && node.depends_on.every((dep) => done.has(dep)),
    );
    if (ready.length === 0) break;
    for (const node of ready) {
      ordered.push(node);
      done.add(node.node_id);
      remaining.delete(node.node_id);
    }
  }
  return ordered;
}

export type ApplyChangesResult =
  | {
      ok: true;
      graph: ExecutionGraph;
      changed: { added: string[]; removed: string[]; modified: string[]; reassigned: string[] };
    }
  | {
      ok: false;
      issues: GraphIssue[];
    };

/**
 * Applies a declared change set to a copy of the graph. Node ids are stable keys:
 * `modify`/`reassign` bump the node's task version so an in-flight result of the
 * old definition is rejected rather than accepted as the new task's answer.
 */
export function applyGraphChanges(graph: ExecutionGraph, changes: GraphChange[], options: { maxNodes: number }): ApplyChangesResult {
  const issues: GraphIssue[] = [];
  const next = cloneGraph(graph);
  const byId = new Map(next.nodes.map((node) => [node.node_id, node]));
  const added: string[] = [];
  const removed: string[] = [];
  const modified: string[] = [];
  const reassigned: string[] = [];

  for (const change of changes) {
    const incoming = cloneNode(change.node);
    const existing = byId.get(incoming.node_id);
    switch (change.kind) {
      case 'add': {
        if (existing) {
          issues.push({ path: `nodes.${incoming.node_id}`, message: 'add of a node id that already exists' });
          break;
        }
        next.nodes.push({ ...incoming, task_version: 1, attempt: 0 });
        byId.set(incoming.node_id, incoming);
        added.push(incoming.node_id);
        break;
      }
      case 'remove': {
        if (!existing) {
          issues.push({ path: `nodes.${incoming.node_id}`, message: 'remove of an unknown node' });
          break;
        }
        const dependents = next.nodes.filter((node) => node.node_id !== incoming.node_id && node.depends_on.includes(incoming.node_id));
        if (dependents.length > 0) {
          issues.push({
            path: `nodes.${incoming.node_id}`,
            message: `cannot remove: depended on by ${dependents.map((node) => node.node_id).join(', ')}`,
          });
          break;
        }
        next.nodes = next.nodes.filter((node) => node.node_id !== incoming.node_id);
        byId.delete(incoming.node_id);
        removed.push(incoming.node_id);
        break;
      }
      case 'modify': {
        if (!existing) {
          issues.push({ path: `nodes.${incoming.node_id}`, message: 'modify of an unknown node' });
          break;
        }
        const merged: ExecutionNode = {
          ...existing,
          objective: incoming.objective,
          agent_id: incoming.agent_id,
          required_capabilities: [...incoming.required_capabilities],
          required_tools: [...incoming.required_tools],
          task_version: existing.task_version + 1,
          attempt: 0,
        };
        next.nodes = next.nodes.map((node) => (node.node_id === merged.node_id ? merged : node));
        byId.set(merged.node_id, merged);
        modified.push(merged.node_id);
        break;
      }
      case 'reassign': {
        if (!existing) {
          issues.push({ path: `nodes.${incoming.node_id}`, message: 'reassign of an unknown node' });
          break;
        }
        const merged: ExecutionNode = {
          ...existing,
          agent_id: incoming.agent_id,
          task_version: existing.task_version + 1,
          attempt: 0,
        };
        next.nodes = next.nodes.map((node) => (node.node_id === merged.node_id ? merged : node));
        byId.set(merged.node_id, merged);
        reassigned.push(merged.node_id);
        break;
      }
    }
  }

  if (changes.length === 0) issues.push({ path: 'changes', message: 'no change was declared' });
  if (next.nodes.length > options.maxNodes) {
    issues.push({ path: 'nodes', message: `the graph would hold ${next.nodes.length} nodes; limit is ${options.maxNodes}` });
  }
  if (issues.length > 0) return { ok: false, issues };
  const structural = validateGraph(next);
  if (structural.length > 0) return { ok: false, issues: structural };
  return { ok: true, graph: next, changed: { added, removed, modified, reassigned } };
}

/** Matches a result to the node version it was launched for. */
export function settleObservation(graph: ExecutionGraph, observation: NodeObservation): SettleOutcome {
  const node = graph.nodes.find((candidate) => candidate.node_id === observation.node_id);
  if (!node) {
    return { status: 'stale', node_id: observation.node_id, expected_task_version: -1, received_task_version: observation.task_version };
  }
  if (observation.task_version !== node.task_version) {
    return {
      status: 'stale',
      node_id: observation.node_id,
      expected_task_version: node.task_version,
      received_task_version: observation.task_version,
    };
  }
  return { status: 'accepted', node, observation };
}

/** Completed nodes and the evidence they hold: what a revision must preserve. */
export function completedEvidence(graph: ExecutionGraph, observations: readonly NodeObservation[]): NodeObservation[] {
  const nodes = new Set(graph.nodes.map((node) => node.node_id));
  return observations.filter(
    (observation) =>
      nodes.has(observation.node_id) && observation.status === 'completed' && observation.evidence_ids.length > 0,
  );
}
