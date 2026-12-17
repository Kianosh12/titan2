/**
 * Storm Connect — operational lifecycle (Phase 3A).
 *
 * `connect_connections.status` remains the single persisted source of truth
 * (`pending | connected | expired | disabled | error`). Everything in this file
 * is a pure function over that status plus the evidence row in
 * `connect_health_state`:
 *
 *  - which transitions between persisted statuses are legal (and idempotent),
 *  - which operational state an observer would derive (discovering,
 *    auth_required, testing, degraded, recovering, ready, unconfigured),
 *  - how a real failure is classified and whether a bounded retry applies,
 *  - whether an expiry can be claimed proactively from provider metadata.
 *
 * Nothing here is stored as a second status, and no state is invented: an
 * operational state is only reported from evidence that some check produced.
 */

import { ConnectError, type ConnectionStatus } from './contracts';

export type OperationalState =
  | 'unconfigured'
  | 'discovering'
  | 'auth_required'
  | 'testing'
  | 'degraded'
  | 'recovering'
  | 'ready';

export type FailureKind =
  | 'authentication'
  | 'authorization'
  | 'network'
  | 'rate_limit'
  | 'configuration'
  | 'unknown';

/** Read model of one `connect_health_state` row. */
export interface HealthSnapshot {
  last_checked_at: string | null;
  last_ok_at: string | null;
  failure_kind: FailureKind | null;
  retryable: boolean;
  consecutive_failures: number;
  expiry_source: string | null;
}

export const EMPTY_HEALTH: HealthSnapshot = {
  last_checked_at: null,
  last_ok_at: null,
  failure_kind: null,
  retryable: false,
  consecutive_failures: 0,
  expiry_source: null,
};

/**
 * Legal persisted transitions.
 *
 *  - a failure is always recordable (`error` from any state) — hiding a real
 *    failure would be worse than the transition;
 *  - `disabled` can be entered at any time and only left through `pending`,
 *    so a stopped connection never jumps straight back to `connected`;
 *  - `connected` is only reachable from a state that has been re-checked
 *    (`pending`, `expired`, `error`) or is already `connected`;
 *  - self-transitions are idempotent writes.
 */
const ALLOWED_TRANSITIONS: Record<ConnectionStatus, readonly ConnectionStatus[]> = {
  pending: ['pending', 'connected', 'expired', 'error', 'disabled'],
  connected: ['connected', 'pending', 'expired', 'error', 'disabled'],
  expired: ['expired', 'pending', 'connected', 'error', 'disabled'],
  error: ['error', 'pending', 'connected', 'expired', 'disabled'],
  disabled: ['disabled', 'pending'],
};

