/**
 * Phase 5 decision provenance.
 *
 * Traces record inputs, candidates, constraints, criteria, evidence, rationale
 * and the chosen artifact. They never contain model chain-of-thought: only
 * concise summaries and references. Bounded in count and size, with redaction.
 */
import type { PlanEvaluation } from './plan-evaluation.js';
import { HierarchyError } from '../hierarchy/errors.js';

export const TRACE_VERSION = '1.0.0' as const;
export const TRACE_LIMITS = { max_entries: 128, max_chars: 24_000 } as const;

export const TRACE_KINDS = ['strategy_selection', 'plan_selection', 'model_selection', 'replan', 'recovery', 'information_gathering'] as const;
export type TraceKind = (typeof TRACE_KINDS)[number];

export interface TraceCandidate {
  candidate_id: string;
  summary: string;
  score: number | null;
  rejected_reason: string | null;
}

export interface DecisionTrace {
  trace_id: string;
  kind: TraceKind;
  mission_id: string;
  plan_id: string | null;
  subject: string;
  inputs: Record<string, string | number | boolean | null>;
  candidates: TraceCandidate[];
  constraints: string[];
  criteria: string[];
  evidence_ids: string[];
  assumptions: string[];
  uncertainty: number | null;
  rationale: string;
  selected: string | null;
  evaluation: PlanEvaluation | null;
  revision: { version: number; parent_version: number | null; trigger: string; reason: string } | null;
  redacted_fields: string[];
  recorded_at: string;
}

const SECRET_PATTERNS: RegExp[] = [
  /sk-[A-Za-z0-9]{16,}/g,
  /Bearer\s+[A-Za-z0-9._-]{12,}/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b[A-Za-z0-9+/]{40,}={0,2}\b/g,
];

export function redactText(value: string, redacted: string[]): string {
  let result = value;
  for (const pattern of SECRET_PATTERNS) {
    result = result.replace(pattern, () => {
      redacted.push('secret');
      return '[redacted]';
    });
  }
  return result;
}

function redactDeep(value: unknown, redacted: string[]): unknown {
  if (typeof value === 'string') return redactText(value, redacted);
  if (Array.isArray(value)) return value.map((entry) => redactDeep(entry, redacted));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) out[key] = redactDeep(entry, redacted);
    return out;
  }
  return value;
}

export class DecisionTraceLog {
  readonly #entries = new Map<string, DecisionTrace>();
  readonly #order: string[] = [];

  add(entry: Omit<DecisionTrace, 'redacted_fields'> & { redacted_fields?: string[] }): DecisionTrace {
    if (!TRACE_KINDS.includes(entry.kind)) throw new HierarchyError('invalid_contract', 'unknown trace kind');
    const redacted: string[] = [];
    const sanitized = redactDeep({ ...entry, redacted_fields: undefined }, redacted) as DecisionTrace;
    sanitized.redacted_fields = [...new Set([...(entry.redacted_fields ?? []), ...redacted])];
    const size = JSON.stringify(sanitized).length;
    if (size > TRACE_LIMITS.max_chars) throw new HierarchyError('limit_exceeded', `trace entry is ${size} chars; limit ${TRACE_LIMITS.max_chars}`);
    if (typeof sanitized.rationale !== 'string' || sanitized.rationale.length === 0) throw new HierarchyError('invalid_contract', 'trace needs a rationale');
    if (sanitized.candidates.length > 32) throw new HierarchyError('limit_exceeded', 'too many trace candidates');
    this.#entries.set(sanitized.trace_id, sanitized);
    this.#order.push(sanitized.trace_id);
    while (this.#order.length > TRACE_LIMITS.max_entries) {
      const oldest = this.#order.shift();
      if (oldest !== undefined) this.#entries.delete(oldest);
    }
    return { ...sanitized };
  }

  get(traceId: string): DecisionTrace | null {
    return this.#entries.get(traceId) ?? null;
  }

  list(): DecisionTrace[] {
    return this.#order.map((id) => this.#entries.get(id)!).filter(Boolean);
  }

  get size(): number {
    return this.#entries.size;
  }
}
