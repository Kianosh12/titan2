/**
 * Stage 2 defects A (idempotency), C (evidence certainty) and D (retry pacing),
 * on the production `MeshHost` queue over a real SQLite engine.
 */
import { describe, expect, it } from 'vitest';
import { SqliteD1 } from './fixtures/d1-sqlite.js';
import { evaluateEvidenceClaim, MeshHost, type MeshNodeSpec } from '../src/neuromesh/mesh-host.js';

const MISSION = 'msn_mesh_defect_test_0001';
const DIGEST = 'a'.repeat(64);

function node(overrides: Partial<MeshNodeSpec> & { node_id: string }): MeshNodeSpec {
  return {
    node_type: 'team',
    team: 'backend',
    domain: 'backend',
    capabilities: [{ capability_id: 'evidence_exchange', actions: ['provide'] }],
    model_route: 'freepi:particle',
    ...overrides,
  };
}

function clockFrom(start = Date.parse('2026-12-10T00:00:00.000Z')) {
  let nowMs = start;
  return {
    now: () => new Date(nowMs).toISOString(),
    advance: (ms: number) => {
      nowMs += ms;
    },
  };
}

function host(db: SqliteD1, nodes: MeshNodeSpec[], extra: Partial<ConstructorParameters<typeof MeshHost>[0]> = {}) {
  return new MeshHost({ db: db as unknown as D1Database, mission_id: MISSION, nodes, ...extra });
}

function collector() {
  const events: { kind: string; payload: Record<string, unknown>; at: string }[] = [];
  return { events, emit: async (kind: string, payload: Record<string, unknown>, at: string) => void events.push({ kind, payload, at }) };
}

describe('defect A — idempotency names the logical operation', () => {
  it('derives a stable, contract-valid key so a retried publish is one event', async () => {
    const db = new SqliteD1();
    const a = node({ node_id: 'brn_team_backend' });
    const b = node({ node_id: 'brn_team_frontend', domain: 'frontend', team: 'frontend' });
    const mesh = host(db, [a, b]);
    const payload = { task: 'review', scope: 'payments' };
    const first = await mesh.publish({ from: a.node_id, kind: 'task_proposed', to: { node: b.node_id }, summary: 'offer', payload });
    // The retry recomputes the same payload: one logical event, one delivery.
    const retry = await mesh.publish({ from: a.node_id, kind: 'task_proposed', to: { node: b.node_id }, summary: 'offer', payload });
    expect(first.status).toBe('dispatched');
    expect(retry.status).toBe('duplicate');
    expect(retry.message_id).toBe(first.message_id);

    const row = await db
      .prepare('SELECT idempotency_key FROM neuromesh_mesh_messages WHERE mission_id = ?')
      .bind(MISSION)
      .first<{ idempotency_key: string }>();
    const key = row?.idempotency_key ?? '';
    expect(key).toMatch(/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/);
    expect(key.length).toBeLessThanOrEqual(128);
    const snapshot = await mesh.snapshot();
    expect(snapshot.messages).toBe(1);
    expect(snapshot.delivered + snapshot.pending).toBe(1);
    db.close();
  });

  it('never collides across independent nodes publishing the same payload', async () => {
    const db = new SqliteD1();
    const a = node({ node_id: 'brn_team_backend' });
    const c = node({ node_id: 'brn_team_test', domain: 'test', team: 'test' });
    const mesh = host(db, [a, c]);
    const payload = { state: 'ready' };
    const one = await mesh.publish({ from: a.node_id, kind: 'peer_status_changed', to: { node: c.node_id }, summary: 'status', payload });
    const two = await mesh.publish({ from: c.node_id, kind: 'peer_status_changed', to: { node: a.node_id }, summary: 'status', payload });
    expect(one.status).toBe('dispatched');
    expect(two.status).toBe('dispatched');
    expect(one.message_id).not.toBe(two.message_id);
    const snapshot = await mesh.snapshot();
    expect(snapshot.messages).toBe(2);
    expect(snapshot.pending).toBe(2);
    db.close();
  });

  it('treats a retry that only rewrites volatile timing as the same event', async () => {
    const db = new SqliteD1();
    const a = node({ node_id: 'brn_team_backend' });
    const b = node({ node_id: 'brn_team_frontend', domain: 'frontend', team: 'frontend' });
    const mesh = host(db, [a, b]);
    const key = `${MISSION}:model-end:msg_1:1`;
    const first = await mesh.publish({
      from: a.node_id, kind: 'model_invocation_completed', to: { node: b.node_id }, summary: 'completed',
      payload: { invocation_id: 'min_1', actual_model: 'freepi:particle', latency_ms: 1200, status: 'ok' },
      idempotency_key: key,
    });
    const retry = await mesh.publish({
      from: a.node_id, kind: 'model_invocation_completed', to: { node: b.node_id }, summary: 'completed',
      payload: { invocation_id: 'min_1', actual_model: 'freepi:particle', latency_ms: 9, status: 'ok' },
      idempotency_key: key,
    });
    expect(first.status).toBe('dispatched');
    expect(retry.status).toBe('duplicate');
    // A different substantive payload under the same key is refused.
    const conflict = await mesh.publish({
      from: a.node_id, kind: 'model_invocation_completed', to: { node: b.node_id }, summary: 'completed',
      payload: { invocation_id: 'min_1', actual_model: 'freepi:deepseek', latency_ms: 9, status: 'ok' },
      idempotency_key: key,
    });
    expect(conflict.status).toBe('rejected');
    expect(conflict.code).toBe('idempotency_conflict');
    db.close();
  });
});

