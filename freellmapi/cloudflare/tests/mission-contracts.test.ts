import { describe, expect, it } from 'vitest';
import {
  isCriterionId,
  isRequirementId,
  validateExecutionPolicy,
  validatePlan,
  type ExecutionPlan,
} from '../src/agent-core/contracts';
import {
  uncoveredRequirements,
  validateBrief,
  validateSpecification,
  type Specification,
} from '../src/agent-core/mission-contracts';

function legacyPlan(): ExecutionPlan {
  return {
    objective: 'ship a change',
    mode: 'single_agent',
    direct_response: null,
    synthesis_agent: 'project_manager',
    tasks: [
      {
        task_id: 't1',
        agent_id: 'backend_engineer',
        objective: 'do it',
        expected_output: 'a change',
        depends_on: [],
        acceptance_criteria: ['it works'],
      },
    ],
  };
}

describe('phase B contracts — backwards compatibility', () => {
  it('a legacy plan without any mission field still validates, and the new fields stay absent', () => {
    const result = validatePlan(legacyPlan());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const task = result.plan.tasks[0]!;
    expect(task.requirement_ids).toBeUndefined();
    expect(task.acceptance_criterion_refs).toBeUndefined();
    expect(task.resource_ids).toBeUndefined();
    expect(task.policy).toBeUndefined();
  });

  it('a plan may carry requirement links, criterion refs, resources and a policy', () => {
    const plan = legacyPlan();
    plan.tasks[0] = {
      ...plan.tasks[0]!,
      requirement_ids: ['REQ-auth-flow'],
      acceptance_criterion_refs: ['REQ-auth-flow.AC-1'],
      resource_ids: ['res-staging-db'],
      policy: { timeout_ms: 30_000, max_retries: 0, requires_approval: true },
    };
    const result = validatePlan(plan);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.tasks[0]!.requirement_ids).toEqual(['REQ-auth-flow']);
    expect(result.plan.tasks[0]!.policy).toEqual({ timeout_ms: 30_000, max_retries: 0, requires_approval: true });
  });

  it('rejects a malformed requirement id, criterion ref, resource list or policy', () => {
    const bad = (patch: Record<string, unknown>) => {
      const plan = legacyPlan();
      plan.tasks[0] = { ...plan.tasks[0]!, ...patch } as ExecutionPlan['tasks'][number];
      const r = validatePlan(plan);
      expect(r.ok).toBe(false);
      return r.ok ? '' : r.error;
    };
    expect(bad({ requirement_ids: ['auth-flow'] })).toMatch(/requirement_ids/);
    expect(bad({ acceptance_criterion_refs: ['REQ-a.AC-x'] })).toMatch(/acceptance_criterion_refs/);
    expect(bad({ resource_ids: ['  '] })).toMatch(/resource_ids/);
    expect(bad({ policy: { timeout_ms: -1 } })).toMatch(/timeout_ms/);
    expect(bad({ policy: { unknown_field: 1 } })).toMatch(/unknown policy field/);
  });

  it('identity patterns match the contract and nothing looser', () => {
    expect(isRequirementId('REQ-auth-flow')).toBe(true);
    expect(isRequirementId('auth-flow')).toBe(false);
    expect(isRequirementId('REQ-')).toBe(false);
    expect(isCriterionId('REQ-auth-flow.AC-12')).toBe(true);
    expect(isCriterionId('REQ-auth-flow.AC-')).toBe(false);
    expect(isCriterionId('REQ-other.AC-1')).toBe(true);
  });

  it('execution policy accepts an empty object and rejects non-object shapes', () => {
    expect(validateExecutionPolicy({})).toBeNull();
    expect(validateExecutionPolicy([])).toMatch(/not an object/);
    expect(validateExecutionPolicy({ max_retries: -1 })).toMatch(/max_retries/);
  });
});

describe('phase B contracts — brief and specification', () => {
  const brief = {
    mission_id: 'm-1',
    version: 1,
    goal: 'Add adaptive planning',
    constraints: ['no parallel orchestrator'],
    non_goals: ['new UI'],
    success_signals: ['plans cover every requirement'],
    created_at: '2026-11-28T00:00:00.000Z',
  };

  const specification: Specification = {
    mission_id: 'm-1',
    version: 1,
    created_at: '2026-11-28T00:00:00.000Z',
    requirements: [
      {
        id: 'REQ-auth-flow',
        statement: 'Only signed-in users may read a mission',
        source_refs: ['request#2'],
        acceptance_criteria: [
          { id: 'REQ-auth-flow.AC-1', text: 'unauthenticated read is rejected', verification: 'test' },
          { id: 'REQ-auth-flow.AC-2', text: 'audit row recorded', verification: 'test' },
        ],
      },
      {
        id: 'REQ-persistence',
        statement: 'A mission survives a restart',
        source_refs: ['request#5'],
        acceptance_criteria: [{ id: 'REQ-persistence.AC-1', text: 'resume returns the same plan', verification: 'test' }],
      },
    ],
  };

  it('accepts a complete brief and specification', () => {
    expect(validateBrief(brief).ok).toBe(true);
    expect(validateSpecification(specification).ok).toBe(true);
  });

  it('rejects a requirement with no criterion and a criterion owned by another requirement', () => {
    const noCriterion = structuredClone(specification);
    noCriterion.requirements[0]!.acceptance_criteria = [];
    expect(validateSpecification(noCriterion).ok).toBe(false);

    const foreign = structuredClone(specification);
    foreign.requirements[1]!.acceptance_criteria[0]!.id = 'REQ-auth-flow.AC-9';
    const r = validateSpecification(foreign);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/does not belong/);
  });

  it('rejects duplicate requirement ids and duplicate criterion ids', () => {
    const dupReq = structuredClone(specification);
    dupReq.requirements[1]!.id = 'REQ-auth-flow';
    expect(validateSpecification(dupReq).ok).toBe(false);

    const dupCriterion = structuredClone(specification);
    dupCriterion.requirements[0]!.acceptance_criteria[1]!.id = 'REQ-auth-flow.AC-1';
    expect(validateSpecification(dupCriterion).ok).toBe(false);
  });

  it('reports uncovered requirements from a real plan instead of assuming coverage', () => {
    const plan = legacyPlan();
    expect(uncoveredRequirements(plan, specification)).toEqual(['REQ-auth-flow', 'REQ-persistence']);
    plan.tasks[0] = { ...plan.tasks[0]!, requirement_ids: ['REQ-auth-flow'] };
    expect(uncoveredRequirements(plan, specification)).toEqual(['REQ-persistence']);
  });
});
