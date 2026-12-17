/**
 * Neuroplasticity lifecycle (M2.6 §10, §11).
 *
 * A learning-induced change walks a fixed path:
 *
 *   proposed → experimental → validated → active → reverted
 *
 * Only a bounded experiment can move a change to `validated`, only governance
 * can move it to `active`, and every step is a new persisted revision with the
 * previous configuration kept for rollback. A reverted change restores the
 * configuration it replaced, byte for byte (digest compared).
 */
import { digestOf } from '../durable/canonical.js';
import type {
  AdaptationConfigSnapshot,
  AdaptationRecord,
  AdaptationRiskLevel,
  AdaptationTargetKind,
  ExperimentRecord,
  GuardRegression,
  LearningPolicy,
  LearningStore,
} from './contracts.js';
import { DEFAULT_LEARNING_POLICY } from './contracts.js';
import { LearningError } from './errors.js';
import { assertAdaptationTarget, classifyActivation, type ActivationDecision, type GovernanceGrant } from './governance.js';
import { AGGREGATION_POLICY_V1 } from './reward.js';

export interface ExperimentDesign {
  design_id: string;
  min_effect: number;
  /** How far a guard dimension may drift down before the experiment regresses. */
  guard_tolerance: number;
  confidence_ceiling: number;
}

/**
 * The local shadow-comparison design. The guard tolerance is the aggregation
 * policy's own tolerance, not a second literal: the reward policy and the
 * adaptation experiment must agree on how much reliability may drift.
 */
export const LOCAL_EXPERIMENT_DESIGN: ExperimentDesign = {
  design_id: 'local.shadow_comparison',
  min_effect: 0.05,
  guard_tolerance: AGGREGATION_POLICY_V1.guard_tolerance,
  confidence_ceiling: 0.95,
};

export interface ProposeAdaptationInput {
  adaptation_id: string;
  mission_id: string;
  brain_id: string;
  target_kind: AdaptationTargetKind;
  target_id: string;
  risk: AdaptationRiskLevel;
  rationale: string;
  evidence_ids: string[];
  previous_config: { config_id: string; value: Record<string, unknown> };
  proposed_config: { config_id: string; value: Record<string, unknown> };
  expected_benefit: string;
  expected_risks: string[];
  evaluation_method: string;
  resource_impact?: Record<string, number>;
  compatibility?: { core_range: string; extension_ids: string[] };
  requires_approval?: boolean;
}

export interface ExperimentLimits {
  max_iterations: number;
  max_wall_ms: number;
  max_records: number;
}

export const DEFAULT_EXPERIMENT_LIMITS: ExperimentLimits = {
  max_iterations: 50,
  max_wall_ms: 120_000,
  max_records: 200,
};

export interface GuardSample {
  baseline: number | null;
  candidate: number | null;
}

export interface ExperimentSample {
  baseline: number | null;
  candidate: number | null;
  /** Guard dimensions (reliability, safety, latency…) measured on the same pair. */
  guards?: Record<string, GuardSample>;
  iterations?: number;
  wall_ms?: number;
  records?: number;
}

export interface AdaptationResult {
  record: AdaptationRecord;
  decision: ActivationDecision | null;
  experiment: ExperimentRecord | null;
}

function mean(previous: number | null, sample: number | null, count: number): number | null {
  if (sample === null) return previous;
  if (previous === null) return sample;
  const before = count - 1;
  return (previous * before + sample) / count;
}

interface GuardMeans {
  baseline: Record<string, number>;
  candidate: Record<string, number>;
  counts: Record<string, number>;
}

/**
 * Fold one sample's guard readings into the running per-dimension means.
 * A dimension counts only when both sides of that pair were measured, so a
 * one-sided reading cannot inflate the comparison.
 */