describe('defect C — an assertion is not verified evidence', () => {
  function evidenceInput(overrides: Partial<Parameters<MeshHost['recordEvidence']>[0]> = {}) {
    return {
      producer: 'brn_team_backend',
      producer_type: 'team' as const,
      task_id: 'tsk_1',
      topic: 'cache.policy',
      claim: 'The cache must be invalidated on write',
      value: 'cache must be invalidated on write',
      confidence: 'medium' as const,
      content_ref: 'model:freepi:particle:min_1',
      content_sha256: DIGEST,
      ...overrides,
    };
  }

  it('stores a producer assertion as unverified even when the producer says otherwise', async () => {
    const db = new SqliteD1();
    const a = node({ node_id: 'brn_team_backend' });
    const mesh = host(db, [a]);
    const recorded = await mesh.recordEvidence(evidenceInput({ verified: true, verified_by: 'brn_team_backend' }));
    expect(recorded.verification_status).toBe('unverified');
    expect(recorded.unverified_reasons).toContain('self_verification');
    expect(recorded.unverified_reasons).toContain('claimed_verified_without_proof');

    const snapshot = await mesh.snapshot();
    expect(snapshot.evidence).toEqual({ total: 1, conflicts: 0, verified: 0, unverified: 1 });
    const row = await db
      .prepare('SELECT verified, verification_status, verified_by FROM neuromesh_mesh_evidence WHERE mission_id = ?')
      .bind(MISSION)
      .first<{ verified: number; verification_status: string; verified_by: string | null }>();
    expect(Number(row?.verified)).toBe(0);
    expect(row?.verification_status).toBe('unverified');
    expect(row?.verified_by).toBeNull();
    db.close();
  });

  it('grants verified only with task, ref, real digest and a different verifier', async () => {
    const db = new SqliteD1();
    const a = node({ node_id: 'brn_team_backend' });
    const b = node({ node_id: 'brn_team_test', domain: 'test', team: 'test' });
    const mesh = host(db, [a, b]);
    const verified = await mesh.recordEvidence(
      evidenceInput({ verified: true, verified_by: 'brn_team_test', verification_ref: 'tsk_1:review:42' }),
    );
    expect(verified.verification_status).toBe('verified');
    expect(verified.unverified_reasons).toEqual([]);

    const missingTask = await mesh.recordEvidence(
      evidenceInput({ task_id: null, verified: true, verified_by: 'brn_team_test', verification_ref: 'r1' }),
    );
    expect(missingTask.verification_status).toBe('unverified');
    expect(missingTask.unverified_reasons).toContain('missing_task');

    const fakeDigest = await mesh.recordEvidence(
      evidenceInput({ content_sha256: 'invocation:min_1', verified: true, verified_by: 'brn_team_test', verification_ref: 'r2' }),
    );
    expect(fakeDigest.unverified_reasons).toContain('content_digest_not_sha256');

    const snapshot = await mesh.snapshot();
    expect(snapshot.evidence).toEqual({ total: 3, conflicts: 0, verified: 1, unverified: 2 });
    db.close();
  });

  it('evaluates the rule directly for every missing element', () => {
    const base = {
      mission_id: MISSION,
      producer: 'brn_team_backend',
      task_id: 'tsk_1',
      content_ref: 'model:x',
      content_sha256: DIGEST,
      verified_by: 'brn_team_test',
      verification_ref: 'r1',
    };
    expect(evaluateEvidenceClaim(base).status).toBe('verified');
    expect(evaluateEvidenceClaim({ ...base, verification_ref: null }).reasons).toContain('missing_verification_ref');
    expect(evaluateEvidenceClaim({ ...base, verified_by: null }).reasons).toContain('missing_verifier');
    expect(evaluateEvidenceClaim({ ...base, content_ref: '' }).reasons).toContain('missing_evidence_ref');
    expect(evaluateEvidenceClaim({ ...base, mission_id: '' }).reasons).toContain('missing_mission');
    expect(evaluateEvidenceClaim({ ...base, producer: '' }).reasons).toContain('missing_producer');
  });
});

