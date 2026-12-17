/**
 * Phase 3 hierarchy errors.
 *
 * Every refusal carries a machine-readable code so a caller can tell an
 * authority refusal from a malformed contract without parsing prose.
 */
export const HIERARCHY_ERROR_CODES = [
  'invalid_contract',
  'invalid_hierarchy',
  'limit_exceeded',
  'not_found',
  'revision_conflict',
  'cycle',
  'authority_escalation',
  'unauthorized',
  'delegation_expired',
  'delegation_revoked',
  'delegation_depth_exceeded',
  'capability_missing',
  'self_approval',
  'collusion_detected',
  'unsupported_claim',
  'evaluation_insufficient',
  'negotiation_unresolved',
  'stale_organization',
  'recovery_rejected',
] as const;

export type HierarchyErrorCode = (typeof HIERARCHY_ERROR_CODES)[number];

export class HierarchyError extends Error {
  readonly code: HierarchyErrorCode;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(code: HierarchyErrorCode, message: string, details: Readonly<Record<string, unknown>> = {}) {
    super(message);
    this.name = 'HierarchyError';
    this.code = code;
    this.details = details;
  }
}

export function isHierarchyError(error: unknown): error is HierarchyError {
  return error instanceof HierarchyError;
}
