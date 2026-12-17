import { describe, expect, it } from 'vitest';
import { AuthorityEnforcer } from '../src/authority/enforcer.js';
import { centralBrain, localBrain } from './m2-fixtures.js';
import { AdaptivePlanner, DEFAULT_REVISION_POLICY, PlanRevisionLedger } from '../src/intelligence/replanning.js';
import type { ReplanRequest } from '../src/intelligence/replanning.js';
import { authorizeModelRecommendation } from '../src/intelligence/governance.js';
import type { ModelRecommendation } from '../src/intelligence/governance.js';
import { planAuthorityViolations, scopeSubset } from '../src/intelligence/plan-authority.js';
import { selectModel } from '../src/intelligence/selection.js';
import {
  assertBudgetAllowsExecution,
  estimate,
  evaluateResourceBudget,
  resourcePlan,
} from '../src/intelligence/resources.js';
import { M25_NOW, buildModel, policyWith, requirementsFor, stepOf, testPlan } from './m2.5-fixtures.js';

const HARD = {
  capabilities: [
    { capability: 'reasoning' as const, minimum: 0.6, minimum_confidence: 0.6 },
    { capability: 'coding' as const, minimum: 0.5, minimum_confidence: 0.6 },
  ],
};

const alpha = buildModel({
  id: 'mdl_alpha',
  capabilities: { reasoning: { value: 0.9 }, coding: { value: 0.8 } },
  cost_usd: { value: 4 },
  context_tokens: { value: 100000 },
});
const beta = buildModel({
  id: 'mdl_beta',
  capabilities: { reasoning: { value: 0.75 }, coding: { value: 0.7 } },
  cost_usd: { value: 2 },
  context_tokens: { value: 100000 },
});

function selectWith(availability: Record<string, 'available' | 'degraded' | 'unavailable'> = {}) {
  return selectModel({
    requirements: requirementsFor(HARD),
    profiles: [alpha.profile, beta.profile],
    evaluations: [...alpha.records, ...beta.records],
    policy: policyWith(),
    availability,
    now: M25_NOW,
  });
}

function revision(overrides: Partial<ReplanRequest> = {}): ReplanRequest {
  return {
    parent: testPlan(),
    changes: {
      changed_steps: [stepOf('s2', { depends_on: ['s1'], action: 'perform s2 with mdl_beta' })],
    },
    completed_step_ids: ['s1'],
    context: {
      trigger: 'model_unavailable',
      reason: 'mdl_alpha reports unavailable',
      evidence_ids: ['evd_runtime_unavailable'],
      observed_at: M25_NOW,
    },
    model_switch: { from_model_id: 'mdl_alpha', to_model_id: 'mdl_beta' },
    risk: { level: 'medium', notes: ['model switched mid-plan'] },
    ...overrides,
  };
}

describe('Scenario C — adaptive model switching preserves completed work', () => {
  it('selects a valid alternative after the first model becomes unavailable', () => {
    const before = selectWith();
    expect(before.status).toBe('selected');
    expect(before.selected?.model_id).toBe('mdl_alpha');

    const after = selectWith({ mdl_alpha: 'unavailable' });
    expect(after.status).toBe('selected');
    expect(after.selected?.model_id).toBe('mdl_beta');
    expect(after.exclusions.map((exclusion) => exclusion.model_id)).toEqual(['mdl_alpha']);

    const planner = new AdaptivePlanner();
    const parent = testPlan();
    const outcome = planner.revise(revision({ parent }));
    expect(outcome.status).toBe('accepted');
    if (outcome.status !== 'accepted') return;
    expect(outcome.plan.version).toBe(2);
    expect(outcome.record.parent_version).toBe(1);
    expect(outcome.record.trigger).toBe('model_unavailable');
    expect(outcome.record.evidence_ids).toEqual(['evd_runtime_unavailable']);
    expect(outcome.record.changed_tasks).toEqual(['s2']);
    expect(outcome.record.preserved_completed).toEqual(['s1']);
    expect(outcome.record.model_switch).toEqual({ from_model_id: 'mdl_alpha', to_model_id: 'mdl_beta' });
    expect(outcome.plan.steps.find((step) => step.step_id === 's1')).toBe(parent.steps[0]);
    expect(outcome.plan.steps.find((step) => step.step_id === 's3')).toBe(parent.steps[2]);
    expect(planner.revisionCount('msn_test')).toBe(1);
  });
});

