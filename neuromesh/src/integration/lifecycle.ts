/**
 * Integrated mission lifecycle (Phase 7 §3, §4, §5).
 *
 * This is a *seam*, not a second runtime: every stage calls the accepted
 * engine that owns it (Phase 3 hierarchy, Phase 4 fabric, Phase 5 planner,
 * Phase 6 memory/learning), and the adapter only decides the order, what may
 * cross a boundary, and what the audit trail records.
 *
 * Guarantees enforced here (each is proven by a Phase 7 test):
 * - no execution when planning did not accept a plan;
 * - no promotion of a memory whose task was not accepted by central evaluation;
 * - no promotion without a non-owner validator citing the record's evidence;
 * - integrity-flagged reward claims never become validated knowledge;
 * - learning-driven change never targets a protected policy surface;
 * - cancellation stops new stages and never re-enables committed work;
 * - the audit trail is bounded, redacted and never silently loses stage records.
 */
import type { CognitiveFabric } from '../collaboration/fabric.js';
import type { EvaluationDecision, EvaluationVerdict } from '../hierarchy/evaluation.js';
import { HierarchyError } from '../hierarchy/errors.js';
import type { HierarchicalRuntime, MissionOutcome, TaskOutcome } from '../hierarchy/runtime.js';
import type { NeuroplasticityController } from '../learning/plasticity.js';
import { detectRewardManipulation } from '../memory/guards.js';
import type { MemoryFabric } from '../memory/fabric.js';
import type { MemoryValidationV1 } from '../memory/contracts.js';
import type { CognitivePlanningEngine } from '../planning/engine.js';
import type { Provenance } from '../contracts/common.js';
import { MissionAuditTrail } from './audit.js';
import { ValidatedLessons } from '../memory/planning-bridge.js';
import type { MissionBrief } from '../planning/understanding.js';
import {
  DEFAULT_AUDIT_LIMITS,
  INTEGRATION_CONTRACT_VERSION,
  IntegrationError,
  type AuditLimits,
  type CancellationPort,
  type IntegrationAuditEntry,
  type LearningEvaluation,
  type LifecycleLearningInputs,
  type LifecycleRequest,
  type LifecycleResult,
  type LifecycleStage,
  type LifecycleStatus,
  type StageOutcome,
  type StageStatus,
  type TraceabilityLink,
} from './contracts.js';
import { stagesFrom } from './contracts.js';

/** Verdicts that let an outcome become trusted knowledge. */
export const PROMOTING_VERDICTS: ReadonlySet<EvaluationVerdict> = new Set<EvaluationVerdict>(['accepted']);

export interface LifecycleDeps {
  planning: CognitivePlanningEngine;
  hierarchy: HierarchicalRuntime;
  memory: MemoryFabric;
  collaboration?: CognitiveFabric | null;
  plasticity?: NeuroplasticityController | null;
  central_brain_id: string;
  now?: () => string;
  audit_limits?: AuditLimits;
}

function emptyLearning(): LearningEvaluation {
  return { candidates: 0, promoted: [], duplicates: [], refused: [], cancelled: [], integrity: [] };
}

/** How many reflective memory records a mission looks at for lessons. */
const LEARNING_LOOKBACK = 200;

