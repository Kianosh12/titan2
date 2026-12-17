/**
 * Storm Connect — autonomous error recovery (Phase 3B).
 *
 * One place that answers three questions about a failed connector call:
 *   - what actually went wrong (category from the provider's answer, not from
 *     the status code alone);
 *   - what may be done about it (refresh, re-auth, backoff, fix config, stop);
 *   - whether a retry is allowed at all (never for an invalid request, never
 *     blindly for a non-idempotent write, never unbounded).
 *
 * The loop is bounded by construction: `MAX_RECOVERY_ATTEMPTS` total attempts,
 * delays capped by `retryDelayMs`, and any action other than `retry`/`backoff`
 * ends the loop and is reported to the caller.
 */

import { ConnectError } from './contracts';
import { classifyFailure, retryDelayMs, type FailureKind } from './lifecycle';

export type ErrorCategory =
  | 'authentication'
  | 'authorization'
  | 'network'
  | 'dns'
  | 'timeout'
  | 'rate_limit'
  | 'invalid_schema'
  | 'provider_error'
  | 'configuration'
  | 'unknown';

/** DNS/egress failures reach us as fetch errors with these messages. They are
 *  reported apart from a provider outage: retrying cannot fix a host that does
 *  not resolve, and mislabelling it `network` hides a broken egress path. */
const DNS_SIGNATURE = /failed to lookup address information|getaddrinfo|EAI_AGAIN|ENOTFOUND|name or service not known|temporary failure in name resolution/i;

export interface ClassifiedFailure {
  category: ErrorCategory;
  /** Safe to try the exact same call again without side effects. */
  retryable: boolean;
  /** The stored credential must be replaced or refreshed. */
  needs_reauth: boolean;
  /** The provider asked us to wait this long (Rate Limit / 503 Retry-After). */
  retry_after_ms: number | null;
  code: string;
  message: string;
  http_status: number | null;
}

export const MAX_RECOVERY_ATTEMPTS = 3;
const MAX_BACKOFF_MS = 8_000;

function toKind(category: ErrorCategory): FailureKind | null {
  switch (category) {
    case 'authentication':
    case 'authorization':
    case 'network':
    case 'rate_limit':
    case 'configuration':
      return category;
    default:
      return null;
  }
}

function retryAfterFrom(_error: unknown): number | null {
  return null;
}

/**
 * Classifies a thrown error. `timedOut` is set by the caller that owns the
 * clock: our own deadline must not look like a provider outage.
 */
export function classifyConnectError(error: unknown, options: { timedOut?: boolean; aborted?: boolean } = {}): ClassifiedFailure {
  if (options.aborted) {
    return {
      category: 'unknown',
      retryable: false,
      needs_reauth: false,
      retry_after_ms: null,
      code: 'aborted',
      message: 'canceled',
      http_status: null,
    };
  }
  if (options.timedOut) {
    return {
      category: 'timeout',
      retryable: true,
      needs_reauth: false,
      retry_after_ms: null,
      code: 'timeout',
      message: 'the provider did not answer before the deadline',
      http_status: null,
    };
  }

  const code = error instanceof ConnectError ? error.code : 'connector_error';
  const status = error instanceof ConnectError ? error.status : null;
  const message = error instanceof Error ? error.message : String(error);

  // A schema failure raised before the call reaches the provider.
  if (code === 'invalid_request') {
    return {
      category: 'invalid_schema',
      retryable: false,
      needs_reauth: false,
      retry_after_ms: null,
      code,
      message,
      http_status: status,
    };
  }

  // The request never reached the provider: the host did not resolve. Not
  // retryable and not a provider outage — the egress path is what is wrong.
  if (DNS_SIGNATURE.test(message)) {
    return {
      category: 'dns',
      retryable: false,
      needs_reauth: false,
      retry_after_ms: null,
      code,
      message,
      http_status: status,
    };
  }

  // A wrapped provider answer: the status is the precise part, and
  // `classifyFailure` deliberately maps connector_error to network first.
  const statusCategory: ErrorCategory | null =
    status === 401
      ? 'authentication'
      : status === 403
        ? 'authorization'
        : status === 429
          ? 'rate_limit'
          : status !== null && status >= 500
            ? 'provider_error'
            : null;
  const kind = classifyFailure({
    code,
    httpStatus: status ?? undefined,
    message,
    name: error instanceof Error ? error.name : undefined,
  });

  const kindCategory: ErrorCategory =
    statusCategory ?? ((kind as ErrorCategory | 'unknown') === 'unknown' ? 'unknown' : (kind as ErrorCategory));
  const category: ErrorCategory = String(code) === 'rate_limited' ? 'rate_limit' : kindCategory;

  return {
    category,
    retryable:
      category === 'network' ||
      category === 'timeout' ||
      category === 'rate_limit' ||
      category === 'provider_error',
    needs_reauth: category === 'authentication',
    retry_after_ms: retryAfterFrom(error),
    code,
    message,
    http_status: status,
  };
}

