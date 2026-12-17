/**
 * Phase 7.2 WP-01 — executable model-assignment contracts.
 *
 * A route label is a *request*, never an identity. `freepi:deepseek-v4.1-flash`
 * names the channel and the model the caller asked for; the model that actually
 * answered is only known from invocation-level evidence (the D2 attribution
 * carried from the CLI transcript). This module keeps those three facts apart:
 *
 *   required_model    what the role's owner declared it must run on
 *   requested_model   the model implied by the route this role was sent to
 *   actual_model      the model the invocation evidence proves answered
 *
 * R12 revision: model identity is evidence, not a precondition. Missing
 * evidence never stops a mission, and a capability measurement is never a
 * substitute for an invocation. `require_exact` is the only refusal trigger,
 * and it fires only on a proven mismatch or on a set of routes that all failed.
 *
 * Nothing here calls a provider. Evaluators take the invocation records the
 * telemetry already stores, so an assignment is judged on what happened, not
 * on what was configured.
 */
import { IntegrationError, type IntegrationErrorCode } from './contracts.js';

export const ASSIGNMENT_ROLES = ['central_brain', 'specialist', 'verifier'] as const;
export type AssignmentRole = (typeof ASSIGNMENT_ROLES)[number];

export const ASSIGNMENT_STATUSES = [
  'confirmed',
  'mismatch',
  'fallback',
  'unavailable',
  'unattributed',
  'unmeasured',
  'not_required',
] as const;
export type AssignmentStatus = (typeof ASSIGNMENT_STATUSES)[number];

/**
 * Where the identity evidence for this role came from:
 *  - `fresh`      a capability measurement made in this run
 *  - `cached`     a cached measurement; no model was invoked in this run
 *  - `unmeasured` no capability measurement is involved (live invocations only)
 */
export const MEASUREMENT_STATUSES = ['fresh', 'cached', 'unmeasured'] as const;
export type MeasurementStatus = (typeof MEASUREMENT_STATUSES)[number];

/** Summary of invocation-level attribution; only `attributed` proves identity. */
export const ATTRIBUTION_STATUSES = ['attributed', 'inferred', 'unknown', 'none'] as const;
export type AttributionStatus = (typeof ATTRIBUTION_STATUSES)[number];

/** `refuse` stops the mission; `report` records the mismatch and continues. */
export type MismatchPolicy = 'refuse' | 'report';

export interface RoleModelPolicy {
  role: AssignmentRole;
  /** Model the role must run on, when the owner declared one. */
  required_model: string | null;
  /** Model implied by the route the role is sent to. */
  requested_model: string | null;
  /** Provider implied by that route (`freepi`, `pool`, …). */
  provider: string | null;
  /** A critical role is recorded as critical; criticality alone never refuses. */
  critical: boolean;
  /** Recorded policy preference. Refusal is decided by `require_exact` only. */
  on_mismatch: MismatchPolicy;
  /** The only model-identity refusal trigger; default false. */
  require_exact: boolean;
  /** Models an explicit fallback policy permits for this role. */
  fallback_models: readonly string[];
}

/** The subset of `AttributionInvocation` this module needs, structurally. */
export interface AssignmentInvocation {
  model_id: string | null;
  /** `attributed` is the only class that proves identity; `inferred` does not. */
  status: string;
  channel?: string | null;
  /** Where the attribution came from (CLI transcript, provider header, …). */
  source?: string | null;
  /** Whether this invocation executed; a failed call proves no routable model. */
  ok?: boolean;
}

/** A capability measurement, distinct from the invocations it may explain. */
export interface AssignmentMeasurement {
  status: MeasurementStatus;
}

export interface RoleAssignment {
  role: AssignmentRole;
  required_model: string | null;
  requested_model: string | null;
  actual_model: string | null;
  provider: string | null;
  assignment_status: AssignmentStatus;
  measurement_status: MeasurementStatus;
  attribution_status: AttributionStatus;
  critical: boolean;
  on_mismatch: MismatchPolicy;
  require_exact: boolean;
  fallback_used: boolean;
  fallback_from: string | null;
  fallback_to: string | null;
  invocations: number;
  attributed: number;
  reason: string;
  evidence: {
    invocations: number;
    attributed: number;
    failed: number;
    sources: string[];
  };
}