describe('defect D — bounded exponential backoff with jitter', () => {
  it('spaces retries (no busy loop), counts retries accurately and ends delivered', async () => {
    const db = new SqliteD1();
    const a = node({ node_id: 'brn_team_backend' });
    const b = node({ node_id: 'brn_team_frontend', domain: 'frontend', team: 'frontend' });
    const clock = clockFrom();
    const events = collector();
    const mesh = host(db, [a, b], { now: clock.now, backoffBaseMs: 100, maxAttempts: 5, onEvent: events.emit });
    await mesh.publish({ from: a.node_id, kind: 'evidence_requested', to: { node: b.node_id }, summary: 'need evidence' });

    const attemptDelays: number[] = [];
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const result = await mesh.deliver(b.node_id, async () => ({ ok: false, retryable: true, error: 'temporary' }));
      expect(result.failed).toBe(1);
      // Immediately after a failure nothing is due: no busy loop.
      const busy = await mesh.deliver(b.node_id, async () => ({ ok: true }));
      expect(busy.handled + busy.failed).toBe(0);
      clock.advance(1000);
      const retryEvents = events.events.filter((event) => event.kind === 'mesh.delivery_retry');
      attemptDelays.push(Number(retryEvents[retryEvents.length - 1]?.payload.backoff_ms));
    }
    // attempt 1 base 100 → [50,150); attempt 2 base 200 → [100,300); both capped.
    expect(attemptDelays[0]).toBeGreaterThanOrEqual(50);
    expect(attemptDelays[0]).toBeLessThan(150);
    expect(attemptDelays[1]).toBeGreaterThanOrEqual(100);
    expect(attemptDelays[1]).toBeLessThan(300);
    // Deterministic jitter: the same attempt and delivery reproduce the delay.
    expect(attemptDelays[0]).not.toBe(attemptDelays[1]);

    const done = await mesh.deliver(b.node_id, async () => ({ ok: true }));
    expect(done.handled).toBe(1);
    const snapshot = await mesh.snapshot();
    expect(snapshot.delivered).toBe(1);
    expect(snapshot.retries).toBe(2);
    db.close();
  });

  it('dead-letters when attempts are exhausted and stops retrying', async () => {
    const db = new SqliteD1();
    const a = node({ node_id: 'brn_team_backend' });
    const b = node({ node_id: 'brn_team_frontend', domain: 'frontend', team: 'frontend' });
    const clock = clockFrom();
    const events = collector();
    const mesh = host(db, [a, b], { now: clock.now, backoffBaseMs: 10, maxAttempts: 2, onEvent: events.emit });
    await mesh.publish({ from: a.node_id, kind: 'evidence_requested', to: { node: b.node_id }, summary: 'need evidence' });

    await mesh.deliver(b.node_id, async () => ({ ok: false, retryable: true, error: 'temporary' }));
    clock.advance(100);
    const second = await mesh.deliver(b.node_id, async () => ({ ok: false, retryable: true, error: 'still failing' }));
    expect(second.dead).toBe(1);

    clock.advance(10_000);
    const after = await mesh.deliver(b.node_id, async () => {
      throw new Error('a dead letter is never handed out again');
    });
    expect(after.handled + after.failed + after.dead).toBe(0);
    const snapshot = await mesh.snapshot();
    expect(snapshot.dead).toBe(1);
    expect(snapshot.retries).toBe(1);
    const dead = events.events.filter((event) => event.kind === 'mesh.delivery_dead');
    expect(dead).toHaveLength(1);
    expect(dead[0]?.payload.attempt).toBe(2);
    db.close();
  });

  it('does not retry a non-retryable failure', async () => {
    const db = new SqliteD1();
    const a = node({ node_id: 'brn_team_backend' });
    const b = node({ node_id: 'brn_team_frontend', domain: 'frontend', team: 'frontend' });
    const clock = clockFrom();
    const mesh = host(db, [a, b], { now: clock.now, backoffBaseMs: 10, maxAttempts: 5 });
    await mesh.publish({ from: a.node_id, kind: 'evidence_requested', to: { node: b.node_id }, summary: 'need evidence' });
    const result = await mesh.deliver(b.node_id, async () => ({ ok: false, retryable: false, error: 'permanent' }));
    expect(result.dead).toBe(1);
    clock.advance(10_000);
    const after = await mesh.deliver(b.node_id, async () => ({ ok: true }));
    expect(after.handled).toBe(0);
    db.close();
  });
});