export type RecoveryAction =
  | 'retry'
  | 'backoff'
  | 'refresh_credentials'
  | 'reauthorize'
  | 'fix_configuration'
  | 'alternative_adapter'
  | 'request_approval'
  | 'stop';

export interface RecoveryDecision {
  action: RecoveryAction;
  delay_ms: number;
  reason: string;
  /** Whether the same call may run again after this action. */
  resumes: boolean;
}

export interface RecoveryInput {
  failure: ClassifiedFailure;
  /** Whether repeating this operation with the same arguments is safe. */
  idempotent: boolean;
  /** Attempts already made, 1-based. */
  attempt: number;
  max_attempts?: number;
  /** The adapter can refresh the credential itself. */
  can_refresh?: boolean;
  /** Another registered adapter can perform the same capability. */
  has_alternative?: boolean;
  /** The call needs an explicit user approval (needs_approval). */
  needs_approval?: boolean;
}

/**
 * Chooses the cheapest correct action. A non-idempotent write is never retried
 * on an ambiguous failure: the request may already have happened.
 */
export function planRecovery(input: RecoveryInput): RecoveryDecision {
  const max = Math.min(input.max_attempts ?? MAX_RECOVERY_ATTEMPTS, MAX_RECOVERY_ATTEMPTS);
  const { failure } = input;

  if (input.needs_approval || failure.http_status === 403) {
    return input.needs_approval
      ? { action: 'request_approval', delay_ms: 0, reason: 'the capability needs an explicit approval', resumes: false }
      : { action: 'stop', delay_ms: 0, reason: 'the provider refused the authorization', resumes: false };
  }

  switch (failure.category) {
    case 'invalid_schema':
      return { action: 'stop', delay_ms: 0, reason: 'the request does not match the capability schema', resumes: false };
    case 'authentication':
      return input.can_refresh
        ? { action: 'refresh_credentials', delay_ms: 0, reason: 'credential expired; refreshing with the provider', resumes: true }
        : { action: 'reauthorize', delay_ms: 0, reason: 'the connection must be authorized again', resumes: false };
    case 'configuration':
      return { action: 'fix_configuration', delay_ms: 0, reason: 'the connection settings are wrong', resumes: false };
    case 'dns':
      return {
        action: 'stop',
        delay_ms: 0,
        reason: 'the provider host does not resolve; the network egress is misconfigured, retrying cannot fix it',
        resumes: false,
      };
    case 'rate_limit': {
      const delay = failure.retry_after_ms ?? retryDelayMs('rate_limit', input.attempt) ?? MAX_BACKOFF_MS;
      return input.attempt >= max
        ? { action: 'backoff', delay_ms: delay, reason: 'provider rate limit; attempt budget exhausted', resumes: false }
        : { action: 'backoff', delay_ms: delay, reason: 'provider rate limit; waiting before retry', resumes: true };
    }
    case 'network':
    case 'timeout':
    case 'provider_error': {
      if (!input.idempotent) {
        if (input.has_alternative) {
          return { action: 'alternative_adapter', delay_ms: 0, reason: 'non-idempotent call failed; a different adapter may serve it', resumes: true };
        }
        return { action: 'stop', delay_ms: 0, reason: 'non-idempotent call failed; it may already have been applied', resumes: false };
      }
      if (input.attempt >= max) {
        return { action: 'stop', delay_ms: 0, reason: 'attempt budget exhausted', resumes: false };
      }
      const delay = failure.retry_after_ms ?? retryDelayMs(toKind(failure.category) ?? 'network', input.attempt) ?? 500;
      return { action: 'retry', delay_ms: Math.min(delay, MAX_BACKOFF_MS), reason: `${failure.category} failure; retrying`, resumes: true };
    }
    default:
      return { action: 'stop', delay_ms: 0, reason: 'unrecognized failure; not retried', resumes: false };
  }
}

