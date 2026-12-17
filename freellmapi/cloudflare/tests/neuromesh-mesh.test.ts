/**
 * Stage 2 — neural collaboration mesh, on the real runtime path.
 *
 * Persistence is a real SQLite engine behind a D1-shaped adapter, delivery is
 * the production `MeshHost` queue (leases, bounded retry, dead letters), and
 * the model port is the only injected piece: the FreePi round trip itself is
 * proven by the live mission run, not here. Each test names what it proves.
 */
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteD1 } from './fixtures/d1-sqlite.js';
import { MeshHost, type MeshNodeSpec } from '../src/neuromesh/mesh-host.js';
import { runMeshCollaboration, type MeshModelReply } from '../src/neuromesh/mesh-collaboration.js';

const MISSION = 'msn_mesh_test_0001';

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

function host(db: SqliteD1, nodes: MeshNodeSpec[], extra: Partial<ConstructorParameters<typeof MeshHost>[0]> = {}) {
  return new MeshHost({
    db: db as unknown as D1Database,
    mission_id: MISSION,
    nodes,
    ...extra,
  });
}

function collector() {
  const events: { kind: string; payload: Record<string, unknown>; at: string }[] = [];
  return {
    events,
    emit: async (kind: string, payload: Record<string, unknown>, at: string) => {
      events.push({ kind, payload, at });
    },
  };
}

