import { describe, expect, it } from 'vitest';
import {
  createExecutionGraph,
  createExecutionNode,
  settleObservation,
  topoOrder,
  validateGraph,
} from '../src/execution/graph.js';
import { acceptedObservations, ExecutionRevisionController, proposalSignature } from '../src/execution/revisions.js';
import type { ExecutionGraph, NodeObservation, RevisionProposal } from '../src/execution/contracts.js';

const AT = '2026-12-10T00:00:00.000Z';

function graphOf(ids: Array<{ id: string; agent?: string; deps?: string[] }>): ExecutionGraph {
  return createExecutionGraph({
    mission_id: 'msn_adaptive',
    created_at: AT,
    nodes: ids.map((entry) =>
      createExecutionNode({
        node_id: entry.id,
        agent_id: entry.agent ?? 'software_engineer',
        objective: `do ${entry.id}`,
        depends_on: entry.deps ?? [],
      }),
    ),
  });
}

function observation(overrides: Partial<NodeObservation> & { node_id: string }): NodeObservation {
  return {
    status: 'completed',
    task_version: 1,
    error: null,
    evidence_ids: [`ev_${overrides.node_id}`],
    observed_at: AT,
    missing_capabilities: [],
    ...overrides,
  };
}

function proposal(overrides: Partial<RevisionProposal> & { changes: RevisionProposal['changes'] }): RevisionProposal {
  return {
    mission_id: 'msn_adaptive',
    expected_graph_version: 1,
    trigger: 'capability_failure',
    reason: 'the specialist could not produce the artifact',
    evidence_ids: ['ev_a'],
    observed_at: AT,
    ...overrides,
  };
}

describe('execution graph', () => {
  it('orders dependencies before dependents and rejects cycles', () => {
    const graph = graphOf([
      { id: 'c', deps: ['b'] },
      { id: 'a' },
      { id: 'b', deps: ['a'] },
    ]);
    expect(validateGraph(graph)).toEqual([]);
    expect(topoOrder(graph).map((node) => node.node_id)).toEqual(['a', 'b', 'c']);

    const cyclic = graphOf([
      { id: 'a', deps: ['b'] },
      { id: 'b', deps: ['a'] },
    ]);
    const issues = validateGraph(cyclic);
    expect(issues.some((issue) => issue.message.includes('dependency cycle'))).toBe(true);
  });

  it('rejects a result whose task version is not the node version', () => {
    const graph = graphOf([{ id: 'a' }]);
    const stale = settleObservation(graph, observation({ node_id: 'a', task_version: 2 }));
    expect(stale.status).toBe('stale');
    const current = settleObservation(graph, observation({ node_id: 'a' }));
    expect(current.status).toBe('accepted');
  });

  it('keeps independent nodes apart', () => {
    const graph = graphOf([
      { id: 'a', agent: 'backend_engineer' },
      { id: 'b', agent: 'frontend_engineer' },
    ]);
    const controller = new ExecutionRevisionController();
    const accepted = controller.revise(
      proposal({
        trigger: 'capability_mismatch',
        changes: [
          { kind: 'reassign', node: { ...graph.nodes[0]!, agent_id: 'database_engineer' } },
        ],
      }),
      { graph, observations: [] },
    );
    expect(accepted.status).toBe('accepted');
    if (accepted.status !== 'accepted') return;
    const nodeA = accepted.graph.nodes.find((node) => node.node_id === 'a');
    const nodeB = accepted.graph.nodes.find((node) => node.node_id === 'b');
    expect(nodeA?.task_version).toBe(2);
    expect(nodeB?.task_version).toBe(1);
    expect(nodeB?.agent_id).toBe('frontend_engineer');
  });
});

