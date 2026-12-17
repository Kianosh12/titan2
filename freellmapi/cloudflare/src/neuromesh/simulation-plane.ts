/**
 * Stage 5 P3 — the simulation plane.
 *
 * It composes the Library simulation over the accepted P2 control plane: a run
 * is always derived from a stored proposal and the active organization version,
 * and its result is always recorded through P2's own transitions
 * (`evaluated -> simulated -> validated`). There is no second state machine and
 * no second organization catalog here.
 *
 * Hard boundary: nothing in this file moves the organization pointer. The
 * simulation reads the active parent, writes rows about proposals, and stops at
 * `validated` — which P2 leaves behind an independent authorization gate.
 */
import {
  EVOLUTION_POLICY_V1,
  EvolutionAggregate,
  EvolutionError,
  type EvolutionEvidenceRef,
  type EvolutionProposal,
  type EvolutionState,
} from '../../../../neuromesh/src/evolution/index.js';
import { canonicalJson, digestOf } from '../../../../neuromesh/src/durable/canonical.js';
import { SPECIALTIES } from '../../../../neuromesh/src/engineering-org/specialties/index.js';
import { TEAMS } from '../../../../neuromesh/src/engineering-org/teams.js';
import {
  NeuromeshScenarioExecutor,
  SimulationControl,
  benchmarkScenario,
  compareRun,
  defineScenarioSet,
  groupByMission,
  judgingScenarios,
  missionScenario,
  runSimulation,
  validateRun,
  type EvaluationProtocol,
  type OrganizationArm,
  type PairedComparison,
  type ScenarioSet,
  type SimulationRun,
  type SimulationRunDraft,
  type SimulationTrial,
  type ValidationDecision,
  type ValidationReport,
} from '../../../../neuromesh/src/simulation/index.js';
import { EvolutionPlane, type PlaneFailure } from './evolution-plane.js';
import { readMissionEvidence } from './evolution-evidence.js';
import { EvolutionStore, type D1DatabaseLike } from './evolution-store.js';
import { SimulationStore } from './simulation-store.js';

export interface SimulationPlaneDeps {
  db: D1DatabaseLike;
  now?: () => string;
}

export type SimulationFailure =
  | PlaneFailure
  | { status: 'incomplete_run'; message: string; run_status: SimulationRun['status'] };

export type SimulationResult<T> = { status: 'ok'; value: T } | SimulationFailure;

export interface StartRunInput {
  /** A candidate organization document; omitted means "the parent, unchanged". */
  candidate_payload?: unknown;
  seed?: number;
  concurrency?: number;
  scenario_limit?: number;
}

const DIMENSIONS: EvaluationProtocol['dimensions'] = [
  { dimension: 'coverage', primary: true, min_effect: 0.000001, max_regression: 0 },
  { dimension: 'regression', primary: true, min_effect: 0, max_regression: 0 },
  { dimension: 'collaboration_overhead', primary: true, min_effect: 0.000001, max_regression: 0 },
  { dimension: 'mission_success', primary: false, min_effect: 0, max_regression: 0 },
  { dimension: 'verification', primary: false, min_effect: 0, max_regression: 0 },
  { dimension: 'reliability', primary: false, min_effect: 0, max_regression: 0 },
  { dimension: 'latency', primary: false, min_effect: 0, max_regression: 0 },
  { dimension: 'cost', primary: false, min_effect: 0, max_regression: 0 },
  { dimension: 'provenance', primary: false, min_effect: 0, max_regression: 0 },
  { dimension: 'robustness', primary: false, min_effect: 0, max_regression: 0 },
];

/**
 * The protocol is a constant, versioned declaration. It is fixed before any run
 * exists, which is what stops a candidate being re-weighted into a win.
 */
function protocolDeclaredAt(declaredAt: string): EvaluationProtocol {
  return {
    protocol_id: 'neuromesh.simulation.protocol.v1',
    version: 1,
    contract_version: 'sim-v1',
    declared_at: declaredAt,
    dimensions: DIMENSIONS,
    gates: {
      min_evaluation_scenarios: 1,
      max_regressions: 0,
      require_primary_measurable: true,
      allow_synthetic_only: false,
      holdout_required: false,
    },
    uncertainty: { bootstrap_samples: 200, confidence: 0.9 },
    judging_splits: ['evaluation'],
  };
}