function mergeGuards(experiment: ExperimentRecord, sample: Record<string, GuardSample> | undefined): GuardMeans {
  const baseline = { ...(experiment.guard_baseline_means ?? {}) };
  const candidate = { ...(experiment.guard_candidate_means ?? {}) };
  const counts = { ...(experiment.guard_samples ?? {}) };
  for (const [dimension, reading] of Object.entries(sample ?? {})) {
    const before = counts[dimension] ?? 0;
    if (reading.baseline !== null && reading.candidate !== null) {
      baseline[dimension] = mean(baseline[dimension] ?? null, reading.baseline, before + 1) as number;
      candidate[dimension] = mean(candidate[dimension] ?? null, reading.candidate, before + 1) as number;
    }
    counts[dimension] = before + 1;
  }
  return { baseline, candidate, counts };
}

/**
 * A guard dimension regresses when its candidate mean falls more than the
 * frozen tolerance below its baseline mean. One reading is enough: a safety
 * drop is a stop, not a statistic to average away.
 */
function detectGuardRegressions(experiment: ExperimentRecord, fallback: number = LOCAL_EXPERIMENT_DESIGN.guard_tolerance): GuardRegression[] {
  const tolerance = experiment.guard_tolerance ?? fallback;
  const out: GuardRegression[] = [];
  for (const [dimension, baseline] of Object.entries(experiment.guard_baseline_means ?? {})) {
    const candidate = experiment.guard_candidate_means?.[dimension];
    if (candidate === undefined) continue;
    const drop = baseline - candidate;
    if (drop > tolerance) out.push({ dimension, baseline, candidate, drop: Number(drop.toFixed(6)) });
  }
  return out.sort((a, b) => a.dimension.localeCompare(b.dimension));
}

export class NeuroplasticityController {
  readonly #store: LearningStore;
  readonly #policy: LearningPolicy;
  readonly #clock: () => string;
  readonly #design: ExperimentDesign;

  constructor(
    store: LearningStore,
    policy: LearningPolicy = DEFAULT_LEARNING_POLICY,
    clock?: () => string,
    design: Partial<ExperimentDesign> = {},
  ) {
    this.#store = store;
    this.#policy = policy;
    this.#clock = clock ?? (() => new Date().toISOString());
    const resolved: ExperimentDesign = { ...LOCAL_EXPERIMENT_DESIGN, ...design };
    if (!Number.isFinite(resolved.guard_tolerance) || resolved.guard_tolerance < 0 || resolved.guard_tolerance > 1) {
      throw new LearningError('guard_violation', `guard tolerance must be within [0,1], got ${String(resolved.guard_tolerance)}`);
    }
    if (!Number.isFinite(resolved.min_effect) || resolved.min_effect < 0 || resolved.min_effect > 1) {
      throw new LearningError('guard_violation', `minimum effect must be within [0,1], got ${String(resolved.min_effect)}`);
    }
    this.#design = Object.freeze(resolved);
  }

  get design(): ExperimentDesign {
    return this.#design;
  }

  get policy(): LearningPolicy {
    return this.#policy;
  }

