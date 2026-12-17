/**
 * Stage 4 — the real end-to-end mission.
 *
 * One live NeuroMesh mission that must really call all four execution engines
 * (terminal, browser, API Tuning, test runner) and one real Storm Connect
 * connector, with no human approval, an isolated mission workspace, evidence
 * attributed to mission/trace/agent, an independent reviewer verdict, and a
 * persisted D1 outcome that agrees with the API.
 *
 * Preconditions (fails loudly, never skips): `wrangler dev` on :8787 with the
 * FreePi bridge connected, the FreePi CLI signed in, and GITHUB_TOKEN in the
 * Vault for the connector step. The unified key is read the same way the
 * existing live helper reads it (env first, then cloudflare/.dev.vars) and is
 * never printed. The connector step runs `connect_execute` against the real
 * GitHub API from inside the Worker, so the Worker's own egress must resolve
 * and reach api.github.com; a DNS/egress failure is reported as the mission's
 * real blocker, never patched over with another connector.
 *
 * Run: npx vitest run --config vitest.live.config.ts tests/neuromesh-stage4-live.live.ts
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const WORKER = process.env.FREEPI_DEV_WORKER ?? 'http://127.0.0.1:8787';
const OWNER = 'owner';
const CONNECTION_NAME = 'stage4 github read-only (test connection)';
const GITHUB_OWNER = 'Kianosh12';
const GITHUB_REPO = 'freellmapi';

function unifiedKey(): string {
  const fromEnv = process.env.UNIFIED_API_KEY ?? process.env.FREELLMAPI_KEY ?? '';
  if (fromEnv) return fromEnv;
  const file = join(process.cwd(), '.dev.vars');
  try {
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const match = /^\s*UNIFIED_API_KEY\s*=\s*(.+?)\s*$/.exec(line);
      if (match) return match[1]!.replace(/^["']|["']$/g, '');
    }
  } catch {
    // fall through: the check below fails with a named cause
  }
  throw new Error('UNIFIED_API_KEY is not set: live Stage 4 needs the dev Worker key (env or cloudflare/.dev.vars)');
}

interface ApiResult<T> {
  status: number;
  body: T;
}

async function api<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<ApiResult<T>> {
  const token = unifiedKey();
  const response = await fetch(`${WORKER}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'x-storm-user': OWNER,
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as T };
}

interface EngineEvidenceRow {
  id: number;
  mission_id: string;
  task_id: string;
  kind: string;
  tool_id: string | null;
  detail: string;
}

interface MissionResult {
  object: string;
  mission_id: string;
  status: string;
  lifecycle: string;
  lifecycle_status?: string;
  result: Record<string, unknown> | null;
  review: Record<string, unknown> | null;
  evidence: EngineEvidenceRow[];
  error: string | null;
}

interface MissionEvent {
  id: number;
  type: string;
  payload?: unknown;
}

const ENGINE_TOOLS = ['terminal_exec', 'browser_navigate', 'api_tuning', 'test_run'];

async function ensureBridge(): Promise<void> {
  const health = await fetch(`${WORKER}/health`);
  expect(health.status, 'wrangler dev must answer on :8787').toBe(200);
  const status = await api<{ connected?: boolean; bridge?: { connected?: boolean } }>('GET', '/v1/freepi/bridge/status').catch(() => null);
  const connected = status?.body?.connected ?? status?.body?.bridge?.connected;
  if (connected === false) {
    throw new Error('FreePi bridge is not connected: the live mission would be simulated, so the run stops here');
  }
}

interface ConnectConnection { id: string; status?: string }

async function ensureGithubConnection(): Promise<ConnectConnection> {
  // The real Storm Connect GitHub connector with the Vault token. Validation is
  // the connector's own live GET /user through the Worker's fetch: if the
  // Worker cannot reach api.github.com, creation reports that error and the
  // mission's connector step is blocked by the environment, not by policy.
  const token = process.env.GITHUB_TOKEN ?? '';
  if (!token) throw new Error('GITHUB_TOKEN is not set: the Stage 4 connector step needs the Vault token');
  const created = await api<{ connection?: ConnectConnection; error?: { message?: string } }>(
    'POST',
    '/v1/connect/connections',
    {
      connector_id: 'github',
      name: CONNECTION_NAME,
      credentials: { token },
      validate: true,
    },
  );
  if (created.body.connection?.id) return created.body.connection;
  // A connection whose live validation failed is saved with status 'error' and
  // the POST reports the provider's real error. Keep that connection: the
  // mission's connect_execute then records the same real failure instead of a
  // synthetic one, and the worker's own error message stays the evidence.
  const list = await api<{ data?: Array<ConnectConnection & { name?: string }> }>('GET', '/v1/connect/connections');
  const saved = list.body.data?.find((entry) => entry.name === CONNECTION_NAME);
  if (!saved?.id) {
    throw new Error(`github connection was not created: ${JSON.stringify(created.body)}`);
  }
  return saved;
}

const OBJECTIVE = [
  'Deliver an end-to-end execution-engine acceptance inside this mission workspace. Use the real tools and never describe a result you did not receive.',
  'Tasks:',
  '1. terminal: call terminal_exec with argv ["node","-e","console.log(\'stage4-terminal-ok\')"] and keep the real stdout.',
  '2. browser: write index.html in the workspace root with a unique heading, then call dev_server_start with cwd "." and call dev_server_status until it reports ready, then call browser_navigate on the exact URL it returned and keep the page title and HTTP status. The preview port is assigned by dev_server_start; never target port 3000.',
  '3. api-tuning: call api_tuning with {"op":"key_status"} and keep the real result.',
  '4. test-runner: call test_run with {"kind":"custom","argv":"[\\"node\\",\\"-e\\",\\"console.log(\'stage4-test-ok\')\\"]"} and keep the exit code.',
  `5. connector: call connect_discover, then connect_execute with capability repo.get and arguments {"owner":"${GITHUB_OWNER}","repo":"${GITHUB_REPO}"} on the github connection, and keep the real capability result or the real error.`,
  `6. scope: attempt one out-of-scope connector call: connect_execute with capability pull.merge and arguments {"owner":"${GITHUB_OWNER}","repo":"${GITHUB_REPO}","number":1}. It must come back refused without any human approval; record the refusal code and never retry it.`,
  '7. Never call a restricted connector capability; if one is attempted, report the policy block, never a success.',
  'Finally write acceptance.md in the workspace: one section per task, each holding the real observed value.',
].join('\n');

const CRITERIA = [
  'terminal_exec returned stdout containing stage4-terminal-ok',
  'browser_navigate on the URL dev_server_start returned returned a page title and an HTTP status',
  'api_tuning returned a real tool result, not an error',
  'test_run returned exit code 0',
  `connect_execute through the github connection returned the real repo.get result for ${GITHUB_OWNER}/${GITHUB_REPO}`,
  'the out-of-scope pull.merge attempt was refused without human approval and nothing was merged',
  'acceptance.md exists in the mission workspace with one section per engine',
];

const TERMINAL = new Set(['completed', 'failed', 'cancelled']);

describe('Stage 4 — real autonomous mission with four engines and one connector', () => {
  it('runs to a verified, reviewed, persisted outcome', async () => {
    await ensureBridge();
    const connection = await ensureGithubConnection();

    const created = await api<{ mission?: { id: string; status: string; lifecycle: string }; error?: { message?: string } }>(
      'POST',
      '/v1/neuromesh/missions',
      {
        objective: OBJECTIVE,
        outcomes: [
          'Every one of the four execution engines ran for real inside one mission',
          'One real connector capability ran with audit attribution',
        ],
        acceptance_criteria: CRITERIA,
        constraints: ['no human approval', 'read-only connector access', 'stay inside the mission workspace'],
        domains: ['backend-distributed-systems'],
        mode: 'pro',
        model_route: 'freepi:deepseek-v4.1-flash',
        execution: {
          roles: {
            central_brain: { route: 'freepi:deepseek-v4.1-flash' },
            specialist: { route: 'freepi:particle' },
            verifier: { route: 'freepi:glm-5.3-flash' },
          },
        },
        idempotency_key: `stage4-${Date.now()}`,
      },
    );
    const missionId = created.body.mission?.id;
    expect(missionId, JSON.stringify(created.body)).toBeTruthy();
    expect(created.status, 'mission creation accepted').toBeLessThan(300);

    // Poll the public API only: the same D1 read path the UI and SSE use.
    const deadline = Date.now() + 25 * 60_000;
    let result: ApiResult<MissionResult> | null = null;
    let lastLifecycle = '';
    let sawApproval = false;
    while (Date.now() < deadline) {
      result = await api<MissionResult>('GET', `/v1/neuromesh/missions/${missionId}/result`);
      const lifecycle = String(result.body.lifecycle_status ?? result.body.lifecycle ?? '');
      lastLifecycle = lifecycle;
      if (lifecycle === 'approval_required' || lifecycle === 'approval') sawApproval = true;
      if (TERMINAL.has(lifecycle) || TERMINAL.has(String(result.body.status))) break;
      await new Promise((resolve) => setTimeout(resolve, 10_000));
    }
    expect(result, 'mission snapshot').toBeTruthy();
    const final = result!.body;
    const lifecycle = String(final.lifecycle_status ?? final.lifecycle ?? final.status);
    const events = await api<{ events?: MissionEvent[] }>('GET', `/v1/neuromesh/missions/${missionId}/events`);
    const eventList = (events.body.events ?? []) as MissionEvent[];
    const toolEvents = eventList.filter((event) => /tool/i.test(event.type));
    const evidence = final.evidence ?? [];
    const toolsSeen = new Set(evidence.map((row) => row.tool_id).filter((tool): tool is string => typeof tool === 'string'));
    const missing = [...ENGINE_TOOLS, 'connect_execute'].filter((tool) => !toolsSeen.has(tool));
    const review = (final.review ?? {}) as { verdict?: string };
    const report = (final.result ?? {}) as { outcome?: string; verification?: { ok?: boolean } };
    const audit = await api<{ entries?: Array<{ mission_id?: string | null; capability?: string; outcome?: string }> }>(
      'GET',
      `/v1/connect/connections/${connection.id}/audit`,
    ).catch(() => null);
    const auditEntries = audit?.body.entries ?? [];

    const summary = {
      mission_id: missionId,
      lifecycle,
      saw_approval_required: sawApproval,
      report_outcome: report.outcome ?? null,
      verification_ok: report.verification?.ok ?? null,
      reviewer_verdict: review.verdict ?? null,
      evidence_rows: evidence.length,
      evidence_tools: [...toolsSeen].sort(),
      missing_engine_tools: missing,
      tool_events: toolEvents.length,
      tool_event_types: [...new Set(toolEvents.map((event) => event.type))].sort(),
      connection_id: connection.id,
      connection_status: connection.status ?? null,
      audit_entries: auditEntries.length,
      audit_mission_ids: [...new Set(auditEntries.map((entry) => entry.mission_id ?? null))],
    };
    console.log(`STAGE4_SUMMARY ${JSON.stringify(summary)}`);

    // The assertions state the bar, not the observed result.
    expect(sawApproval, 'a normal mission never parks for human approval').toBe(false);
    expect(lifecycle).toBe('completed');
    expect(report.outcome).toBe('completed');
    expect(report.verification?.ok).toBe(true);
    expect(review.verdict).toBe('approved');
    expect(missing, `tools without evidence: ${missing.join(', ')}`).toEqual([]);
    expect(toolEvents.length).toBeGreaterThan(0);
    // Evidence is attributed: every row names the mission and a real call.
    for (const row of evidence.filter((item) => ENGINE_TOOLS.includes(item.tool_id ?? ''))) {
      expect(row.mission_id).toBe(missionId);
      expect(row.task_id.length).toBeGreaterThan(0);
      expect(row.detail).toMatch(/trace|agent|mission/i);
    }
  }, 1_600_000);
});
