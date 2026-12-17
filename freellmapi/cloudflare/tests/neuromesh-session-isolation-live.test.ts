/**
 * Agent Pro — mission-scoped CLI sessions on the REAL mission path.
 *
 * The other live test (`neuromesh-turncompletion-live.test.ts`) drives the
 * orchestrator in-process through `/v1/chat/completions`, which carries no
 * mission scope: its turns land on the shared legacy pane and it therefore
 * cannot say anything about session isolation. This test drives the mission the
 * way the Agent Pro UI does — `POST /v1/neuromesh/missions` → the runner →
 * `/v1/team/run` on the dev Worker → the BridgeHub durable object → the bridge —
 * and reads the bridge's own persisted session registry for evidence.
 *
 * What it proves, all measured rather than inferred:
 *  - mission A's turns run in A's own tmux pane and CLI conversation;
 *  - the planner and the specialists of A share that one conversation;
 *  - the approval grant resumes A in the SAME conversation (no second pane);
 *  - mission B gets a different pane and a different conversation;
 *  - a terminal mission releases its session (the registry entry disappears);
 *  - the shared legacy pane (`fpe2e`) is never used for a mission.
 *
 * Preconditions (fails loudly, never skips): `wrangler dev` on :8787, a bridge
 * connected to it, and the FreePi CLI usable in its tmux session.
 */

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { assertLiveFreepiReachable } from './helpers/live-freepi-transport';

const BASE = (process.env.LIVE_FREEPI_BASE_URL ?? 'http://127.0.0.1:8787').replace(/\/+$/, '');
/** The bridge's own persisted registry: mission key -> pane + CLI conversation. */
const SESSIONS_FILE = join(homedir(), '.free-pi', 'bridge-sessions.json');
/** The bridge's shared legacy pane (CFG.tmuxSession). Never a mission's. */
const LEGACY_PANE = process.env.FREEPI_TMUX_SESSION ?? 'fpe2e';

interface SessionEntry {
  tmux: string;
  cliSessionId: string;
}

interface PendingApproval {
  approval_id: string;
  run_id: string;
  tools: string[];
  reason: string;
  decided: string | null;
}

interface TaskResultView {
  task_id?: string;
  status?: string;
}

interface MissionView {
  id: string;
  status?: string;
  lifecycle_status?: string;
  terminal?: boolean;
  pending_approval?: PendingApproval | null;
  runner_run_id?: string | null;
  cli_session_id?: string | null;
  result?: { task_results?: TaskResultView[]; tool_calls_used?: number } | null;
  error?: { code?: string; message?: string } | string | null;
}

function registry(): Record<string, SessionEntry> {
  try {
    const raw = JSON.parse(readFileSync(SESSIONS_FILE, 'utf8')) as { sessions?: Record<string, SessionEntry> };
    return raw.sessions ?? {};
  } catch {
    return {};
  }
}

function entryFor(missionId: string): SessionEntry | null {
  return registry()[`mission:${missionId}`] ?? null;
}

async function api<T>(path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const text = await res.text();
  const body = (text ? JSON.parse(text) : {}) as T;
  return { status: res.status, body };
}

async function createMission(objective: string): Promise<string> {
  const res = await api<{ mission?: { id?: string }; error?: { message?: string } }>('/v1/neuromesh/missions', {
    method: 'POST',
    body: JSON.stringify({
      objective,
      mode: 'pro',
      model_route: 'freepi:particle',
      // An empty grant: any approval-gated tool the plan needs parks the run,
      // which is what makes the resume path reachable.
      execution: { allow_sensitive: false, approved_tools: [] },
    }),
  });
  const id = res.body.mission?.id;
  if (res.status >= 300 || !id) {
    throw new Error(`mission create failed (${res.status}): ${res.body.error?.message ?? JSON.stringify(res.body)}`);
  }
  return id;
}

async function mission(id: string): Promise<MissionView> {
  const res = await api<{ mission?: MissionView; error?: { message?: string } }>(`/v1/neuromesh/missions/${id}`);
  if (res.status >= 300 || !res.body.mission) {
    throw new Error(`mission read failed (${res.status}) for ${id}: ${res.body.error?.message ?? ''}`);
  }
  return res.body.mission;
}