  async propose(input: ProposeAdaptationInput): Promise<AdaptationRecord> {
    assertAdaptationTarget(input.target_kind as string);
    if (input.evidence_ids.length === 0) {
      throw new LearningError('insufficient_evidence', 'an adaptation without evidence is not a proposal, it is a guess');
    }
    const existing = await this.#store.listAdaptations(input.mission_id, 500);
    if (existing.length >= this.#policy.max_adaptations_per_mission) {
      throw new LearningError('limit_exceeded', `mission reached ${this.#policy.max_adaptations_per_mission} adaptations`);
    }
    const previous = await this.#snapshot(input.previous_config.config_id, input.previous_config.value, 1);
    const proposed = await this.#snapshot(input.proposed_config.config_id, input.proposed_config.value, previous.revision + 1);
    if (previous.digest === proposed.digest) {
      throw new LearningError('duplicate_payload', 'the proposed configuration is identical to the current one');
    }
    for (const prior of existing) {
      if (prior.target_kind === input.target_kind && prior.target_id === input.target_id &&
          prior.proposed_config.digest === proposed.digest && prior.state !== 'reverted') {
        throw new LearningError('duplicate_payload', `an identical adaptation is already ${prior.state}`);
      }
    }

    const now = this.#clock();
    const record: AdaptationRecord = {
      adaptation_id: input.adaptation_id,
      contract_version: '1.0.0',
      revision: 1,
      state: 'proposed',
      mission_id: input.mission_id,
      brain_id: input.brain_id,
      target_kind: input.target_kind,
      target_id: input.target_id,
      risk: input.risk,
      rationale: input.rationale,
      evidence_ids: [...new Set(input.evidence_ids)].sort(),
      previous_config: previous,
      proposed_config: proposed,
      rollback_config: previous,
      expected_benefit: input.expected_benefit,
      expected_risks: [...input.expected_risks],
      evaluation_method: input.evaluation_method,
      resource_impact: input.resource_impact ?? {},
      compatibility: input.compatibility ?? { core_range: '^1.0.0', extension_ids: [] },
      requires_approval: input.requires_approval ?? input.risk !== 'low',
      approved_by: null,
      experiment_id: null,
      created_at: now,
      updated_at: now,
    };
    await this.#append(record, 0);
    return record;
  }

