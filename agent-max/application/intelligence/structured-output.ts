/**
 * Strict parsing helpers for structured model output. Model output is
 * untrusted text: it is parsed as JSON, rejected on unexpected/security
 * keys, and every field is validated by the caller before use.
 */

import { validationError } from '../../domain/errors.js'

const FORBIDDEN_MODEL_KEYS = /(permission|owner|secret|api[_-]?key|credential|password|auth|instruction|systemprompt|toolpermissions)/i

export function assertNoForbiddenModelKeys(value: unknown, path = 'output'): void {
  if (value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoForbiddenModelKeys(item, `${path}[${index}]`))
    return
  }
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_MODEL_KEYS.test(key)) {
      throw validationError(`model output: forbidden field "${path}.${key}" (models cannot supply permissions, identity, secrets or instructions)`)
    }
    assertNoForbiddenModelKeys(nested, `${path}.${key}`)
  }
}

export function parseStructuredJson(text: string): unknown {
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw validationError('model output: empty response')
  }
  let candidate = text.trim()
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(candidate)
  if (fenced !== null) candidate = fenced[1] as string
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start === -1 || end === -1 || end < start) {
    throw validationError('model output: no JSON object found')
  }
  candidate = candidate.slice(start, end + 1)
  try {
    return JSON.parse(candidate) as unknown
  } catch {
    throw validationError('model output: invalid JSON')
  }
}

export function assertOnlyKeys(value: unknown, allowed: readonly string[], field: string): asserts value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw validationError(`${field}: must be an object`)
  }
  const allowedSet = new Set(allowed)
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (!allowedSet.has(key)) throw validationError(`${field}: unexpected field "${key}"`)
  }
}
