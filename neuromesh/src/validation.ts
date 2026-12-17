import type { ValidationIssue } from './errors.js';
import { ValidationError } from './errors.js';

export type IssueList = ValidationIssue[];

export function check(issues: IssueList, condition: boolean, path: string, message: string): void {
  if (!condition) issues.push({ path, message });
}

export function expectString(
  issues: IssueList,
  value: unknown,
  path: string,
  options: { minLength?: number; pattern?: RegExp } = {},
): void {
  if (typeof value !== 'string') {
    issues.push({ path, message: 'must be a string' });
    return;
  }
  const min = options.minLength ?? 1;
  if (value.trim().length < min) {
    issues.push({ path, message: `must contain at least ${min} non-whitespace character(s)` });
  }
  if (options.pattern && !options.pattern.test(value)) {
    issues.push({ path, message: `must match ${options.pattern}` });
  }
}

export function expectEnum<T extends string>(
  issues: IssueList,
  value: unknown,
  path: string,
  allowed: readonly T[],
): void {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    issues.push({ path, message: `must be one of: ${allowed.join(', ')}` });
  }
}

export function expectArray(
  issues: IssueList,
  value: unknown,
  path: string,
  options: { minLength?: number } = {},
): value is unknown[] {
  if (!Array.isArray(value)) {
    issues.push({ path, message: 'must be an array' });
    return false;
  }
  const min = options.minLength ?? 0;
  if (value.length < min) issues.push({ path, message: `must contain at least ${min} item(s)` });
  return true;
}

export function expectRecord(issues: IssueList, value: unknown, path: string): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    issues.push({ path, message: 'must be an object' });
    return false;
  }
  return true;
}

export function expectNonNegativeNumber(issues: IssueList, value: unknown, path: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    issues.push({ path, message: 'must be a non-negative finite number' });
  }
}

export function expectPositiveInteger(issues: IssueList, value: unknown, path: string): void {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    issues.push({ path, message: 'must be a positive integer' });
  }
}

export function expectIsoTimestamp(issues: IssueList, value: unknown, path: string): void {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
    issues.push({ path, message: 'must be an ISO-8601 timestamp' });
  }
}

export function finish(subject: string, issues: IssueList): void {
  if (issues.length > 0) throw new ValidationError(subject, issues);
}
