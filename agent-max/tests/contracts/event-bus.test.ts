import { describe, expect, it } from 'vitest'
import { InProcessEventBus } from '../../engine/events/event-bus.js'
import { NORA_EVENT_TYPES, type EventEnvelope } from '../../domain/events/domain-events.js'
import { EventIdOf, OwnerIdOf } from '../../domain/identifiers.js'
import { makeOwner } from '../helpers/fakes.js'

function envelope(overrides: Partial<EventEnvelope> = {}): EventEnvelope {
  return {
    eventId: EventIdOf.create(),
    type: 'execution.completed',
    occurredAt: new Date().toISOString(),
    schemaVersion: 1,
    ownerId: makeOwner(),
    payload: {},
    ...overrides,
  }
}

describe('EventBus contract', () => {
  it('delivers events to type-matched subscribers', () => {
    const bus = new InProcessEventBus()
    const received: EventEnvelope[] = []
    bus.subscribe('execution.completed', (event) => received.push(event))
    const event = envelope()
    bus.publish(event)
    expect(received).toEqual([event])
  })

  it('does not deliver events of other types', () => {
    const bus = new InProcessEventBus()
    const received: EventEnvelope[] = []
    bus.subscribe('execution.failed', (event) => received.push(event))
    bus.publish(envelope({ type: 'execution.completed' }))
    expect(received).toEqual([])
  })

  it('rejects envelopes that fail the event schema', () => {
    const bus = new InProcessEventBus()
    expect(() => bus.publish(envelope({ ownerId: 'user-1' as never }))).toThrowError(/ownerId/)
    expect(() => bus.publish(envelope({ schemaVersion: 99 }))).toThrowError(/schemaVersion/)
  })

  it('scopes subscribers by owner and never leaks across owners', () => {
    const bus = new InProcessEventBus()
    const received: EventEnvelope[] = []
    const ownerA = makeOwner()
    bus.subscribe('execution.completed', (event) => received.push(event), { ownerId: ownerA })
    bus.publish(envelope({ ownerId: OwnerIdOf.create() }))
    expect(received).toEqual([])
    const mine = envelope({ ownerId: ownerA })
    bus.publish(mine)
    expect(received).toEqual([mine])
  })

  it('unsubscribes cleanly', () => {
    const bus = new InProcessEventBus()
    const received: EventEnvelope[] = []
    const subscription = bus.subscribe('*', (event) => received.push(event))
    bus.publish(envelope())
    subscription.unsubscribe()
    bus.publish(envelope())
    expect(received).toHaveLength(1)
    expect(bus.subscriptionCount()).toBe(0)
  })

  it('isolates subscriber failures from publishing', () => {
    const bus = new InProcessEventBus()
    bus.subscribe('*', () => {
      throw new Error('subscriber exploded with api_key=sk-abc1234567890')
    })
    expect(() => bus.publish(envelope())).not.toThrow()
  })

  it('uses the declared event vocabulary', () => {
    expect(NORA_EVENT_TYPES).toContain('agent.registered')
    expect(NORA_EVENT_TYPES).toContain('execution.state_changed')
    expect(NORA_EVENT_TYPES).toContain('execution.completed')
    expect(NORA_EVENT_TYPES).toContain('execution.failed')
    expect(NORA_EVENT_TYPES).toContain('tool.invoked')
    expect(NORA_EVENT_TYPES).toContain('model.invoked')
  })
})
