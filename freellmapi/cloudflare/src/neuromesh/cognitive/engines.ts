/**
 * Worker-side cognitive engines.
 *
 * The Library owns the cycle (ten stages, transitions, authority gate, trace);
 * this module supplies the mechanics. One brain turn produces one model-authored
 * analysis (intent, facts, concepts, hypotheses, plan steps, risks, team focus)
 * and every stage turns that analysis into the stage's typed output, so the
 * runtime still validates and records each stage on its own. Context, decision
 * and evaluation are computed from real state — the decision is the authority
 * gate's input, and evaluation reads the execution report the executive stage
 * returned.
 *
 * `delegate` is the boundary to the rest of the system: the central brain's
 * executive stage runs the team brains, a team brain's executive stage hands its
 * approved steps to the mission's specialists. No engine runs tools itself.
 */
import { defineEngine } from '../../../../../neuromesh/src/cognitive/contracts.js';
import type {
  CognitiveEngine,
  CognitiveSeverity,
  CognitiveStage,
  ContextInput,
  ContextOutput,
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
  HypothesisInput,
  HypothesisOutput,
  CriticInput,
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
  SemanticInput,
  SemanticOutput,
} from '../../../../../neuromesh/src/cognitive/contracts.js';
import type { BrainDecision } from '../../../../../neuromesh/src/contracts/decision.js';
import type { BrainContractV2 } from '../../../../../neuromesh/src/contracts/local-brain.js';
import { CONTRACT_VERSION } from '../../../../../neuromesh/src/version.js';

export interface TeamFocus {
  team: string;
  focus: string;
}

export interface CycleAnalysis {
  intent: string;
  facts: { statement: string; severity?: CognitiveSeverity }[];
  unknowns: string[];
  concepts: { label: string; normalized: string }[];
  conflicts: { terms: [string, string]; description: string; severity: 'low' | 'medium' | 'high' }[];
  hypotheses: { statement: string; assumptions: string[]; uncertainty: number }[];
  steps: { action: string; expected_outcome: string; verification: string; depends_on?: string[] }[];
  risks: string[];
  team_activations: TeamFocus[];
  rationale: string;
  model: { model_id: string; platform: string; usage?: unknown };
}

/** Whatever the Worker uses to think: the same planner model path the mission runs on. */
export interface AnalysisPort {
  (): Promise<CycleAnalysis>;
}

export interface DelegateOutcome {
  report: ExecutionReport;
  evidence_refs: string[];
}

export interface CycleEngineOptions {
  brain: BrainContractV2;
  analysis: AnalysisPort;
  delegate: (input: ExecutiveInput) => Promise<DelegateOutcome>;
  now: () => string;
  /** Receives the brain's decision, which the cycle result does not carry. */
  onDecision?: (decision: BrainDecision) => void;
}

const MODEL_BACKED = { deterministic: false, uses_model_inference: true } as const;
const COMPUTED = { deterministic: true, uses_model_inference: false } as const;

function engineContract(
  engineId: EngineContract['engine_id'],
  traits: { deterministic: boolean; uses_model_inference: boolean },
): EngineContract {
  return {
    engine_id: engineId,
    engine_version: '1.0.0',
    contract_version: CONTRACT_VERSION,
    name: `neuromesh ${engineId}`,
    description: `Worker engine for the ${engineId} stage; reads the brain's own analysis and cycle state.`,
    capabilities: {
      ...traits,
      side_effects: 'none',
      memory_access: 'none',
      required_inputs: ['request'],
      produced_outputs: ['output'],
    },
    provenance: { origin: 'authored', sources: [] },
  };
}

function ok<I, O>(request: EngineRequest<I>, output: O, evidenceRefs: string[], at: string): EngineResultOk<O> {
  return {
    status: 'ok',
    output,
    capabilities_used: [],
    evidence_refs: evidenceRefs,
    confidence: 0.9,
    provenance: {
      origin: 'generated',
      sources: [],
      engine_id: request.engine_id,
      engine_version: request.engine_version,
      stage: request.stage,
      attempt: request.attempt,
      order: 0,
      at,
    },
    engine: { engine_id: request.engine_id, engine_version: request.engine_version },
  } as unknown as EngineResultOk<O>;
}