export function canTransition(from: ConnectionStatus, to: ConnectionStatus): boolean {
  if (from === to) return true;
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

export function assertTransition(from: ConnectionStatus, to: ConnectionStatus): void {
  if (canTransition(from, to)) return;
  throw new ConnectError(
    'invalid_transition',
    `connection status cannot move from '${from}' to '${to}'`,
    409,
  );
}

/** Persisted terminal state: only an explicit enable (`pending`) leaves it. */
export function isTerminal(status: ConnectionStatus): boolean {
  return status === 'disabled';
}

/** A live operation the caller is performing right now (never persisted). */
export type ActivePhase = 'discovering' | 'testing' | 'recovering';

/**
 * Derives what an observer may truthfully call the connection's state.
 * A phase only overrides while that operation is actually running.
 */
export function deriveOperationalState(
  status: ConnectionStatus,
  health: HealthSnapshot | null | undefined,
  phase?: ActivePhase,
): OperationalState {
  if (status === 'disabled') return 'unconfigured';
  if (phase === 'discovering') return 'discovering';
  if (phase === 'testing') return 'testing';
  if (phase === 'recovering') return 'recovering';
  if (status === 'connected') return 'ready';
  if (status === 'expired') return 'auth_required';

  const kind = health?.failure_kind ?? null;
  if (kind === 'authentication' || kind === 'authorization') return 'auth_required';

  if (status === 'pending') {
    if (!health?.last_checked_at) return 'unconfigured';
    return kind || (health.consecutive_failures ?? 0) > 0 ? 'recovering' : 'testing';
  }

  // status === 'error'
  return health?.retryable ? 'recovering' : 'degraded';
}

export interface FailureEvidence {
  /** ConnectError code, when the failure came from our own stack. */
  code?: string;
  /** HTTP status of the provider response, when there was one. */
  httpStatus?: number;
  message?: string;
  name?: string;
  details?: Record<string, unknown>;
}

const AUTH_CODES = new Set(['vault_decrypt_failed', 'needs_approval']);
const AUTHORIZATION_CODES = new Set(['forbidden']);
const CONFIGURATION_CODES = new Set([
  'invalid_request',
  'vault_unavailable',
  'connection_not_ready',
  'unknown_capability',
  'connector_not_registered',
  'unknown_connector',
  'connector_contract',
  'refresh_not_supported',
  'invalid_transition',
  'duplicate_connector',
]);

function httpKind(status: number): FailureKind | null {
  if (status === 401) return 'authentication';
  if (status === 403) return 'authorization';
  if (status === 429) return 'rate_limit';
  if (status === 408) return 'network';
  if (status >= 500 && status <= 599) return 'network';
  if (status === 400 || status === 404 || status === 422) return 'configuration';
  return null;
}

/**
 * Classifies a real failure. HTTP status and our own error codes win over
 * message text; text is the last resort and never yields a stronger claim
 * than 'unknown'.
 */
export function classifyFailure(evidence: FailureEvidence): FailureKind {
  const code = evidence.code;
  // A specific code from our own stack is more precise than the HTTP status we
  // wrapped it in (a provider 401 becomes connector_error/502 on the way out).
  if (code && code !== 'connector_error' && code !== 'unavailable') {
    if (AUTH_CODES.has(code)) return 'authentication';
    if (AUTHORIZATION_CODES.has(code)) return 'authorization';
    if (CONFIGURATION_CODES.has(code)) return 'configuration';
    if (code === 'rate_limited') return 'rate_limit';
  }

  const detailStatus = evidence.details?.http_status;
  const status = evidence.httpStatus ?? (typeof detailStatus === 'number' ? detailStatus : undefined);
  if (status !== undefined) {
    const kind = httpKind(status);
    if (kind) return kind;
  }

  if (code === 'connector_error' || code === 'unavailable') return 'network';

  const name = evidence.name ?? '';
  const message = evidence.message ?? '';
  if (/ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|socket hang up|fetch failed|network/i.test(`${name} ${message}`)) {
    return 'network';
  }
  if (/rate.?limit|too many requests|429/i.test(message)) return 'rate_limit';
  if (/unauthori[sz]ed|invalid[_ ]?token|token expired|expired token|\b401\b/i.test(message)) return 'authentication';
  if (/forbidden|insufficient[_ ]scope|permission denied|\b403\b/i.test(message)) return 'authorization';
  return 'unknown';
}

/** Only transient conditions are retried; auth/authorization/configuration never are. */
export function isRetryable(kind: FailureKind): boolean {
  return kind === 'network' || kind === 'rate_limit';
}

/** Hard cap on automatic retries — an unbounded retry loop is never allowed. */
export const MAX_RETRY_ATTEMPTS = 3;

/**
 * Deterministic bounded backoff for an attempt number (1-based). Returns null
 * when the failure must not be retried or the cap is reached.
 */
export function retryDelayMs(kind: FailureKind, attempt: number): number | null {
  if (!isRetryable(kind)) return null;
  if (!Number.isFinite(attempt) || attempt < 1 || attempt > MAX_RETRY_ATTEMPTS) return null;
  const base = kind === 'rate_limit' ? 1_000 : 500;
  return Math.min(base * 2 ** (attempt - 1), 8_000);
}

export interface ExpiryClaim {
  expired: boolean;
  source: 'provider' | null;
  expires_at: string | null;
}

/**
 * Proactive expiry is only claimed from provider-supplied metadata: the
 * connector must opt in with `expiry_metadata: 'provider'`. Without that, an
 * `expires_at` timestamp is a hint and expiry is detected reactively (401/403).
 */
export function proactiveExpiry(
  status: ConnectionStatus,
  expiresAt: string | null,
  connector: { expiry_metadata?: string | null },
  now: Date = new Date(),
): ExpiryClaim {
  const base: ExpiryClaim = { expired: false, source: null, expires_at: expiresAt };
  if (connector.expiry_metadata !== 'provider' || !expiresAt) return base;
  if (status !== 'connected' && status !== 'pending' && status !== 'expired') return base;
  const at = Date.parse(expiresAt);
  if (Number.isNaN(at)) return base;
  return { expired: at <= now.getTime(), source: 'provider', expires_at: expiresAt };
}
