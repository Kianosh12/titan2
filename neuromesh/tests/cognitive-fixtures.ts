/**
 * Deterministic cognitive engines used by the M2.2 tests.
 *
 * These are fixtures, not model inference: every output is a pure function of
 * the typed input (the executive additionally counts injected failures). They
 * exist so the runtime can be exercised end to end without a provider.
 */
import type {
  AvailableEvidence,
  CognitiveAmbiguity,
  CognitiveEngine,
  CognitiveEngineId,
  CognitiveEntity,
  CognitiveFact,
  ContextInput,
  ContextOutput,
  CriticInput,
  CritiqueFinding,
  CritiqueOutput,
  DecisionInput,
  DecisionOutput,
  EngineContract,
  EngineRequest,
  EngineResultOk,
  EvaluationInput,
  EvaluationOutput,
  ExecutiveInput,
  ExecutionReport,
  Hypothesis,
  HypothesisInput,
  HypothesisOutput,
  KnowledgeInput,
  KnowledgeOutput,
  MemoryInput,
  MemoryOutput,
  PerceptionInput,
  PerceptionOutput,
  Plan,
  PlanStep,
  PlanningInput,
  PlanningOutput,
  SemanticConcept,
  SemanticInput,
  SemanticOutput,
} from '../src/cognitive/contracts.js';
import { defineEngine } from '../src/cognitive/contracts.js';
import { CognitiveEngineRegistry } from '../src/cognitive/registry.js';
import type { CognitiveAuthorityConfig } from '../src/cognitive/authority-gate.js';
import type { CognitiveCycleRequest } from '../src/cognitive/runtime.js';
import type { BrainContractV2 } from '../src/contracts/local-brain.js';
import type { BrainOwnership } from '../src/contracts/ownership.js';
import type { BrainDecision } from '../src/contracts/decision.js';
import type { MissionDefinition } from '../src/contracts/mission.js';
import { centralBrain, localBrain, ownershipFor, NOW } from './m2-fixtures.js';
import { mission } from './fixtures.js';

export { NOW };

export const TEST_CLOCK = { now: () => NOW };

export function testMission(overrides: Partial<MissionDefinition> = {}): MissionDefinition {
  return mission({
    mission_id: 'msn_test' as never,
    title: 'Stabilise the core domain',
    objective: 'Plan and execute a bounded change and prove the outcome with evidence.',
    constraints: ['no network access', 'stay inside the core domain'],
    ownership: { brain_id: 'brn_local' as never },
    criteria: [
      {
        criterion_id: 'outcome_verified',
        description: 'The change is executed and verified',
        measure: 'binary',
        threshold: 1,
        weight: 1,
        required_evidence: 'verified',
      },
    ],
    ...overrides,
  });
}

export function testOwnership(): BrainOwnership {
  return ownershipFor('brn_local');
}

export function testBrains(): BrainContractV2[] {
  return [centralBrain(), localBrain()];
}

export function authorityFor(brains: BrainContractV2[] = testBrains()): CognitiveAuthorityConfig {
  return { brains };
}

export const AVAILABLE_EVIDENCE: AvailableEvidence[] = [
  {
    evidence_id: 'evd_brief',
    source: { kind: 'document', ref: 'mission-brief.md' },
    statement: 'The mission requires a bounded plan for the core domain',
    observed_at: NOW,
    confidence: 0.9,
  },
  {
    evidence_id: 'evd_tests',
    source: { kind: 'test', ref: 'tests/core.test.ts' },
    statement: 'Existing tests verify the core outcome',
    observed_at: NOW,
    confidence: 0.8,
  },
];