/** One benchmark scenario per canonical team: a real slice of the catalog to measure. */
function teamBenchmarks(createdAt: string) {
  return TEAMS.map((team) =>
    benchmarkScenario({
      scenario_id: `scn_bench_${team.key}`,
      title: `Catalog coverage — ${team.key}`,
      objective: `Measure whether an organization still carries every capability ${team.key} is responsible for.`,
      required: SPECIALTIES.filter((profile) => profile.team === team.key).flatMap((profile) =>
        profile.families.map((family) => ({ capability_id: `cap_${family}`, specialty_id: profile.id })),
      ),
      split: 'evaluation',
      catalog_refs: SPECIALTIES.filter((profile) => profile.team === team.key).map((profile) => profile.id),
      created_at: createdAt,
    }),
  );
}

export class SimulationPlane {
  readonly store: EvolutionStore;
  readonly simulations: SimulationStore;
  readonly evolution: EvolutionPlane;
  readonly #now: () => string;
  readonly #controls = new Map<string, SimulationControl>();

  constructor(deps: SimulationPlaneDeps) {
    this.store = new EvolutionStore(deps.db);
    this.simulations = new SimulationStore(deps.db);
    this.evolution = new EvolutionPlane({ db: deps.db, now: deps.now });
    this.#now = deps.now ?? (() => new Date().toISOString());
  }

  /** Both migrations matter: 0013 for the proposal, 0014 for the run. */
  async available(): Promise<SimulationFailure | null> {
    if (!(await this.store.available())) {
      return { status: 'unavailable', code: 'migration_not_applied', message: 'migration 0013 has not been applied to this database' };
    }
    if (!(await this.simulations.available())) {
      return { status: 'unavailable', code: 'migration_not_applied', message: 'migration 0014 has not been applied to this database' };
    }
    return null;
  }

