import { describe, expect, it } from 'vitest';
import { DEFAULT_MESH_LIMITS } from '../src/mesh/contracts.js';
import { MeshRuntime } from '../src/mesh/runtime.js';
import { LocalMeshTransport } from '../src/mesh/transport.js';
import type { MeshEnvelope } from '../src/mesh/transport.js';
import { MISSION, NOW, meshMessage, meshWorld, scopeOf } from './mesh-fixtures.js';

function setup(options: { limits?: Partial<typeof DEFAULT_MESH_LIMITS>; partition?: Set<string>; capacity?: number } = {}) {
  const world = meshWorld();
  const transport = new LocalMeshTransport({
    ...(options.capacity !== undefined ? { capacity: options.capacity } : {}),
    partition: (recipient) => options.partition?.has(recipient) ?? false,
    now: () => now,
  });
  let now: string = NOW;
  const runtime = new MeshRuntime({
    membership: world.membership,
    transport,
    mission_id: MISSION,
    ...(options.limits ? { limits: options.limits } : {}),
    now: () => now,
  });
  return { world, transport, runtime, setNow: (value: string) => (now = value) };
}

const envelopeOf = (message: Parameters<MeshRuntime['receive']>[0]['message'], recipient: string): MeshEnvelope => ({
  message,
  recipient_brain_id: recipient,
  delivery_attempt: 0,
});

