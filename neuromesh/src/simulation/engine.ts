/**
 * Stage 5 P3 — the simulation engine.
 *
 * It owns one thing: running every judging scenario against both arms and
 * reporting honestly what happened. It never touches an organization pointer,
 * never writes to a store directly (it reports through a sink) and never turns a
 * failed, skipped or cancelled trial into a success.
 *
 * Reproducibility is structural: every trial's seed is derived from the run
 * seed, the scenario id and the arm, so the same inputs produce the same trial
 * ids and the same numbers on a re-run.
 */
import type { MissionTaskRecord } from '../evolution/observations.js';
import { canonicalJson, digestOf } from '../durable/canonical.js';
import type { PairedComparison } from './contracts.js';
import {
  DIMENSION_DIRECTION,
  METRIC_DIMENSIONS,
  SIMULATION_CONTRACT_VERSION,
  SimulationError,
  assertNoHoldoutLeakage,
  assertProtocolDeclaredFirst,
  assertScenario,
  protocolDigestInput,
  runSucceeded,
  type Arm,
  type OrganizationArm,
  type SimulationRun,
  type SimulationRunDraft,
  type SimulationTrial,
} from './contracts.js';
import { compareRun } from './comparison.js';
import { failedOutcome, type ScenarioExecutor } from './executors.js';
import { judgingScenarios } from './scenarios.js';

export interface SimulationSink {
  onTrial?(trial: SimulationTrial): Promise<void> | void;
  onRun?(run: SimulationRun): Promise<void> | void;
}

/** Cooperative pause/resume/cancel for a run in progress. */
export class SimulationControl {
  #paused = false;
  #cancelled = false;
  #waiters: (() => void)[] = [];

  pause(): void {
    this.#paused = true;
  }

  resume(): void {
    this.#paused = false;
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const wake of waiters) wake();
  }

  cancel(): void {
    this.#cancelled = true;
    this.resume();
  }

  get paused(): boolean {
    return this.#paused;
  }

  get cancelled(): boolean {
    return this.#cancelled;
  }

  /** Waits while paused; returns false when the run was cancelled. */
  async gate(): Promise<boolean> {
    while (this.#paused && !this.#cancelled) {
      await new Promise<void>((resolve) => this.#waiters.push(resolve));
    }
    return !this.#cancelled;
  }
}