  /**
   * Start (or idempotently return) the simulation of one proposal.
   *
   * The run id is derived from the proposal, the candidate digest, the scenario
   * set and the protocol, so a retried POST lands on the same run instead of
   * producing a second, subtly different result.
   */
  async startRun(proposalId: string, input: StartRunInput = {}): Promise<SimulationResult<{
    run: SimulationRun;
    trials: SimulationTrial[];
    comparison: PairedComparison;
    proposal: EvolutionProposal;
  }>> {
    const unavailable = await this.available();
    if (unavailable) return unavailable;

    const stored = await this.store.getProposal(proposalId);
    if (!stored) return { status: 'not_found', message: `no proposal "${proposalId}"` };
    if (stored.state === 'activated' || stored.state === 'rejected') {
      return { status: 'invalid_request', message: `proposal "${proposalId}" is "${stored.state}" and cannot be simulated` };
    }
    const parent = await this.evolution.activeParent();
    let proposal = stored;
    if (proposal.parent_organization_version !== parent.version_id) {
      return {
        status: 'conflict',
        message: `proposal was derived from "${proposal.parent_organization_version}" but the active organization is "${parent.version_id}"`,
      };
    }
    if (proposal.state === 'proposed') {
      const at = this.#now();
      const moved = await this.advance(proposal, 'evaluated', at, 'proposal evaluation recorded by P2; entering simulation', [
        {
          kind: 'mission_event',
          id: `eval_${proposal.proposal_id}`,
          mission_id: null,
          task_id: null,
          level: 'executed',
          quarantined: false,
          recorded_at: at,
        },
      ]);
      if (moved.status !== 'ok') return moved;
      proposal = moved.value;
    } else if (proposal.state !== 'evaluated' && proposal.state !== 'simulated' && proposal.state !== 'validated') {
      return { status: 'invalid_request', message: `proposal "${proposalId}" is "${proposal.state}"; it cannot be simulated from here` };
    }

    const candidatePayload = input.candidate_payload ?? parent.payload;
    const evaluated = await this.evolution.evaluateCandidate({ revision: parent.revision + 1, payload: candidatePayload });
    if (evaluated.status !== 'ok') return evaluated;
    if (evaluated.value.status !== 'valid') {
      return {
        status: 'invalid_request',
        message: `candidate organization is not valid: ${evaluated.value.violations.map((violation) => `${violation.code} (${violation.detail})`).join('; ')}`,
      };
    }

    const startedAt = this.#now();
    // The set must be byte-identical across retries, so its id and its evidence
    // timestamps come from the proposal, not from the clock.
    const scenarioSet = await this.buildScenarios(proposal.created_at, input.scenario_limit ?? 24, `set_${proposal.proposal_id}`);
    const protocol = protocolDeclaredAt(proposal.updated_at ?? startedAt);
    const seed = input.seed ?? 20261210;
    const runId = `sim_${(await digestOf(canonicalJson({
      proposal_id: proposal.proposal_id,
      candidate: evaluated.value.organization_version_id,
      scenario_set: scenarioSet.digest,
      protocol: `${protocol.protocol_id}@${protocol.version}`,
      seed,
    }))).slice(0, 24)}`;

    const existing = await this.simulations.getRun(runId);
    if (existing) {
      const [trials, comparison] = await Promise.all([
        this.simulations.listTrials(runId),
        this.simulations.getComparison(runId),
      ]);
      return {
        status: 'ok',
        value: {
          run: existing,
          trials,
          comparison: comparison ?? (await compareRun({ run: existing, trials, protocol: existing.evaluation_protocol ?? protocol })),
          proposal,
        },
      };
    }

    const baseline: OrganizationArm = {
      arm: 'baseline',
      organization_version: parent.version_id,
      digest: await digestOf(canonicalJson(parent.payload)),
      payload: parent.payload,
    };
    const candidate: OrganizationArm = {
      arm: 'candidate',
      organization_version: evaluated.value.organization_version_id,
      digest: await digestOf(canonicalJson(candidatePayload)),
      payload: candidatePayload,
    };

    const draft: SimulationRunDraft = {
      run_id: runId,
      proposal_id: proposal.proposal_id,
      proposal_version: proposal.revision,
      parent_organization_version: parent.version_id,
      candidate_organization_version: candidate.organization_version,
      candidate_digest: candidate.digest,
      candidate_document: candidatePayload,
      scenario_set: scenarioSet,
      protocol,
      evaluator: { id: 'neuromesh.simulation.executor', version: '1.0.0' },
      seed,
      concurrency: Math.max(1, Math.min(input.concurrency ?? 2, 8)),
      retries: 1,
      timeout_ms: 5000,
      started_at: startedAt,
      revision: 0,
    };

    const rows = await this.replayRows();
    const control = new SimulationControl();
    this.#controls.set(runId, control);

    let revision = 0;
    const sink = {
      onRun: async (run: SimulationRun) => {
        const written = revision === 0 && run.status === 'running'
          ? await this.simulations.saveRun({ ...run, status: 'running' })
          : { status: 'ok' as const };
        if (written.status === 'migration_not_applied') return;
        const updated = await this.simulations.updateRun(run, revision);
        if (updated.status === 'ok') revision = updated.value.revision;
      },
      onTrial: async (trial: SimulationTrial) => {
        await this.simulations.recordTrial(trial);
      },
    };

    try {
      const outcome = await runSimulation({
        draft,
        baseline,
        candidate,
        executor: new NeuromeshScenarioExecutor(),
        rows,
        control,
        sink,
        now: this.#now,
      });
      await this.simulations.recordComparison(outcome.comparison, this.#now());
      const advanced = await this.advance(proposal, 'simulated', this.#now(), `simulation ${runId} completed (${outcome.run.status})`, [
        ...outcome.run.evidence.map((entry) => ({
          kind: 'mission_event' as const,
          id: entry.evidence_id,
          mission_id: runId,
          task_id: null,
          level: 'executed' as const,
          quarantined: !entry.independent,
          recorded_at: outcome.run.finished_at ?? startedAt,
        })),
      ]);
      return {
        status: 'ok',
        value: {
          run: outcome.run,
          trials: outcome.trials,
          comparison: outcome.comparison,
          proposal: advanced.status === 'ok' ? advanced.value : proposal,
        },
      };
    } catch (error) {
      return { status: 'invalid_request', message: error instanceof Error ? error.message : String(error) };
    } finally {
      this.#controls.delete(runId);
    }
  }

  async listRuns(query: { proposal_id?: string; status?: SimulationRun['status']; limit?: number } = {}): Promise<SimulationResult<SimulationRun[]>> {
    const unavailable = await this.available();
    if (unavailable) return unavailable;
    return { status: 'ok', value: await this.simulations.listRuns(query) };
  }

  async runView(runId: string): Promise<SimulationResult<{
    run: SimulationRun;
    trials: SimulationTrial[];
    comparison: PairedComparison | null;
    report: ValidationReport | null;
    decision: ValidationDecision | null;
  }>> {
    const unavailable = await this.available();
    if (unavailable) return unavailable;
    const run = await this.simulations.getRun(runId);
    if (!run) return { status: 'not_found', message: `no simulation run "${runId}"` };
    const [trials, comparison, report, decision] = await Promise.all([
      this.simulations.listTrials(runId),
      this.simulations.getComparison(runId),
      this.simulations.getReport(runId),
      this.simulations.getDecision(runId),
    ]);
    return { status: 'ok', value: { run, trials, comparison, report, decision } };
  }

