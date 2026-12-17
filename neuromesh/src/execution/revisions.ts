/**
 * Execution revision controller (Stage 3).
 *
 * Revisions are bounded, evidence-linked and atomic. The controller refuses a
 * stale proposal (computed against an older graph), a revision that would
 * discard completed evidence, a proposal without evidence, and a repeating
 * proposal (the oscillation guard). Every accepted revision becomes one graph
 * version plus a provenance record; nothing is applied to the caller's graph
 * in place, so a refused revision leaves the run untouched.
 */
import type { RevisionPolicy } from '../intelligence/replanning.js';
import { DEFAULT_REVISION_POLICY } from '../intelligence/replanning.js';
import {
  DEFAULT_EXECUTION_REVISION_POLICY,
  type ExecutionGraph,
  type ExecutionRevisionPolicy,
  type ExecutionTrigger,
  type GraphChange,
  type NodeObservation,
  type RevisionAccepted,
  type RevisionOutcome,
  type RevisionProposal,
  type RevisionRecord,
  type RevisionRejectionCode,
} from './contracts.js';
import { applyGraphChanges, type GraphIssue } from './graph.js';

export interface RevisionContext {
  graph: ExecutionGraph;
  observations: readonly NodeObservation[];
  now?: string;
}

const ISSUE_CODES: Record<string, RevisionRejectionCode> = {
  duplicate: 'duplicate_node',
  'add of a node id that already exists': 'duplicate_node',
  'remove of an unknown node': 'unknown_node',
  'modify of an unknown node': 'unknown_node',
  'reassign of an unknown node': 'unknown_node',
  'no change was declared': 'no_change',
  cycle: 'cycle_detected',
};

function codeForIssue(issue: GraphIssue): RevisionRejectionCode {
  for (const [needle, code] of Object.entries(ISSUE_CODES)) {
    if (issue.message.includes(needle)) return code;
  }
  if (issue.message.includes('node limit') || issue.message.includes('nodes; limit')) return 'node_limit';
  return 'invalid_step';
}

/** Trigger implied by one observation, when it implies any. */
export function classifyObservation(observation: NodeObservation): ExecutionTrigger | null {
  if (observation.status === 'completed') return null;
  if (observation.missing_capabilities.length > 0) return 'capability_mismatch';
  const error = (observation.error ?? '').toLowerCase();
  if (observation.status === 'blocked') return 'dependency_failure';
  if (observation.status === 'failed' && /model|provider|route|rate limit|timeout/.test(error)) return 'model_unavailable';
  if (observation.status === 'failed') return 'capability_failure';
  if (observation.status === 'cancelled') return 'ambiguous_outcome';
  return null;
}

/** Stable signature of a proposal's effect, used for the oscillation guard. */
export function proposalSignature(proposal: RevisionProposal): string {
  const changes = proposal.changes
    .map((change) => `${change.kind}:${change.node.node_id}:${change.node.agent_id}:${[...change.node.depends_on].sort().join('|')}`)
    .sort();
  return JSON.stringify([proposal.trigger, changes]);
}

export class ExecutionRevisionController {
  readonly #policy: ExecutionRevisionPolicy;
  readonly #records = new Map<string, RevisionRecord[]>();
  readonly #signatures = new Map<string, Map<string, number>>();

  constructor(policy: ExecutionRevisionPolicy = DEFAULT_EXECUTION_REVISION_POLICY) {
    this.#policy = { ...policy };
  }

