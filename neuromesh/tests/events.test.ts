import { describe, expect, it } from 'vitest';
import { InMemoryMeshBus } from '../src/observability/bus.js';
import type { MeshEvent } from '../src/contracts/events.js';
import { NOW } from './fixtures.js';

let seq = 0;
function event(overrides: Partial<MeshEvent> = {}): MeshEvent {
  seq += 1;
  return {
    event_id: `evt_${seq}` as never,
    contract_version: '1.0.0',
    type: 'mission.transitioned',
    channel: 'missions',
    sender: { kind: 'brain', id: 'brn_core' },
    seq,
    at: NOW,
    correlation_id: 'corr-1',
    payload: { n: seq },
    ...overrides,
  } as MeshEvent;
}

describe('event bus', () => {
  it('bus filters, counts dropped overflow and survives listener errors', () => {
    const bus = new InMemoryMeshBus({ capacity: 2, observability_capacity: 2 });
    const seen: string[] = [];
    const unsubscribe = bus.subscribe({ channels: ['missions'] }, (published) => seen.push(published.event_id as string));

    bus.publish(event());
    bus.publish(event());
    bus.publish(event());
    expect(seen).toHaveLength(3);
    expect(bus.dropped).toBe(1);
    expect(bus.history()).toHaveLength(2);

    unsubscribe();
    bus.publish(event());
    expect(seen).toHaveLength(3);

    const failing = bus.subscribe({}, () => {
      throw new Error('subscriber exploded');
    });
    const healthy: number[] = [];
    bus.subscribe({}, (published) => healthy.push(published.seq));
    bus.publish(event());
    expect(bus.listener_errors.map((error) => error.message)).toEqual(['subscriber exploded']);
    expect(healthy).toHaveLength(1);
    failing();

    bus.publish(event({ channel: 'other', correlation_id: 'corr-2' }));
    expect(bus.history({ channels: ['missions'] }).every((entry) => entry.channel === 'missions')).toBe(true);
    expect(bus.history({ correlation_id: 'corr-2' })).toHaveLength(1);

    for (let index = 0; index < 5; index += 1) {
      bus.record({ record_id: `r${index}`, kind: 'log', name: 'test', at: NOW, attributes: { index } });
    }
    expect(bus.records()).toHaveLength(2);
  });

  it('bus rejects an invalid event before delivery', () => {
    const bus = new InMemoryMeshBus();
    expect(() => bus.publish(event({ seq: -1 }))).toThrow(/non-negative integer/);
    expect(bus.subscriberCount).toBe(0);
  });
});