describe('execution revisions', () => {
  it('applies an evidence-linked change and versions the graph', () => {
    const graph = graphOf([{ id: 'a' }]);
    const controller = new ExecutionRevisionController();
    const outcome = controller.revise(
      proposal({
        changes: [
          {
            kind: 'add',
            node: createExecutionNode({ node_id: 'b', agent_id: 'qa_engineer', objective: 'verify a', depends_on: ['a'] }),
          },
        ],
      }),
      { graph, observations: [] },
    );
    expect(outcome.status).toBe('accepted');
    if (outcome.status !== 'accepted') return;
    expect(outcome.graph.graph_version).toBe(2);
    expect(outcome.graph.parent_version).toBe(1);
    expect(outcome.record.added).toEqual(['b']);
    expect(outcome.record.evidence_ids).toEqual(['ev_a']);
    expect(controller.revisionCount('msn_adaptive')).toBe(1);
  });

  it('refuses a proposal computed against an older graph version', () => {
    const graph = graphOf([{ id: 'a' }]);
    const controller = new ExecutionRevisionController();
    const outcome = controller.revise(
      proposal({
        expected_graph_version: 0,
        changes: [{ kind: 'remove', node: graph.nodes[0]! }],
      }),
      { graph, observations: [] },
    );
    expect(outcome.status).toBe('rejected');
    if (outcome.status === 'rejected') expect(outcome.code).toBe('stale_version');
  });

  it('refuses a revision that would discard completed evidence', () => {
    const graph = graphOf([
      { id: 'a' },
      { id: 'b', deps: ['a'] },
    ]);
    const controller = new ExecutionRevisionController();
    const observations = [observation({ node_id: 'a' })];
    const modify = controller.revise(
      proposal({
        trigger: 'review_correction',
        changes: [{ kind: 'modify', node: { ...graph.nodes[0]!, objective: 'redo a' } }],
      }),
      { graph, observations },
    );
    expect(modify.status).toBe('rejected');
    if (modify.status === 'rejected') expect(modify.code).toBe('completed_task_modified');

    const removeDependency = controller.revise(
      proposal({
        trigger: 'review_correction',
        changes: [{ kind: 'remove', node: { ...graph.nodes[0]!, objective: 'drop a' } }],
      }),
      { graph, observations },
    );
    // `a` is completed and `b` depends on it: the change must be refused either way.
    expect(removeDependency.status).toBe('rejected');
    expect(controller.revisionCount('msn_adaptive')).toBe(0);
  });

  it('refuses a revision without evidence and an empty change set', () => {
    const graph = graphOf([{ id: 'a' }]);
    const controller = new ExecutionRevisionController();
    const noEvidence = controller.revise(
      proposal({ evidence_ids: [], changes: [{ kind: 'remove', node: graph.nodes[0]! }] }),
      { graph, observations: [] },
    );
    expect(noEvidence.status).toBe('rejected');
    if (noEvidence.status === 'rejected') expect(noEvidence.code).toBe('evidence_missing');

    const noChange = controller.revise(proposal({ changes: [] }), { graph, observations: [] });
    expect(noChange.status).toBe('rejected');
    if (noChange.status === 'rejected') expect(noChange.code).toBe('no_change');
  });

  it('stops a repeating revision (oscillation guard)', () => {
    const graph = graphOf([{ id: 'a' }]);
    const controller = new ExecutionRevisionController({ max_revisions: 8, max_identical_revisions: 1, max_model_switches: 2, max_nodes: 64 });
    const changes = [{ kind: 'reassign' as const, node: { ...graph.nodes[0]!, agent_id: 'backend_engineer' } }];
    const first = controller.revise(proposal({ changes }), { graph, observations: [] });
    expect(first.status).toBe('accepted');
    if (first.status !== 'accepted') return;
    const second = controller.revise(proposal({ expected_graph_version: 2, changes }), {
      graph: first.graph,
      observations: [],
    });
    expect(second.status).toBe('rejected');
    if (second.status === 'rejected') expect(second.code).toBe('replan_loop');
  });

  it('enforces the revision budget', () => {
    const graph = graphOf([{ id: 'a' }]);
    const controller = new ExecutionRevisionController({ max_revisions: 1, max_identical_revisions: 2, max_model_switches: 2, max_nodes: 64 });
    const first = controller.revise(
      proposal({ changes: [{ kind: 'add', node: createExecutionNode({ node_id: 'b', agent_id: 'qa_engineer', objective: 'b' }) }] }),
      { graph, observations: [] },
    );
    expect(first.status).toBe('accepted');
    if (first.status !== 'accepted') return;
    const second = controller.revise(
      proposal({
        expected_graph_version: 2,
        changes: [{ kind: 'add', node: createExecutionNode({ node_id: 'c', agent_id: 'qa_engineer', objective: 'c' }) }],
      }),
      { graph: first.graph, observations: [] },
    );
    expect(second.status).toBe('rejected');
    if (second.status === 'rejected') expect(second.code).toBe('revision_limit');
  });

  it('signs a proposal by its effect, not by its wording', () => {
    const graph = graphOf([{ id: 'a' }]);
    const base = proposal({ changes: [{ kind: 'remove', node: graph.nodes[0]! }] });
    const reworded = { ...base, reason: 'a different sentence', evidence_ids: ['ev_other'], observed_at: '2026-12-11T00:00:00.000Z' };
    expect(proposalSignature(reworded)).toBe(proposalSignature(base));
  });

  it('ignores a superseded observation when deciding what is complete', () => {
    const graph = graphOf([{ id: 'a' }]);
    const superseded = observation({ node_id: 'a', task_version: 2 });
    expect([...acceptedObservations(graph, [superseded]).keys()]).toEqual([]);
  });
});