function emptyLearningInputs(): LifecycleLearningInputs {
  return { status: 'empty', domain: '', loaded: 0, accepted: [], refused: [], duplicates: [], reason: null, decision_refs: [] };
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function errorCode(error: unknown): string {
  if (error instanceof HierarchyError) return error.code;
  return 'unknown';
}

/**
 * A mission record always cites where it came from: the supplied provenance, or
 * an internal note naming the mission. The memory contract refuses empty sources.
 */
function missionProvenance(
  provenance: Provenance | undefined,
  missionId: string,
  at: string,
): Provenance {
  if (provenance && provenance.sources.length > 0) return provenance;
  return {
    origin: provenance?.origin ?? 'generated',
    sources: [{ kind: 'internal-note', title: `mission ${missionId} outcome`, retrieved_at: at }],
  };
}

export class IntegratedMissionLifecycle {
  readonly #deps: LifecycleDeps;
  readonly #now: () => string;

  constructor(deps: LifecycleDeps) {
    if (!deps.central_brain_id) throw new IntegrationError('contract_mismatch', 'a central brain id is required');
    this.#deps = deps;
    this.#now = deps.now ?? (() => new Date().toISOString());
  }

  async run(request: LifecycleRequest): Promise<LifecycleResult> {
    const missionId = request.brief.mission_id;
    const audit = new MissionAuditTrail(missionId, this.#deps.audit_limits ?? DEFAULT_AUDIT_LIMITS);
    const stages: StageOutcome[] = [];
    const startedAt = this.#now();
    const cancelled = () => request.cancellation?.isCancelled() === true;

    const record = (
      stage: LifecycleStage,
      status: StageStatus,
      detail: string,
      evidenceIds: readonly string[] = [],
    ): void => {
      stages.push({ stage, status, detail, evidence_ids: [...evidenceIds], at: this.#now() });
      audit.append({
        stage,
        kind: status === 'refused' || status === 'failed' ? 'refusal' : 'stage',
        subject: `${stage}:${status}`,
        detail,
        refs: evidenceIds,
        at: this.#now(),
      });
    };

    const skipTo = (from: LifecycleStage, status: StageStatus, detail: string): void => {
      for (const stage of stagesFrom(from)) {
        record(stage, status, detail);
      }
    };

    let planningOutcome: LifecycleResult['planning'] = null;
    let execution: MissionOutcome | null = null;
    let collaboration: LifecycleResult['collaboration'] = null;
    let evaluation: EvaluationDecision | null = null;
    let adaptation: LifecycleResult['adaptation'] = null;
    const learning = emptyLearning();
    const memoryIds: string[] = [];
    const validatedIds: string[] = [];
    const evidenceIds: string[] = [];
    let status: LifecycleStatus = 'failed';
    let error: LifecycleResult['error'] = null;
    let learningInputSummary: LifecycleLearningInputs = emptyLearningInputs();

    record('objective_received', 'ok', request.brief.objective, request.brief.evidence_ids ?? []);

    if (cancelled()) {
      record('understanding', 'cancelled', 'cancelled before any stage ran');
      skipTo('planning', 'cancelled', 'cancelled before execution');
      return this.#finish({
        missionId,
        status: 'cancelled',
        planning: null,
        execution: null,
        collaboration: null,
        evaluation: null,
        learning,
        adaptation: null,
        evidenceIds,
        memoryIds,
        validatedIds,
        stages,
        audit,
        traceability: emptyTrace(request.brief.objective),
        error: { code: 'cancelled', message: request.cancellation?.reason?.() ?? 'cancelled by caller' },
        startedAt,
        learningInputs: learningInputSummary,
      });
    }

    record(
      'understanding',
      'ok',
      `${request.brief.outcomes.length} outcome(s), ${request.brief.constraints.length} constraint(s)`,
      request.brief.evidence_ids ?? [],
    );

    // Phase 5: planning owns interpretation, strategy choice and plan evaluation.
    // Learning reaches it as validated signals loaded from Phase 6 memory; a
    // missing or broken learning input must not stop the mission.
    const learningInput = await this.#loadLearningSignal(request.brief);
    learningInputSummary = learningInput.summary;
    try {
      planningOutcome = await this.#deps.planning.plan({
        brief: request.brief,
        ...(request.authorized_actions ? { authorized_actions: request.authorized_actions } : {}),
        ...(learningInput.port ? { learning: learningInput.port } : {}),
      });
    } catch (failure) {
      record('planning', 'failed', errorMessage(failure));
      skipTo('plan_evaluation', 'skipped', 'planning failed');
      return this.#finish({
        missionId,
        status: 'failed',
        planning: null,
        execution: null,
        collaboration: null,
        evaluation: null,
        learning,
        adaptation: null,
        evidenceIds,
        memoryIds,
        validatedIds,
        stages,
        audit,
        traceability: emptyTrace(request.brief.objective),
        error: { code: 'contract_mismatch', message: errorMessage(failure) },
        startedAt,
        learningInputs: learningInputSummary,
      });
    }

    const learningUsed = planningOutcome.learning;
    learningInput.summary.accepted = learningUsed.applied.map((use) => ({
      adaptation_id: use.adaptation_id,
      kind: use.kind,
      effect: use.effect,
      node_id: use.node_id,
      from: use.from,
      to: use.to,
      confidence: use.confidence,
      evidence_ids: [...use.evidence_ids],
    }));
    learningInput.summary.decision_refs = learningUsed.applied.map((use) => ({
      adaptation_id: use.adaptation_id,
      node_id: use.node_id,
      effect: use.effect,
    }));
    record(
      'planning',
      planningOutcome.decision === 'rejected' ? 'refused' : 'ok',
      `${planningOutcome.plan.plan_id}@v${planningOutcome.plan.version}: ${planningOutcome.reason}` +
        ` (learning: ${learningUsed.considered.length} signal(s), ${learningUsed.applied.length} applied, ${learningInput.summary.refused} refused)`,
      [
        ...planningOutcome.plan.nodes.flatMap((node) => node.expected_evidence),
        ...learningUsed.evidence_ids,
      ],
    );
    record(
      'plan_evaluation',
      planningOutcome.evaluation.accepted ? 'ok' : 'refused',
      `accepted=${planningOutcome.evaluation.accepted}`,
      planningOutcome.plan.nodes.flatMap((node) => node.expected_evidence),
    );
    const assigned = planningOutcome.assignments.filter((assignment) => assignment.eligible);
    record(
      'model_selection',
      assigned.length > 0 ? 'ok' : 'refused',
      `${assigned.length}/${planningOutcome.assignments.length} nodes have an eligible model`,
    );

    if (planningOutcome.decision === 'rejected') {
      skipTo('delegation', 'skipped', 'plan rejected before delegation');
      return this.#finish({
        missionId,
        status: 'rejected',
        planning: planningOutcome,
        execution: null,
        collaboration: null,
        evaluation: null,
        learning,
        adaptation: null,
        evidenceIds,
        memoryIds,
        validatedIds,
        stages,
        audit,
        traceability: traceFrom(planningOutcome, request.brief.objective, null, null, [], [], []),
        error: { code: 'plan_rejected', message: planningOutcome.reason },
        startedAt,
        learningInputs: learningInputSummary,
      });
    }

    if (cancelled()) {
      skipTo('delegation', 'cancelled', 'cancelled after planning');
      return this.#finish({
        missionId,
        status: 'cancelled',
        planning: planningOutcome,
        execution: null,
        collaboration: null,
        evaluation: null,
        learning,
        adaptation: null,
        evidenceIds,
        memoryIds,
        validatedIds,
        stages,
        audit,
        traceability: traceFrom(planningOutcome, request.brief.objective, null, null, [], [], []),
        error: { code: 'cancelled', message: request.cancellation?.reason?.() ?? 'cancelled by caller' },
        startedAt,
        learningInputs: learningInputSummary,
      });
    }

    // Phase 3: delegation and execution stay inside the hierarchy runtime.
    try {
      execution = await this.#deps.hierarchy.run(request.mission_plan);
      record('delegation', 'ok', `${execution.delegations.length} delegation(s)`);
      record(
        'execution',
        execution.tasks.every((task) => task.status === 'succeeded') ? 'ok' : 'failed',
        `${execution.tasks.filter((task) => task.status === 'succeeded').length}/${execution.tasks.length} task(s) succeeded`,
        execution.evidence_ids,
      );
      evidenceIds.push(...execution.evidence_ids);
    } catch (failure) {
      record('delegation', 'failed', errorMessage(failure));
      skipTo('execution', 'skipped', 'delegation failed');
      return this.#finish({
        missionId,
        status: 'failed',
        planning: planningOutcome,
        execution: null,
        collaboration: null,
        evaluation: null,
        learning,
        adaptation: null,
        evidenceIds,
        memoryIds,
        validatedIds,
        stages,
        audit,
        traceability: traceFrom(planningOutcome, request.brief.objective, null, null, [], [], []),
        error: { code: 'authority_rejected', message: errorMessage(failure) },
        startedAt,
        learningInputs: learningInputSummary,
      });
    }

    // Phase 4: optional cross-brain collaboration.
    if (request.collaborative_plan && this.#deps.collaboration) {
      try {
        collaboration = await this.#deps.collaboration.run(request.collaborative_plan);
        evidenceIds.push(...collaboration.evidence_ids);
        record(
          'collaboration',
          collaboration.failures.length === 0 ? 'ok' : 'failed',
          `${collaboration.units.length} unit(s), ${collaboration.failures.length} failure(s), ${collaboration.blocked.length} blocked`,
          collaboration.evidence_ids,
        );
      } catch (failure) {
        record('collaboration', 'failed', errorMessage(failure));
      }
    } else {
      record('collaboration', 'skipped', 'no collaborative plan supplied');
    }

    record('evidence_collection', evidenceIds.length > 0 ? 'ok' : 'refused', `${evidenceIds.length} evidence reference(s)`);

    // Central evaluation: the hierarchy's own decision, else the fabric's.
    evaluation = execution.evaluation ?? collaboration?.evaluated ?? null;
    if (!evaluation) {
      record('central_evaluation', 'refused', 'no evaluation decision exists for this mission');
      skipTo('memory_capture', 'skipped', 'central evaluation missing');
      return this.#finish({
        missionId,
        status: 'failed',
        planning: planningOutcome,
        execution,
        collaboration,
        evaluation: null,
        learning,
        adaptation: null,
        evidenceIds,
        memoryIds,
        validatedIds,
        stages,
        audit,
        traceability: traceFrom(planningOutcome, request.brief.objective, execution, collaboration, [], [], []),
        error: { code: 'evaluation_refused', message: 'a mission outcome without evaluation is not accepted' },
        startedAt,
        learningInputs: learningInputSummary,
      });
    }
    const promoting = PROMOTING_VERDICTS.has(evaluation.verdict);
    record(
      'central_evaluation',
      promoting ? 'ok' : 'refused',
      `${evaluation.verdict}: ${evaluation.rationale}`,
      evaluation.findings.flatMap((finding) => finding.evidence_ids ?? []),
    );

    if (cancelled()) {
      skipTo('memory_capture', 'cancelled', 'cancelled after evaluation; committed work preserved');
      return this.#finish({
        missionId,
        status: 'cancelled',
        planning: planningOutcome,
        execution,
        collaboration,
        evaluation,
        learning,
        adaptation: null,
        evidenceIds,
        memoryIds,
        validatedIds,
        stages,
        audit,
        traceability: traceFrom(planningOutcome, request.brief.objective, execution, collaboration, evaluationsFor(evaluation), memoryIds, validatedIds),
        error: { code: 'cancelled', message: request.cancellation?.reason?.() ?? 'cancelled by caller' },
        startedAt,
        learningInputs: learningInputSummary,
      });
    }

    // Phase 6: capture experience. Capture never promotes.
    const acceptedTaskIds = new Set(
      promoting
        ? execution.tasks.filter((task) => task.status === 'succeeded').map((task) => task.task_id)
        : [],
    );
    const integrity = new Map<string, { verdict: ReturnType<typeof detectRewardManipulation>; usable: boolean }>();
    if (request.reward_claims) {
      for (const claim of request.reward_claims) {
        const { brain_id: brainId, ...claimInput } = claim;
        const verdict = detectRewardManipulation(claimInput, request.known_evidence ?? []);
        integrity.set(brainId, { verdict, usable: verdict.usable });
        learning.integrity.push({ brain_id: brainId, verdict, usable: verdict.usable });
        audit.append({
          stage: 'learning_evaluation',
          kind: verdict.usable ? 'decision' : 'refusal',
          subject: `reward_integrity:${brainId}`,
          detail: verdict.usable ? 'claim usable' : verdict.reasons.join('; '),
          refs: claim.evidence_ids,
          at: this.#now(),
        });
      }
    }

    const candidates = request.memory_candidates ?? [];
    learning.candidates = candidates.length;
    const captured: Array<{ memory_id: string; revision: number; task_id: string | null }> = [];
    let captureRefusals = 0;
    let captureStopped = 0;
    for (const candidate of candidates) {
      // Cancellation is checked before every commit: nothing new is written
      // once the mission is cancelled, and what was already committed stays.
      if (cancelled()) {
        captureStopped += 1;
        learning.cancelled.push({ memory_id: candidate.memory_id, reason: 'mission cancelled before capture' });
        continue;
      }
      const flagged = candidate.owner_brain_id ? integrity.get(candidate.owner_brain_id)?.usable === false : false;
      try {
        const result = await this.#deps.memory.capture({
          memory_id: candidate.memory_id,
          category: candidate.category,
          subject: candidate.subject,
          statement: candidate.statement,
          attributes: {
            mission_status: 'in_progress',
            evaluation_verdict: evaluation.verdict,
            integrity_flagged: flagged,
          },
          confidence: candidate.confidence,
          uncertainty: candidate.uncertainty,
          evidence_ids: candidate.evidence_ids,
          provenance: missionProvenance(request.provenance, missionId, this.#now()),
          owner_brain_id: candidate.owner_brain_id,
          mission_id: missionId,
          team_ids: candidate.team_ids ?? [],
          domains: candidate.domains ?? [],
          created_at: this.#now(),
          lifecycle: 'candidate',
        });
        if (result.status === 'duplicate') {
          learning.duplicates.push(result.record.memory_id);
          audit.append({
            stage: 'memory_capture',
            kind: 'decision',
            subject: `memory_duplicate:${result.record.memory_id}`,
            detail: `existing revision ${result.record.revision} reused; nothing overwritten`,
            refs: result.record.evidence_ids,
            at: this.#now(),
          });
          continue;
        }
        memoryIds.push(result.record.memory_id);
        captured.push({ memory_id: result.record.memory_id, revision: result.record.revision, task_id: candidate.task_id });
      } catch (failure) {
        captureRefusals += 1;
        learning.refused.push({ memory_id: candidate.memory_id, reason: errorMessage(failure) });
      }
    }
    record(
      'memory_capture',
      captureStopped > 0 ? 'cancelled' : captureRefusals === 0 ? 'ok' : 'refused',
      `${memoryIds.length} captured, ${captureRefusals} refused, ${captureStopped} not captured after cancellation`,
      memoryIds,
    );

    // A cancelled mission keeps every record it committed, but promotes none of
    // them: retained records stay candidates that carry mission identity and
    // provenance, never verified knowledge of a successful mission.
    if (cancelled()) {
      record('learning_evaluation', 'cancelled', `${memoryIds.length} committed record(s) kept; no promotion after cancellation`);
      record('knowledge_validation', 'cancelled', 'no record is promoted for a cancelled mission', validatedIds);
      record('plasticity_proposal', 'cancelled', 'no adaptation follows a cancelled mission');
      record('monitoring_adaptation', 'cancelled', 'cancelled after memory capture; committed work preserved');
      return this.#finish({
        missionId,
        status: 'cancelled',
        planning: planningOutcome,
        execution,
        collaboration,
        evaluation,
        learning,
        adaptation: null,
        evidenceIds,
        memoryIds,
        validatedIds,
        stages,
        audit,
        traceability: traceFrom(planningOutcome, request.brief.objective, execution, collaboration, evaluationsFor(evaluation), memoryIds, validatedIds),
        error: { code: 'cancelled', message: request.cancellation?.reason?.() ?? 'cancelled by caller' },
        startedAt,
        learningInputs: learningInputSummary,
      });
    }

    // Learning evaluation: only accepted tasks with grounded, independent evidence promote.
    let promotedThisRun = 0;
    let promotionStopped = false;
    for (const entry of captured) {
      if (cancelled()) {
        promotionStopped = true;
        learning.cancelled.push({ memory_id: entry.memory_id, reason: 'mission cancelled before promotion' });
        continue;
      }
      const candidate = candidates.find((item) => item.memory_id === entry.memory_id);
      if (!candidate) continue;
      if (!promoting || entry.task_id === null || !acceptedTaskIds.has(entry.task_id)) {
        learning.refused.push({
          memory_id: entry.memory_id,
          reason: 'task was not accepted by central evaluation',
        });
        continue;
      }
      if (integrity.get(candidate.owner_brain_id)?.usable === false) {
        // A brain whose reward claim failed integrity cannot promote its own experience.
        learning.refused.push({
          memory_id: entry.memory_id,
          reason: 'owner reward claim failed integrity checks',
        });
        continue;
      }
      if (!candidate.validator_id) {
        learning.refused.push({ memory_id: entry.memory_id, reason: 'no validator supplied' });
        continue;
      }
      const validation: MemoryValidationV1 = {
        validator_id: candidate.validator_id,
        validator_kind: 'evaluator',
        validated_at: this.#now(),
        evidence_ids: candidate.evidence_ids,
        confidence: candidate.confidence,
        independent_sources: candidate.independent_sources ?? candidate.evidence_ids.length,
      };
      try {
        const recordResult = await this.#deps.memory.evaluate(entry.memory_id, validation, entry.revision, this.#now());
        validatedIds.push(recordResult.memory_id);
        learning.promoted.push(recordResult.memory_id);
        promotedThisRun += 1;
      } catch (failure) {
        learning.refused.push({ memory_id: entry.memory_id, reason: `${errorCode(failure)}: ${errorMessage(failure)}` });
      }
    }
    record(
      'learning_evaluation',
      promotionStopped ? 'cancelled' : learning.refused.length === 0 ? 'ok' : 'refused',
      `${promotedThisRun}/${captured.length} promoted${promotionStopped ? '; promotion stopped at cancellation' : ''}`,
    );
    record(
      'knowledge_validation',
      promotionStopped ? 'cancelled' : validatedIds.length > 0 ? 'ok' : 'skipped',
      `${validatedIds.length} validated memory record(s)${promotionStopped ? '; none after cancellation' : ''}`,
      validatedIds,
    );

    // Phase 6 neuroplasticity: proposals only over validated lessons, never protected targets.
    if (cancelled()) {
      record('plasticity_proposal', 'cancelled', 'no adaptation follows a cancelled mission');
    } else if (request.adaptation) {
      if (!this.#deps.plasticity) {
        record('plasticity_proposal', 'skipped', 'no plasticity controller is wired');
      } else if (validatedIds.length === 0) {
        record('plasticity_proposal', 'refused', 'no validated lesson backs an adaptation');
      } else {
        try {
          const proposed = await this.#deps.plasticity.propose({
            adaptation_id: request.adaptation.adaptation_id,
            mission_id: missionId,
            brain_id: this.#deps.central_brain_id,
            target_kind: request.adaptation.target_kind as never,
            target_id: request.adaptation.target_id,
            risk: request.adaptation.risk === 'moderate' ? 'medium' : request.adaptation.risk,
            rationale: request.adaptation.rationale,
            evidence_ids: request.adaptation.evidence_ids,
            previous_config: request.adaptation.previous_config,
            proposed_config: request.adaptation.proposed_config,
            expected_benefit: request.adaptation.expected_benefit,
            expected_risks: request.adaptation.expected_risks,
            evaluation_method: request.adaptation.evaluation_method,
          });
          adaptation = { adaptation_id: proposed.adaptation_id, state: proposed.state };
          record('plasticity_proposal', 'ok', `adaptation ${proposed.adaptation_id} is ${proposed.state}`);
        } catch (failure) {
          record('plasticity_proposal', 'refused', errorMessage(failure));
        }
      }
    } else {
      record('plasticity_proposal', 'skipped', 'no adaptation requested');
    }

    if (cancelled()) {
      record('monitoring_adaptation', 'cancelled', 'cancelled before adaptation review; committed work preserved');
      status = 'cancelled';
      error = { code: 'cancelled', message: request.cancellation?.reason?.() ?? 'cancelled by caller' };
    } else {
      record(
        'monitoring_adaptation',
        promoting ? 'ok' : 'refused',
        promoting ? 'mission accepted; adaptation follows governance' : 'mission not accepted; no adaptation activates',
      );

      status = promoting ? 'completed' : 'failed';
      if (!promoting) error = { code: 'evaluation_refused', message: evaluation.rationale };
    }

    return this.#finish({
      missionId,
      status,
      planning: planningOutcome,
      execution,
      collaboration,
      evaluation,
      learning,
      adaptation,
      evidenceIds,
      memoryIds,
      validatedIds,
      stages,
      audit,
      traceability: traceFrom(planningOutcome, request.brief.objective, execution, collaboration, evaluationsFor(evaluation), memoryIds, validatedIds),
      error,
      startedAt,
      learningInputs: learningInputSummary,
    });
  }

  /**
   * Phase 6 → Phase 5 hand-off.
   *
   * Reads reflective memory, keeps the validated lessons that pass the bridge's
   * checks (confidence floor, evidence, dedupe) and returns them as the
   * planner's synchronous port. Memory being empty or failing is normal: the
   * mission runs with no learning input exactly as it did before.
   */
  async #loadLearningSignal(brief: MissionBrief): Promise<{ port: ValidatedLessons | null; summary: LifecycleLearningInputs }> {
    const domain = brief.scope.domains[0] ?? 'general';
    const summary: LifecycleLearningInputs = { ...emptyLearningInputs(), domain };
    try {
      const records = await this.#deps.memory.list({ category: 'reflective', limit: LEARNING_LOOKBACK });
      const port = new ValidatedLessons(records);
      const report = port.report();
      summary.loaded = report.loaded;
      summary.refused = report.refused;
      summary.duplicates = report.duplicated;
      const available = port.validatedAdaptations(domain).length;
      summary.status = available > 0 ? 'loaded' : 'empty';
      return { port, summary };
    } catch (failure) {
      summary.status = 'unavailable';
      summary.reason = errorMessage(failure);
      return { port: null, summary };
    }
  }

  #finish(input: {
    missionId: string;
    status: LifecycleStatus;
    planning: LifecycleResult['planning'];
    execution: MissionOutcome | null;
    collaboration: LifecycleResult['collaboration'];
    evaluation: EvaluationDecision | null;
    learning: LearningEvaluation;
    adaptation: LifecycleResult['adaptation'];
    evidenceIds: string[];
    memoryIds: string[];
    validatedIds: string[];
    stages: StageOutcome[];
    audit: MissionAuditTrail;
    traceability: TraceabilityLink;
    error: LifecycleResult['error'];
    startedAt: string;
    learningInputs?: LifecycleLearningInputs;
  }): LifecycleResult {
    return {
      contract_version: INTEGRATION_CONTRACT_VERSION,
      mission_id: input.missionId,
      status: input.status,
      planning: input.planning,
      execution: input.execution,
      collaboration: input.collaboration,
      evaluation: input.evaluation,
      learning: input.learning,
      learning_inputs: input.learningInputs ?? emptyLearningInputs(),
      adaptation: input.adaptation,
      evidence_ids: [...new Set(input.evidenceIds)],
      memory_ids: [...new Set(input.memoryIds)],
      validated_memory_ids: [...new Set(input.validatedIds)],
      stages: input.stages,
      audit: input.audit.view(),
      audit_truncated: input.audit.truncated,
      traceability: input.traceability,
      error: input.error,
    };
  }
}