export interface RecoveryStep {
  attempt: number;
  delay_ms: number;
  decision: RecoveryDecision;
  /** Set when the step ran an operation and it failed again. */
  failure?: ClassifiedFailure;
}

export interface RecoveryOutcome<T> {
  ok: boolean;
  value?: T;
  failure?: ClassifiedFailure;
  attempts: number;
  steps: RecoveryStep[];
}

export interface RecoveryLoopOptions<T> {
  idempotent: boolean;
  max_attempts?: number;
  can_refresh?: boolean;
  refresh?: () => Promise<void>;
  needs_approval?: boolean;
  /** Injectable so tests are deterministic; defaults to a real timer. */
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  /** Called before every attempt after the first. */
  onAttempt?: (step: RecoveryStep) => void;
  classify?: (error: unknown) => ClassifiedFailure;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Runs `attempt` until it succeeds or the recovery plan says stop. Each
 * decision is returned, so the caller can persist the evidence trail.
 */
export async function runWithRecovery<T>(
  attempt: (round: number) => Promise<T>,
  options: RecoveryLoopOptions<T>,
): Promise<RecoveryOutcome<T>> {
  const sleep = options.sleep ?? defaultSleep;
  const classify = options.classify ?? ((error: unknown) => classifyConnectError(error));
  const max = Math.min(options.max_attempts ?? MAX_RECOVERY_ATTEMPTS, MAX_RECOVERY_ATTEMPTS);
  const steps: RecoveryStep[] = [];
  let attemptNo = 0;

  while (attemptNo < max) {
    if (options.signal?.aborted) {
      const failure = classifyConnectError(new Error('aborted'), { aborted: true });
      return { ok: false, failure, attempts: attemptNo, steps };
    }
    attemptNo += 1;
    try {
      const value = await attempt(attemptNo);
      return { ok: true, value, attempts: attemptNo, steps };
    } catch (error) {
      const failure = classify(error);
      const decision = planRecovery({
        failure,
        idempotent: options.idempotent,
        attempt: attemptNo,
        max_attempts: max,
        can_refresh: options.can_refresh,
        needs_approval: options.needs_approval,
      });
      const step: RecoveryStep = { attempt: attemptNo, delay_ms: decision.delay_ms, decision, failure };
      steps.push(step);
      options.onAttempt?.(step);
      if (!decision.resumes) return { ok: false, failure, attempts: attemptNo, steps };

      if (decision.action === 'backoff' && decision.delay_ms > 0) await sleep(decision.delay_ms);
      else if (decision.action === 'retry' && decision.delay_ms > 0) await sleep(decision.delay_ms);
      else if (decision.action === 'refresh_credentials' && options.refresh) {
        try {
          await options.refresh();
        } catch (refreshError) {
          const refreshed = classify(refreshError);
          return { ok: false, failure: refreshed, attempts: attemptNo, steps };
        }
      }
    }
  }
  const failure = steps[steps.length - 1]?.failure;
  return { ok: false, failure, attempts: attemptNo, steps };
}
