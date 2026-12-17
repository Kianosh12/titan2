/**
 * Bounded, redacted mission audit trail (Phase 7 §10).
 *
 * The trail records decisions and references, never prompts, secrets or hidden
 * reasoning. Truncation is explicit: stage transitions, refusals and recovery
 * operations are never dropped, and a synthetic `truncation` entry records how
 * many entries were elided.
 */
import {
  DEFAULT_AUDIT_LIMITS,
  type AuditLimits,
  type IntegrationAuditEntry,
  type LifecycleStage,
} from './contracts.js';

const SECRET_PATTERNS: ReadonlyArray<RegExp> = [
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\bBearer\s+[A-Za-z0-9._-]{8,}/gi,
  /\b(?:api[_-]?key|token|secret|password)\s*[=:]\s*[^\s,;]+/gi,
  /\b[A-Fa-f0-9]{40,}\b/g,
];

export function redactAuditText(text: string): string {
  let out = text;
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, '[redacted]');
  return out;
}

export interface AuditAppendInput {
  stage: LifecycleStage;
  kind: IntegrationAuditEntry['kind'];
  subject: string;
  detail?: string;
  refs?: readonly string[];
  plan_id?: string | null;
  plan_version?: number | null;
  at: string;
}

const ALWAYS_KEPT: ReadonlySet<IntegrationAuditEntry['kind']> = new Set(['stage', 'refusal', 'recovery']);

export class MissionAuditTrail {
  readonly #missionId: string;
  readonly #limits: AuditLimits;
  readonly #entries: IntegrationAuditEntry[] = [];
  #truncated = false;
  #dropped = 0;

  constructor(missionId: string, limits: AuditLimits = DEFAULT_AUDIT_LIMITS) {
    if (!Number.isInteger(limits.max_entries) || limits.max_entries < 8) {
      throw new Error('audit limits need max_entries >= 8');
    }
    if (limits.keep_head + limits.keep_tail >= limits.max_entries) {
      throw new Error('audit keep windows must be smaller than max_entries');
    }
    this.#missionId = missionId;
    this.#limits = limits;
  }

  get truncated(): boolean {
    return this.#truncated;
  }

  get dropped(): number {
    return this.#dropped;
  }

  append(input: AuditAppendInput): IntegrationAuditEntry {
    const entry: IntegrationAuditEntry = Object.freeze({
      seq: this.#entries.length + 1,
      stage: input.stage,
      kind: input.kind,
      mission_id: this.#missionId,
      plan_id: input.plan_id ?? null,
      plan_version: input.plan_version ?? null,
      subject: redactAuditText(input.subject),
      refs: [...new Set(input.refs ?? [])].slice(0, 32),
      detail: redactAuditText(input.detail ?? ''),
      at: input.at,
    });
    this.#entries.push(entry);
    this.#compact();
    return entry;
  }

  /** The bounded view a caller actually receives. */
  view(): IntegrationAuditEntry[] {
    return [...this.#entries];
  }

  #compact(): void {
    if (this.#entries.length <= this.#limits.max_entries) return;
    const head = this.#entries.slice(0, this.#limits.keep_head);
    const tail = this.#entries.slice(this.#entries.length - this.#limits.keep_tail);
    const middle = this.#entries.slice(this.#limits.keep_head, this.#entries.length - this.#limits.keep_tail);
    const essential = middle.filter((entry) => ALWAYS_KEPT.has(entry.kind));
    const kept = new Map<number, IntegrationAuditEntry>();
    for (const entry of [...head, ...essential, ...tail]) kept.set(entry.seq, entry);
    const sorted = [...kept.values()].sort((a, b) => a.seq - b.seq);
    const droppedCount = this.#entries.length - sorted.length;
    this.#dropped += droppedCount;
    this.#truncated = true;
    const last = this.#entries[this.#entries.length - 1]!;
    sorted.push(
      Object.freeze({
        seq: last.seq + 1,
        stage: last.stage,
        kind: 'truncation' as const,
        mission_id: this.#missionId,
        plan_id: last.plan_id,
        plan_version: last.plan_version,
        subject: `audit truncated: ${droppedCount} entries elided`,
        refs: [],
        detail: `kept ${sorted.length - 1} of ${this.#entries.length}; stage, refusal and recovery entries preserved`,
        at: last.at,
      }),
    );
    this.#entries.splice(0, this.#entries.length, ...sorted);
  }
}
