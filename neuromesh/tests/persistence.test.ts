import { describe, expect, it } from 'vitest';
import { createInMemoryPersistence, InMemoryDefinitionStore } from '../src/persistence/memory.js';
import { InMemoryMemoryStore } from '../src/persistence/memory-store.js';
import { ValidationError } from '../src/errors.js';
import { NOW, mission } from './fixtures.js';

function memoryRecord(id = 'mem_one', overrides: Record<string, unknown> = {}) {
  return {
    memory_id: id as never,
    contract_version: '1.0.0',
    kind: 'semantic' as const,
    scope: 'agent' as const,
    owner_id: 'agt_one',
    content: { format: 'text' as const, value: 'deterministic renderer' },
    provenance: { origin: 'authored' as const, sources: [] },
    created_at: NOW,
    retention: { policy: 'persistent' as const },
    ...overrides,
  };
}

describe('persistence and memory', () => {
  it('definition stores keep versions and clone values', () => {
    const store = new InMemoryDefinitionStore<{ version: string; value: string }>();
    store.save('skl_a', '1.0.0', { version: '1.0.0', value: 'first' });
    store.save('skl_a', '1.1.0', { version: '1.1.0', value: 'second' });
    expect(store.versions('skl_a')).toEqual(['1.0.0', '1.1.0']);
    expect(store.load('skl_a')?.value).toBe('second');
    expect(store.load('skl_a', '1.0.0')?.value).toBe('first');

    const loaded = store.load('skl_a', '1.0.0')!;
    loaded.value = 'mutated';
    expect(store.load('skl_a', '1.0.0')?.value).toBe('first');
    expect(store.list()).toHaveLength(2);
  });

  it('mission, runtime state and history adapters round-trip', () => {
    const provider = createInMemoryPersistence();
    const record = {
      mission_id: mission().mission_id,
      state: 'running' as const,
      attempts: 1,
      transitions: [{ from: 'created' as const, to: 'initializing' as const, at: NOW, reason: 'boot' }],
    };
    provider.missions.save(record);
    expect(provider.missions.load(record.mission_id)?.state).toBe('running');
    expect(provider.missions.list()).toHaveLength(1);

    provider.runtime.save('run:1', { step: 3 });
    expect(provider.runtime.load('run:1')).toEqual({ step: 3 });
    expect(provider.runtime.delete('run:1')).toBe(true);
    expect(provider.runtime.load('run:1')).toBeUndefined();

    provider.history.append({ scope: 'agent', id: 'agt_one', version: '1.0.0', at: NOW, digest: 'abc', payload: {} });
    provider.history.append({ scope: 'agent', id: 'agt_two', version: '1.0.0', at: NOW, digest: 'def', payload: {} });
    expect(provider.history.history('agent', 'agt_one')).toHaveLength(1);
  });

  it('memory store enforces validation, ttl and cap', () => {
    let now = NOW;
    const store = new InMemoryMemoryStore({ clock: () => now, max_records: 2 });
    store.write(memoryRecord('mem_one'));
    expect(store.read('mem_one' as never)?.owner_id).toBe('agt_one');
    expect(() => store.write(memoryRecord('mem_bad', { scope: 'galaxy' }))).toThrow(ValidationError);

    store.write(memoryRecord('mem_two', { retention: { policy: 'session', ttl_ms: 1000 } }));
    now = '2026-12-05T00:00:02.000Z';
    expect(store.read('mem_two' as never)).toBeUndefined();
    expect(store.forget('mem_one' as never)).toBe(true);
    expect(store.forget('mem_one' as never)).toBe(false);

    store.write(memoryRecord('mem_three'));
    store.write(memoryRecord('mem_four'));
    expect(() => store.write(memoryRecord('mem_five'))).toThrow(/record cap/);

    const search = new InMemoryMemoryStore();
    search.write(memoryRecord('mem_a', { content: { format: 'text', value: 'alpha' }, kind: 'episodic' }));
    search.write(memoryRecord('mem_b', { content: { format: 'text', value: 'beta' }, kind: 'semantic' }));
    expect(search.query({ kinds: ['episodic'] }).map((entry) => entry.memory_id)).toEqual(['mem_a']);
    expect(search.query({ text: 'BET' }).map((entry) => entry.memory_id)).toEqual(['mem_b']);
    expect(search.query({ owner_id: 'someone' })).toEqual([]);
  });
});