export function engineContract(
  engineId: CognitiveEngineId,
  capabilities: Partial<EngineContract['capabilities']> = {},
): EngineContract {
  return {
    engine_id: engineId,
    engine_version: '1.0.0',
    contract_version: '1.0.0',
    name: `${engineId} fixture`,
    description: `Deterministic ${engineId} fixture for cognitive runtime tests.`,
    capabilities: {
      deterministic: true,
      uses_model_inference: false,
      side_effects: 'none',
      memory_access: 'none',
      required_inputs: ['request'],
      produced_outputs: ['output'],
      ...capabilities,
    },
    provenance: { origin: 'generated', sources: [] },
  };
}

function ok<I, O>(request: EngineRequest<I>, output: O, evidenceRefs: string[] = []): EngineResultOk<O> {
  return {
    status: 'ok',
    output,
    capabilities_used: [],
    evidence_refs: evidenceRefs,
    confidence: 1,
    provenance: {
      engine_id: request.engine_id,
      engine_version: request.engine_version,
      stage: request.stage,
      attempt: request.attempt,
      order: request.attempt,
      at: NOW,
    },
  };
}

function conceptsFrom(facts: CognitiveFact[]): SemanticConcept[] {
  return facts.map((fact, index) => ({
    concept_id: `cpt_${index + 1}`,
    label: fact.statement,
    kind: 'constraint',
    normalized: fact.statement.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
  }));
}

export function perceptionEngine(): CognitiveEngine<PerceptionInput, PerceptionOutput> {
  return defineEngine(engineContract('perception'), (request) => {
    const input = request.input;
    const entities: CognitiveEntity[] = [
      { entity_id: 'ent_mission', label: input.mission.title, kind: 'mission' },
    ];
    const facts: CognitiveFact[] = input.constraints.map((constraint, index) => ({
      fact_id: `fact_${index + 1}`,
      statement: constraint,
      source: 'mission' as const,
      confidence: 1,
    }));
    const ambiguities: CognitiveAmbiguity[] = input.mission.objective.toLowerCase().includes('unclear')
      ? [{ ambiguity_id: 'amb_1', description: 'objective scope is unclear', severity: 'high', resolvable_with: ['clarification'] }]
      : [];
    return ok(request, {
      entities,
      signals: [{ signal_id: 'sig_1', kind: 'intent', description: input.mission.objective, severity: 'medium' }],
      facts,
      ambiguities,
      intent: input.mission.objective,
      expected_outcomes: input.mission.criteria.map((criterion) => criterion.description),
    });
  });
}

export function contextEngine(): CognitiveEngine<ContextInput, ContextOutput> {
  return defineEngine(engineContract('context'), (request) => {
    const input = request.input;
    const ownership = input.ownership ?? { domains: [], department_ids: [], unit_ids: [], team_ids: [] };
    return ok(request, {
      mission_context: {
        objective: input.mission.objective,
        constraints: [...input.mission.constraints],
        criteria: input.mission.criteria.map((criterion) => criterion.description),
      },
      organization_context: {
        brain_id: input.brain.brain_id,
        parent_brain_id: input.brain.parent_brain_id,
        domain: input.brain.domain,
      },
      ownership_context: ownership,
      execution_context: {
        budget_units: input.mission.budget.max_cost_units,
        max_retries: input.mission.budget.max_retries,
        allowed_domains: ownership.domains.length > 0 ? ownership.domains : [input.brain.domain],
      },
      boundaries: [
        `brain ${input.brain.brain_id} may act only inside its ownership`,
        `autonomy ${input.brain.autonomy_level}`,
        'no external side effects',
      ],
      provenance: { origin: 'generated', sources: [] },
    });
  });
}

export function semanticEngine(): CognitiveEngine<SemanticInput, SemanticOutput> {
  return defineEngine(engineContract('semantic'), (request) => {
    const concepts = conceptsFrom(request.input.perception.facts);
    const conflicts: SemanticOutput['conflicts'] = [];
    if (
      request.input.perception.facts.some((fact) => fact.statement.includes('increase')) &&
      request.input.perception.facts.some((fact) => fact.statement.includes('decrease'))
    ) {
      conflicts.push({
        conflict_id: 'sem_1',
        terms: ['increase', 'decrease'],
        description: 'the mission asks for both an increase and a decrease',
        severity: 'high',
      });
    }
    return ok(request, {
      concepts,
      relations: concepts.slice(1).map((concept) => ({ from: concepts[0]!.concept_id, to: concept.concept_id, relation: 'part_of' as const })),
      terminology: Object.fromEntries(concepts.map((concept) => [concept.label, concept.normalized])),
      conflicts,
    });
  });
}