describe('mesh runtime delivery semantics', () => {
  it('dispatches to a direct recipient and accepts a valid delivery once', async () => {
    const { world, runtime, transport } = setup();
    const message = await meshMessage(world, { sender: 'brn_core', recipient: 'brn_local', type: 'request', key: 'rt1' });
    expect(runtime.publish(message).status).toBe('dispatched');
    expect(transport.pending()).toBe(1);
    const outcomes = runtime.deliver('brn_local');
    expect(outcomes.map((outcome) => outcome.status)).toEqual(['accepted']);
    expect(runtime.receive(envelopeOf(message, 'brn_local')).status).toBe('duplicate');
    expect(runtime.snapshot().duplicates).toBe(1);
  });

  it('is idempotent by sender + idempotency key at publish', async () => {
    const { world, runtime } = setup();
    const message = await meshMessage(world, { sender: 'brn_core', recipient: 'brn_local', type: 'request', key: 'rt2' });
    expect(runtime.publish(message).status).toBe('dispatched');
    expect(runtime.publish(message).status).toBe('duplicate');
  });

  it('buffers an out-of-order delivery and applies it once the gap fills', async () => {
    const { world, runtime, transport } = setup();
    const first = await meshMessage(world, { sender: 'brn_core', recipient: 'brn_local', type: 'request', key: 'rt3a', sequence: 1 });
    const second = await meshMessage(world, { sender: 'brn_core', recipient: 'brn_local', type: 'notification', key: 'rt3b', sequence: 2 });
    runtime.publish(first);
    runtime.publish(second);
    const queued = transport.drainFor('brn_local');
    expect(queued.map((envelope) => envelope.message.sequence)).toEqual([1, 2]);
    expect(runtime.receive(queued[1]!).status).toBe('buffered');
    expect(runtime.receive(queued[0]!).status).toBe('accepted');
    expect(runtime.lastSequenceFor('brn_core')).toBe(2);
    expect(runtime.acceptedMessages().map((message) => message.sequence)).toEqual([1, 2]);
  });

  it('refuses expired and stale messages, and the transport drops expired envelopes', async () => {
    const { world, runtime, transport, setNow } = setup();
    const expired = await meshMessage(world, {
      sender: 'brn_core',
      recipient: 'brn_local',
      type: 'request',
      key: 'rt4',
      expires_at: '2026-12-05T00:00:30.000Z',
    });
    expect(runtime.publish(expired).status).toBe('dispatched');
    setNow('2026-12-05T00:01:00.000Z');
    expect(transport.pending()).toBe(0);
    const stale = await meshMessage(world, {
      sender: 'brn_core',
      recipient: 'brn_local',
      type: 'request',
      key: 'rt4b',
      sequence: 2,
      created_at: '2026-12-04T00:00:00.000Z',
    });
    const result = runtime.publish(stale);
    expect(result.status).toBe('rejected');
    expect(result.code).toBe('stale');
  });

  it('retries a partitioned delivery and quarantines after retry exhaustion', async () => {
    const partition = new Set(['brn_local']);
    const { world, runtime, transport } = setup({ partition, limits: { max_retries: 2 } });
    const message = await meshMessage(world, { sender: 'brn_core', recipient: 'brn_local', type: 'request', key: 'rt5' });
    const result = runtime.publish(message);
    expect(result.status).toBe('quarantined');
    expect(result.attempts).toBe(3);
    expect(runtime.quarantineRecords()).toHaveLength(1);
    expect(runtime.quarantineRecords()[0]?.code).toBe('retry_exhausted');
    partition.clear();
    const retried = await meshMessage(world, { sender: 'brn_core', recipient: 'brn_local', type: 'request', key: 'rt5b', sequence: 2 });
    expect(runtime.publish(retried).status).toBe('dispatched');
    expect(transport.pending()).toBe(1);
  });

  it('refuses to publish past the backpressure bound', async () => {
    const { world, runtime } = setup({ limits: { max_pending: 1 } });
    const first = await meshMessage(world, { sender: 'brn_core', recipient: 'brn_local', type: 'request', key: 'rt6a', sequence: 1 });
    const second = await meshMessage(world, { sender: 'brn_core', recipient: 'brn_local', type: 'notification', key: 'rt6b', sequence: 2 });
    expect(runtime.publish(first).status).toBe('dispatched');
    const result = runtime.publish(second);
    expect(result.status).toBe('rejected');
    expect(result.code).toBe('backpressure');
  });

  it('refuses to publish past the mission message budget', async () => {
    const { world, runtime } = setup({ limits: { max_messages_per_mission: 1 } });
    const first = await meshMessage(world, { sender: 'brn_core', recipient: 'brn_local', type: 'request', key: 'rt7a', sequence: 1 });
    const second = await meshMessage(world, { sender: 'brn_core', recipient: 'brn_local', type: 'notification', key: 'rt7b', sequence: 2 });
    expect(runtime.publish(first).status).toBe('dispatched');
    const result = runtime.publish(second);
    expect(result.code).toBe('budget_exhausted');
  });

  it('detects a loop when a sender repeats its own message type in the causal chain', async () => {
    const { world, runtime } = setup();
    const first = await meshMessage(world, { sender: 'brn_core', recipient: 'brn_local', type: 'request', key: 'loop1', sequence: 1 });
    expect(runtime.receive(envelopeOf(first, 'brn_local')).status).toBe('accepted');
    const reply = await meshMessage(world, {
      sender: 'brn_local',
      recipient: 'brn_core',
      type: 'notification',
      key: 'loop2',
      sequence: 1,
      causation_id: first.message_id,
      depth: 1,
    });
    expect(runtime.receive(envelopeOf(reply, 'brn_core')).status).toBe('accepted');
    const again = await meshMessage(world, {
      sender: 'brn_core',
      recipient: 'brn_local',
      type: 'request',
      key: 'loop3',
      sequence: 2,
      causation_id: reply.message_id,
      depth: 2,
    });
    const result = runtime.receive(envelopeOf(again, 'brn_local'));
    expect(result.status).toBe('rejected');
    expect(result.code).toBe('loop_detected');
  });

  it('opens a circuit after repeated refusals and allows a reset', async () => {
    const { world, runtime } = setup();
    for (let index = 0; index < 3; index += 1) {
      const expired = await meshMessage(world, {
        sender: 'brn_core',
        recipient: 'brn_local',
        type: 'request',
        key: `circuit${index}`,
        sequence: 1,
        expires_at: '2026-12-04T23:59:59.000Z',
      });
      const result = runtime.receive(envelopeOf(expired, 'brn_local'));
      expect(result.status).toBe('rejected');
    }
    const valid = await meshMessage(world, { sender: 'brn_core', recipient: 'brn_local', type: 'request', key: 'circuit-ok', sequence: 1 });
    const open = runtime.receive(envelopeOf(valid, 'brn_local'));
    expect(open.code).toBe('circuit_open');
    runtime.resetCircuit('brn_core');
    expect(runtime.receive(envelopeOf(valid, 'brn_local')).status).toBe('accepted');
  });

  it('rejects a cross-mission envelope even when it is otherwise well-formed', async () => {
    const { world, runtime } = setup();
    const foreign = await meshMessage(world, {
      sender: 'brn_core',
      recipient: 'brn_local',
      type: 'request',
      key: 'rt10',
      mission_id: 'msn_other',
    });
    const result = runtime.receive(envelopeOf(foreign, 'brn_local'));
    expect(result.status).toBe('rejected');
    expect(result.code).toBe('cross_mission');
  });

  it('keeps the trace redacted and bounded', async () => {
    const { world, runtime } = setup({ limits: { max_trace_entries: 4 } });
    const marker = 'summary-marker-should-not-be-traced';
    for (let index = 0; index < 6; index += 1) {
      const message = await meshMessage(world, { sender: 'brn_core', recipient: 'brn_local', type: 'request', key: `trace${index}`, sequence: index + 1 });
      message.payload.summary = marker;
      runtime.publish(message);
      runtime.deliver('brn_local');
    }
    expect(runtime.trace.size).toBe(4);
    expect(JSON.stringify(runtime.trace.entries())).not.toContain(marker);
    expect(runtime.trace.isRedacted()).toBe(true);
  });
});
