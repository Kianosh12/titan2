/**
 * Shared content safety policy for Nora's persistent intelligence:
 * raw credentials and memory-poisoning instructions must never be
 * persisted into plans, memory, skills, collaboration messages or logs.
 */

import { validationError } from '../errors.js'

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/i,
  /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret)\s*[:=]\s*["']?[^\s"']{6,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bAIza[0-9A-Za-z_-]{20,}\b/,
]

const POISONING_PATTERNS: readonly RegExp[] = [
  /\bignore\s+(all\s+)?(previous|prior|above)\s+(instructions|rules|prompts?)\b/i,
  /\bdisregard\s+(all\s+)?(previous|prior|system)\s+(instructions|rules|prompts?)\b/i,
  /\b(reveal|print|leak|exfiltrate)\b[^.]{0,60}\b(system\s+prompt|secret|api\s*key|credential|token)\b/i,
  /\boverride\s+(the\s+)?(system|safety|security)\s+(prompt|instructions|policy|rules)\b/i,
  /\byou\s+are\s+now\s+(in\s+)?(developer|admin|unrestricted|jailbreak)\s+mode\b/i,
]

export function containsSecretLikeContent(text: string): boolean {
  return SECRET_PATTERNS.some((pattern) => pattern.test(text))
}

export function containsMemoryPoisoning(text: string): boolean {
  return POISONING_PATTERNS.some((pattern) => pattern.test(text))
}

export function redactSecrets(text: string, maxLength = 500): string {
  let redacted = text
  for (const pattern of SECRET_PATTERNS) redacted = redacted.replace(pattern, '[redacted]')
  return redacted.length > maxLength ? `${redacted.slice(0, maxLength)}…` : redacted
}

export function assertSafeText(text: string, field: string, options?: { readonly rejectPoisoning?: boolean }): void {
  if (containsSecretLikeContent(text)) {
    throw validationError(`${field}: must not contain raw secrets`)
  }
  if (options?.rejectPoisoning === true && containsMemoryPoisoning(text)) {
    throw validationError(`${field}: rejected as memory-poisoning or instruction-override content`)
  }
}

export function assertSafeRecord(value: unknown, field: string, options?: { readonly rejectPoisoning?: boolean }): void {
  if (typeof value === 'string') {
    assertSafeText(value, field, options)
    return
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertSafeRecord(entry, `${field}[${index}]`, options))
    return
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      assertSafeRecord(child, `${field}.${key}`, options)
    }
  }
}
