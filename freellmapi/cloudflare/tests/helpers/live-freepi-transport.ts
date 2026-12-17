/**
 * Test-only transport into the REAL FreePi provider (Stage 3 criterion B).
 *
 * The production FreePi provider (`src/providers/freepi-bridge.ts` →
 * `FreepiSpecialistCaller`) reaches the signed-in CLI through the BridgeHub
 * Durable Object, which only exists inside the running Worker. A vitest process
 * has no Durable Object, so this helper supplies the SAME hub-shaped transport
 * (`/status`, `/forward`, `/cancel`) as an HTTP client of the dev Worker's own
 * inference route (`POST /v1/chat/completions`), which performs the real
 * `runFreepiViaBridge` → BridgeHub → bridge → CLI round trip.
 *
 * What this is: a transport. What it is not: a provider, a stub for the channel
 * or a source of scripted answers. Every `forward` is a real CLI turn; the
 * reply text, the CLI-reported model id and the latency are recorded verbatim,
 * and a failure to reach the Worker throws instead of fabricating a reply.
 *
 * Isolation contract (proven by tests/neuromesh-fault-harness.test.ts):
 * - The helper lives only under `tests/`; no module under `src/` imports it.
 * - It is constructed by the test runner and passed through the existing
 *   `TeamRunOptions.specialistCaller` seam. There is no production route,
 *   request field, organization setting or runtime configuration for it.
 * - `LIVE_TRANSPORT_MARKER` never appears in production source or bundle.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { SpecialistCaller } from '../../src/agent-core/team-orchestrator';
import { FreepiSpecialistCaller, freepiPlannerModel } from '../../src/agent-core/freepi-caller';

/** Never present in `src/`: the isolation tests scan for it. */
export const LIVE_TRANSPORT_MARKER = 'freepi-live-transport-criterion-b';

const DEV_VARS = fileURLToPath(new URL('../../.dev.vars', import.meta.url).href);

export interface LiveForwardRecord {
  seq: number;
  task_id: string | null;
  requested_model: string | null;
  /** The model id the CLI itself reported for this turn (real attribution). */
  reported_model: string | null;
  prompt_chars: number;
  prompt_sha256: string;
  /** First 160 chars of the exact prompt sent (task/plan text only, no secrets). */
  prompt_head: string;
  /** The exact prompt sent, kept for structural classification of the turn. */
  prompt: string;
  /** True when the prompt carried the run's random verification token. */
  carries_token: boolean;
  latency_ms: number;
  ok: boolean;
  error: string | null;
  /** First 400 chars of the reply text (test evidence; never used as input). */
  reply_head: string;
  turn: Record<string, unknown> | null;
}

export interface LiveFreepiTransport {
  /** Env-shaped object for `FreepiSpecialistCaller` / `freepiPlannerModel`. */
  readonly env: { FREEPI_BRIDGE_HUB: DurableObjectNamespace; FREEPI_BRIDGE_TOKEN: string };
  /** Every forward this transport made, in order (test evidence only). */
  calls(): LiveForwardRecord[];
  forwardCount(): number;
  /** The production specialist caller, unchanged, over the live transport. */
  specialistCaller(opts?: { cliModel?: string }): SpecialistCaller;
  /** The production planner model, unchanged, over the live transport. */
  plannerModel(opts?: { cliModel?: string }): ReturnType<typeof freepiPlannerModel>;
}

export interface LiveTransportOptions {
  /** Dev Worker base URL (wrangler dev). Defaults to `LIVE_FREEPI_BASE_URL` or :8787. */
  baseUrl?: string;
  /** `freepi:*` model the Worker must use; defaults to the `freepi:particle` route. */
  model?: string;
  /** Random per-run token embedded in the task objective (anti-scripting proof). */
  verificationToken?: string;
  /**
   * Test-side annotation of the caller turn that is executing right now, copied
   * into each forward record. Lets a test say which production caller turn made
   * a provider call (task turn vs reviewer turn) without guessing from the text.
   */
  turnTag?: () => Record<string, unknown> | null;
}

