export interface ValidationIssue {
  path: string;
  message: string;
}

export class ValidationError extends Error {
  readonly code = 'validation_error';
  readonly issues: readonly ValidationIssue[];

  constructor(subject: string, issues: readonly ValidationIssue[]) {
    const detail = issues.map((i) => `${i.path}: ${i.message}`).join('; ');
    super(`${subject} is invalid (${issues.length} issue${issues.length === 1 ? '' : 's'}): ${detail}`);
    this.name = 'ValidationError';
    this.issues = issues;
  }
}

export class IncompatibleContractError extends Error {
  readonly code = 'incompatible_contract';

  constructor(subject: string, required: string, provided: string) {
    super(
      `${subject}: contract version ${provided} is incompatible with supported version ${required} ` +
        '(major versions must match; migration is out of Phase 1 scope)',
    );
    this.name = 'IncompatibleContractError';
  }
}

export class DuplicateRegistrationError extends Error {
  readonly code = 'duplicate_registration';

  constructor(collection: string, id: string, version: string) {
    super(`${collection}: ${id}@${version} is already registered`);
    this.name = 'DuplicateRegistrationError';
  }
}

export class NotFoundError extends Error {
  readonly code = 'not_found';

  constructor(collection: string, id: string) {
    super(`${collection}: no entry for ${id}`);
    this.name = 'NotFoundError';
  }
}

export class IsolationViolationError extends Error {
  readonly code = 'isolation_violation';

  constructor(what: string, why: string) {
    super(`${what} violates NeuroMesh isolation: ${why}`);
    this.name = 'IsolationViolationError';
  }
}

export class CycleError extends Error {
  readonly code = 'cycle';

  constructor(what: string, path: readonly string[]) {
    super(`${what} contains a cycle: ${path.join(' -> ')}`);
    this.name = 'CycleError';
  }
}