  async startExperiment(adaptationId: string, limits: ExperimentLimits = DEFAULT_EXPERIMENT_LIMITS): Promise<ExperimentRecord> {
    const record = await this.#require(adaptationId);
    if (record.state !== 'proposed') throw new LearningError('conflict', `adaptation ${adaptationId} is ${record.state}`);
    const now = this.#clock();
    const experimentId = `xpr_${record.adaptation_id.slice(4)}`.slice(0, 128);
    const experiment: ExperimentRecord = {
      experiment_id: experimentId,
      contract_version: '1.0.0',
      revision: 1,
      state: 'running',
      mission_id: record.mission_id,
      target_kind: record.target_kind,
      baseline_config_digest: record.previous_config.digest,
      candidate_config_digest: record.proposed_config.digest,
      sample_size: 0,
      min_samples: this.#policy.min_samples_for_comparison,
      baseline_mean: null,
      candidate_mean: null,
      guard_baseline_means: {},
      guard_candidate_means: {},
      guard_samples: {},
      guard_tolerance: this.#design.guard_tolerance,
      guard_regressions: [],
      confidence: 0,
      verdict: null,
      shadow: record.risk !== 'low',
      resources_used: { iterations: 0, wall_ms: 0, records: 0 },
      limits,
      created_at: now,
      updated_at: now,
    };
    await this.#appendExperiment(experiment, 0);
    const next = await this.#transition(record, { state: 'experimental', experiment_id: experiment.experiment_id });
    return (await this.#store.getExperiment(next.experiment_id ?? experiment.experiment_id)) ?? experiment;
  }

  /** Record one paired observation. Budget is consumed per sample and checked before use. */
  async recordSample(experimentId: string, sample: ExperimentSample): Promise<ExperimentRecord> {
    const experiment = await this.#requireExperiment(experimentId);
    if (experiment.state !== 'running') throw new LearningError('conflict', `experiment ${experimentId} is ${experiment.state}`);
    const iterations = experiment.resources_used.iterations + (sample.iterations ?? 1);
    const wall = experiment.resources_used.wall_ms + (sample.wall_ms ?? 0);
    const records = experiment.resources_used.records + (sample.records ?? 0);
    if (iterations > experiment.limits.max_iterations || wall > experiment.limits.max_wall_ms || records > experiment.limits.max_records) {
      const exhausted: ExperimentRecord = {
        ...experiment,
        revision: experiment.revision + 1,
        state: 'budget_exhausted',
        verdict: 'insufficient_sample',
        resources_used: { iterations, wall_ms: wall, records },
        updated_at: this.#clock(),
      };
      await this.#appendExperiment(exhausted, experiment.revision);
      return exhausted;
    }
    const count = experiment.sample_size + 1;
    const baselineMean = mean(experiment.baseline_mean, sample.baseline, count);
    const candidateMean = mean(experiment.candidate_mean, sample.candidate, count);
    const guards = mergeGuards(experiment, sample.guards);
    const next: ExperimentRecord = {
      ...experiment,
      revision: experiment.revision + 1,
      sample_size: count,
      baseline_mean: baselineMean,
      candidate_mean: candidateMean,
      guard_baseline_means: guards.baseline,
      guard_candidate_means: guards.candidate,
      guard_samples: guards.counts,
      confidence: Number(experimentConfidence(baselineMean, candidateMean, count, experiment.min_samples).toFixed(4)),
      resources_used: { iterations, wall_ms: wall, records },
      updated_at: this.#clock(),
    };
    await this.#appendExperiment(next, experiment.revision);
    return next;
  }

  /** Closing an experiment below its sample floor is `insufficient_sample`, not a failure. */
  async completeExperiment(experimentId: string): Promise<ExperimentRecord> {
    const experiment = await this.#requireExperiment(experimentId);
    if (!['running', 'budget_exhausted'].includes(experiment.state)) {
      throw new LearningError('conflict', `experiment ${experimentId} is ${experiment.state}`);
    }
    let verdict: ExperimentRecord['verdict'] = 'insufficient_sample';
    if (experiment.sample_size >= experiment.min_samples && experiment.baseline_mean !== null && experiment.candidate_mean !== null) {
      const delta = experiment.candidate_mean - experiment.baseline_mean;
      verdict = delta >= this.#design.min_effect ? 'improved' : delta <= -this.#design.min_effect ? 'regressed' : 'inconclusive';
    }
    const guardRegressions = detectGuardRegressions(experiment, this.#design.guard_tolerance);
    if (guardRegressions.length > 0) verdict = 'regressed';
    const next: ExperimentRecord = {
      ...experiment,
      revision: experiment.revision + 1,
      state: 'completed',
      verdict,
      guard_regressions: guardRegressions,
      confidence: Number(
        experimentConfidence(experiment.baseline_mean, experiment.candidate_mean, experiment.sample_size, experiment.min_samples).toFixed(4),
      ),
      updated_at: this.#clock(),
    };
    await this.#appendExperiment(next, experiment.revision);
    return next;
  }

  /** Only an `improved` experiment with a passing governance decision validates a change. */
  async validate(adaptationId: string): Promise<AdaptationResult> {
    const record = await this.#require(adaptationId);
    if (record.state !== 'experimental') throw new LearningError('conflict', `adaptation ${adaptationId} is ${record.state}`);
    const experiment = record.experiment_id ? await this.#store.getExperiment(record.experiment_id) : null;
    if (!experiment || experiment.state !== 'completed') {
      throw new LearningError('conflict', 'the experiment has not completed');
    }
    if (experiment.verdict !== 'improved') {
      const rejected = await this.#transition(record, { state: 'rejected' });
      return { record: rejected, decision: null, experiment };
    }
    const validated = await this.#transition(record, { state: 'validated' });
    return { record: validated, decision: classifyActivation(validated, this.#policy, experiment), experiment };
  }

  /** Activation. A governance grant is required whenever the decision says so. */
  async activate(adaptationId: string, grant: GovernanceGrant | null = null): Promise<AdaptationResult> {
    const record = await this.#require(adaptationId);
    if (record.state !== 'validated') throw new LearningError('conflict', `adaptation ${adaptationId} is ${record.state}`);
    const experiment = record.experiment_id ? await this.#store.getExperiment(record.experiment_id) : null;
    let decision = classifyActivation(record, this.#policy, experiment);
    if (!decision.allowed && decision.requires_approval && grant) {
      const approved: AdaptationRecord = {
        ...record,
        revision: record.revision,
        approved_by: grant.granted_by,
        updated_at: this.#clock(),
      };
      decision = classifyActivation(approved, this.#policy, experiment);
    }
    if (!decision.allowed) {
      return { record, decision, experiment };
    }
    const next = await this.#transition(record, {
      state: 'active',
      approved_by: record.approved_by ?? grant?.granted_by ?? null,
    });
    return { record: next, decision, experiment };
  }

  /** Rollback restores the exact previous configuration; the digest must match. */
  async rollback(adaptationId: string, reason: string): Promise<AdaptationRecord> {
    const record = await this.#require(adaptationId);
    if (!['active', 'validated'].includes(record.state)) {
      throw new LearningError('conflict', `adaptation ${adaptationId} cannot be reverted from ${record.state}`);
    }
    const restored = await this.#snapshot(record.rollback_config.config_id, record.rollback_config.value, record.rollback_config.revision);
    if (restored.digest !== record.previous_config.digest) {
      throw new LearningError('conflict', 'rollback configuration does not match the configuration being replaced');
    }
    return this.#transition(record, { state: 'reverted', rationale: `${record.rationale} | reverted: ${reason}` });
  }

  async history(adaptationId: string): Promise<AdaptationRecord[]> {
    return this.#store.listAdaptationRevisions(adaptationId);
  }

  async current(adaptationId: string): Promise<AdaptationRecord | null> {
    return this.#store.getAdaptation(adaptationId);
  }

  async #snapshot(configId: string, value: Record<string, unknown>, revision: number): Promise<AdaptationConfigSnapshot> {
    return { config_id: configId, revision, digest: await digestOf(value), value: structuredClone(value) };
  }

  async #require(adaptationId: string): Promise<AdaptationRecord> {
    const record = await this.#store.getAdaptation(adaptationId);
    if (!record) throw new LearningError('not_found', `adaptation ${adaptationId} does not exist`);
    return record;
  }

  async #requireExperiment(experimentId: string): Promise<ExperimentRecord> {
    const experiment = await this.#store.getExperiment(experimentId);
    if (!experiment) throw new LearningError('not_found', `experiment ${experimentId} does not exist`);
    return experiment;
  }

  async #transition(current: AdaptationRecord, patch: Partial<AdaptationRecord>): Promise<AdaptationRecord> {
    const next: AdaptationRecord = { ...current, ...patch, revision: current.revision + 1, updated_at: this.#clock() };
    await this.#append(next, current.revision);
    return next;
  }

  async #append(record: AdaptationRecord, expectedRevision: number): Promise<void> {
    const result = await this.#store.appendAdaptation(record, expectedRevision);
    if (result === 'revision_conflict') throw new LearningError('revision_conflict', `adaptation ${record.adaptation_id} changed concurrently`);
  }