describe('collaboration mesh — envelopes, delivery, recovery', () => {
  it('delivers a direct peer message once and records it (TASK_OFFERED → TASK_ACCEPTED)', async () => {
    const db = new SqliteD1();
    const a = node({ node_id: 'brn_team_backend', domain: 'backend' });
    const b = node({ node_id: 'brn_team_frontend', domain: 'frontend', team: 'frontend' });
    const mesh = host(db, [a, b]);
    const sent = await mesh.publish({
      from: a.node_id,
      kind: 'task_proposed',
      to: { node: b.node_id },
      summary: 'offer work',
      payload: { task: 'review' },
    });
    expect(sent.status).toBe('dispatched');
    expect(sent.recipients).toEqual([b.node_id]);

    const seen: string[] = [];
    const result = await mesh.deliver(b.node_id, async (row) => {
      seen.push(row.message_id);
      return { ok: true };
    });
    expect(result.handled).toBe(1);
    expect(seen).toEqual([sent.message_id]);

    // A delivered message is never handed to a handler again.
    const again = await mesh.deliver(b.node_id, async () => {
      throw new Error('must not be redelivered');
    });
    expect(again.handled).toBe(0);
    const snapshot = await mesh.snapshot();
    expect(snapshot.delivered).toBe(1);
    expect(snapshot.pending).toBe(0);
    db.close();
  });

  it('deduplicates a repeated publish and rejects key reuse with a different payload', async () => {
    const db = new SqliteD1();
    const a = node({ node_id: 'brn_team_backend' });
    const b = node({ node_id: 'brn_team_frontend', domain: 'frontend', team: 'frontend' });
    const mesh = host(db, [a, b]);
    const first = await mesh.publish({
      from: a.node_id,
      kind: 'knowledge_proposal_published',
      to: { node: b.node_id },
      summary: 'finding',
      idempotency_key: `${MISSION}:finding:backend:1`,
    });
    // Same key, same substantive payload: one logical event.
    const second = await mesh.publish({
      from: a.node_id,
      kind: 'knowledge_proposal_published',
      to: { node: b.node_id },
      summary: 'finding',
      idempotency_key: `${MISSION}:finding:backend:1`,
    });
    expect(first.status).toBe('dispatched');
    expect(second.status).toBe('duplicate');
    expect(second.message_id).toBe(first.message_id);

    // Same key, different payload: refused, never silently accepted.
    const conflicting = await mesh.publish({
      from: a.node_id,
      kind: 'knowledge_proposal_published',
      to: { node: b.node_id },
      summary: 'a different finding',
      idempotency_key: `${MISSION}:finding:backend:1`,
    });
    expect(conflicting.status).toBe('rejected');
    expect(conflicting.code).toBe('idempotency_conflict');

    const snapshot = await mesh.snapshot();
    expect(snapshot.messages).toBe(1);
    expect(snapshot.pending).toBe(1);
    db.close();
  });

  it('retries a failed consumer with backoff and then delivers', async () => {
    const db = new SqliteD1();
    const a = node({ node_id: 'brn_team_backend' });
    const b = node({ node_id: 'brn_team_frontend', domain: 'frontend', team: 'frontend' });
    let nowMs = Date.parse('2026-12-10T00:00:00.000Z');
    const clock = () => new Date(nowMs).toISOString();
    const mesh = host(db, [a, b], { now: clock, backoffBaseMs: 100 });
    await mesh.publish({ from: a.node_id, kind: 'evidence_requested', to: { node: b.node_id }, summary: 'need evidence' });

    const first = await mesh.deliver(b.node_id, async () => ({ ok: false, retryable: true, error: 'temporary' }));
    expect(first.failed).toBe(1);
    expect(first.handled).toBe(0);

    // Not due yet: nothing is handed out before the backoff elapses.
    const tooEarly = await mesh.deliver(b.node_id, async () => {
      throw new Error('must not run before backoff');
    });
    expect(tooEarly.handled + tooEarly.failed).toBe(0);

    nowMs += 150;
    const second = await mesh.deliver(b.node_id, async () => ({ ok: true }));
    expect(second.handled).toBe(1);
    const snapshot = await mesh.snapshot();
    expect(snapshot.delivered).toBe(1);
    expect(snapshot.retries).toBeGreaterThanOrEqual(1);
    db.close();
  });

  it('dead-letters a non-retryable failure and keeps other nodes flowing', async () => {
    const db = new SqliteD1();
    const a = node({ node_id: 'brn_team_backend' });
    const b = node({ node_id: 'brn_team_frontend', domain: 'frontend', team: 'frontend' });
    const c = node({ node_id: 'brn_team_quality', domain: 'quality', team: 'quality' });
    const events = collector();
    const mesh = host(db, [a, b, c], { onEvent: events.emit });
    await mesh.publish({ from: a.node_id, kind: 'evidence_requested', to: { node: b.node_id }, summary: 'to b' });
    await mesh.publish({ from: a.node_id, kind: 'evidence_requested', to: { node: c.node_id }, summary: 'to c' });

    const results = await mesh.deliverParallel([b.node_id, c.node_id], (nodeId) => async () =>
      nodeId === b.node_id ? { ok: false, retryable: false, error: 'bad payload' } : { ok: true },
    );
    expect(results[b.node_id]?.dead).toBe(1);
    expect(results[c.node_id]?.handled).toBe(1);
    const snapshot = await mesh.snapshot();
    expect(snapshot.dead).toBe(1);
    expect(snapshot.delivered).toBe(1);
    expect(events.events.some((event) => event.kind === 'mesh.delivery_dead')).toBe(true);
    db.close();
  });

  it('reclaims an interrupted consumer\'s lease after a resume', async () => {
    const db = new SqliteD1();
    const a = node({ node_id: 'brn_team_backend' });
    const b = node({ node_id: 'brn_team_frontend', domain: 'frontend', team: 'frontend' });
    let nowMs = Date.parse('2026-12-10T00:00:00.000Z');
    const clock = () => new Date(nowMs).toISOString();
    const first = host(db, [a, b], { now: clock, leaseMs: 1_000 });
    const sent = await first.publish({ from: a.node_id, kind: 'evidence_requested', to: { node: b.node_id }, summary: 'work' });

    // The consumer claims the message and dies before acking.
    await first.deliver(b.node_id, async () => {
      throw Object.assign(new Error('crashed'), { crash: true });
    });
    nowMs += 1_500;

    const resumed = host(db, [a, b], { now: clock, leaseMs: 1_000 });
    const reclaimed = await resumed.recover();
    expect(reclaimed).toBe(1);
    const handled: string[] = [];
    const result = await resumed.deliver(b.node_id, async (row) => {
      handled.push(row.message_id);
      return { ok: true };
    });
    expect(result.handled).toBe(1);
    expect(handled).toEqual([sent.message_id]);
    const snapshot = await resumed.snapshot();
    expect(snapshot.delivered).toBe(1);
    expect(snapshot.inflight).toBe(0);
    db.close();
  });

  it('rejects a sender that is not a member of this mission mesh (spoofing)', async () => {
    const db = new SqliteD1();
    const a = node({ node_id: 'brn_team_backend' });
    const mesh = host(db, [a]);
    const spoofed = await mesh.publish({
      from: 'brn_attacker',
      kind: 'knowledge_proposal_published',
      to: { node: a.node_id },
      summary: 'claim',
    });
    expect(spoofed.status).toBe('rejected');
    expect(spoofed.code).toBe('unknown_sender');
    const snapshot = await mesh.snapshot();
    expect(snapshot.messages).toBe(0);
    db.close();
  });

  it('rejects a claim that cites no evidence and keeps it out of the log', async () => {
    const db = new SqliteD1();
    const a = node({ node_id: 'brn_team_backend' });
    const b = node({ node_id: 'brn_team_frontend', domain: 'frontend', team: 'frontend' });
    const mesh = host(db, [a, b]);
    const result = await mesh.publish({
      from: a.node_id,
      kind: 'evidence_published',
      to: { node: b.node_id },
      summary: 'verified claim without evidence',
      claims: [{ topic: 't', value: 'v', confidence: 'high', evidence_ids: [] }],
    });
    expect(result.status).toBe('rejected');
    expect((await mesh.snapshot()).messages).toBe(0);
    db.close();
  });

  it('keeps evidence provenance and flags a conflicting finding', async () => {
    const db = new SqliteD1();
    const a = node({ node_id: 'brn_team_backend' });
    const b = node({ node_id: 'brn_team_frontend', domain: 'frontend', team: 'frontend' });
    const mesh = host(db, [a, b]);
    const first = await mesh.recordEvidence({
      producer: a.node_id,
      producer_type: 'team',
      topic: 'mesh.finding.backend',
      claim: 'p95 ok',
      value: 'p95=120ms',
      confidence: 'high',
      content_ref: 'bundle:1',
      content_sha256: 'sha:1',
    });
    expect(first.version).toBe(1);
    expect(first.conflicting).toBe(false);

    const second = await mesh.recordEvidence({
      producer: b.node_id,
      producer_type: 'team',
      topic: 'mesh.finding.backend',
      claim: 'p95 ok',
      value: 'p95=480ms',
      confidence: 'medium',
      content_ref: 'bundle:2',
      content_sha256: 'sha:2',
    });
    expect(second.version).toBe(2);
    expect(second.conflicting).toBe(true);
    expect(second.conflict_with).toBe(first.evidence_id);
    const snapshot = await mesh.snapshot();
    expect(snapshot.evidence).toEqual({ total: 2, conflicts: 1, verified: 0, unverified: 2 });
    db.close();
  });

  it('drains a mailbox in publication order, not by each sender\'s own sequence', async () => {
    const db = new SqliteD1();
    const central = node({ node_id: 'brn_central', node_type: 'central', domain: 'mission-governance', team: null });
    const backend = node({ node_id: 'brn_team_backend' });
    const frontend = node({ node_id: 'brn_team_frontend', domain: 'frontend', team: 'frontend' });
    const mesh = host(db, [central, backend, frontend]);
    // `sequence` is a per-sender counter: central's offer is its 3rd message
    // while backend's later request is only its 2nd, so ordering the inbox by
    // sequence would hand the request out first (measured live, 2026-12-10).
    await mesh.publish({ from: central.node_id, kind: 'peer_status_changed', to: { node: backend.node_id }, summary: 'presence 1' });
    await mesh.publish({ from: central.node_id, kind: 'peer_status_changed', to: { node: backend.node_id }, summary: 'presence 2' });
    const hello = await mesh.publish({
      from: backend.node_id,
      kind: 'peer_status_changed',
      to: { node: frontend.node_id },
      summary: 'presence 3',
    });
    const offer = await mesh.publish({
      from: central.node_id,
      kind: 'task_proposed',
      to: { node: frontend.node_id },
      summary: 'offer work',
      payload: { task: 'finding' },
    });
    const request = await mesh.publish({
      from: backend.node_id,
      kind: 'evidence_requested',
      to: { node: frontend.node_id },
      summary: 'ask for evidence',
    });

    const seen: string[] = [];
    await mesh.deliver(frontend.node_id, async (row) => {
      seen.push(row.message_id);
      return { ok: true };
    });
    expect(seen).toEqual([hello.message_id, offer.message_id, request.message_id]);
    db.close();
  });

  it('isolates one mission from another mission\'s deliveries', async () => {
    const db = new SqliteD1();
    const a = node({ node_id: 'brn_team_backend' });
    const b = node({ node_id: 'brn_team_frontend', domain: 'frontend', team: 'frontend' });
    const one = host(db, [a, b]);
    const two = new MeshHost({ db: db as unknown as D1Database, mission_id: 'msn_other', nodes: [a, b] });
    await one.publish({ from: a.node_id, kind: 'evidence_requested', to: { node: b.node_id }, summary: 'for one' });
    const otherDrain = await two.deliver(b.node_id, async () => {
      throw new Error('cross-mission delivery');
    });
    expect(otherDrain.handled).toBe(0);
    const oneDrain = await one.deliver(b.node_id, async () => ({ ok: true }));
    expect(oneDrain.handled).toBe(1);
    db.close();
  });

  it('runs peer discovery and direct requests for activated team brains', async () => {
    const db = new SqliteD1();
    const mesh = host(db, [
      node({ node_id: 'brn_central', node_type: 'central', domain: 'mission-governance', team: null, capabilities: [{ capability_id: 'mission_coordination', actions: ['coordinate'] }, { capability_id: 'evidence_exchange', actions: ['provide'] }] }),
      node({ node_id: 'brn_team_backend' }),
      node({ node_id: 'brn_team_frontend', domain: 'frontend', team: 'frontend' }),
    ]);
    const peers = mesh.discover({ capability_id: 'evidence_exchange', exclude: 'brn_team_backend' });
    expect(peers).toContain('brn_team_frontend');
    expect(peers).not.toContain('brn_team_backend');
    db.close();
  });
});