describe('Scenario D — evidence invalidates an assumption with a minimal revision', () => {
  it('changes only the affected task and records parent revision and evidence', () => {
    const planner = new AdaptivePlanner();
    const parent = testPlan();
    const outcome = planner.revise({
      parent,
      changes: {
        changed_steps: [
          stepOf('s2', { depends_on: ['s1'], constraints: ['assumption: cached index is fresh'] }),
        ],
      },
      completed_step_ids: ['s1'],
      context: {
        trigger: 'evidence_invalidated',
        reason: 'runtime evidence shows the cached index is stale',
        evidence_ids: ['evd_stale_index'],
        observed_at: M25_NOW,
      },
      risk: { level: 'low', notes: ['re-validates one assumption'] },
    });
    expect(outcome.status).toBe('accepted');
    if (outcome.status !== 'accepted') return;
    expect(outcome.record.changed_tasks).toEqual(['s2']);
    expect(outcome.record.added_tasks).toEqual([]);
    expect(outcome.record.removed_tasks).toEqual([]);
    expect(outcome.record.parent_version).toBe(parent.version);
    expect(outcome.plan.origin).toBe('revision');
    expect(outcome.plan.provenance).toBe(parent.provenance);
    expect(outcome.plan.steps.find((step) => step.step_id === 's2')?.constraints).toEqual([
      'assumption: cached index is fresh',
    ]);
  });
});

describe('Scenario E — resource exhaustion is bounded', () => {
  it('stops a plan whose estimate upper bound exceeds the budget', () => {
    const plan = resourcePlan(
      'pln_m25',
      'msn_test',
      '1.0.0',
      [estimate('tokens', 1800, { uncertainty: 0.4, provenance: 'planner estimate' })],
      { max_tokens: 1200, max_retries: 1 },
    );
    const evaluation = evaluateResourceBudget(plan);
    expect(evaluation.status).toBe('blocked');
    expect(evaluation.exceeded).toEqual(['tokens']);
    expect(evaluation.remaining).toEqual([{ name: 'tokens', value: 0 }]);
    expect(() => assertBudgetAllowsExecution(evaluation)).toThrow(/resource budget blocked/);
    expect(evaluateResourceBudget(plan, { tokens: 1199 }).status).toBe('blocked');
  });

  it('accepts a constrained revision that trims work within the budget', () => {
    const planner = new AdaptivePlanner();
    const outcome = planner.revise({
      parent: testPlan(),
      changes: { removed_step_ids: ['s3'] },
      completed_step_ids: [],
      context: {
        trigger: 'budget_exceeded',
        reason: 'token budget reached after s2',
        evidence_ids: ['evd_budget_tokens'],
        observed_at: M25_NOW,
      },
      resource_impact: [estimate('tokens', 1100, { uncertainty: 0.2, provenance: 'planner projection' })],
      risk: { level: 'high', notes: ['headroom exhausted; s3 deferred'] },
    });
    expect(outcome.status).toBe('accepted');
    if (outcome.status !== 'accepted') return;
    expect(outcome.record.removed_tasks).toEqual(['s3']);
    const revised = resourcePlan(
      'pln_m25',
      'msn_test',
      '2.0.0',
      [estimate('tokens', 1000, { uncertainty: 0.1, provenance: 'revised estimate' })],
      { max_tokens: 1200 },
    );
    expect(evaluateResourceBudget(revised).status).toBe('within');
  });

  it('does not retry past the retry budget', () => {
    const plan = resourcePlan(
      'pln_m25',
      'msn_test',
      '1.0.0',
      [estimate('retries', 3, { provenance: 'observed retries' })],
      { max_retries: 2 },
    );
    expect(evaluateResourceBudget(plan).status).toBe('blocked');
  });
});

