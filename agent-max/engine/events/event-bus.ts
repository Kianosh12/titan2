/**
 * Event bus contract of the Nora engine. Publishing is schema-checked,
 * subscription is type- and owner-scoped. This is Agent Max's own event
 * bus — nothing is shared with another engine's event stream.
 */

import type { NoraEventType } from '../../domain/events/domain-events.js'
import { validateEventEnvelope, type EventEnvelope } from '../../domain/events/domain-events.js'
import { NoraError } from '../../domain/errors.js'

export type EventMatcher = NoraEventType | '*'
export type EventHandler = (event: EventEnvelope) => void

export interface SubscriptionOptions {
  /** Restricts delivery to events of one owner. Required for isolation. */
  readonly ownerId?: string
}

export interface Subscription {
  readonly id: string
  unsubscribe(): void
}

export interface EventBus {
  publish(event: EventEnvelope): void
  subscribe(matcher: EventMatcher, handler: EventHandler, options?: SubscriptionOptions): Subscription
}

let subscriptionCounter = 0

interface ActiveSubscription {
  readonly id: string
  readonly matcher: EventMatcher
  readonly handler: EventHandler
  readonly ownerId?: string
}

export class InProcessEventBus implements EventBus {
  private readonly subscriptions = new Map<string, ActiveSubscription>()

  publish(event: EventEnvelope): void {
    const validation = validateEventEnvelope(event)
    if (!validation.ok) {
      throw new NoraError({
        category: 'validation',
        message: `invalid event envelope: ${validation.errors.join('; ')}`,
      })
    }
    for (const subscription of [...this.subscriptions.values()]) {
      if (!this.matches(subscription, event)) continue
      try {
        subscription.handler(event)
      } catch (error) {
        // A misbehaving subscriber never breaks publishing; the failure is
        // reported as a normalized internal error for observability.
        const normalized = NoraError.normalize(error)
        // eslint-disable-next-line no-console
        console.error(`[nora/event-bus] subscriber ${subscription.id} failed: ${normalized.code} ${normalized.message}`)
      }
    }
  }

  subscribe(matcher: EventMatcher, handler: EventHandler, options?: SubscriptionOptions): Subscription {
    subscriptionCounter += 1
    const id = `sub_${subscriptionCounter}`
    this.subscriptions.set(id, { id, matcher, handler, ...(options?.ownerId !== undefined && { ownerId: options.ownerId }) })
    return {
      id,
      unsubscribe: () => {
        this.subscriptions.delete(id)
      },
    }
  }

  subscriptionCount(): number {
    return this.subscriptions.size
  }

  private matches(subscription: ActiveSubscription, event: EventEnvelope): boolean {
    if (subscription.matcher !== '*' && subscription.matcher !== event.type) return false
    if (subscription.ownerId !== undefined && subscription.ownerId !== event.ownerId) return false
    return true
  }
}
