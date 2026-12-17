/**
 * Mesh runtime (M2.4).
 *
 * One runtime instance serves one mission. It owns the delivery semantics that
 * the transport does not: validation against the trusted registry, idempotent
 * acceptance, duplicate detection, out-of-order buffering, loop prevention,
 * bounded retry, backpressure, per-sender circuit breaking and quarantine.
 *
 * Delivery guarantee: **at-least-once with receiver-side deduplication**, for as
 * long as a transport keeps trying. Nothing here claims exactly-once delivery,
 * and nothing here is durable: durability is layered on top by
 * `durable.ts`.
 */

import type {
  MeshDecision,
  MeshLimits,
  MeshMessage,
  MeshRejection,
  MeshRejectionCode,
  MeshValidationContext,
} from './contracts.js';
import { DEFAULT_MESH_LIMITS, validateMeshLimits, validateMeshMessage } from './contracts.js';
import type { MeshMembership } from './membership.js';
import { resolveRoute } from './routing.js';
import { MeshTrace, traceEntryFor, type MeshTraceEntry } from './trace.js';
import type { MeshEnvelope, MeshTransport } from './transport.js';

export interface MeshRuntimeOptions {
  membership: MeshMembership;
  transport: MeshTransport;
  mission_id: string;
  limits?: Partial<MeshLimits>;
  now?: () => string;
  trace?: MeshTrace;
}

export type MeshPublishStatus = 'dispatched' | 'duplicate' | 'rejected' | 'quarantined';

export interface MeshPublishResult {
  status: MeshPublishStatus;
  message_id: string;
  recipients?: readonly string[];
  attempts?: number;
  code?: MeshRejectionCode;
  reasons?: readonly MeshRejection[];
}

export type MeshReceiveStatus = 'accepted' | 'duplicate' | 'buffered' | 'rejected';

export interface MeshReceiveResult {
  status: MeshReceiveStatus;
  message_id: string;
  code?: MeshRejectionCode;
  reasons?: readonly MeshRejection[];
}

export interface MeshQuarantineRecord {
  mission_id: string;
  message_id: string;
  sender_brain_id: string;
  recipient_brain_id: string;
  code: MeshRejectionCode;
  reasons: readonly MeshRejection[];
  attempts: number;
  at: string;
}

export interface MeshRuntimeSnapshot {
  mission_id: string;
  published: number;
  accepted: number;
  rejected: number;
  duplicates: number;
  buffered: number;
  quarantined: number;
  retried: number;
  open_circuits: readonly string[];
  trace: readonly MeshTraceEntry[];
  limits: MeshLimits;
}

export class MeshRuntime {
  readonly #membership: MeshMembership;
  readonly #transport: MeshTransport;
  readonly #missionId: string;
  readonly #limits: MeshLimits;
  readonly #now: () => string;
  readonly #trace: MeshTrace;

  readonly #accepted = new Map<string, MeshMessage>();
  readonly #idempotency = new Set<string>();
  readonly #publishedKeys = new Set<string>();
  readonly #lastSequence = new Map<string, number>();
  readonly #publishedSequence = new Map<string, number>();
  readonly #pending = new Map<string, Map<number, MeshEnvelope>>();
  readonly #quarantine: MeshQuarantineRecord[] = [];
  readonly #consecutiveRejections = new Map<string, number>();
  readonly #openCircuits = new Set<string>();

  #published = 0;
  #rejected = 0;
  #duplicates = 0;
  #buffered = 0;
  #retried = 0;
  #quarantined = 0;

  constructor(options: MeshRuntimeOptions) {
    this.#membership = options.membership;
    this.#transport = options.transport;
    this.#missionId = options.mission_id;
    this.#limits = validateMeshLimits({ ...DEFAULT_MESH_LIMITS, ...(options.limits ?? {}) });
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#trace = options.trace ?? new MeshTrace(this.#limits.max_trace_entries);
  }

