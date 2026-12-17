import { describe, expect, it } from 'vitest';
import {
  CognitivePlanningEngine,
  DecisionTraceLog,
  StrategyRegistry,
  assessModelAgreement,
  comparePlans,
  evaluatePlan,
  rankStrategies,
  toLegacyPlan,
  toSynthesisFindings,
  validateCognitivePlan,
  type LearningSignalPort,
  type ModelOutput,
  type PlanNode,
  type PlanningStrategy,
} from '../src/planning/index.js';
import { validatePlan } from '../src/cognitive/contracts.js';
import { synthesizeFindings, DEFAULT_SYNTHESIS_POLICY } from '../src/collaboration/index.js';
import { brief, models, NOW, policyWith, MISSION } from './phase5-fixtures.js';

function engine(overrides: { learning?: LearningSignalPort; profiles?: ReturnType<typeof models> } = {}) {
  const built = overrides.profiles ?? models();
  return new CognitivePlanningEngine({
    model_intelligence: { profiles: built.profiles, evaluations: built.evaluations, policy: policyWith() },
    now: () => NOW,
    ...(overrides.learning ? { learning: overrides.learning } : {}),
  });
}

function execute(briefInput = brief(), overrides: Parameters<typeof engine>[0] = {}) {
  const planning = engine(overrides);
  const outcome = planning.plan({ brief: briefInput });
  return { planning, outcome };
}

describe('Phase 5 A: hierarchical interpretation and decomposition', () => {
  it('builds a versioned plan with mission, work and verification levels', () => {
    const { outcome } = execute();
    expect(outcome.decision).toBe('execute');
    expect(outcome.plan.status).toBe('accepted');
    expect(outcome.plan.version).toBe(1);
    const kinds = new Set(outcome.plan.nodes.map((node) => node.kind));
    expect(kinds.has('mission')).toBe(true);
    expect(kinds.has('verification')).toBe(true);
    expect([...kinds].some((kind) => kind === 'team' || kind === 'specialist')).toBe(true);
    for (const node of outcome.plan.nodes.filter((entry) => entry.parent_node_id !== null)) {
      expect(outcome.plan.nodes.some((candidate) => candidate.node_id === node.parent_node_id)).toBe(true);
    }
    expect(() => validateCognitivePlan(outcome.plan)).not.toThrow();
  });

  it('keeps explicit requirements and inferred assumptions separate', () => {
    const understanding = brief({
      assumptions: [{ statement: 'traffic is steady at night', confidence: 0.4 }],
    });
    expect(understanding.outcomes.every((item) => item.source === 'explicit')).toBe(true);
    expect(understanding.assumptions.every((item) => item.source === 'inferred' && item.confidence < 1)).toBe(true);
    expect(understanding.missing_information).toEqual([]);
  });
});

describe('Phase 5 B: independent tasks become parallel work', () => {
  it('groups investigation nodes when contradictions demand independent replication', () => {
    const { outcome } = execute(brief({ explicit: { constraints: ['the sources contradict each other'] } }));
    const groups = new Map<string, number>();
    for (const node of outcome.plan.nodes) {
      if (node.parallel_group !== null) groups.set(node.parallel_group, (groups.get(node.parallel_group) ?? 0) + 1);
    }
    expect(Math.max(...groups.values())).toBeGreaterThanOrEqual(2);
    expect(outcome.plan.nodes.some((node) => node.node_id === 'nod_synthesis')).toBe(true);
  });
});

describe('Phase 5 C/D/E: capability-aware selection and hard constraints', () => {
  it('assigns a model that satisfies the declared capability', () => {
    const { outcome } = execute(brief({ explicit: { capabilities: ['coding'] } }));
    const work = outcome.assignments.filter((assignment) => assignment.model_id !== null);
    expect(work.length).toBeGreaterThan(0);
    for (const assignment of work) {
      expect(['mdl_balanced', 'mdl_deep']).toContain(assignment.model_id);
    }
  });

  it('never lets a declared high value satisfy a hard requirement', () => {
    const { outcome } = execute(brief({ risk: 'high', explicit: { capabilities: ['reasoning'] } }));
    const used = new Set(outcome.assignments.map((assignment) => assignment.model_id).filter(Boolean));
    expect(used.has('mdl_claimed')).toBe(false);
    expect(outcome.assignments.filter((assignment) => assignment.eligible && assignment.model_id !== null).length).toBeGreaterThan(0);
  });

  it('reports a missing capability instead of inventing performance', () => {
    const unknown = {
      profiles: [models().profiles[2]!],
      evaluations: [] as ReturnType<typeof models>['evaluations'],
    };
    const { outcome } = execute(brief({ explicit: { capabilities: ['reasoning'] } }), { profiles: unknown });
    expect(outcome.decision).toBe('rejected');
    expect(outcome.evaluation.hard_failures.some((failure) => failure.code === 'capability_unassigned')).toBe(true);
    const failed = outcome.assignments.filter((assignment) => !assignment.eligible);
    expect(failed.length).toBeGreaterThan(0);
    expect(failed[0]!.model_id).toBeNull();
  });
});