export interface KnowledgeOptions {
  /** Adds an evidence id that is not in the catalog: tests the fabrication guard. */
  fabricate?: string;
  /** Marks retrieved evidence as stale. */
  stale?: boolean;
}

export function knowledgeEngine(options: KnowledgeOptions = {}): CognitiveEngine<KnowledgeInput, KnowledgeOutput> {
  return defineEngine(engineContract('knowledge'), (request) => {
    const evidence: KnowledgeOutput['evidence'] = [];
    const gaps: KnowledgeOutput['gaps'] = [];
    for (const query of request.input.queries) {
      const tokens = query.text.toLowerCase().split(/[^a-z0-9]+/).filter((token) => token.length >= 3);
      const matches = request.input.available.filter((entry) => {
        const haystack = `${entry.statement} ${entry.source.ref}`.toLowerCase();
        return tokens.some((token) => haystack.includes(token));
      });
      if (matches.length === 0) {
        gaps.push({ query_id: query.query_id, reason: 'not_found', detail: 'no evidence matched the query' });
      }
      for (const match of matches) {
        evidence.push({
          ...match,
          freshness: options.stale ? 'stale' : 'current',
          retrieved_by: 'knowledge_fixture',
        });
      }
    }
    if (options.fabricate) {
      evidence.push({
        evidence_id: options.fabricate,
        source: { kind: 'document', ref: 'invented.md' },
        statement: 'invented evidence',
        observed_at: NOW,
        confidence: 0.5,
        freshness: 'current',
        retrieved_by: 'knowledge_fixture',
      });
    }
    const unique = [...new Map(evidence.map((entry) => [entry.evidence_id, entry])).values()];
    return ok(request, { evidence: unique, gaps }, unique.map((entry) => entry.evidence_id));
  });
}

export function hypothesisEngine(): CognitiveEngine<HypothesisInput, HypothesisOutput> {
  return defineEngine(engineContract('hypothesis'), (request) => {
    const ids = request.input.evidence.map((entry) => entry.evidence_id);
    const hypotheses: Hypothesis[] = [
      {
        hypothesis_id: 'hyp_1',
        statement: 'A bounded local change verified by tests satisfies the mission',
        assumptions: ids.length === 0 ? ['no evidence is available'] : ['the retrieved evidence is current'],
        supporting_evidence: ids,
        contradicting_evidence: [],
        uncertainty: ids.length === 0 ? 0.6 : 0.2,
      },
      {
        hypothesis_id: 'hyp_2',
        statement: 'Escalation is preferable when evidence is missing',
        assumptions: ['central authority can absorb the work'],
        supporting_evidence: [],
        contradicting_evidence: ids,
        uncertainty: 0.7,
      },
    ];
    return ok(request, { hypotheses }, ids);
  });
}

export interface PlanningOptions {
  /** The first plan contains a step the critic must reject. */
  unsafe_first_plan?: boolean;
  /** Override step scope domains (used for ownership-violation tests). */
  domains?: string[];
}

