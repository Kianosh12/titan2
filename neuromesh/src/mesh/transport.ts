/**
 * Deterministic local transport (M2.4).
 *
 * The transport moves already-authorized envelopes. It is deliberately dumb:
 * no routing, no authority, no retries of its own. It can *lose* or *repeat*
 * deliveries under test control to exercise the runtime's at-least-once
 * handling; it never claims exactly-once delivery.
 *
 * The interface makes no network assumption: a future production adapter would
 * implement the same three methods.
 */

import type { MeshMessage } from './contracts.js';

export interface MeshEnvelope {
  message: MeshMessage;
  recipient_brain_id: string;
  delivery_attempt: number;
}

export interface MeshSendOutcome {
  ok: boolean;
  reason?: 'partitioned' | 'queue_full';
}

export interface MeshTransport {
  enqueue(envelope: MeshEnvelope): MeshSendOutcome;
  /** Remove and return every queued envelope addressed to `recipient`, FIFO. */
  drainFor(recipient: string): MeshEnvelope[];
  pending(): number;
  readonly sent: number;
  readonly dropped: number;
  history(): readonly MeshEnvelope[];
}

export interface LocalTransportOptions {
  capacity?: number;
  /** Return true when the recipient is unreachable; the runtime then retries or quarantines. */
  partition?: (recipient: string, envelope: MeshEnvelope) => boolean;
  /** Return true to enqueue a second copy of this envelope (duplicate delivery). */
  duplicate?: (envelope: MeshEnvelope) => boolean;
  now?: () => string;
}

export class LocalMeshTransport implements MeshTransport {
  readonly #queue: MeshEnvelope[] = [];
  readonly #history: MeshEnvelope[] = [];
  readonly #capacity: number;
  readonly #partition?: LocalTransportOptions['partition'];
  readonly #duplicate?: LocalTransportOptions['duplicate'];
  readonly #now: () => string;
  #sent = 0;
  #dropped = 0;

  constructor(options: LocalTransportOptions = {}) {
    this.#capacity = options.capacity ?? 1000;
    this.#partition = options.partition;
    this.#duplicate = options.duplicate;
    this.#now = options.now ?? (() => new Date().toISOString());
  }

  get sent(): number {
    return this.#sent;
  }

  get dropped(): number {
    return this.#dropped;
  }

  pending(): number {
    this.expire();
    return this.#queue.length;
  }

  history(): readonly MeshEnvelope[] {
    return [...this.#history];
  }

  enqueue(envelope: MeshEnvelope): MeshSendOutcome {
    if (this.#partition?.(envelope.recipient_brain_id, envelope)) {
      this.#dropped += 1;
      return { ok: false, reason: 'partitioned' };
    }
    if (this.#queue.length >= this.#capacity) {
      this.#dropped += 1;
      return { ok: false, reason: 'queue_full' };
    }
    const copy: MeshEnvelope = {
      message: envelope.message,
      recipient_brain_id: envelope.recipient_brain_id,
      delivery_attempt: envelope.delivery_attempt,
    };
    this.#queue.push(copy);
    this.#history.push(copy);
    this.#sent += 1;
    if (this.#duplicate?.(copy) && this.#queue.length < this.#capacity) {
      this.#queue.push({ ...copy });
      this.#history.push({ ...copy });
      this.#sent += 1;
    }
    this.expire();
    return { ok: true };
  }

  drainFor(recipient: string): MeshEnvelope[] {
    this.expire();
    const delivered: MeshEnvelope[] = [];
    for (let index = 0; index < this.#queue.length; ) {
      const candidate = this.#queue[index];
      if (candidate && candidate.recipient_brain_id === recipient) {
        delivered.push(candidate);
        this.#queue.splice(index, 1);
      } else {
        index += 1;
      }
    }
    return delivered;
  }

  /** Drop expired envelopes; at-least-once delivery does not resurrect expired work. */
  expire(): number {
    const now = Date.parse(this.#now());
    let expired = 0;
    for (let index = 0; index < this.#queue.length; ) {
      const envelope = this.#queue[index];
      if (!envelope) {
        index += 1;
        continue;
      }
      const expires = envelope.message.expires_at ? Date.parse(envelope.message.expires_at) : Number.NaN;
      if (Number.isFinite(expires) && Number.isFinite(now) && expires <= now) {
        this.#queue.splice(index, 1);
        this.#dropped += 1;
        expired += 1;
      } else {
        index += 1;
      }
    }
    return expired;
  }
}