function evaluationsFor(decision: EvaluationDecision): string[] {
  return decision.findings.flatMap((finding) => finding.evidence_ids ?? []);
}

function emptyTrace(objective: string): TraceabilityLink {
  return {
    objective,
    plan_id: null,
    plan_version: null,
    accepted_tasks: [],
    rejected_tasks: [],
    evidence_ids: [],
    memory_ids: [],
    validated_memory_ids: [],
    evaluation_id: null,
    verdict: null,
  };
}

function traceFrom(
  planning: LifecycleResult['planning'],
  objective: string,
  execution: MissionOutcome | null,
  collaboration: LifecycleResult['collaboration'],
  evaluationEvidence: string[],
  memoryIds: string[],
  validatedIds: string[],
): TraceabilityLink {
  const tasks: TaskOutcome[] = execution?.tasks ?? [];
  const accepted = tasks.filter((task) => task.status === 'succeeded').map((task) => task.task_id);
  const rejected = tasks.filter((task) => task.status !== 'succeeded').map((task) => task.task_id);
  const evidence = new Set<string>([
    ...(planning?.plan.nodes.flatMap((node) => node.expected_evidence) ?? []),
    ...(execution?.evidence_ids ?? []),
    ...(collaboration?.evidence_ids ?? []),
    ...evaluationEvidence,
  ]);
  const evaluation = execution?.evaluation ?? collaboration?.evaluated ?? null;
  return {
    objective,
    plan_id: planning?.plan.plan_id ?? null,
    plan_version: planning?.plan.version ?? null,
    accepted_tasks: accepted,
    rejected_tasks: rejected,
    evidence_ids: [...evidence],
    memory_ids: [...memoryIds],
    validated_memory_ids: [...validatedIds],
    evaluation_id: evaluation?.decision_id ?? null,
    verdict: evaluation?.verdict ?? null,
  };
}