export function planningEngine(options: PlanningOptions = {}): CognitiveEngine<PlanningInput, PlanningOutput> {
  return defineEngine(engineContract('planning'), (request) => {
    const input = request.input;
    const version = (input.previous_plan?.version ?? 0) + 1;
    const domains = options.domains ?? input.context.ownership_context.domains;
    const scope = { domains: domains.length > 0 ? domains : input.context.execution_context.allowed_domains, mission_ids: [], unit_ids: [], team_ids: [] };
    const unsafe = options.unsafe_first_plan === true && version === 1;
    const steps: PlanStep[] = [
      {
        step_id: 'stp_1',
        action: 'gather-context',
        depends_on: [],
        expected_outcome: 'context and evidence are recorded',
        constraints: input.mission.constraints,
        verification: 'context recorded',
        scope,
      },
      {
        step_id: 'stp_2',
        action: unsafe ? 'apply-change-without_verification' : 'apply-change-with_verification',
        depends_on: ['stp_1'],
        expected_outcome: 'the bounded change is applied',
        constraints: input.mission.constraints,
        verification: unsafe ? 'none' : 'tests pass',
        scope,
      },
      {
        step_id: 'stp_3',
        action: 'verify-outcome',
        depends_on: ['stp_2'],
        expected_outcome: 'the outcome is verified',
        constraints: [],
        verification: 'criteria met',
        scope,
      },
    ];
    if (input.evaluation) {
      steps.push({
        step_id: 'stp_4',
        action: 'remediate-failure-and-verify',
        depends_on: ['stp_3'],
        expected_outcome: 'the evaluated failure is remediated',
        constraints: [],
        verification: 'the failed step is retried and checked',
        scope,
      });
    }
    const plan: Plan = {
      plan_id: `pln_test_${version}`,
      version,
      mission_id: input.mission.mission_id,
      brain_id: input.context.organization_context.brain_id as never,
      origin: version === 1 ? 'initial' : 'revision',
      steps,
      created_at: NOW,
      provenance: { origin: 'generated', sources: [] },
    };
    return ok(request, { plan });
  });
}

export function criticEngine(): CognitiveEngine<CriticInput | EvaluationInput, CritiqueOutput | EvaluationOutput> {
  return defineEngine<CriticInput | EvaluationInput, CritiqueOutput | EvaluationOutput>(engineContract('critic'), (request) => {
    if (request.stage === 'evaluation') {
      const input = request.input as EvaluationInput;
      const failed = input.execution.steps.filter((step) => step.status === 'failed');
      const failedSteps = failed.map((step) => step.step_id);
      const findings: CritiqueFinding[] = failed.map((step, index) => ({
        finding_id: `fnd_eval_${index + 1}`,
        code: 'failure_condition',
        severity: 'blocking',
        target: step.step_id,
        message: step.failure?.message ?? `step ${step.step_id} failed`,
      }));
      const output: EvaluationOutput = {
        verdict: failed.length === 0 && input.execution.outcome === 'succeeded' ? 'pass' : 'fail',
        findings,
        failed_steps: failedSteps,
        criteria: input.criteria.map((criterion) => ({
          criterion,
          verdict: failed.length === 0 ? 'met' : 'unmet',
          detail: failed.length === 0 ? 'all steps succeeded' : 'at least one step failed',
        })),
        rationale:
          failed.length === 0
            ? 'every approved step succeeded'
            : `execution failed at ${failedSteps.join(', ')}`,
      };
      return ok(request, output);
    }
    const input = request.input as CriticInput;
    const findings: CritiqueFinding[] = [];
    for (const step of input.plan.steps) {
      if (step.action.includes('without_verification') || step.verification === 'none') {
        findings.push({
          finding_id: `fnd_${step.step_id}`,
          code: 'invalid_plan',
          severity: 'blocking',
          target: step.step_id,
          message: `step ${step.step_id} has no verification`,
        });
      }
    }
    if (input.evidence.length === 0) {
      findings.push({
        finding_id: 'fnd_missing_evidence',
        code: 'missing_evidence',
        severity: 'medium',
        target: input.plan.plan_id,
        message: 'the plan is supported by no retrieved evidence',
      });
    }
    if (input.semantic.conflicts.length > 0) {
      findings.push({
        finding_id: 'fnd_conflict',
        code: 'contradiction',
        severity: 'high',
        target: input.semantic.conflicts[0]!.conflict_id,
        message: input.semantic.conflicts[0]!.description,
      });
    }
    const blocking = findings.some((finding) => finding.severity === 'blocking');
    const output: CritiqueOutput = {
      verdict: blocking ? 'reject' : 'accept',
      findings,
      missing_evidence: input.evidence.length === 0 ? ['no retrieved evidence'] : [],
      contradictions: input.semantic.conflicts.map((conflict) => ({
        left: conflict.terms[0] ?? conflict.conflict_id,
        right: conflict.terms[1] ?? conflict.conflict_id,
        detail: conflict.description,
      })),
      risks: input.evidence.some((entry) => entry.freshness === 'stale') ? ['stale evidence'] : [],
      failure_conditions: input.plan.steps.filter((step) => step.verification === 'none').map((step) => step.step_id),
    };
    return ok(request, output, input.evidence.map((entry) => entry.evidence_id));
  });
}