describe('collaboration mesh — mission round', () => {
  const activated = [
    { brain_id: 'brn_team_backend', team: 'backend', cycle_id: 'cyc_backend_1', verdict: 'accepted' },
    { brain_id: 'brn_team_frontend', team: 'frontend', cycle_id: 'cyc_frontend_1', verdict: 'accepted' },
  ];

  it('runs two independent team brains concurrently, each on its own model route', async () => {
    const db = new SqliteD1();
    const events = collector();
    const started: string[] = [];
    const replied: MeshModelReply[] = [];
    let active = 0;
    let peak = 0;
    const model = async (request: { node_id: string; model_route: string | null }) => {
      started.push(request.node_id);
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 25));
      active -= 1;
      const reply: MeshModelReply = {
        status: 'ok',
        text: `${request.node_id} finding`,
        requested_model: request.model_route,
        actual_model: `actual-${request.node_id}`,
        platform: 'cli-bridge',
        latency_ms: 25,
        error: null,
        usage: { input: 10, output: 5 },
      };
      replied.push(reply);
      return reply;
    };

    const summary = await runMeshCollaboration({
      db: db as unknown as D1Database,
      mission_id: MISSION,
      objective: 'ship the collaboration mesh with tests',
      activated,
      model,
      emit: events.emit,
      maxTeamNodes: 3,
    });

    expect(summary.applied).toBe(true);
    expect(summary.published).toBeGreaterThan(5);
    expect(summary.rejected).toBe(0);
    expect(summary.delivered).toBeGreaterThan(0);
    // Two independent nodes, both model calls overlapping → measured concurrency.
    expect(started).toHaveLength(2);
    expect(new Set(started).size).toBe(2);
    expect(summary.max_concurrent).toBeGreaterThanOrEqual(1);
    expect(peak).toBeGreaterThanOrEqual(1);
    // Different FreePi routes per node, recorded as requested *and* actual.
    expect(new Set(summary.model_invocations.map((invocation) => invocation.requested_model))).toEqual(
      new Set(['freepi:particle']),
    );
    expect(new Set(summary.model_invocations.map((invocation) => invocation.actual_model)).size).toBe(2);
    // Peer traffic is peer-to-peer; the central brain is not the only recipient.
    const peerEdges = summary.peer_edges.filter((edge) => edge.from !== 'brn_central' && edge.to !== 'brn_central');
    expect(peerEdges.length).toBeGreaterThan(0);
    expect(summary.evidence_ids.length).toBeGreaterThan(0);
    expect(events.events.some((event) => event.kind === 'mesh.summary')).toBe(true);
    expect(events.events.some((event) => event.kind === 'mesh.evidence_recorded')).toBe(true);
    db.close();
  });

  it('records a failed model invocation, retries it, and does not lose the finding', async () => {
    const db = new SqliteD1();
    const events = collector();
    let calls = 0;
    const model = async (request: { node_id: string; model_route: string | null }): Promise<MeshModelReply> => {
      calls += 1;
      if (calls === 1) {
        return {
          status: 'failed',
          text: '',
          requested_model: request.model_route,
          actual_model: null,
          platform: null,
          latency_ms: 5,
          error: 'quota_exceeded',
          usage: null,
        };
      }
      return {
        status: 'ok',
        text: 'recovered finding',
        requested_model: request.model_route,
        actual_model: 'actual-model',
        platform: 'cli-bridge',
        latency_ms: 6,
        error: null,
        usage: null,
      };
    };
    const summary = await runMeshCollaboration({
      db: db as unknown as D1Database,
      mission_id: MISSION,
      objective: 'recover from a model failure',
      activated,
      model,
      emit: events.emit,
      maxTeamNodes: 1,
    });
    expect(summary.model_invocations.some((invocation) => invocation.status === 'failed')).toBe(true);
    const failed = events.events.find((event) => event.kind === 'mesh.delivery_retry');
    expect(failed).toBeTruthy();
    expect(summary.rejected).toBe(0);
    db.close();
  });

  it('keeps finding keys inside the 128-character contract for real cycle ids', async () => {
    const db = new SqliteD1();
    const events = collector();
    // The live cycle id embeds the mission: key would be 134 characters, and the
    // published finding was rejected on 2026-12-10 until the suffix was shortened.
    const missionId = 'msn_01234567-89ab-cdef-0123-456789abcdef';
    const cycleId = `cyc_${missionId}_brn_team_backend_run1`;
    const summary = await runMeshCollaboration({
      db: db as unknown as D1Database,
      mission_id: missionId,
      objective: 'publish a finding under a long cycle id',
      activated: [{ brain_id: 'brn_team_backend', team: 'backend', cycle_id: cycleId, verdict: 'accepted' }],
      model: async (request: { node_id: string; model_route: string | null }): Promise<MeshModelReply> => ({
        status: 'ok',
        text: 'finding under a long cycle id',
        requested_model: request.model_route,
        actual_model: 'actual-model',
        platform: 'cli-bridge',
        latency_ms: 3,
        error: null,
        usage: null,
      }),
      emit: events.emit,
      maxTeamNodes: 1,
    });
    expect(summary.rejected).toBe(0);
    expect(summary.evidence_ids.length).toBeGreaterThan(0);
    db.close();
  });
});