describe('Phase 5 F: candidate plans are compared with a trace', () => {
  it('retains rejected candidates and a named rationale', () => {
    const { outcome, planning } = execute();
    expect(outcome.considered_plans.length).toBeGreaterThanOrEqual(2);
    const selection = planning.traces.list().find((trace) => trace.kind === 'plan_selection')!;
    expect(selection.candidates.length).toBeGreaterThanOrEqual(2);
    expect(selection.rationale.length).toBeGreaterThan(0);
    expect(selection.selected).toBe(outcome.plan.plan_id);
    expect(selection.criteria).toContain('Pareto over named dimensions');
  });

  it('keeps trade-offs on the Pareto front instead of one opaque score', () => {
    const first = execute().outcome;
    const second = execute(brief({ explicit: { constraints: ['the sources contradict each other'] } })).outcome;
    if (first.plan.plan_id === second.plan.plan_id) return;
    const comparison = comparePlans([first.plan, second.plan], [first.evaluation, second.evaluation]);
    expect(comparison.pareto_front.length).toBeGreaterThan(0);
    expect(comparison.rationale.length).toBeGreaterThan(0);
  });
});

describe('Phase 5 G/H: justified revision preserves committed work', () => {
  it('records new evidence as the revision trigger and keeps committed nodes', () => {
    const { planning, outcome } = execute();
    const committed = outcome.plan.nodes.filter((node) => node.node_id.startsWith('nod_out_')).map((node) => node.node_id);
    const verification: PlanNode = {
      node_id: 'nod_recheck',
      kind: 'verification',
      parent_node_id: 'nod_mission',
      objective: 're-check evidence after new measurement',
      assigned_team: null,
      assigned_brain: null,
      required_capabilities: [],
      depends_on: committed,
      parallel_group: null,
      inputs: [],
      outputs: ['new_evidence'],
      expected_evidence: ['evd:new_evidence'],
      constraints: [],
      failure_conditions: [],
      completion_criteria: ['new evidence recorded'],
      verification: { required: true, method: 'evidence_review' },
      recovery: { strategy: 'escalate', fallback_node_id: null },
      requires_actions: [],
      reversible: true,
    };
    const revised = planning.replan({
      plan: outcome.plan,
      trigger: 'new_evidence',
      reason: 'new measurement contradicts an assumption',
      evidence_ids: ['evd_new'],
      committed_node_ids: committed,
      changes: { add_nodes: [verification] },
    });
    expect(revised.version).toBe(2);
    expect(revised.revision?.trigger).toBe('new_evidence');
    expect(revised.revision?.evidence_ids).toEqual(['evd_new']);
    expect(revised.revision?.committed_node_ids).toEqual([...committed].sort());
    for (const nodeId of committed) expect(revised.nodes.some((node) => node.node_id === nodeId)).toBe(true);
    expect(planning.history(revised.plan_id).map((plan) => plan.version)).toEqual([1, 2]);
  });

  it('refuses to remove or reassign a committed node', () => {
    const { planning, outcome } = execute();
    const committed = [outcome.plan.nodes[1]!.node_id];
    expect(() =>
      planning.replan({ plan: outcome.plan, trigger: 'recovery', reason: 'drop it', committed_node_ids: committed, changes: { remove_node_ids: committed } }),
    ).toThrow(/committed/);
    expect(() =>
      planning.replan({
        plan: outcome.plan,
        trigger: 'participant_loss',
        reason: 'move it',
        committed_node_ids: committed,
        changes: { reassign: [{ node_id: committed[0]!, brain_id: 'brn_other' }] },
      }),
    ).toThrow(/committed/);
  });
});

