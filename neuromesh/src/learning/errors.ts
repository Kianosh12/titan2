/**
 * Learning-layer errors. They carry a machine-readable code so a caller can
 * tell a replay apart (the same payload applied twice) and an operation the
 * learning boundary forbids.
 */
export type LearningErrorCode =
  | 'duplicate_payload'
  | 'conflict'
  | 'not_found'
  | 'revision_conflict'
  | 'scope_violation'
  | 'guard_violation'
  | 'policy_disabled'
  | 'limit_exceeded'
  | 'insufficient_evidence'
  | 'storage_failure';

export class LearningError extends Error {
  readonly code: LearningErrorCode;

  constructor(code: LearningErrorCode, message: string) {
    super(message);
    this.name = 'LearningError';
    this.code = code;
  }
}

export class LearningGuardError extends LearningError {
  constructor(message: string) {
    super('guard_violation', message);
    this.name = 'LearningGuardError';
  }
}