const TERMINAL = new Set(['completed', 'failed', 'cancelled']);

interface DriveResult {
  view: MissionView;
  /** Distinct registry entries observed while the mission ran. */
  seen: SessionEntry[];
  /** Every approval the run actually presented, in order. */
  parks: { approval_id: string; tools: string[]; granted_status: number; granted_tools: string[] }[];
}

/**
 * Drive one mission to a terminal lifecycle, granting each parked approval the
 * run itself presents (the same decision the Agent Pro UI sends: the parked
 * approval id, and never a tool the run did not ask for). Samples the bridge
 * registry the whole time, so every pane/conversation the mission used is
 * recorded.
 */
async function drive(id: string, timeoutMs: number): Promise<DriveResult> {
  const started = Date.now();
  const seen: SessionEntry[] = [];
  const parks: DriveResult['parks'] = [];
  let last = await mission(id);
  while (Date.now() - started < timeoutMs) {
    const entry = entryFor(id);
    // A registry row exists from the moment the pane is created, but only a
    // bound row carries the CLI conversation; an unbound row is not evidence of
    // one, so the observation waits for the bind (the bridge writes it when the
    // CLI reports the conversation id).
    if (entry?.cliSessionId && !seen.some((e) => e.tmux === entry.tmux && e.cliSessionId === entry.cliSessionId)) {
      seen.push(entry);
    }
    last = await mission(id);
    if (TERMINAL.has(last.lifecycle_status ?? '')) return { view: last, seen, parks };

    const pending = last.pending_approval;
    if (last.lifecycle_status === 'approval_required' && pending && pending.decided === null && pending.approval_id) {
      if (!parks.some((p) => p.approval_id === pending.approval_id)) {
        const res = await api<{ approval?: { granted_tools?: string[] } }>(
          `/v1/neuromesh/missions/${id}/approval`,
          { method: 'POST', body: JSON.stringify({ decision: 'grant', approval_id: pending.approval_id }) },
        );
        parks.push({
          approval_id: pending.approval_id,
          tools: pending.tools,
          granted_status: res.status,
          granted_tools: res.body.approval?.granted_tools ?? [],
        });
        // A rejected decision (409/400) must surface here, never be retried
        // blind: the next poll re-reads the mission and fails on the timeout.
        continue;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 750));
  }
  throw new Error(
    `mission ${id} did not reach a terminal lifecycle in ${Math.round(timeoutMs / 1000)}s ` +
      `(lifecycle=${last.lifecycle_status ?? 'unknown'}, status=${last.status ?? 'unknown'}, ` +
      `pending=${last.pending_approval?.approval_id ?? 'none'}, parks=${JSON.stringify(parks)}, ` +
      `error=${typeof last.error === 'string' ? last.error : JSON.stringify(last.error)}, seen=${JSON.stringify(seen)})`,
  );
}

function completedTasks(view: MissionView): number {
  return (view.result?.task_results ?? []).filter((t) => t.status === 'completed').length;
}