  get limits(): MeshLimits {
    return { ...this.#limits };
  }

  get transport(): MeshTransport {
    return this.#transport;
  }

  get trace(): MeshTrace {
    return this.#trace;
  }

  quarantineRecords(): readonly MeshQuarantineRecord[] {
    return [...this.#quarantine];
  }

  acceptedMessages(): readonly MeshMessage[] {
    return [...this.#accepted.values()];
  }

  messagesFor(correlationId: string): readonly MeshMessage[] {
    return [...this.#accepted.values()]
      .filter((message) => message.correlation_id === correlationId)
      .sort((a, b) => a.sequence - b.sequence || a.message_id.localeCompare(b.message_id));
  }

  lastSequenceFor(brainId: string): number | undefined {
    return this.#lastSequence.get(brainId);
  }

  resetCircuit(brainId: string): void {
    this.#openCircuits.delete(brainId);
    this.#consecutiveRejections.delete(brainId);
  }

  #context(includeSequences: boolean): MeshValidationContext {
    const context: MeshValidationContext = {
      now: this.#now(),
      mission_id: this.#missionId,
      limits: this.#limits,
      brains: this.#membership.snapshot(),
      known_message_ids: new Set(this.#accepted.keys()),
      last_correlation_by_message: new Map(
        [...this.#accepted.values()].map((message) => [message.message_id, message.correlation_id]),
      ),
    };
    if (includeSequences) context.last_sequence = new Map(this.#lastSequence);
    return context;
  }

  /** Author, validate and route one message. Idempotent by (sender, idempotency_key). */
  publish(message: MeshMessage): MeshPublishResult {
    if (this.#published >= this.#limits.max_messages_per_mission) {
      return this.#rejectPublish(message, 'budget_exhausted', 'mission message budget exhausted');
    }
    const key = `${message.sender_brain_id}|${message.idempotency_key}`;
    if (this.#publishedKeys.has(key) || this.#idempotency.has(key)) {
      this.#duplicates += 1;
      this.#trace.record(traceEntryFor(message, this.#now(), 'duplicate', { code: 'duplicate' }));
      return { status: 'duplicate', message_id: message.message_id };
    }
    const previous = this.#publishedSequence.get(message.sender_brain_id) ?? 0;
    if (typeof message.sequence === 'number' && message.sequence <= previous) {
      return this.#rejectPublish(
        message,
        'sequence_regression',
        `sequence ${message.sequence} does not advance past ${previous}`,
      );
    }
    const decision = validateMeshMessage(message, this.#context(false));
    if (!decision.accepted) {
      return this.#rejectPublish(message, decision.code, decision.reasons.map((reason) => reason.message).join('; '), decision.reasons);
    }
    const route = resolveRoute(decision.message, this.#membership, this.#limits);
    if (!route.ok) {
      return this.#rejectPublish(message, route.code, route.reasons[0]?.message ?? 'route refused', route.reasons);
    }
    if (this.#transport.pending() + route.recipients.length > this.#limits.max_pending) {
      return this.#rejectPublish(message, 'backpressure', 'transport queue is at capacity');
    }

    this.#publishedKeys.add(key);
    this.#publishedSequence.set(message.sender_brain_id, message.sequence);
    this.#published += 1;

    let attempts = 0;
    let delivered = 0;
    let lastCode: MeshRejectionCode = 'delivery_failed';
    for (const recipient of route.recipients) {
      let outcome: ReturnType<MeshTransport['enqueue']> = { ok: false, reason: 'partitioned' };
      for (let attempt = 0; attempt <= this.#limits.max_retries; attempt += 1) {
        attempts += 1;
        outcome = this.#transport.enqueue({
          message: decision.message,
          recipient_brain_id: recipient,
          delivery_attempt: attempt,
        });
        if (outcome.ok) {
          delivered += 1;
          this.#trace.record(
            traceEntryFor(decision.message, this.#now(), attempt > 0 ? 'retried' : 'published', {
              recipient,
              attempt,
            }),
          );
          break;
        }
        if (attempt > 0) this.#retried += 1;
        lastCode = 'delivery_failed';
      }
      if (!outcome.ok) {
        this.#quarantined += 1;
        this.#quarantine.push({
          mission_id: this.#missionId,
          message_id: message.message_id,
          sender_brain_id: message.sender_brain_id,
          recipient_brain_id: recipient,
          code: 'retry_exhausted',
          reasons: [{ code: 'retry_exhausted', message: `delivery to ${recipient} failed after ${this.#limits.max_retries + 1} attempt(s)` }],
          attempts,
          at: this.#now(),
        });
        this.#trace.record(
          traceEntryFor(decision.message, this.#now(), 'quarantined', { recipient, code: 'retry_exhausted' }),
        );
      }
    }
    if (delivered === 0) {
      return {
        status: 'quarantined',
        message_id: message.message_id,
        recipients: [],
        attempts,
        code: lastCode,
        reasons: [{ code: 'retry_exhausted', message: 'no recipient accepted the envelope' }],
      };
    }
    return {
      status: 'dispatched',
      message_id: message.message_id,
      recipients: route.recipients,
      attempts,
    };
  }

  #rejectPublish(
    message: MeshMessage,
    code: MeshRejectionCode,
    reason: string,
    reasons?: readonly MeshRejection[],
  ): MeshPublishResult {
    this.#rejected += 1;
    this.#trace.record(traceEntryFor(message, this.#now(), 'rejected', { code }));
    const list = reasons ?? [{ code, message: reason }];
    return { status: 'rejected', message_id: message.message_id, code, reasons: list };
  }

