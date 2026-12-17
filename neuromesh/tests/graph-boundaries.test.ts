/**
 * Execution Graph vs Cognitive Interaction Graph (D4 Phase 1.1 §E).
 *
 * Two graphs exist in NeuroMesh and they must not be conflated:
 *
 * - Execution Graph (`src/hierarchy/dependencies.ts`): which task may run. It
 *   carries precedence, so it must be acyclic; a cycle is a refusal.
 * - Cognitive Interaction Graph (`src/collaboration/router.ts`): who may talk to
 *   whom. Brains are independent entities that exchange events freely, in both
 *   directions, repeatedly and in rings. It is not a DAG and must not be turned
 *   into one.
 *
 * These tests pin that separation: a communication cycle is accepted by the
 * router, an execution cycle is refused by the validator, and neither graph
 * mutates the other. The Cognitive Interaction Graph itself is not implemented
 * beyond what already exists here — this file only fixes the boundary.
 */
import { describe, expect, it } from 'vitest';
import { SparseEventRouter } from '../src/collaboration/router.js';
import { validateDependencyGraph, type DependencyGraphInput } from '../src/hierarchy/dependencies.js';
import { MISSION_ID, NOW, TEAM_ALPHA, TEAM_BETA, makeEvent } from './phase4-fixtures.js';

const TTL_MS = 60 * 60 * 1000;

function executionPlan(
  teams: { team_id: string; tasks: { task_id: string; depends_on?: string[]; optional_depends_on?: string[] }[] }[],
): DependencyGraphInput {
  return { teams };
}

function router(): SparseEventRouter {
  return new SparseEventRouter({ isActive: () => true, now: () => NOW });
}

function linkedRouter(): SparseEventRouter {
  const instance = router();
  instance.temporaryLink({
    link_id: 'lnk_alpha_beta',
    brain_a: TEAM_ALPHA,
    brain_b: TEAM_BETA,
    topic: 'mesh/finding/research',
    created_at: NOW,
    ttl_ms: TTL_MS,
  });
  return instance;
}

describe('execution graph and cognitive interaction graph stay separate', () => {
  it('refuses a cycle in the execution graph', () => {
    const report = validateDependencyGraph(executionPlan([
      { team_id: TEAM_ALPHA, tasks: [{ task_id: 't1', depends_on: ['t2'] }, { task_id: 't2', depends_on: ['t1'] }] },
    ]));
    expect(report.valid).toBe(false);
    expect(report.cycles).toEqual([['t1', 't2', 't1']]);
    expect(report.errors.map((issue) => issue.code)).toEqual(['dependency_cycle']);
  });

  it('accepts bidirectional and repeated exchange between two brains', () => {
    const instance = linkedRouter();
    for (let round = 1; round <= 3; round += 1) {
      const alphaToBeta = instance.route(makeEvent({ event_id: `cev_a2b_${round}`, sequence: round }));
      expect(alphaToBeta.recipients).toEqual([TEAM_BETA]);
      const betaToAlpha = instance.route(makeEvent({
        event_id: `cev_b2a_${round}`,
        sequence: round,
        producer: { brain_id: TEAM_BETA, brain_type: 'team' },
      }));
      expect(betaToAlpha.recipients).toEqual([TEAM_ALPHA]);
    }
    expect(instance.subscriptions().map((subscription) => subscription.subscriber_brain_id).sort()).toEqual([TEAM_ALPHA, TEAM_BETA]);
  });

  it('does not derive execution edges from a communication cycle', () => {
    const plan = executionPlan([
      { team_id: TEAM_ALPHA, tasks: [{ task_id: 't1' }] },
      { team_id: TEAM_BETA, tasks: [{ task_id: 't2' }] },
    ]);
    const before = validateDependencyGraph(plan);
    expect(before.valid).toBe(true);
    expect(before.edges).toEqual([]);

    const instance = linkedRouter();
    instance.route(makeEvent({ event_id: 'cev_a2b' }));
    instance.route(makeEvent({ event_id: 'cev_b2a', producer: { brain_id: TEAM_BETA, brain_type: 'team' } }));

    const after = validateDependencyGraph(plan);
    expect(after).toEqual(before);
    expect(after.edges).toEqual([]);
    expect(after.task_ids).toEqual(['t1', 't2']);
  });

  it('keeps refusing an execution cycle no matter what the brains exchange', () => {
    const instance = linkedRouter();
    instance.route(makeEvent({ event_id: 'cev_a2b' }));
    instance.route(makeEvent({ event_id: 'cev_b2a', producer: { brain_id: TEAM_BETA, brain_type: 'team' } }));
    const report = validateDependencyGraph(executionPlan([
      { team_id: TEAM_ALPHA, tasks: [{ task_id: 't1', depends_on: ['t2'] }] },
      { team_id: TEAM_BETA, tasks: [{ task_id: 't2', optional_depends_on: ['t1'] }] },
    ]));
    expect(report.valid).toBe(false);
    expect(report.cycles).toEqual([['t1', 't2', 't1']]);
  });

  it('keeps the cognitive router unaware of mission scheduling concepts', () => {
    const instance = linkedRouter();
    const decision = instance.route(makeEvent({ event_id: 'cev_shape', mission_id: MISSION_ID }));
    // The router answers delivery questions only: no ordering, no dependency,
    // no completion state is produced for a plan.
    expect(Object.keys(decision).sort()).toEqual(['backpressure', 'considered', 'dropped', 'event_id', 'reasons', 'recipients']);
  });
});
