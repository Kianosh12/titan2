// src/domain/errors.mjs — explicit, field-scoped failures. Nothing is silently swallowed.

export class DomainError extends Error {
  constructor(code, message, { status = 400, field = null } = {}) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.status = status;
    this.field = field;
  }
  toJSON() {
    return { error: { code: this.code, message: this.message, field: this.field } };
  }
}

export const notFound = (entity, id) =>
  new DomainError('NOT_FOUND', `${entity} ${id} was not found`, { status: 404 });
export const invalid = (field, message, code = 'INVALID_FIELD') =>
  new DomainError(code, message, { status: 400, field });
export const conflict = (code, message, field = null) =>
  new DomainError(code, message, { status: 409, field });

export function assert(condition, errorFactory) {
  if (!condition) throw errorFactory();
}