describe('Agent Pro — mission-scoped CLI sessions (live)', () => {
  it('isolates A and B, keeps one conversation per mission, resumes it, and releases it', async () => {
    await assertLiveFreepiReachable();

    // A parks on the sensitive-tool gate: the plan needs a shell command that
    // was never granted, so the run stops before executing it.
    const missionA = await createMission(
      'Use the shell tool to run the command `echo ready` and report its output. Do not use any other tool.',
    );
    const firstParkTimeout = 900_000;
    const startedA = Date.now();
    let lastView = await mission(missionA);
    // Wait for the FIRST park only; the grant inside `drive` would otherwise
    // resume before the park assertions below can read it.
    while (Date.now() - startedA < firstParkTimeout) {
      lastView = await mission(missionA);
      if (lastView.lifecycle_status === 'approval_required') break;
      if (TERMINAL.has(lastView.lifecycle_status ?? '')) break;
      await new Promise((resolve) => setTimeout(resolve, 750));
    }
    // The park is the precondition of the resume half; say plainly when the
    // model's plan did not need a gated tool instead of inventing evidence.
    expect(
      lastView.lifecycle_status,
      `mission A finished instead of parking on approval (lifecycle=${lastView.lifecycle_status}); ` +
        `the resume half of this test needs a mission that parks`,
    ).toBe('approval_required');
    const pendingA = lastView.pending_approval;
    expect(pendingA, 'a parked mission must expose the approval it waits on').toBeTruthy();
    expect(pendingA!.approval_id.length).toBeGreaterThan(0);
    expect(pendingA!.tools.length, 'the park must name the tools the run asked for').toBeGreaterThan(0);

    // 1. A owns a dedicated pane and a CLI conversation — never the legacy pane.
    const entryAtPark = entryFor(missionA);
    expect(entryAtPark, 'no mission-scoped session entry was observed for mission A').toBeTruthy();
    expect(entryAtPark!.tmux).toMatch(/^fpe-[0-9a-f]{6,}$/);
    expect(entryAtPark!.tmux).not.toBe(LEGACY_PANE);
    expect(entryAtPark!.cliSessionId.length).toBeGreaterThan(0);
    const sessionA = entryAtPark!;
    // The engine persisted that same conversation on the mission (the planner
    // turn opened it), so a resume after a bridge restart reconnects.
    expect(lastView.cli_session_id).toBe(sessionA.cliSessionId);
    const runA = lastView.runner_run_id;
    expect(runA, 'the parked mission records the run it will resume').toBeTruthy();

    // 2. Grant the approval the plan asked for: the mission resumes that run.
    const resumed = await drive(missionA, 1_200_000);
    expect(resumed.parks.length, 'the run presented no approval to grant').toBeGreaterThan(0);
    for (const park of resumed.parks) {
      expect(park.granted_status, `grant of ${park.approval_id} failed`).toBeLessThan(300);
      // A grant never widens the set: the engine grants exactly what it asked.
      expect(park.granted_tools).toEqual(park.tools);
    }

    expect(resumed.view.runner_run_id).toBe(runA);
    // The resumed turns re-used A's conversation; no second session appeared.
    for (const entry of resumed.seen) expect(`${entry.tmux}|${entry.cliSessionId}`).toBe(`${sessionA.tmux}|${sessionA.cliSessionId}`);
    expect(resumed.view.cli_session_id).toBe(sessionA.cliSessionId);

    // The specialists really ran inside that one conversation: a grant that
    // only let the planner talk again would not complete a task.
    expect(
      completedTasks(resumed.view),
      `no task completed after the grant, so specialist turns in A's conversation are unproven ` +
        `(lifecycle=${resumed.view.lifecycle_status}, result=${JSON.stringify(resumed.view.result?.task_results ?? null)})`,
    ).toBeGreaterThan(0);

    // 3. Terminal completion released A's session.
    expect(entryFor(missionA), 'mission A kept its session after finishing').toBeNull();
    expect(registry()[`mission:${missionA}`]).toBeUndefined();

    // 4. Mission B is a separate mission: its own pane and conversation.
    const missionB = await createMission('Reply with exactly the word READY. Do not use any tool.');
    const doneB = await drive(missionB, 900_000);
    expect(doneB.seen.length, 'no mission-scoped session entry was observed for mission B').toBeGreaterThan(0);
    const sessionB = doneB.seen[0]!;
    expect(sessionB.tmux).toMatch(/^fpe-[0-9a-f]{6,}$/);
    expect(sessionB.tmux).not.toBe(LEGACY_PANE);
    expect(sessionB.tmux).not.toBe(sessionA.tmux);
    expect(sessionB.cliSessionId).not.toBe(sessionA.cliSessionId);
    for (const entry of doneB.seen) expect(entry.tmux).toBe(sessionB.tmux);
    expect(doneB.view.cli_session_id).toBe(sessionB.cliSessionId);
    // B's terminal state released its own session too.
    expect(entryFor(missionB)).toBeNull();

    // 5. The legacy shared pane was never a mission's.
    for (const entry of [...resumed.seen, ...doneB.seen]) expect(entry.tmux).not.toBe(LEGACY_PANE);
    const leftover = Object.keys(registry()).filter((key) => key === `mission:${missionA}` || key === `mission:${missionB}`);
    expect(leftover).toEqual([]);
  });
});