  /** Accept one delivered envelope. Validation is independent of the sender's claims. */
  receive(envelope: MeshEnvelope): MeshReceiveResult {
    const message = envelope.message;
    const sender = message.sender_brain_id;

    if (this.#openCircuits.has(sender)) {
      return this.#refuse(message, 'circuit_open', `circuit for ${sender} is open after repeated refusals`);
    }
    if (this.#accepted.has(message.message_id)) {
      this.#duplicates += 1;
      this.#trace.record(traceEntryFor(message, this.#now(), 'duplicate', { recipient: envelope.recipient_brain_id, code: 'duplicate' }));
      return { status: 'duplicate', message_id: message.message_id, code: 'duplicate' };
    }
    const key = `${sender}|${message.idempotency_key}`;
    if (this.#idempotency.has(key)) {
      this.#duplicates += 1;
      this.#trace.record(traceEntryFor(message, this.#now(), 'duplicate', { recipient: envelope.recipient_brain_id, code: 'duplicate' }));
      return { status: 'duplicate', message_id: message.message_id, code: 'duplicate' };
    }

    if (message.route.kind === 'direct' && message.route.brain_id !== envelope.recipient_brain_id) {
      return this.#refuse(message, 'invalid_message', 'envelope recipient does not match the direct route');
    }
    if (message.route.kind === 'capability') {
      const reference = message.route.capability;
      if (!reference || !this.#membership.canServe(envelope.recipient_brain_id, reference, message.scope)) {
        return this.#refuse(
          message,
          'capability_not_advertised',
          `brain ${envelope.recipient_brain_id} does not advertise ${reference?.capability_id ?? '?'}:${reference?.action ?? '?'} for this scope`,
        );
      }
    }

