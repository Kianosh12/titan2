/**
 * Stage 5 P3 — simulation persistence.
 *
 * One repository on the existing D1 database, next to the P2 evolution store and
 * with the same conventions: a guard before every write, a deterministic primary
 * key, and a `migration_not_applied` outcome instead of a raw D1 error when
 * 0014 has not been applied here.
 *
 * Trials are keyed by `(run, scenario, arm)`, so replaying a run that crashed
 * writes the same rows again rather than a second result set.
 */
import type { PairedComparison, SimulationRun, SimulationTrial, ValidationDecision, ValidationReport } from '../../../../neuromesh/src/simulation/index.js';
import type { D1DatabaseLike } from './evolution-store.js';

export type SimulationStoreOutcome<T> =
  | { status: 'ok'; value: T }
  | { status: 'duplicate'; value: T }
  | { status: 'migration_not_applied' }
  | { status: 'revision_conflict'; current_revision: number }
  | { status: 'not_found' };

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || raw.length === 0) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class SimulationStore {
  constructor(readonly db: D1DatabaseLike) {}

  /** Whether migration 0014 has been applied here. Read-only, never creates. */
  async available(): Promise<boolean> {
    try {
      const row = await this.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'neuromesh_simulation_runs'")
        .bind()
        .first<{ name: string }>();
      return row !== null;
    } catch {
      return false;
    }
  }

  async saveRun(run: SimulationRun): Promise<SimulationStoreOutcome<SimulationRun>> {
    if (!(await this.available())) return { status: 'migration_not_applied' };
    const result = await this.db
      .prepare(`INSERT OR IGNORE INTO neuromesh_simulation_runs
        (run_id, proposal_id, proposal_version, status, seed, scenario_set_digest, evaluation_protocol_digest,
         candidate_digest, reproducible, revision, payload, started_at, finished_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(
        run.run_id,
        run.proposal_id,
        run.proposal_version,
        run.status,
        run.seed,
        run.scenario_set_digest,
        run.evaluation_protocol_digest,
        run.candidate_digest,
        run.reproducible ? 1 : 0,
        run.revision,
        JSON.stringify(run),
        run.started_at,
        run.finished_at,
        run.finished_at ?? run.started_at,
      )
      .run();
    const changes = Number((result as { meta?: { changes?: number } } | null)?.meta?.changes ?? 0);
    return { status: changes === 0 ? 'duplicate' : 'ok', value: run };
  }

  /**
   * Advance a run exactly once per revision. A stale writer gets a conflict back
   * rather than overwriting a newer status.
   */
  async updateRun(run: SimulationRun, expectedRevision: number): Promise<SimulationStoreOutcome<SimulationRun>> {
    if (!(await this.available())) return { status: 'migration_not_applied' };
    const updated = { ...run, revision: expectedRevision + 1 };
    const guarded = await this.db
      .prepare(`UPDATE neuromesh_simulation_runs
        SET status = ?, reproducible = ?, revision = revision + 1, payload = ?, finished_at = ?, updated_at = ?
        WHERE run_id = ? AND revision = ?
        RETURNING revision`)
      .bind(
        updated.status,
        updated.reproducible ? 1 : 0,
        JSON.stringify(updated),
        updated.finished_at,
        updated.finished_at ?? updated.started_at,
        run.run_id,
        expectedRevision,
      )
      .all<{ revision: number }>();
    const rows = guarded.results ?? [];
    if (rows.length === 0) {
      const current = await this.db
        .prepare('SELECT revision FROM neuromesh_simulation_runs WHERE run_id = ?')
        .bind(run.run_id)
        .first<{ revision: number }>();
      return { status: 'revision_conflict', current_revision: current?.revision ?? -1 };
    }
    return { status: 'ok', value: updated };
  }

  async getRun(runId: string): Promise<SimulationRun | null> {
    const row = await this.db
      .prepare('SELECT payload FROM neuromesh_simulation_runs WHERE run_id = ?')
      .bind(runId)
      .first<{ payload: string }>();
    return row ? parseJson<SimulationRun | null>(row.payload, null) : null;
  }

  async listRuns(input: { proposal_id?: string; status?: SimulationRun['status']; limit?: number } = {}): Promise<SimulationRun[]> {
    const limit = Math.min(Math.max(input.limit ?? 25, 1), 100);
    const clauses: string[] = [];
    const bindings: unknown[] = [];
    if (input.proposal_id) {
      clauses.push('proposal_id = ?');
      bindings.push(input.proposal_id);
    }
    if (input.status) {
      clauses.push('status = ?');
      bindings.push(input.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await this.db
      .prepare(`SELECT payload FROM neuromesh_simulation_runs ${where} ORDER BY started_at DESC, run_id DESC LIMIT ?`)
      .bind(...bindings, limit)
      .all<{ payload: string }>();
    return (rows.results ?? []).map((row) => parseJson<SimulationRun | null>(row.payload, null)).filter((run): run is SimulationRun => run !== null);
  }

  /** Idempotent: a trial id already stored is a duplicate, not a second result. */
  async recordTrial(trial: SimulationTrial): Promise<SimulationStoreOutcome<SimulationTrial>> {
    if (!(await this.available())) return { status: 'migration_not_applied' };
    const result = await this.db
      .prepare(`INSERT OR IGNORE INTO neuromesh_simulation_trials
        (trial_id, run_id, scenario_id, arm, status, execution_kind, payload, recorded_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(
        trial.trial_id,
        trial.run_id,
        trial.scenario_id,
        trial.arm,
        trial.status,
        trial.execution_kind,
        JSON.stringify(trial),
        trial.finished_at ?? trial.started_at,
      )
      .run();
    const changes = Number((result as { meta?: { changes?: number } } | null)?.meta?.changes ?? 0);
    return { status: changes === 0 ? 'duplicate' : 'ok', value: trial };
  }

  async listTrials(runId: string): Promise<SimulationTrial[]> {
    const rows = await this.db
      .prepare('SELECT payload FROM neuromesh_simulation_trials WHERE run_id = ? ORDER BY trial_id ASC')
      .bind(runId)
      .all<{ payload: string }>();
    return (rows.results ?? []).map((row) => parseJson<SimulationTrial | null>(row.payload, null)).filter((trial): trial is SimulationTrial => trial !== null);
  }

  async recordComparison(comparison: PairedComparison, createdAt: string): Promise<SimulationStoreOutcome<PairedComparison>> {
    if (!(await this.available())) return { status: 'migration_not_applied' };
    const result = await this.db
      .prepare(`INSERT OR IGNORE INTO neuromesh_simulation_comparisons (comparison_id, run_id, payload, created_at)
        VALUES (?, ?, ?, ?)`)
      .bind(comparison.comparison_id, comparison.run_id, JSON.stringify(comparison), createdAt)
      .run();
    const changes = Number((result as { meta?: { changes?: number } } | null)?.meta?.changes ?? 0);
    return { status: changes === 0 ? 'duplicate' : 'ok', value: comparison };
  }

  async getComparison(runId: string): Promise<PairedComparison | null> {
    const row = await this.db
      .prepare('SELECT payload FROM neuromesh_simulation_comparisons WHERE run_id = ? ORDER BY created_at DESC LIMIT 1')
      .bind(runId)
      .first<{ payload: string }>();
    return row ? parseJson<PairedComparison | null>(row.payload, null) : null;
  }

  async recordReport(report: ValidationReport): Promise<SimulationStoreOutcome<ValidationReport>> {
    if (!(await this.available())) return { status: 'migration_not_applied' };
    const result = await this.db
      .prepare(`INSERT OR IGNORE INTO neuromesh_simulation_reports (report_id, run_id, proposal_id, verdict, payload, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(report.report_id, report.run_id, report.proposal_id, report.verdict, JSON.stringify(report), report.created_at)
      .run();
    const changes = Number((result as { meta?: { changes?: number } } | null)?.meta?.changes ?? 0);
    return { status: changes === 0 ? 'duplicate' : 'ok', value: report };
  }

  async getReport(runId: string): Promise<ValidationReport | null> {
    const row = await this.db
      .prepare('SELECT payload FROM neuromesh_simulation_reports WHERE run_id = ? ORDER BY created_at DESC LIMIT 1')
      .bind(runId)
      .first<{ payload: string }>();
    return row ? parseJson<ValidationReport | null>(row.payload, null) : null;
  }

  /** The decision is a record, never a command: `activates` is stored as 0. */
  async recordDecision(decision: ValidationDecision): Promise<SimulationStoreOutcome<ValidationDecision>> {
    if (!(await this.available())) return { status: 'migration_not_applied' };
    const result = await this.db
      .prepare(`INSERT OR IGNORE INTO neuromesh_simulation_decisions (decision_id, run_id, proposal_id, outcome, activates, payload, created_at)
        VALUES (?, ?, ?, ?, 0, ?, ?)`)
      .bind(decision.decision_id, decision.run_id, decision.proposal_id, decision.outcome, JSON.stringify(decision), decision.created_at)
      .run();
    const changes = Number((result as { meta?: { changes?: number } } | null)?.meta?.changes ?? 0);
    return { status: changes === 0 ? 'duplicate' : 'ok', value: decision };
  }

  async getDecision(runId: string): Promise<ValidationDecision | null> {
    const row = await this.db
      .prepare('SELECT payload FROM neuromesh_simulation_decisions WHERE run_id = ? ORDER BY created_at DESC LIMIT 1')
      .bind(runId)
      .first<{ payload: string }>();
    return row ? parseJson<ValidationDecision | null>(row.payload, null) : null;
  }
}