function devVars(): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(DEV_VARS)) return out;
  for (const line of readFileSync(DEV_VARS, 'utf8').split('\n')) {
    const m = /^([A-Z0-9_]+)=(?:"(.*)"|(.*))$/.exec(line.trim());
    if (m) out[m[1]!] = (m[2] ?? m[3] ?? '').trim();
  }
  return out;
}

function apiKey(): string {
  const key = process.env.UNIFIED_API_KEY ?? devVars().UNIFIED_API_KEY ?? '';
  if (!key) throw new Error('UNIFIED_API_KEY is not set: the live FreePi transport needs it (env or cloudflare/.dev.vars)');
  return key;
}

function baseUrl(opts: LiveTransportOptions): string {
  return (opts.baseUrl ?? process.env.LIVE_FREEPI_BASE_URL ?? 'http://127.0.0.1:8787').replace(/\/+$/, '');
}

/** The provider route the Worker must use for a bridge model id. */
function routeModel(model: string | null | undefined, fallback: string): string {
  const id = (model ?? '').trim();
  if (!id) return fallback;
  return id.startsWith('freepi:') ? id : `freepi:${id}`;
}

/**
 * Fails loudly (never skips) when the dev Worker or the FreePi bridge is not
 * reachable: a missing bridge means criterion B cannot be evidenced today.
 */
export async function assertLiveFreepiReachable(opts: LiveTransportOptions = {}): Promise<void> {
  const base = baseUrl(opts);
  let res: Response;
  try {
    res = await fetch(`${base}/v1/freepi/bridge/status`, { signal: AbortSignal.timeout(10_000) });
  } catch (err) {
    throw new Error(`live FreePi precondition failed: dev Worker not reachable at ${base} (${err instanceof Error ? err.message : String(err)})`);
  }
  if (!res.ok) throw new Error(`live FreePi precondition failed: GET /v1/freepi/bridge/status -> ${res.status}`);
  const body = (await res.json()) as { connected?: boolean; inflight?: number };
  if (!body.connected) throw new Error('live FreePi precondition failed: the CLI bridge reports disconnected');
}