export interface DecisionOptions {
  /** Force an authority mismatch: the area is not the one the decision type allows. */
  wrong_area?: boolean;
  /** Area for brains that own a different area (for example central mission governance). */
  area?: string;
  /** Select a plan id that is not the approved plan (M2.3 binding test). */
  wrong_plan?: boolean;
}

export function decisionEngine(options: DecisionOptions = {}): CognitiveEngine<DecisionInput, DecisionOutput> {
  return defineEngine(engineContract('decision'), (request) => {
    const input = request.input;
    const plan = input.plan;
    const decision: BrainDecision = {
      decision_id: `dec_${plan.version}` as never,
      mission_id: input.mission.mission_id,
      brain_id: input.context.organization_context.brain_id as never,
      decision_type: 'planning',
      authority_context: {
        right: 'mission.plan',
        area: options.wrong_area ? 'mission_evaluation' : (options.area ?? 'local_planning'),
      },
      scope: plan.steps[0]!.scope,
      input_references: [{ kind: 'mission', id: input.mission.mission_id }],
      evidence_references: input.evidence.map((entry) => entry.evidence_id as never),
      rationale_summary: `Plan v${plan.version} passed critique; execute it inside the owned domain.`,
      selected_action: `execute ${plan.plan_id}`,
      alternatives: ['escalate to the central brain'],
      confidence: 0.8,
      created_at: NOW,
      version: '1.0.0',
      provenance: { origin: 'generated', sources: [] },
    };
    return ok(
      request,
      {
        decision,
        selected_plan_id: options.wrong_plan ? 'pln_other' : plan.plan_id,
        rejected_plan_ids: [],
        criteria: [{ criterion: 'evidence_support', score: 0.8 }],
        action: `execute ${plan.plan_id}`,
      },
      input.evidence.map((entry) => entry.evidence_id),
    );
  });
}

export interface ExecutiveOptions {
  /** Fail the verify step once, then succeed on the next execution. */
  fail_once?: boolean;
}

export function executiveEngine(options: ExecutiveOptions = {}): CognitiveEngine<ExecutiveInput, { report: ExecutionReport }> {
  let failuresRemaining = options.fail_once ? 1 : 0;
  return defineEngine(engineContract('executive'), (request) => {
    const input = request.input;
    const steps = input.plan.steps
      .filter((step) => input.approved_step_ids.includes(step.step_id))
      .map((step) => {
        const shouldFail = failuresRemaining > 0 && step.step_id === 'stp_2';
        if (shouldFail) failuresRemaining -= 1;
        return {
          step_id: step.step_id,
          status: shouldFail ? ('failed' as const) : ('succeeded' as const),
          outcome: shouldFail ? 'injected execution failure' : `${step.action} completed`,
          evidence_refs: [],
          failure: shouldFail
            ? { code: 'execution_failed' as const, message: 'injected execution failure', retryable: false }
            : null,
        };
      });
    const failed = steps.filter((step) => step.status === 'failed');
    const report: ExecutionReport = {
      plan_id: input.plan.plan_id,
      steps,
      outcome: failed.length === 0 ? 'succeeded' : 'failed',
      failures: failed.map((step) => ({
        step_id: step.step_id,
        code: 'execution_failed' as const,
        message: step.failure?.message ?? 'step failed',
      })),
    };
    return ok(request, { report });
  });
}

