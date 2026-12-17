/**
 * Durable execution error vocabulary (M2.3).
 *
 * Persistence never throws across its boundary: every operation returns a
 * structured result so a caller can classify a conflict, a replay or a storage
 * failure without catching implementation-specific exceptions.
 */

export const DURABLE_ERROR_CODES = [
  'invalid_input',
  'not_found',
  'revision_conflict',
  'stale_revision',
  'idempotency_conflict',
  'duplicate_event',
  'sequence_gap',
  'lease_conflict',
  'lease_expired',
  'fence_violation',
  'integrity_failure',
  'checkpoint_rejected',
  'recovery_rejected',
  'recovery_conflict',
  'attempts_exhausted',
  'storage_failure',
  'unsupported',
] as const;

export type DurableErrorCode = (typeof DURABLE_ERROR_CODES)[number];

export interface DurableError {
  code: DurableErrorCode;
  message: string;
  details?: Record<string, unknown>;
}

export type DurableResult<T> = { ok: true; value: T } | { ok: false; error: DurableError };

export function durableError(
  code: DurableErrorCode,
  message: string,
  details?: Record<string, unknown>,
): DurableError {
  return details === undefined ? { code, message } : { code, message, details };
}

export function ok<T>(value: T): DurableResult<T> {
  return { ok: true, value };
}

export function fail<T>(code: DurableErrorCode, message: string, details?: Record<string, unknown>): DurableResult<T> {
  return { ok: false, error: durableError(code, message, details) };
}

export function unwrapOrThrow<T>(result: DurableResult<T>): T {
  if (!result.ok) {
    const error = new Error(`${result.error.code}: ${result.error.message}`);
    (error as Error & { durable?: DurableError }).durable = result.error;
    throw error;
  }
  return result.value;
}
