/**
 * Stage 5 P2 — evolution persistence.
 *
 * One repository for the control plane on the existing D1 database. It adds no
 * second event store and no second state machine: a proposal's state is the
 * guarded column here, and every step is also appended as a transition row, so
 * the lineage can be replayed from bytes rather than trusted from memory.
 *
 * Two invariants the store enforces in SQL, not in callers:
 *
 * - a transition is applied by `UPDATE ... WHERE revision = ? AND state = ?
 *   RETURNING revision`, so two competing writers cannot both advance it;
 * - a transition id is its idempotency key. A duplicate delivery finds the
 *   stored row and changes nothing.
 */
import type {
  EvolutionDecision,
  EvolutionDiagnosis,
  EvolutionLineage,
  EvolutionProposal,
  EvolutionState,
  EvolutionTransition,
  ProposalComparison,
} from '../../../../neuromesh/src/evolution/index.js';
import { OPEN_PROPOSAL_STATES } from '../../../../neuromesh/src/evolution/index.js';

export interface D1StatementLike {
  bind(...values: unknown[]): D1BoundStatementLike;
}

export interface D1BoundStatementLike {
  first<T = unknown>(): Promise<T | null>;
  all<T = unknown>(): Promise<{ results?: T[] }>;
  run(): Promise<unknown>;
}

export interface D1DatabaseLike {
  prepare(sql: string): D1StatementLike;
  batch(statements: D1BoundStatementLike[]): Promise<unknown[]>;
}

export type StoreOutcome<T> =
  | { status: 'ok'; value: T }
  | { status: 'duplicate'; value: T }
  | { status: 'revision_conflict'; current_revision: number; current_state: EvolutionState | null }
  | { status: 'parent_version_conflict'; expected: string; actual: string }
  | { status: 'not_found' }
  | { status: 'migration_not_applied' };

