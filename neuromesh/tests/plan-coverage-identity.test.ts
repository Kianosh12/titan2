/**
 * Stage A — mandatory requirement coverage and stable requirement identity.
 */
import { describe, expect, it, vi } from 'vitest';
import { CognitivePlanningEngine } from '../src/planning/engine.js';
import { evaluatePlan } from '../src/planning/plan-evaluation.js';
import { validateCognitivePlan } from '../src/planning/contracts.js';
import { buildMissionBrief, type MissionBriefInput } from '../src/planning/understanding.js';
import { brief, models, MISSION, NOW, policyWith } from './phase5-fixtures.js';

function planned() {
  const built = models();
  const planning = new CognitivePlanningEngine({
    model_intelligence: { profiles: built.profiles, evaluations: built.evaluations, policy: policyWith() },
    now: () => NOW,
  });
  const briefInput = brief();
  const outcome = planning.plan({ brief: briefInput });
  const evaluation = evaluatePlan({ plan: outcome.plan, brief: briefInput, assignments: outcome.assignments });
  return { plan: outcome.plan, brief: briefInput, assignments: outcome.assignments, evaluation };
}

describe('Stage A: requirement coverage', () => {
  it('evaluates every mandatory outcome individually, not just "one is covered"', () => {
    const { brief: briefInput, evaluation } = planned();
    expect(evaluation.requirement_coverage).toHaveLength(briefInput.outcomes.length);
    expect(evaluation.requirement_coverage.map((entry) => entry.requirement_id)).toEqual(
      briefInput.outcomes.map((outcome) => outcome.requirement_id),
    );
    expect(evaluation.requirement_coverage.every((entry) => entry.mandatory)).toBe(true);
    expect(evaluation.coverage_summary.total).toBe(briefInput.outcomes.length);
    expect(evaluation.coverage_summary.uncovered).toEqual([]);
    expect(evaluation.hard_failures.some((failure) => failure.code === 'requirement_uncovered')).toBe(false);
  });

  it('treats a covered outcome without a verification path as unverified, not passed', () => {
    const { plan, brief: briefInput, assignments } = planned();
    const noVerification = { ...plan, nodes: plan.nodes.filter((node) => node.kind !== 'verification') };
    const evaluation = evaluatePlan({ plan: noVerification, brief: briefInput, assignments });
    for (const entry of evaluation.requirement_coverage) {
      expect(entry.producing_node_ids.length).toBeGreaterThan(0);
      expect(entry.status).toBe('covered_unverified');
      expect(entry.verification_node_ids).toEqual([]);
    }
    const dimension = evaluation.dimensions.find((entry) => entry.dimension === 'requirement_coverage');
    expect(dimension?.score).toBe(0.5);
    expect(dimension?.detail).toContain('await verification evidence');
  });

  it('marks an outcome verified when a verification node verifies its producer', () => {
    const { evaluation } = planned();
    expect(evaluation.requirement_coverage.every((entry) => entry.status === 'covered_verified')).toBe(true);
    expect(evaluation.coverage_summary.verified).toBe(evaluation.coverage_summary.total);
  });

  it('fails when one of several mandatory requirements has no producing node', () => {
    const { plan, brief: briefInput, assignments, evaluation } = planned();
    const target = evaluation.requirement_coverage[1]!;
    const other = evaluation.requirement_coverage[0]!;
    const stripped = {
      ...plan,
      nodes: plan.nodes.map((node) =>
        target.producing_node_ids.includes(node.node_id)
          ? { ...node, outputs: ['deferred_to_next_plan'], expected_evidence: ['evd_deferred'], completion_criteria: ['deferred'] }
          : node,
      ),
    };
    const second = evaluatePlan({ plan: stripped, brief: briefInput, assignments });
    const failures = second.hard_failures.filter((failure) => failure.code === 'requirement_uncovered');
    expect(failures).toHaveLength(1);
    expect(failures[0]!.detail).toContain(target.requirement_id);
    expect(failures[0]!.detail).not.toContain(other.requirement_id);
    expect(second.coverage_summary.uncovered).toEqual([target.requirement_id]);
    expect(second.coverage_summary.uncovered).not.toContain(other.requirement_id);
    expect(second.accepted).toBe(false);
  });

  it('uses exact requirement ids, never substring coincidence', () => {
    const { plan, brief: briefInput, assignments, evaluation } = planned();
    const target = evaluation.requirement_coverage[0]!;
    const merged = `${target.requirement_id}0`;
    const stripped = {
      ...plan,
      nodes: plan.nodes.map((node) =>
        target.producing_node_ids.includes(node.node_id)
          ? { ...node, outputs: [merged], expected_evidence: [`evd_${merged}`], completion_criteria: ['merged'] }
          : node,
      ),
    };
    const second = evaluatePlan({ plan: stripped, brief: briefInput, assignments });
    expect(second.coverage_summary.uncovered).toContain(target.requirement_id);
  });
});

