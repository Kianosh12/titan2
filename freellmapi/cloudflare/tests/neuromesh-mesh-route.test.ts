/**
 * Stage 2 defect B — the FreePi route reaches every mesh node, and the route
 * actually used is recorded separately from the route the mission requested.
 */
import { describe, expect, it } from 'vitest';
import { SqliteD1 } from './fixtures/d1-sqlite.js';
import { MeshHost } from '../src/neuromesh/mesh-host.js';
import {
  DEFAULT_MESH_ROUTE,
  resolveMeshRoute,
  runMeshCollaboration,
  type MeshModelReply,
  type MeshModelRequest,
} from '../src/neuromesh/mesh-collaboration.js';

const MISSION = 'msn_mesh_route_test_0001';
const ACTIVATED = [
  { brain_id: 'brn_team_backend', team: 'backend', cycle_id: 'cyc_b1', verdict: 'accepted' },
  { brain_id: 'brn_team_frontend', team: 'frontend', cycle_id: 'cyc_f1', verdict: 'accepted' },
];

function invoker(calls: MeshModelRequest[]) {
  const model = async (request: MeshModelRequest): Promise<MeshModelReply> => {
    calls.push(request);
    return {
      status: 'ok',
      text: `${request.domain} finding`,
      requested_model: request.model_route,
      actual_model: `${request.model_route}#served`,
      platform: 'cli-bridge',
      latency_ms: 5,
      error: null,
      usage: { input_tokens: 11, output_tokens: 7, total_tokens: 18 },
    };
  };
  return model;
}

function events() {
  const list: { kind: string; payload: Record<string, unknown> }[] = [];
  return { list, emit: async (kind: string, payload: Record<string, unknown>) => void list.push({ kind, payload }) };
}

describe('defect B — route resolution policy is explicit', () => {
  it('keeps a FreePi mission route unchanged', () => {
    expect(resolveMeshRoute('freepi:deepseek-v4.1-flash')).toEqual({
      route: 'freepi:deepseek-v4.1-flash',
      source: 'mission',
      requested: 'freepi:deepseek-v4.1-flash',
    });
  });

  it('documents the absent-route default instead of hiding it', () => {
    expect(resolveMeshRoute(null)).toEqual({ route: DEFAULT_MESH_ROUTE, source: 'policy_default', requested: null });
    expect(resolveMeshRoute('  ')).toEqual({ route: DEFAULT_MESH_ROUTE, source: 'policy_default', requested: null });
    expect(resolveMeshRoute('auto')).toEqual({ route: DEFAULT_MESH_ROUTE, source: 'policy_freepi_only', requested: 'auto' });
  });

  it('reports a non-FreePi route as a substitution, never as the requested model', () => {
    expect(resolveMeshRoute('gpt-6-astra')).toEqual({
      route: DEFAULT_MESH_ROUTE,
      source: 'policy_freepi_only',
      requested: 'gpt-6-astra',
    });
  });
});