/** FNV-1a over the derived key: small, deterministic, no dependency. */
export function deriveSeed(seed: number, scenarioId: string, arm: Arm): number {
  const input = `${seed}|${scenarioId}|${arm}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

export function trialId(runId: string, scenarioId: string, arm: Arm): string {
  return `tr_${runId}_${scenarioId}_${arm}`.replace(/[^A-Za-z0-9_.-]/g, '-');
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  if (timeoutMs <= 0) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new SimulationError('incomplete_run', `trial exceeded ${timeoutMs}ms`)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export interface RunSimulationInput {
  draft: SimulationRunDraft;
  baseline: OrganizationArm;
  candidate: OrganizationArm;
  executor: ScenarioExecutor;
  /** Recorded mission rows the replay scenarios rebuild from. */
  rows?: readonly MissionTaskRecord[];
  control?: SimulationControl;
  sink?: SimulationSink;
  /** Trials already recorded by an earlier attempt, reused instead of re-run. */
  resumeTrials?: readonly SimulationTrial[];
  now?: () => string;
}

export interface SimulationOutcome {
  run: SimulationRun;
  trials: SimulationTrial[];
  comparison: PairedComparison;
  successful: boolean;
}

function emptyRun(draft: SimulationRunDraft, now: string): SimulationRun {
  return {
    run_id: draft.run_id,
    contract_version: SIMULATION_CONTRACT_VERSION,
    proposal_id: draft.proposal_id,
    proposal_version: draft.proposal_version,
    parent_organization_version: draft.parent_organization_version,
    candidate_organization_version: draft.candidate_organization_version,
    candidate_digest: draft.candidate_digest,
    candidate_document: draft.candidate_document,
    scenario_set_id: draft.scenario_set.set_id,
    scenario_set_version: draft.scenario_set.version,
    scenario_set_digest: draft.scenario_set.digest,
    evaluation_protocol_id: draft.protocol.protocol_id,
    evaluation_protocol_version: draft.protocol.version,
    evaluation_protocol_digest: '',
    evaluation_protocol: draft.protocol,
    scenario_set: draft.scenario_set,
    evaluator: draft.evaluator,
    seed: draft.seed,
    execution: { concurrency: draft.concurrency, retries: draft.retries, timeout_ms: draft.timeout_ms },
    status: 'queued',
    started_at: draft.started_at,
    finished_at: null,
    results: { trials: 0, completed: 0, failed: 0, skipped: 0, unmeasurable: 0 },
    evidence: [],
    limitations: [],
    errors: [],
    reproducible: true,
    revision: draft.revision,
  };
}

/**
 * Run the whole comparison. A pause stops new trials from starting (in-flight
 * trials finish); a cancel stops the run and marks what was not run as skipped.
 */
export async function runSimulation(input: RunSimulationInput): Promise<SimulationOutcome> {
  const now = input.now ?? (() => new Date().toISOString());
  const control = input.control ?? new SimulationControl();
  const { draft } = input;

  assertProtocolDeclaredFirst(draft.protocol, draft.started_at);
  assertNoHoldoutLeakage({ scenarios: draft.scenario_set.scenarios, protocol: draft.protocol });
  const scenarios = judgingScenarios(draft.scenario_set, draft.protocol.judging_splits);
  if (scenarios.length < draft.protocol.gates.min_evaluation_scenarios) {
    throw new SimulationError(
      'invalid_request',
      `the protocol needs at least ${draft.protocol.gates.min_evaluation_scenarios} judging scenarios, the set provides ${scenarios.length}`,
    );
  }
  for (const scenario of scenarios) assertScenario(scenario);

  const run = emptyRun(draft, now());
  run.evaluation_protocol_digest = await protocolDigest(draft);
  run.status = 'running';
  run.results.trials = scenarios.length * 2;
  await input.sink?.onRun?.(run);

  const reused = new Map((input.resumeTrials ?? []).map((trial) => [trial.trial_id, trial]));
  const trials: SimulationTrial[] = [];

  const jobs: { scenarioId: string; arm: Arm; seed: number }[] = [];
  for (const scenario of scenarios) {
    for (const arm of ['baseline', 'candidate'] as const) {
      jobs.push({ scenarioId: scenario.scenario_id, arm, seed: deriveSeed(draft.seed, scenario.scenario_id, arm) });
    }
  }

  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= jobs.length) return;
      const job = jobs[index]!;
      const scenario = scenarios.find((entry) => entry.scenario_id === job.scenarioId)!;
      const id = trialId(draft.run_id, scenario.scenario_id, job.arm);
      const previous = reused.get(id);
      if (previous && previous.status === 'completed') {
        trials.push(previous);
        await input.sink?.onTrial?.(previous);
        continue;
      }
      const alive = await control.gate();
      if (!alive) {
        const skipped: SimulationTrial = {
          trial_id: id,
          run_id: draft.run_id,
          scenario_id: scenario.scenario_id,
          arm: job.arm,
          execution_kind: 'unsupported',
          status: 'skipped',
          metrics: [],
          limitations: [],
          error: 'cancelled before the trial started',
          retries: 0,
          started_at: now(),
          finished_at: now(),
        };
        trials.push(skipped);
        await input.sink?.onTrial?.(skipped);
        continue;
      }
      const trial = await executeTrial({
        runId: draft.run_id,
        scenario,
        arm: job.arm,
        seed: job.seed,
        self: job.arm === 'baseline' ? input.baseline : input.candidate,
        reference: job.arm === 'baseline' ? input.candidate : input.baseline,
        rows: input.rows ?? [],
        executor: input.executor,
        retries: draft.retries,
        timeoutMs: draft.timeout_ms,
        now,
      });
      trials.push(trial);
      await input.sink?.onTrial?.(trial);
    }
  };

  const concurrency = Math.max(1, Math.min(draft.concurrency, jobs.length));
  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  trials.sort((a, b) => a.trial_id.localeCompare(b.trial_id));
  run.finished_at = now();
  run.results.completed = trials.filter((trial) => trial.status === 'completed').length;
  run.results.failed = trials.filter((trial) => trial.status === 'failed').length;
  run.results.skipped = trials.filter((trial) => trial.status === 'skipped').length;
  run.results.unmeasurable = trials.filter((trial) => trial.metrics.some((metric) => !metric.measurable)).length;
  run.limitations = [...new Set(trials.flatMap((trial) => trial.limitations))].sort();
  run.errors = trials.filter((trial) => trial.error).map((trial) => `${trial.trial_id}: ${trial.error}`);
  run.evidence = buildEvidence(scenarios, trials);
  run.status = control.cancelled
    ? 'cancelled'
    : run.results.failed > 0 || run.results.skipped > 0
      ? 'failed'
      : 'completed';
  run.reproducible = run.status === 'completed' && run.results.trials === trials.length;
  await input.sink?.onRun?.(run);

  const comparison = await compareRun({
    run,
    trials,
    protocol: draft.protocol,
  });

  return { run, trials, comparison, successful: runSucceeded(run) };
}

async function protocolDigest(draft: SimulationRunDraft): Promise<string> {
  return digestOf(canonicalJson(protocolDigestInput(draft.protocol)));
}

function buildEvidence(scenarios: readonly SimulationScenarioForEvidence[], trials: readonly SimulationTrial[]): SimulationRun['evidence'] {
  const evidence: SimulationRun['evidence'] = [
    {
      evidence_id: 'protocol',
      source: 'protocol',
      refs: [...new Set(trials.map((trial) => trial.trial_id))].sort(),
      independent: true,
      notes: ['the evaluation protocol is fixed before the run and hashed into its manifest'],
    },
  ];
  const missions = scenarios.filter((scenario) => scenario.kind === 'historical_replay');
  if (missions.length > 0) {
    evidence.push({
      evidence_id: 'replayed_missions',
      source: 'replayed_mission',
      refs: missions.flatMap((scenario) => scenario.evidence?.refs ?? []).sort(),
      independent: true,
      notes: ['replayed from stored mission rows; the candidate arm is projected and marked unmeasurable for execution metrics'],
    });
  }
  if (scenarios.some((scenario) => scenario.kind === 'benchmark')) {
    evidence.push({
      evidence_id: 'benchmarks',
      source: 'computed_benchmark',
      refs: scenarios.filter((scenario) => scenario.kind === 'benchmark').map((scenario) => scenario.scenario_id).sort(),
      independent: true,
      notes: ['computed from the pinned organization documents and the authored catalog'],
    });
  }
  if (scenarios.some((scenario) => scenario.kind === 'synthetic_fixture')) {
    evidence.push({
      evidence_id: 'synthetic',
      source: 'synthetic_fixture',
      refs: scenarios.filter((scenario) => scenario.kind === 'synthetic_fixture').map((scenario) => scenario.scenario_id).sort(),
      independent: false,
      notes: ['synthetic fixtures: excluded from any validation decision as evidence of real behaviour'],
    });
  }
  return evidence;
}

type SimulationScenarioForEvidence = { kind: string; scenario_id: string; evidence: { refs: string[] } | null };

interface ExecuteTrialInput {
  runId: string;
  scenario: Parameters<ScenarioExecutor['execute']>[0]['scenario'];
  arm: Arm;
  seed: number;
  self: OrganizationArm;
  reference: OrganizationArm;
  rows: readonly MissionTaskRecord[];
  executor: ScenarioExecutor;
  retries: number;
  timeoutMs: number;
  now: () => string;
}

async function executeTrial(input: ExecuteTrialInput): Promise<SimulationTrial> {
  const startedAt = input.now();
  let attempt = 0;
  let error: string | null = null;
  for (;;) {
    attempt += 1;
    try {
      const outcome = await withTimeout(
        input.executor.execute({
          scenario: input.scenario,
          arm: input.arm,
          reference: input.reference,
          self: input.self,
          seed: input.seed,
          rows: input.rows,
        }),
        input.timeoutMs,
      );
      return {
        trial_id: trialId(input.runId, input.scenario.scenario_id, input.arm),
        run_id: input.runId,
        scenario_id: input.scenario.scenario_id,
        arm: input.arm,
        execution_kind: outcome.execution_kind,
        status: outcome.status,
        metrics: outcome.metrics,
        limitations: outcome.limitations,
        error: outcome.error,
        retries: attempt - 1,
        started_at: startedAt,
        finished_at: input.now(),
      };
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
      if (attempt > input.retries) {
        const failed = failedOutcome(caught, 'unsupported');
        return {
          trial_id: trialId(input.runId, input.scenario.scenario_id, input.arm),
          run_id: input.runId,
          scenario_id: input.scenario.scenario_id,
          arm: input.arm,
          execution_kind: failed.execution_kind,
          status: 'failed',
          metrics: [],
          limitations: [],
          error,
          retries: attempt - 1,
          started_at: startedAt,
          finished_at: input.now(),
        };
      }
    }
  }
}
