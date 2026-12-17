import { describe, expect, it } from 'vitest';
import { DEFAULT_MESH_LIMITS, validateMeshMessage, type MeshValidationContext } from '../src/mesh/contracts.js';
import { MeshMembershipError } from '../src/mesh/membership.js';
import { MISSION, NOW, meshMessage, meshWorld, scopeOf } from './mesh-fixtures.js';

function context(world: ReturnType<typeof meshWorld>, overrides: Partial<MeshValidationContext> = {}): MeshValidationContext {
  return {
    now: NOW,
    mission_id: MISSION,
    limits: DEFAULT_MESH_LIMITS,
    brains: world.membership.snapshot(),
    ...overrides,
  };
}

describe('typed collaboration protocol', () => {
  it('accepts a well-formed request and keeps every routing field intact', async () => {
    const world = meshWorld();
    const message = await meshMessage(world, {
      sender: 'brn_core',
      recipient: 'brn_local',
      type: 'request',
      key: 'req1',
      scope: scopeOf('core'),
      unit_id: 'unit_core',
      capability: { capability_id: 'analysis', action: 'analyze' },
    });
    const decision = validateMeshMessage(message, context(world));
    expect(decision.accepted, decision.accepted ? '' : JSON.stringify(decision.reasons)).toBe(true);
    if (decision.accepted) {
      expect(decision.message.evidence_refs).toEqual([]);
      expect(decision.message.payload.digest).toMatch(/^[a-f0-9]{64}$/);
    }
  });

  it('treats a claimed authority field as a rejection, not as permission', async () => {
    const world = meshWorld();
    const message = {
      ...(await meshMessage(world, { sender: 'brn_core', recipient: 'brn_local', type: 'request', key: 'req2' })),
      authority: { allowed: true },
    };
    const decision = validateMeshMessage(message, context(world));
    expect(decision.accepted).toBe(false);
    if (!decision.accepted) expect(decision.code).toBe('authority_claim_not_permitted');
  });

  it('refuses a request from a brain that does not hold mission.assign', async () => {
    const world = meshWorld();
    const message = await meshMessage(world, { sender: 'brn_team', recipient: 'brn_local', type: 'request', key: 'req3' });
    const decision = validateMeshMessage(message, context(world));
    expect(decision.accepted).toBe(false);
    if (!decision.accepted) expect(decision.reasons[0]?.message).toContain('mission.assign');
  });

  it('refuses unknown senders and recipients', async () => {
    const world = meshWorld();
    const valid = await meshMessage(world, { sender: 'brn_core', recipient: 'brn_local', type: 'request', key: 'req4' });
    const unknownSender = { ...valid, sender_brain_id: 'brn_ghost' };
    const unknownRecipient = { ...valid, route: { kind: 'direct' as const, brain_id: 'brn_ghost' } };
    expect(validateMeshMessage(unknownSender, context(world)).accepted).toBe(false);
    const recipientDecision = validateMeshMessage(unknownRecipient, context(world));
    expect(recipientDecision.accepted).toBe(false);
    if (!recipientDecision.accepted) expect(recipientDecision.code).toBe('unknown_recipient');
  });

  it('refuses a message from another mission', async () => {
    const world = meshWorld();
    const message = await meshMessage(world, {
      sender: 'brn_core',
      recipient: 'brn_local',
      type: 'request',
      key: 'req5',
      mission_id: 'msn_other',
    });
    const decision = validateMeshMessage(message, context(world));
    expect(decision.accepted).toBe(false);
    if (!decision.accepted) expect(decision.code).toBe('cross_mission');
  });

  it('refuses a scope wider than the sender owns', async () => {
    const world = meshWorld();
    const message = await meshMessage(world, {
      sender: 'brn_local',
      recipient: 'brn_team',
      type: 'notification',
      key: 'req6',
      scope: scopeOf('ops'),
    });
    const decision = validateMeshMessage(message, context(world));
    expect(decision.accepted).toBe(false);
    if (!decision.accepted) expect(decision.code).toBe('cross_scope');
  });

  it('refuses cross-scope collaboration with an unrelated brain', async () => {
    const world = meshWorld();
    const message = await meshMessage(world, {
      sender: 'brn_fin',
      recipient: 'brn_local',
      type: 'notification',
      key: 'req7',
      scope: scopeOf('finance'),
    });
    const decision = validateMeshMessage(message, context(world));
    expect(decision.accepted).toBe(false);
    if (!decision.accepted) expect(decision.code).toBe('cross_scope');
  });

  it('refuses an escalation that does not reach an ancestor or governing brain', async () => {
    const world = meshWorld();
    const message = await meshMessage(world, { sender: 'brn_local', recipient: 'brn_ops', type: 'escalation', key: 'req8' });
    const decision = validateMeshMessage(message, context(world));
    expect(decision.accepted).toBe(false);
    if (!decision.accepted) expect(decision.code).toBe('unauthorized_escalation');
  });

  it('refuses expired, stale, future and foreign-version messages', async () => {
    const world = meshWorld();
    const valid = await meshMessage(world, { sender: 'brn_core', recipient: 'brn_local', type: 'request', key: 'req9' });
    const expired = { ...valid, expires_at: '2026-12-05T00:00:00.000Z' };
    const stale = { ...valid, created_at: '2026-12-04T00:00:00.000Z' };
    const future = { ...valid, created_at: '2026-12-07T00:00:00.000Z' };
    const wrongVersion = { ...valid, protocol_version: '2.0.0' };
    expect(validateMeshMessage(expired, context(world, { now: '2026-12-05T00:10:00.000Z' })).accepted).toBe(false);
    expect(validateMeshMessage(stale, context(world)).accepted).toBe(false);
    expect(validateMeshMessage(future, context(world)).accepted).toBe(false);
    const versionDecision = validateMeshMessage(wrongVersion, context(world));
    expect(versionDecision.accepted).toBe(false);
    if (!versionDecision.accepted) expect(versionDecision.code).toBe('incompatible_version');
  });

  it('refuses oversized payloads, secret material and malformed identifiers', async () => {
    const world = meshWorld();
    const valid = await meshMessage(world, { sender: 'brn_core', recipient: 'brn_local', type: 'request', key: 'req10' });
    const oversized = { ...valid, payload: { ...valid.payload, bytes: DEFAULT_MESH_LIMITS.max_payload_bytes + 1 } };
    const secret = { ...valid, access_token: 'redacted-in-test' };
    const malformed = { ...valid, message_id: 'not-a-message-id' };
    expect(validateMeshMessage(oversized, context(world)).accepted).toBe(false);
    const secretDecision = validateMeshMessage(secret, context(world));
    expect(secretDecision.accepted).toBe(false);
    if (!secretDecision.accepted) expect(secretDecision.code).toBe('secret_material_rejected');
    const malformedDecision = validateMeshMessage(malformed, context(world));
    expect(malformedDecision.accepted).toBe(false);
    if (!malformedDecision.accepted) expect(malformedDecision.code).toBe('invalid_message');
  });

  it('refuses replayed sequences and correlation mismatches against trusted state', async () => {
    const world = meshWorld();
    const message = await meshMessage(world, { sender: 'brn_core', recipient: 'brn_local', type: 'request', key: 'req11', sequence: 2 });
    const replay = validateMeshMessage(message, context(world, { last_sequence: new Map([['brn_core', 2]]) }));
    expect(replay.accepted).toBe(false);
    if (!replay.accepted) expect(replay.code).toBe('sequence_regression');

    const correlated = await meshMessage(world, {
      sender: 'brn_local',
      recipient: 'brn_team',
      type: 'notification',
      key: 'req12',
      causation_id: 'msg_parent1',
    });
    const mismatch = validateMeshMessage(
      correlated,
      context(world, {
        known_message_ids: new Set(['msg_parent1']),
        last_correlation_by_message: new Map([['msg_parent1', 'corr-other-0001']]),
      }),
    );
    expect(mismatch.accepted).toBe(false);
    if (!mismatch.accepted) expect(mismatch.code).toBe('correlation_mismatch');
  });
});