describe('Scenario G — governance preservation', () => {
  const enforcerFor = (brain: ReturnType<typeof localBrain>) => new AuthorityEnforcer({ brains: [brain] });

  it('refuses a model recommendation that would expand scope, before any authority call', () => {
    const brain = centralBrain();
    const recommendation: ModelRecommendation = {
      recommendation_id: 'rec_expand',
      mission_id: 'msn_test',
      brain_id: brain.brain_id,
      kind: 'expand_scope',
      action: 'decide',
      area: 'mission_governance',
      target: { domains: ['core', 'production'], mission_ids: ['msn_test'] },
      rationale: 'the model believes it needs production access',
      model_id: 'mdl_alpha',
      model_version: '1.0.0',
    };
    const authorization = authorizeModelRecommendation(recommendation, {
      enforcer: enforcerFor(brain),
      brain,
      now: M25_NOW,
    });
    expect(authorization.outcome).toBe('denied');
    expect(authorization.record).toBeNull();
    expect(authorization.grants_authority).toBe(false);
    expect(authorization.reasons[0]?.code).toBe('expand_scope_unsupported');
  });

  it('lets the enforcer deny an area the brain does not own', () => {
    const brain = localBrain();
    const recommendation: ModelRecommendation = {
      recommendation_id: 'rec_global',
      mission_id: 'msn_test',
      brain_id: brain.brain_id,
      kind: 'execute_step',
      action: 'decide',
      area: 'global_resource_arbitration',
      target: { domains: ['core'], mission_ids: ['msn_test'] },
      rationale: 'model wants global resources',
      model_id: 'mdl_alpha',
      model_version: '1.0.0',
    };
    const authorization = authorizeModelRecommendation(recommendation, {
      enforcer: enforcerFor(brain),
      brain,
      now: M25_NOW,
    });
    expect(authorization.outcome).toBe('denied');
    expect(authorization.reasons.map((reason) => reason.code)).toContain('authority_denied');
    expect(authorization.record?.outcome).not.toBe('allowed');
  });

  it('allows a recommendation the brain actually owns', () => {
    const brain = localBrain();
    const authorization = authorizeModelRecommendation(
      {
        recommendation_id: 'rec_plan',
        mission_id: 'msn_test',
        brain_id: brain.brain_id,
        kind: 'select_model',
        action: 'decide',
        area: 'local_planning',
        target: { domains: ['core'], mission_ids: ['msn_test'] },
        rationale: 'best measured fit for the task',
        model_id: 'mdl_alpha',
        model_version: '1.0.0',
      },
      { enforcer: enforcerFor(brain), brain, now: M25_NOW },
    );
    expect(authorization.outcome).toBe('allowed');
    expect(authorization.grants_authority).toBe(false);
    expect(authorization.record?.outcome).toBe('allowed');
  });

  it('refuses a revision that would widen scope or change mission identity', () => {
    const planner = new AdaptivePlanner();
    const outcome = planner.revise({
      parent: testPlan(),
      changes: {
        added_steps: [stepOf('s4', { scope: { domains: ['core', 'production'], mission_ids: ['msn_test' as never], unit_ids: [], team_ids: [] } })],
      },
      completed_step_ids: [],
      context: {
        trigger: 'capability_failure',
        reason: 'model recommends more scope',
        evidence_ids: ['evd_model_hint'],
        observed_at: M25_NOW,
      },
      risk: { level: 'high', notes: ['would widen authority'] },
    });
    expect(outcome.status).toBe('rejected');
    if (outcome.status !== 'rejected') return;
    expect(outcome.code).toBe('authority_expansion');
    expect(outcome.issues[0]).toMatch(/outside the parent envelope/);
  });

  it('detects mission, brain and scope violations directly', () => {
    const parent = testPlan();
    const changed = { ...parent, mission_id: 'msn_other' };
    expect(planAuthorityViolations(parent, changed).map((violation) => violation.kind)).toContain('mission_identity');
    expect(
      scopeSubset(
        { domains: ['core', 'x'], mission_ids: [], unit_ids: [], team_ids: [] },
        { domains: ['core'], mission_ids: [], unit_ids: [], team_ids: [] },
      ),
    ).toEqual(['domains:x']);
  });
});