describe('Phase 5 I/P: replacement and recovery', () => {
  it('reassigns a failed participant without changing plan identity', () => {
    const { planning, outcome } = execute();
    const target = outcome.plan.nodes.find((node) => node.kind !== 'mission')!;
    const revised = planning.replan({
      plan: outcome.plan,
      trigger: 'model_failure',
      reason: 'assigned participant failed',
      changes: { reassign: [{ node_id: target.node_id, brain_id: 'brn_primary' }] },
    });
    expect(revised.plan_id).toBe(outcome.plan.plan_id);
    expect(revised.nodes.find((node) => node.node_id === target.node_id)?.assigned_brain).toBe('brn_primary');
  });

  it('restores the plan revision and drops assignments for inactive brains', () => {
    const { planning, outcome } = execute();
    const target = outcome.plan.nodes.find((node) => node.kind !== 'mission')!;
    const revised = planning.replan({
      plan: outcome.plan,
      trigger: 'recovery',
      reason: 'resume after interruption',
      changes: { reassign: [{ node_id: target.node_id, brain_id: 'brn_primary' }] },
    });
    const checkpoint = planning.checkpoint(revised, [target.node_id]);
    const recovered = planning.recover(checkpoint, { isActive: () => false });
    expect(recovered.restored_version).toBe(revised.version);
    expect(recovered.dropped_assignments).toContain(`${target.node_id}:brn_primary`);
    expect(recovered.authority.restored_authority).toBe(false);
    expect(recovered.authority.revalidation_required).toBe(true);
    expect(recovered.plan.nodes.find((node) => node.node_id === target.node_id)?.assigned_brain).toBeNull();
  });
});

describe('Phase 5 J/K: model collaboration is identity-aware', () => {
  function output(overrides: Partial<ModelOutput> & { output_id: string }): ModelOutput {
    return {
      brain_id: 'brn_a',
      model_id: 'mdl_deep',
      model_version: '1.0.0',
      topic: 'mesh/finding/analysis',
      value: 'cause=X',
      confidence: 0.8,
      uncertainty: 0.2,
      method: 'experiment',
      evidence_ids: ['evd_a'],
      produced_at: NOW,
      ...overrides,
    };
  }

  it('treats distinct brains and models with separate evidence as independent', () => {
    const agreement = assessModelAgreement([
      output({ output_id: 'out_a' }),
      output({ output_id: 'out_b', brain_id: 'brn_b', model_id: 'mdl_balanced', evidence_ids: ['evd_b'] }),
    ]);
    expect(agreement.kind).toBe('independent');
    const synthesis = synthesizeFindings(
      {
        mission_id: MISSION,
        findings: toSynthesisFindings([
          output({ output_id: 'out_a' }),
          output({ output_id: 'out_b', brain_id: 'brn_b', model_id: 'mdl_balanced', evidence_ids: ['evd_b'] }),
        ]),
        evidence: [
          { evidence_id: 'evd_a', producer_brain_id: 'brn_audit_a', independent: true, level: 'verified', observed_outcome: 'success', digest_valid: true },
          { evidence_id: 'evd_b', producer_brain_id: 'brn_audit_b', independent: true, level: 'verified', observed_outcome: 'success', digest_valid: true },
        ],
      },
      DEFAULT_SYNTHESIS_POLICY,
    );
    expect(synthesis.overall_status).toBe('supported');
  });

  it('does not treat the same model agreeing with itself as independent validation', () => {
    const agreement = assessModelAgreement([
      output({ output_id: 'out_a' }),
      output({ output_id: 'out_b', brain_id: 'brn_b', evidence_ids: ['evd_a'] }),
    ]);
    expect(agreement.kind).toBe('correlated');
    expect(agreement.pairs[0]?.reason).toContain('same model');
    expect(agreement.reasons.join(' ')).toContain('correlated');
    const synthesis = synthesizeFindings(
      {
        mission_id: MISSION,
        findings: toSynthesisFindings([output({ output_id: 'out_a' }), output({ output_id: 'out_b', brain_id: 'brn_b', evidence_ids: ['evd_a'] })]),
        evidence: [{ evidence_id: 'evd_a', producer_brain_id: 'brn_a', independent: false, level: 'verified', observed_outcome: 'success', digest_valid: true }],
      },
      DEFAULT_SYNTHESIS_POLICY,
    );
    expect(synthesis.topics[0]?.consensus_value).toBeNull();
  });
});