  policy(): ExecutionRevisionPolicy {
    return { ...this.#policy };
  }

  history(missionId: string): RevisionRecord[] {
    return (this.#records.get(missionId) ?? []).map((record) => ({ ...record, evidence_ids: [...record.evidence_ids] }));
  }

  revisionCount(missionId: string): number {
    return (this.#records.get(missionId) ?? []).length;
  }

  revise(proposal: RevisionProposal, context: RevisionContext): RevisionOutcome {
    const graph = context.graph;
    if (proposal.mission_id !== graph.mission_id) {
      return reject('invalid_evidence', [`proposal belongs to mission '${proposal.mission_id}', not '${graph.mission_id}'`]);
    }
    if (proposal.expected_graph_version !== graph.graph_version) {
      return reject('stale_version', [
        `proposal was computed against graph version ${proposal.expected_graph_version}; current version is ${graph.graph_version}`,
      ]);
    }
    if (!proposal.reason.trim()) return reject('invalid_evidence', ['a revision needs a stated reason']);
    if (proposal.evidence_ids.length === 0) {
      return reject('evidence_missing', ['a revision must cite the evidence that triggered it']);
    }
    const history = this.#records.get(graph.mission_id) ?? [];
    if (history.length >= this.#policy.max_revisions) {
      return reject('revision_limit', [
        `mission already holds ${history.length} revisions; limit is ${this.#policy.max_revisions}`,
      ]);
    }

    const accepted = acceptedObservations(graph, context.observations);
    const completedIds = new Set(
      [...accepted.values()].filter((observation) => observation.status === 'completed').map((observation) => observation.node_id),
    );
    for (const change of proposal.changes) {
      if (change.kind !== 'add' && completedIds.has(change.node.node_id)) {
        return reject('completed_task_modified', [
          `${change.kind} of completed node '${change.node.node_id}' would discard its result and evidence`,
        ]);
      }
    }
    const removedCompleted = proposal.changes
      .filter((change) => change.kind === 'remove' && completedIds.has(change.node.node_id))
      .map((change) => change.node.node_id);
    if (removedCompleted.length > 0) {
      return reject('evidence_regression', [`removing ${removedCompleted.join(', ')} would drop completed evidence`]);
    }

    const signature = proposalSignature(proposal);
    const seen = this.#signatures.get(graph.mission_id) ?? new Map<string, number>();
    const repeats = (seen.get(signature) ?? 0) + 1;
    if (repeats > this.#policy.max_identical_revisions) {
      return reject('replan_loop', [
        `the same revision was already applied ${repeats - 1} time(s); limit is ${this.#policy.max_identical_revisions}`,
      ]);
    }

    const applied = applyGraphChanges(graph, proposal.changes, { maxNodes: this.#policy.max_nodes });
    if (!applied.ok) {
      const coded = applied.issues.map((issue) => ({ code: codeForIssue(issue), issue }));
      const code = coded[0]?.code ?? 'invalid_step';
      return reject(code, coded.map(({ issue }) => `${issue.path}: ${issue.message}`));
    }

    const record: RevisionRecord = {
      contract_version: '1.0.0',
      revision_id: `${graph.mission_id}:v${applied.graph.graph_version}`,
      mission_id: graph.mission_id,
      graph_version: applied.graph.graph_version,
      parent_version: graph.graph_version,
      trigger: proposal.trigger,
      reason: proposal.reason,
      evidence_ids: [...proposal.evidence_ids],
      added: applied.changed.added,
      removed: applied.changed.removed,
      modified: applied.changed.modified,
      reassigned: applied.changed.reassigned,
      preserved_completed: [...completedIds].filter((id) => !applied.changed.removed.includes(id)),
      signature,
      created_at: context.now ?? proposal.observed_at,
    };
    const nextGraph: ExecutionGraph = {
      ...applied.graph,
      graph_version: graph.graph_version + 1,
      parent_version: graph.graph_version,
      created_at: record.created_at,
    };

    seen.set(signature, repeats);
    this.#signatures.set(graph.mission_id, seen);
    this.#records.set(graph.mission_id, [...history, record]);
    const acceptedOutcome: RevisionAccepted = { status: 'accepted', graph: nextGraph, record };
    return acceptedOutcome;
  }
}

function reject(code: RevisionRejectionCode, issues: string[]): RevisionOutcome {
  return { status: 'rejected', code, issues };
}

/** The latest accepted observation per node; a superseded version is ignored. */
export function acceptedObservations(
  graph: ExecutionGraph,
  observations: readonly NodeObservation[],
): Map<string, NodeObservation> {
  const byId = new Map(graph.nodes.map((node) => [node.node_id, node]));
  const settled = new Map<string, NodeObservation>();
  for (const observation of observations) {
    const node = byId.get(observation.node_id);
    if (!node) continue;
    if (observation.task_version !== node.task_version) continue;
    settled.set(observation.node_id, observation);
  }
  return settled;
}

/** Read-only view of what a proposal would do, for a caller that wants to preview. */
export function describeChanges(changes: readonly GraphChange[]): string[] {
  return changes.map((change) => {
    switch (change.kind) {
      case 'add':
        return `add ${change.node.node_id} (${change.node.agent_id})`;
      case 'remove':
        return `remove ${change.node.node_id}`;
      case 'modify':
        return `modify ${change.node.node_id}`;
      case 'reassign':
        return `reassign ${change.node.node_id} to ${change.node.agent_id}`;
    }
  });
}

export function defaultRevisionPolicy(): Readonly<RevisionPolicy> {
  return DEFAULT_REVISION_POLICY;
}