export function memoryEngine(): CognitiveEngine<MemoryInput, MemoryOutput> {
  return defineEngine(engineContract('memory', { memory_access: 'read' }), (request) => {
    const input = request.input;
    const notes = input.entries
      .slice(0, Math.max(0, input.limits.max_notes))
      .map((entry) => ({ key: entry.key, summary: entry.summary }));
    const known = new Set(input.entries.map((entry) => entry.key));
    return ok(request, {
      notes,
      unresolved: input.keys.filter((key) => !known.has(key)),
    });
  });
}

export interface RegistryOptions {
  unsafe_first_plan?: boolean;
  planning_domains?: string[];
  fail_once?: boolean;
  fabricate_evidence?: string;
  stale_evidence?: boolean;
  wrong_decision_area?: boolean;
  decision_area?: string;
  wrong_decision_plan?: boolean;
  overrides?: Partial<Record<CognitiveEngineId, CognitiveEngine>>;
}

export function deterministicRegistry(options: RegistryOptions = {}): CognitiveEngineRegistry {
  const registry = new CognitiveEngineRegistry();
  const knowledgeOptions: KnowledgeOptions = {
    ...(options.fabricate_evidence ? { fabricate: options.fabricate_evidence } : {}),
    ...(options.stale_evidence ? { stale: true } : {}),
  };
  const planningOptions: PlanningOptions = {
    ...(options.unsafe_first_plan ? { unsafe_first_plan: true } : {}),
    ...(options.planning_domains ? { domains: options.planning_domains } : {}),
  };
  const decisionOptions: DecisionOptions = options.wrong_decision_area
    ? { wrong_area: true }
    : options.decision_area
      ? { area: options.decision_area }
      : {};
  if (options.wrong_decision_plan) decisionOptions.wrong_plan = true;
  const executiveOptions: ExecutiveOptions = options.fail_once ? { fail_once: true } : {};
  const engines: Record<CognitiveEngineId, CognitiveEngine> = {
    perception: perceptionEngine() as unknown as CognitiveEngine,
    context: contextEngine() as unknown as CognitiveEngine,
    semantic: semanticEngine() as unknown as CognitiveEngine,
    knowledge: knowledgeEngine(knowledgeOptions) as unknown as CognitiveEngine,
    hypothesis: hypothesisEngine() as unknown as CognitiveEngine,
    planning: planningEngine(planningOptions) as unknown as CognitiveEngine,
    critic: criticEngine() as unknown as CognitiveEngine,
    decision: decisionEngine(decisionOptions) as unknown as CognitiveEngine,
    executive: executiveEngine(executiveOptions) as unknown as CognitiveEngine,
    memory: memoryEngine() as unknown as CognitiveEngine,
  };
  for (const engine of Object.values(engines)) registry.register(engine);
  for (const [engineId, engine] of Object.entries(options.overrides ?? {})) {
    if (engine) registry.register(engine, { replace: true });
  }
  return registry;
}

export function baseCycleRequest(overrides: Partial<CognitiveCycleRequest> = {}): CognitiveCycleRequest {
  return {
    mission: testMission(),
    brain: localBrain(),
    ownership: testOwnership(),
    evidence: AVAILABLE_EVIDENCE,
    knowledge_queries: [{ query_id: 'q1', text: 'bounded plan core outcome', required: true }],
    decision_options: [
      { option_id: 'opt_local', description: 'bounded local change', plan_version: 1, expected_value: 0.8, risk: 0.2 },
    ],
    ...overrides,
  };
}