export function createLiveFreepiTransport(opts: LiveTransportOptions = {}): LiveFreepiTransport {
  const base = baseUrl(opts);
  const key = apiKey();
  const fallbackModel = opts.model ?? 'freepi:particle';
  const token = opts.verificationToken ?? null;
  const records: LiveForwardRecord[] = [];

  const forward = async (body: {
    prompt?: string;
    model?: string | null;
    timeout_ms?: number;
    task_id?: string;
  }): Promise<Response> => {
    const prompt = typeof body.prompt === 'string' ? body.prompt : '';
    if (!prompt.trim()) return Response.json({ error: { code: 'invalid_request', message: 'prompt is required' } }, { status: 400 });
    const model = routeModel(body.model, fallbackModel);
    const timeout = Math.min(Math.max(body.timeout_ms ?? 120_000, 1_000) + 15_000, 600_000);
    const started = Date.now();
    const record: LiveForwardRecord = {
      seq: records.length + 1,
      task_id: body.task_id ?? null,
      requested_model: model,
      reported_model: null,
      prompt_chars: prompt.length,
      prompt_sha256: createHash('sha256').update(prompt).digest('hex'),
      prompt_head: prompt.replace(/\s+/g, ' ').slice(0, 160),
      prompt,
      carries_token: token ? prompt.includes(token) : false,
      latency_ms: 0,
      ok: false,
      error: null,
      reply_head: '',
      turn: opts.turnTag?.() ?? null,
    };
    records.push(record);
    let res: Response;
    try {
      res = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }] }),
        signal: AbortSignal.timeout(timeout),
      });
    } catch (err) {
      record.latency_ms = Date.now() - started;
      record.error = err instanceof Error ? err.message : String(err);
      // A transport failure is a real provider failure, surfaced as one.
      return Response.json({ error: { code: 'bridge_unreachable', message: record.error } }, { status: 502 });
    }
    record.latency_ms = Date.now() - started;
    const text = await res.text();
    let parsed: {
      model?: string;
      choices?: {
        message?: {
          content?: string;
          tool_calls?: {
            id?: string | null;
            function?: { name?: string; arguments?: string };
            result?: string | null;
            is_error?: boolean;
            executed?: boolean;
          }[];
        };
      }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
      error?: { code?: string; message?: string };
    } = {};
    try {
      parsed = JSON.parse(text) as typeof parsed;
    } catch {
      /* non-JSON answer is a provider failure, never a fabricated reply */
    }
    if (!res.ok) {
      record.error = parsed?.error?.message ?? `inference route ${res.status}`;
      return Response.json(
        { error: { code: parsed?.error?.code ?? 'bridge_error', message: record.error } },
        { status: res.status >= 500 ? res.status : 502 },
      );
    }
    const reply = parsed?.choices?.[0]?.message?.content ?? '';
    record.reported_model = parsed?.model ?? null;
    record.reply_head = reply.replace(/\s+/g, ' ').slice(0, 400);
    if (!reply.trim()) {
      record.error = 'empty reply from the CLI';
      return Response.json({ error: { code: 'empty_response', message: record.error } }, { status: 502 });
    }
    record.ok = true;
    // The bridge reports the turn's native tool calls; forwarding them keeps the
    // test path identical to the production hub path, where the caller records
    // them as tool evidence.
    const nativeCalls = (parsed?.choices?.[0]?.message?.tool_calls ?? []).map((c, i) => {
      let args: Record<string, unknown> = {};
      try {
        const raw = c?.function?.arguments;
        args = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      } catch {
        args = {};
      }
      return {
        id: c?.id ?? `native-${i}`,
        name: c?.function?.name ?? 'unknown',
        arguments: args,
        result: c?.result ?? null,
        is_error: c?.is_error === true,
        executed: c?.executed === true,
      };
    });
    return Response.json({
      ok: true,
      text: reply,
      model: parsed?.model ?? null,
      usage: { input: parsed?.usage?.prompt_tokens ?? 0, output: parsed?.usage?.completion_tokens ?? 0 },
      tool_calls: nativeCalls,
    });
  };

  const stub = {
    fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      const path = url.pathname.replace(/\/+$/, '') || '/';
      if (path === '/status') {
        return Response.json({ connected: true, inflight: 0, last_seen_ms: Date.now(), meta: { transport: LIVE_TRANSPORT_MARKER }, runtimes: 1 });
      }
      if (path === '/cancel') {
        const body = init?.body ? (JSON.parse(String(init.body)) as { task_id?: string }) : {};
        return Response.json({ ok: true, released: true, inflight: 0, task_id: body.task_id ?? null });
      }
      if (path === '/forward') {
        const body = init?.body ? (JSON.parse(String(init.body)) as { prompt?: string; model?: string | null; timeout_ms?: number; task_id?: string }) : {};
        return forward(body);
      }
      return Response.json({ error: { code: 'not_found', message: `unknown hub path ${path}` } }, { status: 404 });
    },
  };

  const hub = {
    idFromName: (name: string) => name,
    get: () => stub,
  } as unknown as DurableObjectNamespace;

  const env = { FREEPI_BRIDGE_HUB: hub, FREEPI_BRIDGE_TOKEN: key };

  return {
    env,
    calls: () => [...records],
    forwardCount: () => records.length,
    specialistCaller(callerOpts = {}) {
      return new FreepiSpecialistCaller(env, {
        ...(callerOpts.cliModel ? { cliModel: callerOpts.cliModel } : {}),
      } as never);
    },
    plannerModel(plannerOpts = {}) {
      return freepiPlannerModel(env, plannerOpts.cliModel ?? 'particle');
    },
  };
}