describe('mesh membership', () => {
  it('refuses an advertisement that widens ownership', () => {
    const world = meshWorld();
    expect(() =>
      world.membership.advertise('brn_local', [{ capability_id: 'analysis', domain: 'ops', actions: ['analyze'] }]),
    ).toThrow(MeshMembershipError);
  });

  it('refuses duplicate registration and mismatched ownership', () => {
    const world = meshWorld();
    expect(() =>
      world.membership.register({
        brain: world.local,
        ownership: world.ownerships.get('brn_local')!,
        capabilities: [{ capability_id: 'analysis', domain: 'core', actions: ['analyze'] }],
        now: NOW,
      }),
    ).toThrow(/already registered/);
    const other = world.ownerships.get('brn_team')!;
    expect(() =>
      world.membership.register({
        brain: world.ops,
        ownership: other,
        capabilities: [{ capability_id: 'analysis', domain: 'ops', actions: ['analyze'] }],
        now: NOW,
      }),
    ).toThrow(/another brain/);
  });

  it('discovers only active brains whose capability and ownership cover the request', () => {
    const world = meshWorld();
    const found = world.membership.discover({
      capability_id: 'analysis',
      action: 'analyze',
      scope: scopeOf('core'),
      exclude_brain_id: 'brn_core',
    });
    expect(found.map((candidate) => candidate.brain_id)).toEqual(['brn_local']);
    world.membership.setState('brn_local', 'suspended');
    expect(
      world.membership.discover({
        capability_id: 'analysis',
        action: 'analyze',
        scope: scopeOf('core'),
        exclude_brain_id: 'brn_core',
      }),
    ).toEqual([]);
  });
});