describe('Stage A: graph validity is independent of requirement coverage', () => {
  it('accepts the fully covered acyclic control plan on stable requirement ids', () => {
    const first = planned();
    const second = planned();
    expect(second.evaluation.coverage_summary.uncovered).toEqual([]);
    expect(second.evaluation.requirement_coverage.map((entry) => entry.requirement_id)).toEqual(
      first.evaluation.requirement_coverage.map((entry) => entry.requirement_id),
    );
    expect(second.evaluation.accepted).toBe(true);
  });

  it('rejects a plan with full mandatory coverage but a genuinely cyclic task graph', () => {
    const { plan, brief: briefInput, assignments, evaluation } = planned();
    expect(evaluation.coverage_summary.uncovered).toEqual([]);

    const producers = [...new Set(evaluation.requirement_coverage.flatMap((entry) => entry.producing_node_ids))];
    const nodes = producers.length >= 2 ? producers : plan.nodes.filter((node) => node.kind !== 'mission').map((node) => node.node_id);
    expect(nodes.length).toBeGreaterThanOrEqual(2);
    const [left, right] = [nodes[0]!, nodes[1]!];
    const cyclic = {
      ...plan,
      nodes: plan.nodes.map((node) => {
        if (node.node_id === left) return { ...node, depends_on: [...new Set([...node.depends_on, right!])] };
        if (node.node_id === right) return { ...node, depends_on: [...new Set([...node.depends_on, left!])] };
        return node;
      }),
    };
    expect(() => validateCognitivePlan(cyclic)).toThrow(/dependency cycle/);
    expect(() => evaluatePlan({ plan: cyclic, brief: briefInput, assignments })).toThrow(/dependency cycle/);
  });
});

describe('Stage A: stable requirement identity', () => {
  function input(overrides: Partial<MissionBriefInput['explicit']> = {}): MissionBriefInput {
    return {
      brief_id: 'brf_stage_a_ids',
      mission_id: 'msn_stage_a_ids',
      objective: 'ship a pink login form',
      scope: { domains: ['engineering'], mission_ids: ['msn_stage_a_ids'] },
      explicit: {
        outcomes: ['build the form', 'record the rollout'],
        constraints: ['no regressions'],
        acceptance_criteria: ['form renders at 390px'],
        capabilities: ['coding'],
        deliverables: ['login page'],
        ...overrides,
      },
    };
  }

  const ids = (value: ReturnType<typeof buildMissionBrief>) => value.outcomes.map((outcome) => outcome.requirement_id);

  it('keeps the same ids when the same requirement is reprocessed', () => {
    expect(ids(buildMissionBrief(input()))).toEqual(ids(buildMissionBrief(input())));
  });

  it('is independent of process-local counters and module state', async () => {
    const before = ids(buildMissionBrief(input()));
    for (let index = 0; index < 7; index += 1) buildMissionBrief(input());
    expect(ids(buildMissionBrief(input()))).toEqual(before);
    vi.resetModules();
    const fresh = await import('../src/planning/understanding.js');
    expect(ids(fresh.buildMissionBrief(input()))).toEqual(before);
  });

  it('gives distinct requirements distinct ids and duplicates distinct occurrences', () => {
    const distinct = buildMissionBrief(input({ outcomes: ['build the form', 'record the rollout'] }));
    expect(new Set(distinct.outcomes.map((outcome) => outcome.requirement_id)).size).toBe(2);
    const duplicated = buildMissionBrief(input({ outcomes: ['build the form', 'build the form'] }));
    const duplicatedIds = duplicated.outcomes.map((outcome) => outcome.requirement_id);
    expect(duplicatedIds[0]).not.toBe(duplicatedIds[1]);
    expect(duplicatedIds).toEqual(ids(buildMissionBrief(input({ outcomes: ['build the form', 'build the form'] }))));
  });

  it('never collides across requirement kinds with identical text', () => {
    const built = buildMissionBrief(input({ outcomes: ['same text'], constraints: ['same text'] }));
    expect(built.outcomes[0]!.requirement_id).not.toBe(built.constraints[0]!.requirement_id);
  });

  it('does not bind ids to the fixture brief', () => {
    expect(MISSION).toBe('msn_p5');
    expect(ids(brief())).toEqual(ids(brief()));
  });
});
