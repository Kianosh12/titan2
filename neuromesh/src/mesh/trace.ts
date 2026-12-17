/**
 * Redacted, bounded mesh trace (M2.4).
 *
 * A trace entry records *routing metadata only*: identifiers, type, outcome and
 * rejection code. Payload references, summaries, claims and evidence bodies are
 * never copied into the trace, so a trace can be inspected or exported without
 * disclosing mission content.
 */

import type { MeshMessageType, MeshRejectionCode } from './contracts.js';

export const MESH_TRACE_OUTCOMES = [
  'published',
  'accepted',
  'rejected',
  'duplicate',
  'buffered',
  'quarantined',
  'retried',
  'recovered',
] as const;
export type MeshTraceOutcome = (typeof MESH_TRACE_OUTCOMES)[number];

export interface MeshTraceEntry {
  trace_id: string;
  at: string;
  mission_id: string;
  message_id: string;
  type: MeshMessageType;
  sender_brain_id: string;
  recipient_brain_id: string | null;
  correlation_id: string;
  causation_id: string | null;
  depth: number;
  attempt: number;
  outcome: MeshTraceOutcome;
  code: MeshRejectionCode | null;
}

export class MeshTrace {
  readonly #entries: MeshTraceEntry[] = [];
  readonly #maxEntries: number;
  #sequence = 0;

  constructor(maxEntries: number) {
    this.#maxEntries = Math.max(1, maxEntries);
  }

  get size(): number {
    return this.#entries.length;
  }

  record(
    entry: Omit<MeshTraceEntry, 'trace_id'>,
  ): MeshTraceEntry | null {
    if (this.#maxEntries === 0) return null;
    this.#sequence += 1;
    const complete: MeshTraceEntry = { trace_id: `trc_${this.#sequence}`, ...entry };
    if (this.#entries.length >= this.#maxEntries) this.#entries.shift();
    this.#entries.push(complete);
    return complete;
  }

  entries(): readonly MeshTraceEntry[] {
    return [...this.#entries];
  }

  /** Causal chain for one message, newest first, stopping at a cycle or the cap. */
  causalChain(messageId: string): MeshTraceEntry[] {
    const byMessage = new Map<string, MeshTraceEntry>();
    for (const entry of this.#entries) if (!byMessage.has(entry.message_id)) byMessage.set(entry.message_id, entry);
    const chain: MeshTraceEntry[] = [];
    const seen = new Set<string>();
    let current = byMessage.get(messageId);
    while (current && !seen.has(current.message_id) && chain.length < this.#maxEntries) {
      seen.add(current.message_id);
      chain.push(current);
      current = current.causation_id ? byMessage.get(current.causation_id) : undefined;
    }
    return chain;
  }

  /** The trace is only metadata; this guards against a payload sneaking in. */
  isRedacted(): boolean {
    return this.#entries.every(
      (entry) =>
        !('payload' in entry) &&
        !('summary' in entry) &&
        !('claims' in entry) &&
        !('evidence_refs' in entry),
    );
  }
}

export function traceEntryFor(
  message: {
    mission_id: string;
    message_id: string;
    type: MeshMessageType;
    sender_brain_id: string;
    correlation_id: string;
    causation_id: string | null;
    depth: number;
  },
  at: string,
  outcome: MeshTraceOutcome,
  options: { recipient?: string | null; attempt?: number; code?: MeshRejectionCode | null } = {},
): Omit<MeshTraceEntry, 'trace_id'> {
  return {
    at,
    mission_id: message.mission_id,
    message_id: message.message_id,
    type: message.type,
    sender_brain_id: message.sender_brain_id,
    recipient_brain_id: options.recipient ?? null,
    correlation_id: message.correlation_id,
    causation_id: message.causation_id,
    depth: message.depth,
    attempt: options.attempt ?? 0,
    outcome,
    code: options.code ?? null,
  };
}
