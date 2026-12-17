/**
 * Storm Connect — evidence-based verification (Phase 3B).
 *
 * The ladder is a claim about evidence, so every row here carries what was
 * observed and when. Two rules keep display honest:
 *
 *   - only a real execution may promote a capability above `documented`
 *     (`applyExecutionEvidence` in capabilities.ts owns that transition);
 *   - evidence goes stale. `effectiveVerification` downgrades an expired
 *     `verified`/`tested` row to `configured` instead of showing yesterday's
 *     success as today's status.
 *
 * History is append-only (`connect_capability_verifications`), so a
 * capability's past is inspectable rather than overwritten.
 */

import type { CapabilityVerificationStatus } from './contracts';

export type VerificationSource = 'execution' | 'recovery' | 'health' | 'discovery';

export interface VerificationRecord {
  connection_id: string;
  owner_id: string;
  capability_id: string;
  verification_status: CapabilityVerificationStatus;
  source: VerificationSource;
  evidence: string;
  /** ISO timestamp of the observation. */
  verified_at: string;
}

const RANK: CapabilityVerificationStatus[] = [
  'discovered',
  'documented',
  'configured',
  'tested',
  'verified',
  'unavailable',
];

export function verificationRank(status: CapabilityVerificationStatus): number {
  return RANK.indexOf(status);
}

/** How long each rung's evidence stays true. `null` = no expiry. */
export const EVIDENCE_TTL_MS: Partial<Record<CapabilityVerificationStatus, number>> = {
  tested: 24 * 60 * 60 * 1000,
  verified: 7 * 24 * 60 * 60 * 1000,
};

export interface EffectiveVerification {
  status: CapabilityVerificationStatus;
  stale: boolean;
  /** The recorded rung before staleness was applied. */
  recorded: CapabilityVerificationStatus;
  verified_at: string | null;
  age_ms: number | null;
  reason: string;
}

/**
 * Applies staleness. A stale high rung is reported as `configured`: we know
 * the connection is set up, not that the capability works today.
 */
export function effectiveVerification(
  record: Pick<VerificationRecord, 'verification_status' | 'verified_at'> | null | undefined,
  options: { now?: number; ttlMs?: Partial<Record<CapabilityVerificationStatus, number>> } = {},
): EffectiveVerification {
  if (!record) {
    return {
      status: 'discovered',
      stale: false,
      recorded: 'discovered',
      verified_at: null,
      age_ms: null,
      reason: 'no verification evidence yet',
    };
  }
  const now = options.now ?? Date.now();
  const at = Date.parse(record.verified_at);
  const age = Number.isFinite(at) ? Math.max(0, now - at) : null;
  const ttl = (options.ttlMs ?? EVIDENCE_TTL_MS)[record.verification_status] ?? null;
  if (ttl !== null && age !== null && age > ttl) {
    const downgraded: CapabilityVerificationStatus =
      record.verification_status === 'verified' || record.verification_status === 'tested' ? 'configured' : record.verification_status;
    return {
      status: downgraded,
      stale: true,
      recorded: record.verification_status,
      verified_at: record.verified_at,
      age_ms: age,
      reason: `evidence for '${record.verification_status}' is older than ${Math.round(ttl / 1000)}s`,
    };
  }
  return {
    status: record.verification_status,
    stale: false,
    recorded: record.verification_status,
    verified_at: record.verified_at,
    age_ms: age,
    reason: 'evidence is current',
  };
}

/** A capability may only move up the ladder on executed evidence. */
export function mayPromote(from: CapabilityVerificationStatus, to: CapabilityVerificationStatus, source: VerificationSource): boolean {
  if (source !== 'execution' && source !== 'recovery') return verificationRank(to) <= verificationRank(from);
  if (to === 'unavailable') return true;
  return verificationRank(to) > verificationRank(from);
}

export interface VerificationDb {
  prepare(sql: string): {
    bind(...args: unknown[]): {
      run(): Promise<unknown>;
      all<T = unknown>(): Promise<{ results?: T[] }>;
      first<T = unknown>(): Promise<T | null>;
    };
  };
}

interface VerificationRow {
  connection_id: string;
  owner_id: string;
  capability_id: string;
  verification_status: string;
  evidence: string | null;
  verified_at: string;
}

function toRecord(row: VerificationRow, source: VerificationSource = 'execution'): VerificationRecord {
  return {
    connection_id: row.connection_id,
    owner_id: row.owner_id,
    capability_id: row.capability_id,
    verification_status: row.verification_status as CapabilityVerificationStatus,
    source,
    evidence: row.evidence ?? '',
    verified_at: row.verified_at,
  };
}

/** Append-only evidence history for capabilities. */
export class VerificationLog {
  constructor(private readonly db: VerificationDb) {}

  async append(record: VerificationRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO connect_capability_verifications
           (connection_id, owner_id, capability_id, verification_status, evidence, verified_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        record.connection_id,
        record.owner_id,
        record.capability_id,
        record.verification_status,
        record.evidence.slice(0, 1000),
        record.verified_at,
      )
      .run();
  }

  async history(ownerId: string, connectionId: string, capabilityId: string, limit = 20): Promise<VerificationRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT connection_id, owner_id, capability_id, verification_status, evidence, verified_at
           FROM connect_capability_verifications
          WHERE owner_id = ? AND connection_id = ? AND capability_id = ?
          ORDER BY verified_at DESC, id DESC
          LIMIT ?`,
      )
      .bind(ownerId, connectionId, capabilityId, Math.max(1, Math.min(limit, 100)))
      .all<VerificationRow>();
    return (results ?? []).map((row) => toRecord(row));
  }

  async latest(ownerId: string, connectionId: string, capabilityId: string): Promise<VerificationRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT connection_id, owner_id, capability_id, verification_status, evidence, verified_at
           FROM connect_capability_verifications
          WHERE owner_id = ? AND connection_id = ? AND capability_id = ?
          ORDER BY verified_at DESC, id DESC
          LIMIT 1`,
      )
      .bind(ownerId, connectionId, capabilityId)
      .first<VerificationRow>();
    return row ? toRecord(row) : null;
  }
}
