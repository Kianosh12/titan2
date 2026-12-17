/**
 * Mission revision and idempotency rules (M2.3).
 *
 * The revision is the single concurrency control for mission progress. A commit
 * states the revision it observed; the backend accepts it only if that is still
 * the current one. There is no last-write-wins path for critical state.
 */

import type { IdempotencyClassification, IdempotencyRecord, MissionSnapshot } from './contracts.js';
import { durableError } from './errors.js';
import type { DurableError } from './errors.js';

export function nextRevision(current: number): number {
  if (!Number.isInteger(current) || current < 0) throw new Error(`nextRevision: invalid revision ${current}`);
  return current + 1;
}

export interface RevisionCheck {
  ok: boolean;
  error: DurableError | null;
}

export function checkExpectedRevision(mission: MissionSnapshot | null, expected: number): RevisionCheck {
  if (mission === null) {
    return { ok: false, error: durableError('not_found', 'mission does not exist') };
  }
  if (!Number.isInteger(expected) || expected < 0) {
    return { ok: false, error: durableError('invalid_input', `expected revision ${expected} is not a revision`) };
  }
  if (mission.revision !== expected) {
    return {
      ok: false,
      error: durableError('stale_revision', `expected revision ${expected}, mission is at ${mission.revision}`, {
        expected,
        actual: mission.revision,
      }),
    };
  }
  return { ok: true, error: null };
}

/**
 * Same logical operation, same payload => replay. Same key, different payload
 * => the caller is presenting a different operation under an existing identity,
 * which is a contract violation, never a silent overwrite.
 */
export function classifyIdempotency(
  existing: IdempotencyRecord | null,
  payloadDigest: string,
): IdempotencyClassification {
  if (existing === null) return 'fresh';
  return existing.payload_digest === payloadDigest ? 'replay' : 'invariant_violation';
}
