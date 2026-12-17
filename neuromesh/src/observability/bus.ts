import type {
  EventFilter,
  EventListener,
  MeshEvent,
  MeshTransport,
  ObservabilityRecord,
  ObservabilitySink,
  Unsubscribe,
} from '../contracts/events.js';
import { eventMatches, validateMeshEvent } from '../contracts/events.js';

export interface InMemoryMeshBusOptions {
  capacity?: number;
  observability_capacity?: number;
}

interface Subscription {
  filter: EventFilter;
  listener: EventListener;
}

/**
 * Bounded in-memory transport. Bounded on purpose: event floods must not grow
 * memory without limit, so the oldest events are evicted and counted.
 */
export class InMemoryMeshBus implements MeshTransport, ObservabilitySink {
  readonly #subscriptions = new Set<Subscription>();
  readonly #events: MeshEvent[] = [];
  readonly #observability: ObservabilityRecord[] = [];
  readonly #capacity: number;
  readonly #observabilityCapacity: number;
  dropped = 0;
  listener_errors: Error[] = [];

  constructor(options: InMemoryMeshBusOptions = {}) {
    this.#capacity = options.capacity ?? 512;
    this.#observabilityCapacity = options.observability_capacity ?? 256;
  }

  publish(event: MeshEvent): void {
    validateMeshEvent(event);
    this.#events.push(event);
    if (this.#events.length > this.#capacity) {
      this.#events.shift();
      this.dropped += 1;
    }
    for (const subscription of [...this.#subscriptions]) {
      if (!eventMatches(event, subscription.filter)) continue;
      try {
        subscription.listener(event);
      } catch (error) {
        this.listener_errors.push(error as Error);
      }
    }
  }

  subscribe(filter: EventFilter, listener: EventListener): Unsubscribe {
    const subscription: Subscription = { filter, listener };
    this.#subscriptions.add(subscription);
    return () => {
      this.#subscriptions.delete(subscription);
    };
  }

  history(filter: EventFilter = {}): MeshEvent[] {
    return this.#events.filter((event) => eventMatches(event, filter));
  }

  record(entry: ObservabilityRecord): void {
    this.#observability.push(entry);
    if (this.#observability.length > this.#observabilityCapacity) this.#observability.shift();
  }

  records(): ObservabilityRecord[] {
    return [...this.#observability];
  }

  get subscriberCount(): number {
    return this.#subscriptions.size;
  }
}