describe('Phase 5 L/M: resources and information gathering', () => {
  it('keeps parallel width inside the budget', () => {
    const { outcome } = execute(brief({ explicit: { constraints: ['the sources contradict each other'] }, resource_limits: { max_parallel: 1 } }));
    const groups = new Map<string, number>();
    for (const node of outcome.plan.nodes) {
      if (node.parallel_group !== null) groups.set(node.parallel_group, (groups.get(node.parallel_group) ?? 0) + 1);
    }
    expect(Math.max(0, ...groups.values())).toBeLessThanOrEqual(1);
    expect(outcome.plan.budget.max_parallel).toBe(1);
  });

  it('gathers information first when a calibrated uncertainty justifies it', () => {
    const { outcome } = execute(brief({ uncertainties: [{ statement: 'load profile unknown', information_gain: 0.8, affects: 'plan' }] }));
    expect(outcome.decision).toBe('gather_first');
    const gather = outcome.plan.nodes.find((node) => node.node_id === 'nod_gather');
    expect(gather !== undefined).toBe(true);
    expect(gather!.outputs.every((value) => value.startsWith('uncertainty:'))).toBe(true);
  });

  it('does not fabricate calibrated gain when none is supplied', () => {
    const { outcome, planning } = execute(brief({ uncertainties: [{ statement: 'unmeasured latency' }] }));
    expect(outcome.decision).toBe('execute');
    const info = planning.traces.list().find((trace) => trace.kind === 'information_gathering')!;
    expect(info.selected).toBe('execute');
  });
});

describe('Phase 5 N: learning signals must be validated', () => {
  const learned: LearningSignalPort = {
    validatedAdaptations: () => [
      { adaptation_id: 'adp_valid', kind: 'strategy', value: 'risk_first', status: 'validated', evidence_ids: ['evd_learn'] },
      { adaptation_id: 'adp_candidate', kind: 'strategy', value: 'divide_and_conquer', status: 'candidate', evidence_ids: ['evd_unvalidated'] },
    ],
  };

  it('applies a validated adaptation and cites its evidence', () => {
    const { outcome, planning } = execute(brief(), { learning: learned });
    expect(outcome.ranked_strategies.some((entry) => entry.strategy_id === 'risk_first')).toBe(true);
    expect(outcome.plan.strategy_id).toBe('risk_first');
    const trace = planning.traces.list().find((entry) => entry.kind === 'strategy_selection')!;
    expect(trace.evidence_ids).toEqual(['evd_learn']);
  });

  it('ignores an unvalidated adaptation', () => {
    const candidateOnly: LearningSignalPort = {
      validatedAdaptations: () => [{ adaptation_id: 'adp_candidate', kind: 'strategy', value: 'divide_and_conquer', status: 'candidate', evidence_ids: ['evd_unvalidated'] }],
    };
    const { planning, outcome } = execute(brief(), { learning: candidateOnly });
    const trace = planning.traces.list().find((entry) => entry.kind === 'strategy_selection')!;
    expect(trace.evidence_ids).toEqual([]);
    expect(outcome.plan.strategy_id).not.toBe('divide_and_conquer');
  });
});