function modelConcepts(authored: CycleAnalysis): SemanticOutput['concepts'] {
  return authored.concepts.map((concept, index) => ({
    concept_id: `cpt_m${index + 1}`,
    label: concept.label,
    normalized: concept.normalized,
    kind: 'term' as const,
  }));
}

export function buildCycleEngines(options: CycleEngineOptions): CognitiveEngine<any, any>[] {
  const { brain, analysis, delegate, now } = options;

  // The authority area each brain type may hold for a planning decision.
  const brainArea = brain.type === 'central' ? 'mission_governance' : 'local_planning';
  const okAt = <I, O>(request: EngineRequest<I>, output: O, refs: string[] = []) => ok(request, output, refs, now());

  const context = defineEngine<ContextInput, ContextOutput>(engineContract('context', COMPUTED), (request) => {
    const input = request.input;
    const allowed = input.ownership?.domains?.length ? input.ownership.domains : [input.brain.domain];
    return okAt(request, {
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
      ownership_context: input.ownership ?? { domains: [], department_ids: [], unit_ids: [], team_ids: [] },
      execution_context: {
        budget_units: input.mission.budget.max_cost_units,
        max_retries: input.mission.budget.max_retries,
        allowed_domains: allowed,
      },
      boundaries: [
        `brain ${input.brain.brain_id} may act only inside its ownership`,
        `autonomy ${input.brain.autonomy_level}`,
        'execution stays with the mission orchestrator',
      ],
      provenance: { origin: 'generated', sources: [] },
    } as ContextOutput);
  });

  const perception = defineEngine<PerceptionInput, PerceptionOutput>(engineContract('perception', MODEL_BACKED), async (request) => {
    const input = request.input;
    const authored = await analysis();
    const facts: PerceptionOutput['facts'] = [
      {
        fact_id: 'fact_objective',
        statement: input.mission.objective,
        source: 'mission',
        confidence: 1,
      },
      ...input.mission.constraints.map((constraint, index) => ({
        fact_id: `fact_constraint_${index + 1}`,
        statement: constraint,
        source: 'mission' as const,
        confidence: 1,
      })),
      ...authored.facts.map((fact, index) => ({
        fact_id: `fact_analysis_${index + 1}`,
        statement: fact.statement,
        source: 'context' as const,
        confidence: 0.7,
      })),
    ];
    const output: PerceptionOutput = {
      intent: authored.intent || input.mission.objective,
      expected_outcomes: input.mission.criteria.map((criterion) => criterion.description),
      entities: [{ entity_id: `ent_brain_${brain.brain_id}`, label: brain.name, kind: 'brain' }],
      facts,
      ambiguities: authored.unknowns.map((unknown, index) => ({
        ambiguity_id: `amb_${index + 1}`,
        description: unknown,
        severity: 'low' as const,
        resolvable_with: ['central brain decision', 'operator input'],
      })),
      signals: authored.facts
        .filter((fact) => fact.severity === 'medium' || fact.severity === 'high')
        .map((fact, index) => ({
          signal_id: `sig_${index + 1}`,
          kind: 'risk',
          description: fact.statement,
          severity: fact.severity as CognitiveSeverity,
        })),
    };
    return okAt(request, output, facts.map((fact) => fact.fact_id));
  });

  const semantic = defineEngine<SemanticInput, SemanticOutput>(engineContract('semantic', MODEL_BACKED), async (request) => {
    const authored = await analysis();
    const fromFacts: SemanticOutput['concepts'] = request.input.perception.facts.map((fact, index) => {
      const label = (fact.statement.split(/[.:;]/)[0] ?? fact.statement).trim().toLowerCase();
      return {
        concept_id: `cpt_${index + 1}`,
        label,
        normalized: label.replace(/[^a-z0-9]+/g, '_'),
        kind: 'term' as const,
      };
    });
    const all = [...fromFacts, ...modelConcepts(authored)];
    const output: SemanticOutput = {
      concepts: all,
      relations: all.slice(1).map((concept) => ({ from: all[0]!.concept_id, to: concept.concept_id, relation: 'part_of' as const })),
      terminology: Object.fromEntries(all.map((concept) => [concept.label, concept.normalized])),
      conflicts: authored.conflicts.map((conflict, index) => ({
        conflict_id: `sem_${index + 1}`,
        terms: conflict.terms,
        description: conflict.description,
        severity: conflict.severity,
      })),
    };
    return okAt(request, output);
  });

  const knowledge = defineEngine<KnowledgeInput, KnowledgeOutput>(engineContract('knowledge', COMPUTED), (request) => {    const evidence: KnowledgeOutput['evidence'] = [];
    const gaps: KnowledgeOutput['gaps'] = [];
    for (const query of request.input.queries) {
      const tokens = query.text
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((token) => token.length >= 3);
      const matches = request.input.available.filter((entry) => {
        const haystack = `${entry.statement} ${entry.source.ref}`.toLowerCase();
        return tokens.some((token) => haystack.includes(token));
      });
      if (matches.length === 0) {
        gaps.push({ query_id: query.query_id, reason: 'not_found', detail: 'no available evidence matched the query' });
      }
      for (const match of matches) {
        evidence.push({ ...match, freshness: 'current', retrieved_by: 'neuromesh_knowledge' });
      }
    }
    const unique = [...new Map(evidence.map((entry) => [entry.evidence_id, entry])).values()];
    return okAt(request, { evidence: unique, gaps }, unique.map((entry) => entry.evidence_id));
  });

  const hypothesis = defineEngine<HypothesisInput, HypothesisOutput>(engineContract('hypothesis', MODEL_BACKED), async (request) => {
    const authored = await analysis();
    const ids = request.input.evidence.map((entry) => entry.evidence_id);
    const output: HypothesisOutput = {
      hypotheses: authored.hypotheses.map((entry, index) => ({
        hypothesis_id: `hyp_${index + 1}`,
        statement: entry.statement,
        assumptions: entry.assumptions,
        supporting_evidence: ids,
        contradicting_evidence: [],
        uncertainty: entry.uncertainty,
      })),
    };
    return okAt(request, output, ids);
  });

  const planning = defineEngine<PlanningInput, PlanningOutput>(engineContract('planning', MODEL_BACKED), async (request) => {
    const input = request.input;
    const authored = await analysis();
    const version = (input.previous_plan?.version ?? 0) + 1;
    const domains = input.context.ownership_context.domains;
    const brainId = input.context.organization_context.brain_id;
    const brainDomain = input.context.organization_context.domain;
    const scope = {
      domains: domains.length > 0 ? domains : [brainDomain],
      mission_ids: [],
      unit_ids: [],
      team_ids: [],
    } as PlanStep['scope'];
    const drafted = authored.steps.length > 0 ? authored.steps : fallbackSteps(input.mission.objective);
    const steps: PlanStep[] = drafted.map((step, index) => ({
      step_id: `stp_${index + 1}`,
      action: step.action,
      depends_on: resolveDependencyIds(drafted, index) ?? (index === 0 ? [] : [`stp_${index}`]),
      expected_outcome: step.expected_outcome,
      constraints: [...input.mission.constraints],
      verification: step.verification,
      scope,
    }));
    if (input.evaluation) {
      steps.push({
        step_id: `stp_${steps.length + 1}`,
        action: 'remediate-evaluated-failure',
        depends_on: steps.length > 0 ? [steps[steps.length - 1]!.step_id] : [],
        expected_outcome: 'the evaluated failure is addressed',
        constraints: [],
        verification: 'the failure is retried and checked',
        scope,
      });
    }
    const plan: Plan = {
      plan_id: `pln_${brain.brain_id.replace(/^brn_/, '')}_v${version}`,
      version,
      mission_id: input.mission.mission_id,
      brain_id: brainId as Plan['brain_id'],
      origin: version === 1 ? 'initial' : 'revision',
      steps,
      created_at: now(),
      provenance: { origin: 'generated', sources: [] },
    };
    return okAt(request, { plan }, input.hypothesis.hypotheses.flatMap((entry) => entry.supporting_evidence));
  });

  const critic = defineEngine<CriticInput | EvaluationInput, CritiqueOutput | EvaluationOutput>(
    engineContract('critic', COMPUTED),
    async (request) => {
      const stage = request.stage as CognitiveStage;
      if (stage === 'evaluation') {
        const input = request.input as EvaluationInput;
        const failed = input.execution.steps.filter((step) => step.status === 'failed');
        const failedSteps = failed.map((step) => step.step_id);
        const passed = failed.length === 0 && input.execution.outcome === 'succeeded';
        const findings: CritiqueFinding[] = failed.map((step, index) => ({
          finding_id: `fnd_eval_${index + 1}`,
          code: 'failure_condition',
          severity: 'blocking',
          target: step.step_id,
          message: step.failure?.message ?? `step ${step.step_id} failed`,
        }));
        const output: EvaluationOutput = {
          verdict: passed ? 'pass' : 'fail',
          findings,
          failed_steps: failedSteps,
          criteria: input.criteria.map((criterion) => ({
            criterion,
            verdict: passed ? 'met' : 'unmet',
            detail: passed ? 'every approved step succeeded' : `failed steps: ${failedSteps.join(', ')}`,
          })),
          rationale: passed
            ? 'every approved step succeeded'
            : `execution failed at ${failedSteps.join(', ') || 'the report outcome'}`,
        };
        return okAt(request as EngineRequest<CriticInput | EvaluationInput>, output);
      }
      const input = request.input as CriticInput;
      const authored = await analysis();
      const findings: CritiqueFinding[] = [];
      for (const step of input.plan.steps) {
        if (!step.verification || step.verification === 'none') {
          findings.push({
            finding_id: `fnd_${step.step_id}`,
            code: 'invalid_plan',
            severity: 'blocking',
            target: step.step_id,
            message: `step ${step.step_id} carries no verification`,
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
        risks: authored.risks,
        failure_conditions: input.plan.steps
          .filter((step) => !step.verification || step.verification === 'none')
          .map((step) => step.step_id),
      };
      return okAt(request as EngineRequest<CriticInput | EvaluationInput>, output, input.evidence.map((entry) => entry.evidence_id));
    },
  );

  const decision = defineEngine<DecisionInput, DecisionOutput>(engineContract('decision', MODEL_BACKED), async (request) => {
    const input = request.input;
    const plan = input.plan;
    const authored = await analysis();
    const decisionRecord: BrainDecision = {
      decision_id: `dec_${plan.plan_id}` as BrainDecision['decision_id'],
      mission_id: input.mission.mission_id,
      brain_id: brain.brain_id,
      decision_type: 'planning',
      authority_context: { right: 'mission.plan', area: brainArea },
      scope: plan.steps[0]?.scope ?? { domains: [brain.domain], mission_ids: [], unit_ids: [], team_ids: [] },
      input_references: [{ kind: 'mission', id: String(input.mission.mission_id) }],
      evidence_references: input.evidence.map((entry) => entry.evidence_id) as BrainDecision['evidence_references'],
      rationale_summary:
        authored.rationale && authored.rationale.trim().length >= 12
          ? authored.rationale
          : `Plan v${plan.version} passed critique inside the owned domain with ${input.evidence.length} evidence reference(s).`,
      selected_action: `execute ${plan.plan_id}`,
      alternatives: brain.type === 'central' ? ['escalate to the operator'] : ['escalate to the central brain'],
      confidence: 0.8,
      created_at: now(),
      version: '1.0.0',
      provenance: { origin: 'generated', sources: [] },
    };
    const output: DecisionOutput = {
      decision: decisionRecord,
      selected_plan_id: plan.plan_id,
      rejected_plan_ids: [],
      criteria: [{ criterion: 'evidence_support', score: input.evidence.length > 0 ? 0.8 : 0.5 }],
      action: `execute ${plan.plan_id}`,
    };
    options.onDecision?.(decisionRecord);
    return okAt(request, output, input.evidence.map((entry) => entry.evidence_id));
  });

  const executive = defineEngine<ExecutiveInput, { report: ExecutionReport }>(engineContract('executive', MODEL_BACKED), async (request) => {
    const outcome = await delegate(request.input);
    return okAt(request, { report: outcome.report }, outcome.evidence_refs);
  });

  // Read-only memory: the Worker has no durable memory store in Stage 1, so the
  // engine reports only what the cycle supplied and never invents a note.
  const memory = defineEngine<MemoryInput, MemoryOutput>(engineContract('memory', COMPUTED), (request) => {
    const input = request.input;
    const notes = input.entries
      .slice(0, Math.max(0, input.limits.max_notes))
      .map((entry) => ({ key: entry.key, summary: entry.summary }));
    const known = new Set(input.entries.map((entry) => entry.key));
    return okAt(request, { notes, unresolved: input.keys.filter((key) => !known.has(key)) });
  });

  return [context, memory, perception, semantic, knowledge, hypothesis, planning, critic, decision, executive];
}

function fallbackSteps(objective: string): CycleAnalysis['steps'] {
  return [
    {
      action: 'understand-objective',
      expected_outcome: 'the objective and its constraints are recorded',
      verification: 'objective and constraints captured in the cycle record',
    },
    {
      action: 'produce-plan',
      expected_outcome: `an approach for "${objective.slice(0, 80)}" is proposed`,
      verification: 'the approach names its verification',
    },
  ];
}

/** JSON extracted from a model reply; tolerates fences and surrounding prose. */
export function parseAnalysisJson(text: string): unknown {
  const trimmed = text.trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('model reply contains no JSON object');
  return JSON.parse(trimmed.slice(start, end + 1));
}

/** Coerces a model reply into the analysis the engines read; never invents content. */
export function normalizeAnalysis(raw: unknown, model: CycleAnalysis['model']): CycleAnalysis {
  const record = (raw ?? {}) as Record<string, unknown>;
  const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0) : [];
  const severityOf = (value: unknown): CognitiveSeverity => {
    const allowed: CognitiveSeverity[] = ['low', 'medium', 'high'];
    return allowed.includes(value as CognitiveSeverity) ? (value as CognitiveSeverity) : 'low';
  };
  const facts = Array.isArray(record.facts)
    ? record.facts
        .map((entry) => (typeof entry === 'string' ? { statement: entry, severity: 'low' } : (entry as Record<string, unknown>)))
        .filter((entry) => typeof entry?.statement === 'string' && String(entry.statement).trim().length > 0)
        .map((entry) => ({ statement: String(entry.statement), severity: severityOf(entry.severity) }))
    : [];
  const hypotheses = Array.isArray(record.hypotheses)
    ? record.hypotheses
        .map((entry) => (typeof entry === 'string' ? { statement: entry } : entry) as Record<string, unknown>)
        .filter((entry) => typeof entry?.statement === 'string')
        .map((entry) => ({
          statement: String(entry.statement),
          assumptions: strings(entry.assumptions),
          uncertainty: typeof entry.uncertainty === 'number' ? Math.min(1, Math.max(0, entry.uncertainty)) : 0.4,
        }))
    : [];
  const steps = Array.isArray(record.steps)
    ? record.steps
        .map((entry) => (typeof entry === 'string' ? { action: entry } : entry) as Record<string, unknown>)
        .filter((entry) => typeof entry?.action === 'string')
        .map((entry) => ({
          action: String(entry.action),
          expected_outcome:
            typeof entry.expected_outcome === 'string' && entry.expected_outcome.trim()
              ? entry.expected_outcome
              : String(entry.action),
          verification:
            typeof entry.verification === 'string' && entry.verification.trim() ? entry.verification : 'none',
          depends_on: Array.isArray(entry.depends_on)
            ? entry.depends_on
                .filter(
                  (reference): reference is string | number =>
                    typeof reference === 'number' ||
                    (typeof reference === 'string' && reference.trim().length > 0),
                )
                .map(String)
            : [],
        }))
    : [];
  const team_activations = Array.isArray(record.team_activations)
    ? record.team_activations
        .map((entry) => (typeof entry === 'string' ? { team: entry } : entry) as Record<string, unknown>)
        .filter((entry) => typeof entry?.team === 'string')
        .map((entry) => ({ team: String(entry.team), focus: typeof entry.focus === 'string' ? entry.focus : '' }))
    : [];
  const concepts = Array.isArray(record.concepts)
    ? record.concepts
        .map((entry) => (typeof entry === 'string' ? { label: entry } : entry) as Record<string, unknown>)
        .filter((entry) => typeof entry?.label === 'string')
        .map((entry) => ({
          label: String(entry.label),
          normalized:
            typeof entry.normalized === 'string'
              ? entry.normalized
              : String(entry.label)
                  .toLowerCase()
                  .replace(/[^a-z0-9]+/g, '_'),
        }))
    : [];
  const conflicts = Array.isArray(record.conflicts)
    ? record.conflicts
        .map((entry) => entry as Record<string, unknown>)
        .filter((entry) => Array.isArray(entry?.terms) && (entry.terms as unknown[]).length >= 2)
        .map((entry) => {
          const terms = entry.terms as unknown[];
          const severity = String(entry.severity ?? 'medium');
          return {
            terms: [String(terms[0]), String(terms[1])] as [string, string],
            description: String(entry.description ?? 'terms conflict'),
            severity: (['low', 'medium', 'high'].includes(severity) ? severity : 'medium') as 'low' | 'medium' | 'high',
          };
        })
    : [];
  return {
    intent: typeof record.intent === 'string' ? record.intent : '',
    facts,
    unknowns: strings(record.unknowns),
    concepts,
    conflicts,
    hypotheses,
    steps,
    risks: strings(record.risks),
    team_activations,
    rationale: typeof record.rationale === 'string' ? record.rationale : '',
    model,
  };
}

/**
 * A brain names dependencies in its own vocabulary ("S1", "1", "step 1", or the
 * text of an earlier action) while this engine assigns `stp_N` ids. Each
 * reference is resolved onto the drafted step it points at; a reference that
 * matches no drafted step is dropped, so the model's naming can never make the
 * plan invalid, and a step never depends on itself.
 */
function resolveDependencyIds(drafted: CycleAnalysis['steps'], index: number): string[] | null {
  const references = drafted[index]?.depends_on ?? [];
  if (references.length === 0) return null;
  const keyOf = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const aliases = drafted.map((step, position) => {
    const ordinal = position + 1;
    return new Set(
      [`stp_${ordinal}`, String(ordinal), `s${ordinal}`, `step${ordinal}`].map(keyOf).concat(keyOf(step.action)),
    );
  });
  const resolved: string[] = [];
  for (const reference of references) {
    const wanted = keyOf(String(reference));
    if (!wanted) continue;
    let position = aliases.findIndex((set, candidate) => candidate !== index && set.has(wanted));
    if (position < 0 && wanted.length >= 4) {
      position = drafted.findIndex((step, candidate) => candidate !== index && keyOf(step.action).includes(wanted));
    }
    if (position < 0) continue;
    const id = `stp_${position + 1}`;
    if (!resolved.includes(id)) resolved.push(id);
  }
  return resolved.length > 0 ? resolved : null;
}