  /** Cancel stops a run this process is executing; a finished run is not cancellable. */
  async cancel(runId: string): Promise<SimulationResult<SimulationRun>> {
    const unavailable = await this.available();
    if (unavailable) return unavailable;
    const run = await this.simulations.getRun(runId);
    if (!run) return { status: 'not_found', message: `no simulation run "${runId}"` };
    const control = this.#controls.get(runId);
    if (!control) {
      if (run.status === 'completed' || run.status === 'cancelled' || run.status === 'failed') {
        return { status: 'invalid_request', message: `run is ${run.status} and cannot be cancelled` };
      }
      return { status: 'invalid_request', message: 'this run is not executing in this process, so there is nothing to cancel' };
    }
    control.cancel();
    return { status: 'ok', value: { ...run, status: 'cancelled', finished_at: this.#now() } };
  }

  /**
   * Re-run whatever a crashed or interrupted run had not stored. Trial ids are
   * deterministic, so completed trials are reused and nothing is written twice.
   */
  async resume(runId: string): Promise<SimulationResult<{ run: SimulationRun; trials: SimulationTrial[]; comparison: PairedComparison }>> {
    const unavailable = await this.available();
    if (unavailable) return unavailable;
    const run = await this.simulations.getRun(runId);
    if (!run) return { status: 'not_found', message: `no simulation run "${runId}"` };
    if (run.status === 'completed') return { status: 'invalid_request', message: 'the run is already completed' };

    const proposal = await this.store.getProposal(run.proposal_id);
    if (!proposal) return { status: 'not_found', message: `no proposal "${run.proposal_id}"` };
    const parent = await this.evolution.activeParent();
    if (run.parent_organization_version !== parent.version_id) {
      return { status: 'revision_conflict', message: 'the active organization moved since this run; the run is stale', current_revision: parent.revision };
    }

      const finished = await this.simulations.listTrials(runId);
      const control = new SimulationControl();
      this.#controls.set(runId, control);
      let revision = run.revision;
      const sink = {
        onRun: async (next: SimulationRun) => {
          const updated = await this.simulations.updateRun(next, revision);
          if (updated.status === 'ok') revision = updated.value.revision;
        },
        onTrial: async (trial: SimulationTrial) => {
          await this.simulations.recordTrial(trial);
        },
      };
    try {
      const baseline: OrganizationArm = { arm: 'baseline', organization_version: parent.version_id, digest: '', payload: parent.payload };
      const candidate: OrganizationArm = {
        arm: 'candidate',
        organization_version: run.candidate_organization_version,
        digest: run.candidate_digest,
        payload: run.candidate_document,
      };
      const outcome = await runSimulation({
        draft: this.#draftFrom(run),
        baseline,
        candidate,
        executor: new NeuromeshScenarioExecutor(),
        rows: await this.replayRows(),
        control,
        sink,
        resumeTrials: finished,
        now: this.#now,
      });
      await this.simulations.recordComparison(outcome.comparison, this.#now());
      const updated = await this.simulations.updateRun(outcome.run, run.revision);
      return {
        status: 'ok',
        value: { run: updated.status === 'ok' ? updated.value : outcome.run, trials: outcome.trials, comparison: outcome.comparison },
      };
    } catch (error) {
      return { status: 'invalid_request', message: error instanceof Error ? error.message : String(error) };
    } finally {
      this.#controls.delete(runId);
    }
  }

  /**
   * Judge a finished run and advance the proposal to `validated`. The decision is
   * recorded as advice; the P2 authorization gate remains the only next step.
   */
  async validate(runId: string): Promise<SimulationResult<{
    report: ValidationReport;
    decision: ValidationDecision;
    proposal: EvolutionProposal | null;
  }>> {
    const unavailable = await this.available();
    if (unavailable) return unavailable;
    const run = await this.simulations.getRun(runId);
    if (!run) return { status: 'not_found', message: `no simulation run "${runId}"` };

    const existing = await this.simulations.getDecision(runId);
    if (existing) {
      const report = await this.simulations.getReport(runId);
      return { status: 'ok', value: { report: report ?? (await this.simulations.getReport(runId))!, decision: existing, proposal: await this.store.getProposal(run.proposal_id) } };
    }

    if (run.status !== 'completed') {
      return { status: 'incomplete_run', message: `run is ${run.status}; an incomplete run cannot be validated`, run_status: run.status };
    }

    const trials = await this.simulations.listTrials(runId);
    if (trials.length !== run.results.trials) {
      return { status: 'incomplete_run', message: `run stored ${trials.length} of ${run.results.trials} trials`, run_status: run.status };
    }
    const protocol = run.evaluation_protocol ?? protocolDeclaredAt(run.started_at);
    const comparison = (await this.simulations.getComparison(runId)) ?? (await compareRun({ run, trials, protocol }));
    const createdAt = this.#now();
    const { report, decision } = validateRun({ run, comparison, protocol, trials, created_at: createdAt });
    await this.simulations.recordReport(report);
    await this.simulations.recordDecision(decision);

    const proposal = await this.store.getProposal(run.proposal_id);
    let advanced: EvolutionProposal | null = proposal;
    if (proposal && proposal.state === 'simulated') {
      const moved = await this.advance(proposal, 'validated', createdAt, `validation ${report.verdict} from run ${runId}`, [
        { kind: 'mission_evidence', id: report.report_id, mission_id: runId, task_id: null, level: 'executed', quarantined: false, recorded_at: createdAt },
        { kind: 'mission_event', id: decision.decision_id, mission_id: runId, task_id: null, level: 'executed', quarantined: false, recorded_at: createdAt },
      ]);
      advanced = moved.status === 'ok' ? moved.value : proposal;
    }
    return { status: 'ok', value: { report, decision, proposal: advanced } };
  }

  #draftFrom(run: SimulationRun): SimulationRunDraft {
    return {
      run_id: run.run_id,
      proposal_id: run.proposal_id,
      proposal_version: run.proposal_version,
      parent_organization_version: run.parent_organization_version,
      candidate_organization_version: run.candidate_organization_version,
      candidate_digest: run.candidate_digest,
      candidate_document: run.candidate_document,
      scenario_set: run.scenario_set,
      protocol: run.evaluation_protocol,
      evaluator: run.evaluator,
      seed: run.seed,
      concurrency: run.execution.concurrency,
      retries: run.execution.retries,
      timeout_ms: run.execution.timeout_ms,
      started_at: run.started_at,
      revision: run.revision,
    };
  }

  /**
   * Scenarios come from the real evidence in this database plus the real catalog.
   * With no recorded mission, the set is catalog-only — the run says so instead
   * of pretending a mission was replayed.
   */
  async buildScenarios(createdAt: string, limit: number, setId = 'set_neuromesh'): Promise<ScenarioSet> {
    const rows = await this.replayRows();
    const grouped = groupByMission(rows);
    const scenarios = [];
    for (const [missionId, missionRows] of [...grouped.entries()].slice(0, Math.max(1, Math.floor(limit / 2)))) {
      scenarios.push(missionScenario(missionId, missionRows, { split: 'evaluation' }));
    }
    scenarios.push(...teamBenchmarks(createdAt));
    return defineScenarioSet({
      set_id: setId,
      version: 1,
      scenarios,
      created_at: createdAt,
    });
  }

  /** Every replay scenario's rows come from the store, never from a fixture. */
  async replayRows() {
    return readMissionEvidence(this.store.db, { limit: 200 });
  }

  /**
   * One guarded P2 transition. It reuses the accepted aggregate, so a stale
   * proposal revision is a conflict here exactly as it is there.
   */
  private async advance(
    proposal: EvolutionProposal,
    to: EvolutionState,
    at: string,
    reason: string,
    evidence: readonly EvolutionEvidenceRef[],
  ): Promise<SimulationResult<EvolutionProposal>> {
    const aggregate = EvolutionAggregate.open(proposal);
    let transition;
    try {
      transition = await aggregate.transition(
        { to, actor: { kind: 'system', id: 'neuromesh.simulation' }, at, reason, evidence },
        EVOLUTION_POLICY_V1,
      );
    } catch (error) {
      if (!(error instanceof EvolutionError)) throw error;
      if (error.code === 'invalid_transition') return { status: 'conflict', message: error.message };
      return { status: 'invalid_request', message: error.message };
    }
    const appended = await this.store.appendTransition(proposal, transition, proposal.revision);
    if (appended.status === 'revision_conflict') {
      return { status: 'revision_conflict', message: `proposal moved at revision ${appended.current_revision}`, current_revision: appended.current_revision };
    }
    if (appended.status !== 'ok' && appended.status !== 'duplicate') {
      return { status: 'invalid_request', message: `transition "${transition.transition_id}" was not recorded (${appended.status})` };
    }
    return { status: 'ok', value: (await this.store.getProposal(proposal.proposal_id)) ?? proposal };
  }
}