/** Lower-case model identity, without the channel prefix. */
export function normalizeModelId(model: string | null | undefined): string | null {
  if (typeof model !== 'string') return null;
  const trimmed = model.trim().toLowerCase();
  if (trimmed.length === 0) return null;
  const withoutChannel = trimmed.replace(/^freepi[:/]/, '');
  if (withoutChannel.length === 0 || withoutChannel === 'auto') return null;
  return withoutChannel;
}

/** The model a route requests, or null for `auto`/absent routes. */
export function requestedModelOfRoute(route: string | null | undefined): string | null {
  return normalizeModelId(route);
}

/** The provider a route selects. Mirrors `usesFreePi` in the worker adapter. */
export function providerOfRoute(route: string | null | undefined): string | null {
  if (typeof route !== 'string' || route.trim().length === 0) return 'freepi';
  const trimmed = route.trim().toLowerCase();
  if (trimmed === 'auto' || trimmed === 'freepi' || trimmed.startsWith('freepi:') || trimmed.startsWith('freepi/')) {
    return 'freepi';
  }
  return 'pool';
}

function distinctModels(invocations: readonly AssignmentInvocation[]): string[] {
  const seen = new Set<string>();
  for (const invocation of invocations) {
    const model = normalizeModelId(invocation.model_id);
    if (model) seen.add(model);
  }
  return [...seen];
}

function sourcesOf(invocations: readonly AssignmentInvocation[]): string[] {
  const seen = new Set<string>();
  for (const invocation of invocations) {
    if (typeof invocation.source === 'string' && invocation.source.length > 0) seen.add(invocation.source);
  }
  return [...seen];
}

/**
 * Judge one role's policy against the invocations that role actually made.
 *
 * Order matters:
 *  - no requirement                          → `not_required`
 *  - a cached measurement only               → `unmeasured` (nothing was invoked)
 *  - no invocation at all                    → `unmeasured`
 *  - calls, none attributed, not all failed  → `unattributed` (never claimed as a match)
 *  - calls, every one failed                 → `unavailable` (no route remains)
 *  - every attributed model equals the requirement → `confirmed`
 *  - a declared fallback model answered      → `fallback`
 *  - anything else                           → `mismatch`
 *
 * A single failed invocation is never final unavailability: the status is
 * computed from every invocation the role made, so one failure beside a
 * successful (attributed or unattributed) call leaves the role executable.
 */