interface ProposalRow {
  proposal_id: string;
  diagnosis_id: string;
  proposal_version: number;
  state: EvolutionState;
  parent_organization_version: string;
  kind: string;
  risk: string;
  structural: number;
  revision: number;
  payload: string;
  created_at: string;
  updated_at: string;
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || raw.length === 0) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class EvolutionStore {
  constructor(readonly db: D1DatabaseLike) {}

  /** Whether migration 0013 has been applied here. Read-only, never creates. */
  async available(): Promise<boolean> {
    try {
      const row = await this.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'neuromesh_evolution_proposals'")
        .bind()
        .first<{ name: string }>();
      return row !== null;
    } catch {
      return false;
    }
  }

  async saveDiagnosis(diagnosis: EvolutionDiagnosis): Promise<StoreOutcome<EvolutionDiagnosis>> {
    if (!(await this.available())) return { status: 'migration_not_applied' };
    const result = await this.db
      .prepare(`INSERT OR IGNORE INTO neuromesh_evolution_diagnoses
        (diagnosis_id, status, kind, subject_kind, subject_id, confidence, payload, diagnosed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(
        diagnosis.diagnosis_id,
        diagnosis.status,
        diagnosis.kind,
        diagnosis.subject.kind,
        diagnosis.subject.id,
        diagnosis.confidence.score,
        JSON.stringify(diagnosis),
        diagnosis.diagnosed_at,
      )
      .run();
    const changes = Number((result as { meta?: { changes?: number } } | null)?.meta?.changes ?? 0);
    return { status: changes === 0 ? 'duplicate' : 'ok', value: diagnosis };
  }

  async getDiagnosis(diagnosisId: string): Promise<EvolutionDiagnosis | null> {
    const row = await this.db
      .prepare('SELECT payload FROM neuromesh_evolution_diagnoses WHERE diagnosis_id = ?')
      .bind(diagnosisId)
      .first<{ payload: string }>();
    return row ? parseJson<EvolutionDiagnosis | null>(row.payload, null) : null;
  }

  async listDiagnoses(limit = 50): Promise<EvolutionDiagnosis[]> {
    const rows = await this.db
      .prepare('SELECT payload FROM neuromesh_evolution_diagnoses ORDER BY diagnosed_at DESC, diagnosis_id DESC LIMIT ?')
      .bind(limit)
      .all<{ payload: string }>();
    return (rows.results ?? []).map((row) => parseJson<EvolutionDiagnosis | null>(row.payload, null)).filter((value): value is EvolutionDiagnosis => value !== null);
  }

  /**
   * Record a proposal. The parent version is checked against the caller's
   * expectation *before* the insert: a proposal computed against a different
   * organization is a conflict, never a silent overwrite.
   */
  async recordProposal(proposal: EvolutionProposal, expectedParent: string): Promise<StoreOutcome<EvolutionProposal>> {
    if (!(await this.available())) return { status: 'migration_not_applied' };
    const existing = await this.getProposal(proposal.proposal_id);
    if (existing) {
      if (existing.parent_organization_version !== expectedParent) {
        return { status: 'parent_version_conflict', expected: expectedParent, actual: existing.parent_organization_version };
      }
      return { status: 'duplicate', value: existing };
    }
    if (proposal.parent_organization_version !== expectedParent) {
      return { status: 'parent_version_conflict', expected: expectedParent, actual: proposal.parent_organization_version };
    }
    const structural = proposal.structural_diff.structural ? 1 : 0;
    await this.db
      .prepare(`INSERT INTO neuromesh_evolution_proposals
        (proposal_id, diagnosis_id, proposal_version, state, parent_organization_version, kind, risk, structural, revision, payload, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(
        proposal.proposal_id,
        proposal.diagnosis_id,
        proposal.version,
        proposal.state,
        proposal.parent_organization_version,
        proposal.kind,
        proposal.risk,
        structural,
        proposal.revision,
        JSON.stringify(proposal),
        proposal.created_at,
        proposal.updated_at,
      )
      .run();
    return { status: 'ok', value: proposal };
  }

  async getProposal(proposalId: string): Promise<EvolutionProposal | null> {
    const row = await this.db
      .prepare('SELECT * FROM neuromesh_evolution_proposals WHERE proposal_id = ?')
      .bind(proposalId)
      .first<ProposalRow>();
    if (!row) return null;
    return parseJson<EvolutionProposal | null>(row.payload, null);
  }

  async listProposals(input?: { diagnosis_id?: string; state?: EvolutionState; limit?: number }): Promise<EvolutionProposal[]> {
    const where: string[] = [];
    const bindings: unknown[] = [];
    if (input?.diagnosis_id) {
      where.push('diagnosis_id = ?');
      bindings.push(input.diagnosis_id);
    }
    if (input?.state) {
      where.push('state = ?');
      bindings.push(input.state);
    }
    const sql = `SELECT payload FROM neuromesh_evolution_proposals ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY created_at DESC, proposal_id DESC LIMIT ?`;
    const rows = await this.db.prepare(sql).bind(...bindings, input?.limit ?? 100).all<{ payload: string }>();
    return (rows.results ?? []).map((row) => parseJson<EvolutionProposal | null>(row.payload, null)).filter((value): value is EvolutionProposal => value !== null);
  }

  /**
   * Apply one transition: guarded on the revision the caller read *and* on the
   * state it expects. A null result is a conflict, never a silent second write.
   */
  async appendTransition(
    proposal: EvolutionProposal,
    transition: EvolutionTransition,
    expectedRevision: number,
  ): Promise<StoreOutcome<EvolutionTransition>> {
    if (!(await this.available())) return { status: 'migration_not_applied' };
    const duplicate = await this.db
      .prepare('SELECT payload FROM neuromesh_evolution_transitions WHERE transition_id = ?')
      .bind(transition.transition_id)
      .first<{ payload: string }>();
    if (duplicate) return { status: 'duplicate', value: parseJson<EvolutionTransition>(duplicate.payload, transition) };

    const updated = { ...proposal, state: transition.to, revision: expectedRevision + 1, updated_at: transition.at };
    const guarded = await this.db
      .prepare(`UPDATE neuromesh_evolution_proposals
        SET state = ?, revision = revision + 1, payload = ?, updated_at = ?
        WHERE proposal_id = ? AND revision = ? AND state = ?
        RETURNING revision`)
      .bind(transition.to, JSON.stringify(updated), transition.at, proposal.proposal_id, expectedRevision, transition.from)
      .all<{ revision: number }>();
    const rows = guarded.results ?? [];
    if (rows.length === 0) {
      const current = await this.db
        .prepare('SELECT revision, state FROM neuromesh_evolution_proposals WHERE proposal_id = ?')
        .bind(proposal.proposal_id)
        .first<{ revision: number; state: EvolutionState }>();
      return { status: 'revision_conflict', current_revision: current?.revision ?? -1, current_state: current?.state ?? null };
    }
    await this.db
      .prepare(`INSERT INTO neuromesh_evolution_transitions
        (transition_id, proposal_id, proposal_version, from_state, to_state, actor_kind, actor_id, at, reason, evidence, parent_organization_version, payload)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(
        transition.transition_id,
        transition.proposal_id,
        transition.proposal_version,
        transition.from,
        transition.to,
        transition.actor.kind,
        transition.actor.id,
        transition.at,
        transition.reason,
        JSON.stringify(transition.evidence),
        transition.parent_organization_version,
        JSON.stringify(transition),
      )
      .run();
    return { status: 'ok', value: transition };
  }

  async listTransitions(proposalId: string): Promise<EvolutionTransition[]> {
    const rows = await this.db
      .prepare('SELECT payload FROM neuromesh_evolution_transitions WHERE proposal_id = ? ORDER BY rowid ASC')
      .bind(proposalId)
      .all<{ payload: string }>();
    return (rows.results ?? []).map((row) => parseJson<EvolutionTransition | null>(row.payload, null)).filter((value): value is EvolutionTransition => value !== null);
  }

  async recordDecision(decision: EvolutionDecision): Promise<StoreOutcome<EvolutionDecision>> {
    if (!(await this.available())) return { status: 'migration_not_applied' };
    const result = await this.db
      .prepare(`INSERT OR IGNORE INTO neuromesh_evolution_decisions
        (decision_id, proposal_id, proposal_version, decision, actor_kind, actor_id, grant_scope, reason, evidence, decided_at, payload)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(
        decision.decision_id,
        decision.proposal_id,
        decision.proposal_version,
        decision.decision,
        decision.actor.kind,
        decision.actor.id,
        decision.grant?.scope ?? null,
        decision.reason,
        JSON.stringify(decision.evidence),
        decision.decided_at,
        JSON.stringify(decision),
      )
      .run();
    const changes = Number((result as { meta?: { changes?: number } } | null)?.meta?.changes ?? 0);
    return { status: changes === 0 ? 'duplicate' : 'ok', value: decision };
  }

  async listDecisions(proposalId: string): Promise<EvolutionDecision[]> {
    const rows = await this.db
      .prepare('SELECT payload FROM neuromesh_evolution_decisions WHERE proposal_id = ? ORDER BY rowid ASC')
      .bind(proposalId)
      .all<{ payload: string }>();
    return (rows.results ?? []).map((row) => parseJson<EvolutionDecision | null>(row.payload, null)).filter((value): value is EvolutionDecision => value !== null);
  }

  async saveComparison(comparison: ProposalComparison): Promise<StoreOutcome<ProposalComparison>> {
    if (!(await this.available())) return { status: 'migration_not_applied' };
    const result = await this.db
      .prepare(`INSERT OR IGNORE INTO neuromesh_evolution_comparisons
        (comparison_id, diagnosis_id, recommended_proposal_id, payload, compared_at)
        VALUES (?, ?, ?, ?, ?)`)
      .bind(
        comparison.comparison_id,
        comparison.diagnosis_id,
        comparison.recommended_proposal_id,
        JSON.stringify(comparison),
        comparison.compared_at,
      )
      .run();
    const changes = Number((result as { meta?: { changes?: number } } | null)?.meta?.changes ?? 0);
    return { status: changes === 0 ? 'duplicate' : 'ok', value: comparison };
  }

  async getComparison(comparisonId: string): Promise<ProposalComparison | null> {
    const row = await this.db
      .prepare('SELECT payload FROM neuromesh_evolution_comparisons WHERE comparison_id = ?')
      .bind(comparisonId)
      .first<{ payload: string }>();
    return row ? parseJson<ProposalComparison | null>(row.payload, null) : null;
  }

  /**
   * Supersede every open proposal of a diagnosis except `keep`. Each move is a
   * guarded update; a proposal already advanced by another writer is reported
   * rather than forced.
   */
  async supersedeOpen(
    diagnosisId: string,
    keep: readonly string[],
    input: { at: string; reason: (proposal: EvolutionProposal) => string },
  ): Promise<{ superseded: string[]; conflicts: string[] }> {
    const superseded: string[] = [];
    const conflicts: string[] = [];
    const proposals = await this.listProposals({ diagnosis_id: diagnosisId, limit: 200 });
    for (const proposal of proposals) {
      if (keep.includes(proposal.proposal_id)) continue;
      if (!OPEN_PROPOSAL_STATES.includes(proposal.state)) continue;
      const transition: EvolutionTransition = {
        transition_id: `evt_supersede_${proposal.proposal_id}_${[...keep].sort().join('_')}`,
        proposal_id: proposal.proposal_id,
        proposal_version: proposal.version,
        from: proposal.state,
        to: 'superseded',
        actor: { kind: 'system', id: 'evolution-control-plane' },
        at: input.at,
        reason: input.reason(proposal),
        evidence: [...proposal.evidence],
        parent_organization_version: proposal.parent_organization_version,
      };
      const outcome = await this.appendTransition(proposal, transition, proposal.revision);
      if (outcome.status === 'ok' || outcome.status === 'duplicate') superseded.push(proposal.proposal_id);
      else conflicts.push(proposal.proposal_id);
    }
    return { superseded, conflicts };
  }

  /**
   * Rebuild a proposal's audit view from bytes: transitions replayed in order,
   * decisions attached, lineage naming what it replaced.
   */
  async lineage(proposalId: string): Promise<EvolutionLineage | null> {
    const proposal = await this.getProposal(proposalId);
    if (!proposal) return null;
    const [transitions, decisions] = await Promise.all([
      this.listTransitions(proposalId),
      this.listDecisions(proposalId),
    ]);
    const supersededBy = transitions.find((transition) => transition.to === 'superseded')?.reason ?? null;
    const supersededMatch = supersededBy === null ? null : /(prop_[A-Za-z0-9_]+)/.exec(supersededBy)?.[1] ?? null;
    return {
      proposal_id: proposalId,
      diagnosis_id: proposal.diagnosis_id,
      parent_organization_version: proposal.parent_organization_version,
      supersedes: null,
      superseded_by: supersededMatch,
      observation_ids: [],
      transitions,
      decisions,
      state: proposal.state,
    };
  }
}