    const expected = (this.#lastSequence.get(sender) ?? 0) + 1;
    if (message.sequence > expected) {
      const pending = this.#pending.get(sender) ?? new Map<number, MeshEnvelope>();
      if (this.#pendingCount() >= this.#limits.max_pending) {
        return this.#refuse(message, 'backpressure', 'out-of-order buffer is at capacity');
      }
      pending.set(message.sequence, envelope);
      this.#pending.set(sender, pending);
      this.#buffered += 1;
      this.#trace.record(traceEntryFor(message, this.#now(), 'buffered', { recipient: envelope.recipient_brain_id }));
      return { status: 'buffered', message_id: message.message_id };
    }

    const loop = this.#detectLoop(message);
    if (loop) return this.#refuse(message, 'loop_detected', loop);

    const decision = validateMeshMessage(message, this.#context(true));
    if (!decision.accepted) {
      return this.#refuse(message, decision.code, decision.reasons.map((reason) => reason.message).join('; '), decision.reasons);
    }

    this.#accept(decision.message, envelope.recipient_brain_id);
    this.#flushPending(sender);
    return { status: 'accepted', message_id: message.message_id };
  }

  #accept(message: MeshMessage, recipient: string): void {
    this.#accepted.set(message.message_id, message);
    this.#idempotency.add(`${message.sender_brain_id}|${message.idempotency_key}`);
    this.#lastSequence.set(message.sender_brain_id, message.sequence);
    this.#consecutiveRejections.delete(message.sender_brain_id);
    this.#trace.record(traceEntryFor(message, this.#now(), 'accepted', { recipient }));
  }

  #flushPending(sender: string): void {
    const pending = this.#pending.get(sender);
    if (!pending) return;
    for (;;) {
      const next = pending.get((this.#lastSequence.get(sender) ?? 0) + 1);
      if (!next) break;
      pending.delete(next.message.sequence);
      const outcome = this.receive(next);
      if (outcome.status === 'rejected') break;
    }
    if (pending.size === 0) this.#pending.delete(sender);
  }

  #pendingCount(): number {
    let total = 0;
    for (const pending of this.#pending.values()) total += pending.size;
    return total;
  }

  #detectLoop(message: MeshMessage): string | null {
    if (!message.causation_id) return null;
    const chain: MeshMessage[] = [];
    const seen = new Set<string>();
    let current = this.#accepted.get(message.causation_id);
    while (current && chain.length <= this.#limits.max_depth) {
      if (seen.has(current.message_id)) return 'causation chain contains a cycle';
      seen.add(current.message_id);
      chain.push(current);
      if (current.sender_brain_id === message.sender_brain_id && current.type === message.type) {
        return `sender ${message.sender_brain_id} repeats a ${message.type} inside its own causal chain`;
      }
      current = current.causation_id ? this.#accepted.get(current.causation_id) : undefined;
    }
    if (chain.length > this.#limits.max_depth) return `causation chain exceeds depth ${this.#limits.max_depth}`;
    return null;
  }

  #refuse(
    message: MeshMessage,
    code: MeshRejectionCode,
    reason: string,
    reasons?: readonly MeshRejection[],
  ): MeshReceiveResult {
    this.#rejected += 1;
    const failures = (this.#consecutiveRejections.get(message.sender_brain_id) ?? 0) + 1;
    this.#consecutiveRejections.set(message.sender_brain_id, failures);
    if (failures >= this.#limits.max_consecutive_rejections) this.#openCircuits.add(message.sender_brain_id);
    this.#trace.record(traceEntryFor(message, this.#now(), 'rejected', { code }));
    return { status: 'rejected', message_id: message.message_id, code, reasons: reasons ?? [{ code, message: reason }] };
  }

  /** Move queued envelopes for one recipient through `receive`. */
  deliver(recipient: string): MeshReceiveResult[] {
    return this.#transport.drainFor(recipient).map((envelope) => this.receive(envelope));
  }

  snapshot(): MeshRuntimeSnapshot {
    return {
      mission_id: this.#missionId,
      published: this.#published,
      accepted: this.#accepted.size,
      rejected: this.#rejected,
      duplicates: this.#duplicates,
      buffered: this.#buffered,
      quarantined: this.#quarantined,
      retried: this.#retried,
      open_circuits: [...this.#openCircuits].sort(),
      trace: this.#trace.entries(),
      limits: { ...this.#limits },
    };
  }
}

export function describeDecision(decision: MeshDecision): string {
  return decision.accepted ? `accepted ${decision.message.message_id}` : `${decision.code}: ${decision.reasons[0]?.message ?? ''}`;
}