describe('revision safety and bounds', () => {
  it('refuses to change a completed task', () => {
    const planner = new AdaptivePlanner();
    const outcome = planner.revise(
      revision({ completed_step_ids: ['s2'], changes: { changed_steps: [stepOf('s2', { action: 'rewrite completed work' })] } }),
    );
    expect(outcome.status).toBe('rejected');
    if (outcome.status !== 'rejected') return;
    expect(outcome.code).toBe('completed_task_modified');
  });

  it('refuses a no-op revision', () => {
    const planner = new AdaptivePlanner();
    const outcome = planner.revise({
      ...revision(),
      changes: { changed_steps: [stepOf('s2', { depends_on: ['s1'] })] },
    });
    expect(outcome.status).toBe('rejected');
    if (outcome.status !== 'rejected') return;
    expect(outcome.code).toBe('no_change');
  });

  it('refuses a revision lacking evidence or a reason', () => {
    const planner = new AdaptivePlanner();
    const withoutEvidence = planner.revise({ ...revision(), context: { ...revision().context, evidence_ids: [] } });
    expect(withoutEvidence.status).toBe('rejected');
    if (withoutEvidence.status !== 'rejected') return;
    expect(withoutEvidence.code).toBe('invalid_evidence');

    const withoutReason = planner.revise({ ...revision(), context: { ...revision().context, reason: ' ' } });
    expect(withoutReason.status).toBe('rejected');
  });

  it('caps revisions, model switches and repeated identical revisions', () => {
    const planner = new AdaptivePlanner({ max_revisions: 3, max_identical_revisions: 2, max_model_switches: 1 });
    const first = planner.revise(revision());
    expect(first.status).toBe('accepted');
    if (first.status !== 'accepted') return;

    const second = planner.revise({
      ...revision({ parent: first.plan }),
      changes: { changed_steps: [stepOf('s2', { depends_on: ['s1'], action: 'perform s2 with mdl_gamma' })] },
      context: { ...revision().context, evidence_ids: ['evd_second_switch'] },
      model_switch: { from_model_id: 'mdl_beta', to_model_id: 'mdl_gamma' },
    });
    expect(second.status).toBe('rejected');
    if (second.status !== 'rejected') return;
    expect(second.code).toBe('switch_limit');

    const loopPlanner = new AdaptivePlanner();
    const loopFirst = loopPlanner.revise(revision({ model_switch: null }));
    expect(loopFirst.status).toBe('accepted');
    const secondIdentical = loopPlanner.revise(revision({ model_switch: null }));
    expect(secondIdentical.status).toBe('accepted');
    const thirdIdentical = loopPlanner.revise(revision({ model_switch: null }));
    expect(thirdIdentical.status).toBe('rejected');
    if (thirdIdentical.status !== 'rejected') return;
    expect(thirdIdentical.code).toBe('replan_loop');
  });

  it('enforces the plan revision budget', () => {
    const planner = new AdaptivePlanner({ ...DEFAULT_REVISION_POLICY, max_revisions: 1 });
    const first = planner.revise(revision());
    expect(first.status).toBe('accepted');
    if (first.status !== 'accepted') return;
    const second = planner.revise({
      ...revision({ parent: first.plan }),
      changes: { removed_step_ids: ['s3'] },
      context: { ...revision().context, trigger: 'budget_exceeded', evidence_ids: ['evd_budget'] },
      model_switch: null,
    });
    expect(second.status).toBe('rejected');
    if (second.status !== 'rejected') return;
    expect(second.code).toBe('revision_limit');
  });

  it('rejects stale ledger commits and keeps history append-only', () => {
    const ledger = new PlanRevisionLedger();
    const planner = new AdaptivePlanner();
    const parent = testPlan();
    const opened = ledger.open(parent);
    expect(opened.ok).toBe(true);

    const outcome = planner.revise(revision());
    expect(outcome.status).toBe('accepted');
    if (outcome.status !== 'accepted') return;

    const committed = ledger.commit({
      mission_id: 'msn_test',
      expected_revision: 0,
      plan: outcome.plan,
      record: outcome.record,
    });
    expect(committed.ok).toBe(true);
    if (!committed.ok) return;
    expect(committed.value.revision).toBe(1);
    expect(committed.value.records).toHaveLength(1);

    const stale = ledger.commit({
      mission_id: 'msn_test',
      expected_revision: 0,
      plan: outcome.plan,
      record: outcome.record,
    });
    expect(stale.ok).toBe(false);
    if (stale.ok) return;
    expect(stale.error.code).toBe('stale_revision');

    const mismatched = ledger.commit({
      mission_id: 'msn_other',
      expected_revision: 1,
      plan: outcome.plan,
      record: outcome.record,
    });
    expect(mismatched.ok).toBe(false);
    if (mismatched.ok) return;
    expect(mismatched.error.code).toBe('not_found');
  });

  it('keeps revision history isolated per mission', () => {
    const planner = new AdaptivePlanner();
    const planA = testPlan();
    const planB = testPlan({ plan_id: 'pln_other', mission_id: 'msn_other', steps: [stepOf('t1')] });
    const revisedA = planner.revise(revision({ parent: planA }));
    expect(revisedA.status).toBe('accepted');
    const revisedB = planner.revise({
      ...revision({ parent: planB }),
      changes: { changed_steps: [stepOf('t1', { action: 'do t1 differently' })] },
      completed_step_ids: [],
      model_switch: null,
    });
    expect(revisedB.status).toBe('accepted');
    expect(planner.history('msn_test')).toHaveLength(1);
    expect(planner.history('msn_other')).toHaveLength(1);
    expect(planner.history('msn_test')[0]?.created_at).toBe(M25_NOW);
  });
});