describe('defect B — propagation through a real mission round', () => {
  it('hands the mission FreePi route to every node and records actual attribution', async () => {
    const db = new SqliteD1();
    const calls: MeshModelRequest[] = [];
    const sink = events();
    const summary = await runMeshCollaboration({
      db: db as unknown as D1Database,
      mission_id: MISSION,
      objective: 'propagate the configured route',
      activated: ACTIVATED,
      model: invoker(calls),
      default_route: 'freepi:glm-5.3-flash',
      emit: sink.emit,
    });

    expect(summary.applied).toBe(true);
    expect(calls).toHaveLength(2);
    expect(new Set(calls.map((call) => call.model_route))).toEqual(new Set(['freepi:glm-5.3-flash']));
    expect(summary.model_invocations.every((invocation) => invocation.route_source === 'mission')).toBe(true);
    expect(summary.model_invocations.every((invocation) => invocation.requested_model === 'freepi:glm-5.3-flash')).toBe(true);
    expect(summary.model_invocations.every((invocation) => invocation.actual_model === 'freepi:glm-5.3-flash#served')).toBe(true);
    expect(summary.model_invocations[0]?.usage).toEqual({ input_tokens: 11, output_tokens: 7, total_tokens: 18 });

    const completed = await db
      .prepare("SELECT envelope_json FROM neuromesh_mesh_messages WHERE mission_id = ? AND kind = 'model_invocation_completed'")
      .bind(MISSION)
      .all<{ envelope_json: string }>();
    expect((completed.results ?? []).length).toBeGreaterThan(0);

    const mesh = new MeshHost({ db: db as unknown as D1Database, mission_id: MISSION, nodes: [] });
    const snapshot = await mesh.snapshot();
    const finished = snapshot.model_invocations.filter((row) => row.kind === 'model_invocation_completed');
    expect(finished.length).toBe(2);
    for (const row of finished) {
      expect(row.route_source).toBe('mission');
      expect(row.requested_model).toBe('freepi:glm-5.3-flash');
      expect(row.actual_model).toBe('freepi:glm-5.3-flash#served');
      expect(row.platform).toBe('cli-bridge');
      expect(row.latency_ms).toBe(5);
    }
    db.close();
  });

  it('labels a substituted route on every invocation it reports', async () => {
    const db = new SqliteD1();
    const calls: MeshModelRequest[] = [];
    const sink = events();
    const summary = await runMeshCollaboration({
      db: db as unknown as D1Database,
      mission_id: `${MISSION}_sub`,
      objective: 'substitute the route',
      activated: ACTIVATED,
      model: invoker(calls),
      default_route: 'gpt-6-astra',
      emit: sink.emit,
    });

    expect(summary.applied).toBe(true);
    expect(new Set(calls.map((call) => call.model_route))).toEqual(new Set([DEFAULT_MESH_ROUTE]));
    expect(summary.model_invocations.every((invocation) => invocation.route_source === 'policy_freepi_only')).toBe(true);
    expect(summary.model_invocations.every((invocation) => invocation.requested_route === 'gpt-6-astra')).toBe(true);
    // The model reported as used is the FreePi route that actually ran, never 'gpt-6-astra'.
    expect(summary.model_invocations.every((invocation) => invocation.requested_model === DEFAULT_MESH_ROUTE)).toBe(true);
    const started = summary.model_invocations;
    expect(started.length).toBeGreaterThan(0);
    const mesh = new MeshHost({ db: db as unknown as D1Database, mission_id: `${MISSION}_sub`, nodes: [] });
    const snapshot = await mesh.snapshot();
    const recordedStarted = snapshot.model_invocations.filter((row) => row.kind === 'model_invocation_started');
    expect(recordedStarted.length).toBeGreaterThan(0);
    for (const row of recordedStarted) {
      expect(row.requested_route).toBe('gpt-6-astra');
      expect(row.requested_model).toBe(DEFAULT_MESH_ROUTE);
      expect(row.route_source).toBe('policy_freepi_only');
    }
    db.close();
  });

  it('records a failed invocation with the route it actually attempted', async () => {
    const db = new SqliteD1();
    const sink = events();
    const calls: MeshModelRequest[] = [];
    const failing = async (request: MeshModelRequest): Promise<MeshModelReply> => {
      calls.push(request);
      throw new Error('bridge offline');
    };
    const summary = await runMeshCollaboration({
      db: db as unknown as D1Database,
      mission_id: `${MISSION}_fail`,
      objective: 'record a failed invocation',
      activated: ACTIVATED,
      model: failing,
      default_route: null,
      emit: sink.emit,
    });
    expect(calls.every((call) => call.model_route === DEFAULT_MESH_ROUTE)).toBe(true);
    const failed = summary.model_invocations.filter((invocation) => invocation.status === 'failed');
    expect(failed.length).toBeGreaterThan(0);
    expect(failed[0]?.requested_model).toBe(DEFAULT_MESH_ROUTE);
    expect(failed[0]?.actual_model).toBeNull();
    expect(failed[0]?.error).toContain('bridge offline');
    expect(failed[0]?.route_source).toBe('policy_default');
    db.close();
  });
});
