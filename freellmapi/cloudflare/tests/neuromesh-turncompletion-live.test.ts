/**
 * Stage 6 follow-up — the REAL Agent Pro mission that must deliver a file.
 *
 * This is the acceptance run for the turn-completion fix in
 * `freellmapi/bridge/bridge.mjs`: the same mission that previously ended after
 * the first conversational sentence ("I'll build the login form now.") now runs
 * until the CLI's turn really ends, and the deliverable has to exist on disk.
 *
 * Everything is production code: the real mission host (`runMission`), the real
 * orchestrator, the real planner turn, the real specialist turns through the
 * live bridge, the real registry tools (write_file) and the real verifier.
 * Only the transport hop is the test's in-process stand-in for the Worker route
 * (same shape as the Worker's `/v1/team/run`), and the mission store is an
 * in-memory D1 so the run writes no dev/remote rows.
 *
 * Preconditions (fails loudly, never skips): wrangler dev on :8787 and the
 * bridge connected in tmux `fpe2e`.
 *
 * Run it alone: `npx vitest run --config vitest.live.config.ts
 *   tests/neuromesh-turncompletion-live.test.ts --testTimeout 900000`
 */
import { describe, expect, it } from 'vitest';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { TeamOrchestrator } from '../src/agent-core/team-orchestrator';
import { NeuromeshStore } from '../src/neuromesh/store';
import { runMission, type TeamRunLauncher } from '../src/neuromesh/runner';
import { createNodeWorkspace } from '../src/tools/workspace';
import { freshDb, registries } from './helpers/adaptive-fixtures';
import { assertLiveFreepiReachable, createLiveFreepiTransport } from './helpers/live-freepi-transport';

const WORKSPACE_ROOT = process.env.FREEPI_WORKSPACE_ROOT ?? '/vercel/sandbox/repo/freellmapi';
const OBJECTIVE = 'یک فرم Login ساده بساز (HTML + CSS + JS) و آن را در workspace ذخیره کن.';
const DELIVERABLE = `login-form-${Date.now().toString(36)}.html`;

describe('Agent Pro live mission: a simple login form must land on disk', () => {
  it(
    'delivers the file the model writes, with tool evidence and an approved verdict',
    async () => {
      await assertLiveFreepiReachable();
      const env = freshDb();
      const store = new NeuromeshStore(env as never);
      const transport = createLiveFreepiTransport();
      const workspace = await createNodeWorkspace(WORKSPACE_ROOT);
      expect(workspace, 'a node workspace is required for the file tools').not.toBeNull();

      const launch: TeamRunLauncher = async (body) => {
        const { registry, prompts } = registries();
        const encoder = new TextEncoder();
        let push: (ev: unknown) => void = () => {};
        let finish: () => void = () => {};
        const stream = new ReadableStream<Uint8Array>({
          start(c) {
            push = (ev) => {
              try {
                c.enqueue(encoder.encode(`data: ${JSON.stringify(ev)}\n\n`));
              } catch {
                /* closed */
              }
            };
            finish = () => {
              try {
                c.close();
              } catch {
                /* closed */
              }
            };
          },
        });
        const run = new TeamOrchestrator(registry, prompts, {
          db: env,
          env: {},
          request: String(body.request ?? ''),
          requestedModel: typeof body.model === 'string' ? body.model : null,
          allowSensitive: body.allow_sensitive === true,
          approvedTools: Array.isArray(body.approved_tools) ? (body.approved_tools as string[]) : [],
          workspace: workspace ?? undefined,
          specialistCaller: transport.specialistCaller({ cliModel: 'particle' }),
          plannerModel: transport.plannerModel(),
          supervisor: {},
        });
        void (async () => {
          try {
            const result = await run.run();
            push({ type: 'run_final', run_id: result.run_id, data: result });
          } catch (err) {
            push({ type: 'run_failed', data: { error: err instanceof Error ? err.message : String(err) } });
          } finally {
            finish();
          }
        })();
        return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
      };

      const missionId = `msn-turn-${Date.now().toString(36)}`;
      await store.create(
        {
          id: missionId,
          idempotency_key: null,
          mode: 'pro' as never,
          objective: OBJECTIVE,
          outcomes: [`A readable login form file at ${DELIVERABLE} in the mission workspace`],
          acceptance_criteria: [`The file ${DELIVERABLE} exists in the workspace and contains a login form`],
          constraints: [],
          domains: ['frontend'],
          model_route: 'freepi:particle',
          execution: { allow_sensitive: true, approved_tools: ['write_file'] },
          model_assignments: {},
          max_parallel: 1,
        },
        new Date().toISOString(),
      );

      const started = Date.now();
      await runMission({ store, launch, mesh: { db: env, model: null } }, missionId, {
        stallMs: 900_000,
      });
      const elapsed = Date.now() - started;

      const record = await store.get(missionId);
      const events = await store.events(missionId, 0, 500);
      const calls = transport.calls();
      // Raw evidence first: what the model actually answered, and which turn
      // ended carrying the deliverable. Written straight to stdout because this
      // run's value is its transcript, not a pass/fail line.
      const transcript = {
        mission_id: missionId,
        status: record?.status ?? null,
        elapsed_ms: elapsed,
        turns: calls.map((c) => ({
          seq: c.seq,
          ok: c.ok,
          model: c.reported_model,
          latency_ms: c.latency_ms,
          prompt_chars: c.prompt_chars,
          reply: c.reply_head,
        })),
        events: events.map((e) => e.kind),
      };
      process.stdout.write(`${JSON.stringify(transcript, null, 2)}\n`);

      let onDisk: string | null = null;
      try {
        const info = await stat(join(WORKSPACE_ROOT, DELIVERABLE));
        expect(info.size).toBeGreaterThan(0);
        onDisk = await readFile(join(WORKSPACE_ROOT, DELIVERABLE), 'utf8');
      } catch {
        onDisk = null;
      }
      process.stdout.write(
        `${JSON.stringify({ deliverable: DELIVERABLE, exists: onDisk !== null, bytes: onDisk?.length ?? 0, head: onDisk?.slice(0, 400) ?? null }, null, 2)}\n`,
      );

      // The mission is a success only with the real artifact on disk.
      expect(onDisk, `the mission must create ${DELIVERABLE} in ${WORKSPACE_ROOT}`).not.toBeNull();
      // A login form by structure, not by wording: the page the model ships
      // titles itself "Sign in", so the literal word "login" proves nothing.
      expect(onDisk!.toLowerCase()).toContain('type="password"');
      expect(onDisk!.toLowerCase()).toContain('type="email"');
      expect(record?.status).toBe('completed');
      expect(calls.some((c) => c.ok)).toBe(true);
    },
    900_000,
  );
});