  async #appendExperiment(record: ExperimentRecord, expectedRevision: number): Promise<void> {
    if (expectedRevision > 0) {
      const stored = await this.#store.getExperiment(record.experiment_id);
      if (stored && stored.guard_tolerance !== record.guard_tolerance) {
        throw new LearningError(
          'guard_violation',
          `experiment ${record.experiment_id} freezes guard_tolerance at ${String(stored.guard_tolerance)}; ${String(record.guard_tolerance)} was refused`,
        );
      }
    }
    const result = await this.#store.appendExperimentRevision(record, expectedRevision);
    if (result === 'revision_conflict') throw new LearningError('revision_conflict', `experiment ${record.experiment_id} changed concurrently`);
  }
}

/**
 * Bounded heuristic, deliberately not a significance test: below the sample
 * floor it stays low, above it grows with the effect and the sample size and
 * never exceeds the declared ceiling.
 */
export function experimentConfidence(
  baseline: number | null,
  candidate: number | null,
  samples: number,
  minSamples: number,
): number {
  if (baseline === null || candidate === null || samples === 0) return 0;
  const coverage = Math.min(1, samples / Math.max(1, minSamples));
  if (samples < minSamples) return Math.min(0.45, 0.1 * coverage + 0.1);
  const effect = Math.abs(candidate - baseline);
  return Math.min(LOCAL_EXPERIMENT_DESIGN.confidence_ceiling, 0.5 + Math.min(0.45, effect * Math.sqrt(samples) / 4));
}