export function evaluateRoleAssignment(
  policy: RoleModelPolicy,
  invocations: readonly AssignmentInvocation[],
  measurement?: AssignmentMeasurement,
): RoleAssignment {
  const measurementStatus = measurement?.status ?? 'unmeasured';
  const attributed = invocations.filter(
    (invocation) => invocation.status === 'attributed' && normalizeModelId(invocation.model_id) !== null,
  );
  const inferred = invocations.filter(
    (invocation) => invocation.status === 'inferred' && normalizeModelId(invocation.model_id) !== null,
  );
  const failed = invocations.filter((invocation) => invocation.ok === false);
  // A cached measurement describes an earlier run; it proves nothing about this one.
  const proven = measurementStatus === 'cached' ? [] : attributed;
  const models = distinctModels(proven);
  const required = normalizeModelId(policy.required_model);
  const provider =
    proven.find((invocation) => typeof invocation.channel === 'string' && invocation.channel.length > 0)?.channel ??
    policy.provider;
  const attributionStatus: AttributionStatus =
    proven.length > 0 ? 'attributed' : inferred.length > 0 ? 'inferred' : invocations.length > 0 ? 'unknown' : 'none';

  const base = {
    role: policy.role,
    required_model: required,
    requested_model: normalizeModelId(policy.requested_model),
    critical: policy.critical,
    on_mismatch: policy.on_mismatch,
    require_exact: policy.require_exact,
    measurement_status: measurementStatus,
    attribution_status: attributionStatus,
    invocations: invocations.length,
    attributed: proven.length,
    fallback_used: false,
    fallback_from: null,
    fallback_to: null,
    evidence: {
      invocations: invocations.length,
      attributed: proven.length,
      failed: failed.length,
      sources: sourcesOf(invocations),
    },
  } as const;

  if (!required) {
    return {
      ...base,
      assignment_status: 'not_required',
      actual_model: models.length === 1 ? models[0]! : null,
      provider,
      reason:
        models.length === 1
          ? `no required model; ${proven.length} invocation(s) answered on ${models[0]}`
          : 'no required model declared for this role',
    };
  }
  if (measurementStatus === 'cached') {
    return {
      ...base,
      assignment_status: 'unmeasured',
      actual_model: null,
      provider: null,
      reason: `required ${required}; the capability measurement was cached and no model was invoked in this run, so identity is unmeasured`,
    };
  }
  if (invocations.length === 0) {
    return {
      ...base,
      assignment_status: 'unmeasured',
      actual_model: null,
      provider,
      reason: `required ${required}; no invocation was measured for this role`,
    };
  }
  if (models.length === 0) {
    if (failed.length === invocations.length) {
      return {
        ...base,
        assignment_status: 'unavailable',
        actual_model: null,
        provider,
        reason: `required ${required}; every permitted invocation failed (${invocations.length} attempt(s)) and no route remains that executed`,
      };
    }
    return {
      ...base,
      assignment_status: 'unattributed',
      actual_model: null,
      provider,
      reason: `required ${required}; ${invocations.length} invocation(s) carry no invocation-level model identity`,
    };
  }
  if (models.length === 1 && models[0] === required) {
    return {
      ...base,
      assignment_status: 'confirmed',
      actual_model: models[0]!,
      provider,
      reason: `${proven.length} attributed invocation(s) answered on ${required}`,
    };
  }
  const declaredFallback = models.every((model) =>
    policy.fallback_models.some((candidate) => normalizeModelId(candidate) === model),
  );
  if (declaredFallback) {
    return {
      ...base,
      assignment_status: 'fallback',
      actual_model: models[0]!,
      provider,
      fallback_used: true,
      fallback_from: required,
      fallback_to: models[0]!,
      reason: `declared fallback ${models.join(', ')} answered instead of ${required}`,
    };
  }
  return {
    ...base,
    assignment_status: 'mismatch',
    actual_model: models[0]!,
    provider,
    reason: `invocation evidence proves ${models.join(', ')} answered, not ${required}`,
  };
}

export class ModelAssignmentRefused extends IntegrationError {
  readonly assignment: RoleAssignment;

  constructor(assignment: RoleAssignment) {
    const code: IntegrationErrorCode = 'model_assignment_refused';
    super(code, `${assignment.role} requires exactly ${assignment.required_model ?? '(none)'} (require_exact: ${assignment.require_exact}): ${assignment.reason}`, {
      assignment: { ...assignment },
    });
    this.name = 'ModelAssignmentRefused';
    this.assignment = assignment;
  }
}

/**
 * Refuse only when the role's owner mandated exact identity (`require_exact`)
 * and the evidence proves it was not met: a different model answered, or every
 * permitted route failed. Missing or unprovable identity proceeds — it is
 * recorded as `unmeasured`/`unattributed`, never treated as a violation.
 */
export function assertAssignmentAllowed(assignment: RoleAssignment): void {
  if (!assignment.require_exact) return;
  if (assignment.assignment_status === 'mismatch' || assignment.assignment_status === 'unavailable') {
    throw new ModelAssignmentRefused(assignment);
  }
}

/** Evaluate every policy and refuse only the ones that mandate exact identity. */
export function evaluateAssignments(
  policies: readonly RoleModelPolicy[],
  invocationsByRole: Partial<Record<AssignmentRole, readonly AssignmentInvocation[]>>,
): RoleAssignment[] {
  return policies.map((policy) => {
    const assignment = evaluateRoleAssignment(policy, invocationsByRole[policy.role] ?? []);
    assertAssignmentAllowed(assignment);
    return assignment;
  });
}
