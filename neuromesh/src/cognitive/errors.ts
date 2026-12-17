import type { CognitiveError } from './contracts.js';

/** Carries a structured cognitive error through exception-based boundaries. */
export class CognitiveRuntimeError extends Error {
  readonly code: CognitiveError['code'];
  readonly retryable: boolean;
  readonly detail: CognitiveError['detail'];

  constructor(error: CognitiveError) {
    super(`${error.code}: ${error.message}`);
    this.name = 'CognitiveRuntimeError';
    this.code = error.code;
    this.retryable = error.retryable;
    this.detail = error.detail;
  }

  toCognitiveError(): CognitiveError {
    return this.detail
      ? { code: this.code, message: this.message, retryable: this.retryable, detail: this.detail }
      : { code: this.code, message: this.message, retryable: this.retryable };
  }
}

export function asCognitiveError(value: unknown, fallbackCode: CognitiveError['code'] = 'invalid_output'): CognitiveError {
  if (value instanceof CognitiveRuntimeError) return value.toCognitiveError();
  if (value instanceof Error) return { code: fallbackCode, message: value.message, retryable: false };
  return { code: fallbackCode, message: String(value), retryable: false };
}