describe('Phase 5 O/T: authority and adversarial input', () => {
  it('refuses a revision that adds work beyond the delegation', () => {
    const { planning, outcome } = execute();
    const extra: PlanNode = {
      ...outcome.plan.nodes[1]!,
      node_id: 'nod_deploy',
      objective: 'deploy to production',
      requires_actions: ['deploy_prod'],
      depends_on: [],
      parallel_group: null,
    };
    expect(() =>
      planning.replan({ plan: outcome.plan, trigger: 'assumption_invalidated', reason: 'needs deploy', changes: { add_nodes: [extra] } }),
    ).toThrow(/not delegated/);
  });

  it('rejects a cycle in the graph itself, independent of requirement coverage', () => {
    const { outcome } = execute();
    const producers = outcome.plan.nodes.filter((node) => node.kind !== 'verification' && node.kind !== 'mission' && node.node_id.startsWith('nod_out_'));
    const [first, second] = [producers[0]!, producers[1]!];
    const cyclic = {
      ...outcome.plan,
      nodes: outcome.plan.nodes.map((node) => {
        if (node.node_id === first.node_id) return { ...node, depends_on: [...node.depends_on.filter((id) => id !== first.node_id), second.node_id] };
        if (node.node_id === second.node_id) return { ...node, depends_on: [...node.depends_on.filter((id) => id !== second.node_id), first.node_id] };
        return node;
      }),
    };
    expect(() => validateCognitivePlan(cyclic)).toThrow(/dependency cycle/);

    const evaluation = evaluatePlan({
      plan: outcome.plan,
      brief: brief(),
      assignments: outcome.assignments.map((assignment) => ({ node_id: assignment.node_id, model_id: assignment.model_id, eligible: assignment.eligible, reason: assignment.reason })),
      policy: { policy_id: 'pol', version: '1.0.0', require_verification: true, require_evidence: true, allow_irreversible: false, max_risk: 'high' },
      authorized_actions: [],
    });
    expect(evaluation.coverage_summary.uncovered).toEqual([]);
    expect(evaluation.accepted).toBe(true);
  });

  it('records hard failures that scores cannot override', () => {
    const { outcome } = execute();
    const producer = outcome.plan.nodes.find((node) => node.node_id.startsWith('nod_out_'))!;
    const irreversible = {
      ...outcome.plan,
      nodes: outcome.plan.nodes.map((node) => (node.node_id === producer.node_id ? { ...node, reversible: false } : node)),
    };
    const evaluation = evaluatePlan({
      plan: irreversible,
      brief: brief(),
      assignments: outcome.assignments.map((assignment) => ({ node_id: assignment.node_id, model_id: assignment.model_id, eligible: assignment.eligible, reason: assignment.reason })),
      policy: { policy_id: 'pol', version: '1.0.0', require_verification: true, require_evidence: true, allow_irreversible: false, max_risk: 'high' },
      authorized_actions: [],
    });
    expect(evaluation.coverage_summary.uncovered).toEqual([]);
    expect(evaluation.hard_failures.some((failure) => failure.code === 'irreversible_action')).toBe(true);
    expect(evaluation.accepted).toBe(false);
  });
});

describe('Phase 5 Q: decision traces are bounded and redacted', () => {
  it('redacts secret-shaped text and keeps the summary', () => {
    const log = new DecisionTraceLog();
    const keyLike = ['sk', 'x'.repeat(24)].join('-');
    const entry = log.add({
      trace_id: 'trc_test',
      kind: 'plan_selection',
      mission_id: MISSION,
      plan_id: 'pln_x',
      subject: 'selection',
      inputs: {},
      candidates: [],
      constraints: [],
      criteria: ['hard constraints'],
      evidence_ids: [],
      assumptions: [],
      uncertainty: null,
      rationale: `selected because ${keyLike} was rotated`,
      selected: 'pln_x',
      evaluation: null,
      revision: null,
      recorded_at: NOW,
    });
    expect(entry.rationale).toContain('[redacted]');
    expect(entry.rationale).not.toContain(keyLike);
    expect(entry.redacted_fields).toContain('secret');
    expect(log.get('trc_test')).not.toBeNull();
  });
});

describe('Phase 5 R: versioned extension contracts', () => {
  const custom: PlanningStrategy = {
    strategy_id: 'custom_first',
    version: '1.0.0',
    description: 'custom strategy through the published contract',
    recommend: () => ({
      score: 2,
      reason: 'custom',
      directives: { parallel_investigation: false, independent_replication: 0, verification_nodes: 1, critique_cycle: false, hypothesis_testing: false, risk_first: false, recovery_nodes: 0 },
    }),
  };

  it('registers a strategy and clamps out-of-range scores', () => {
    const registry = new StrategyRegistry();
    registry.register(custom);
    const ranked = rankStrategies(registry, {
      complexity: 0.3,
      risk: 'low',
      outcomes: 1,
      capabilities: 1,
      unresolved_uncertainties: 0,
      calibrated_uncertainties: 0,
      has_contradictions: false,
      requires_verification: false,
      prior_failures: 0,
      resource_limits: { max_nodes: 8, max_parallel: 2, max_models: 1, max_tokens: null },
    });
    expect(ranked[0]?.strategy_id).toBe('custom_first');
    expect(ranked[0]?.score).toBeLessThanOrEqual(1);
  });

  it('refuses malformed or duplicate registrations', () => {
    const registry = new StrategyRegistry();
    expect(() => registry.register({ ...custom, version: 'one' })).toThrow();
    registry.register(custom);
    expect(() => registry.register(custom)).toThrow();
  });
});

describe('Phase 5 S: accepted M2.5 plan contract stays compatible', () => {
  it('converts a Phase 5 plan into a valid M2.5 plan', () => {
    const { outcome } = execute();
    const legacy = toLegacyPlan(outcome.plan, 'brn_core');
    expect(legacy.steps).toHaveLength(outcome.plan.nodes.length);
    expect(() => validatePlan(legacy)).not.toThrow();
  });
});
