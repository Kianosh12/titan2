/**
 * Chat-completions routing for the Workers port — Phase 3 increment.
 *
 * Serves POST /v1/chat/completions against the D1 model pool: unified-key
 * auth, auto model routing (best ranked enabled model with a usable key),
 * provider forwarding over the OpenAI-compatible surface, SSE passthrough
 * for streamed calls, rate-limit cooldowns and request logging.
 */

import { sealKey, unsealKey } from './crypto';
import { endpointFor } from './providers';
import { runFreepiViaBridge, FreepiBridgeError } from './providers/freepi-bridge';
import { FREEPI_MODEL_CATALOG } from './providers/freepi';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type, x-api-key, x-admin-key',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
};

export interface Env {
  DB?: D1Database;
  CACHE?: KVNamespace;
  ENCRYPTION_KEY?: string;
  UNIFIED_API_KEY?: string;
  ADMIN_KEY?: string;
  BOOTSTRAP_TOKEN?: string;
  /** Workspace root directory for the agent file tools (absolute path). */
  WORKSPACE_ROOT?: string;
  /** HMAC key for signed attachment URLs (falls back to UNIFIED_API_KEY). */
  ATTACHMENT_SIGNING_KEY?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  FREEPI_BRIDGE_HUB?: DurableObjectNamespace;
  FREEPI_BRIDGE_TOKEN?: string;
  /** Public agent WebSocket channel (one Durable Object per agent id). */
  AGENT_SOCKET?: DurableObjectNamespace;
  /** Shared agent secret; per-agent overrides live in KV as agent-ws-secret:<id>. */
  AGENT_WS_SECRET?: string;
  /** Loopback status server of the host watchdog (default http://127.0.0.1:8791). */
  WATCHDOG_URL?: string;
}

function freepiSelection(model: string | null): string | null {
  if (!model) return null;
  const m = model.toLowerCase();
  return m === 'freepi' || m.startsWith('freepi:') || m.startsWith('freepi/') ? model : null;
}

/**
 * The CLI model id behind a `freepi:<id>` selection, or null for a bare
 * `freepi` (session model). Only ids the CLI actually lists are returned, so
 * nothing else is ever typed into its `/model` command.
 */
export function freepiCliModelId(selection: string | null): string | null {
  if (!selection) return null;
  const bare = selection.toLowerCase().replace(/^freepi[:/]/, '');
  if (!bare || bare === 'auto') return null;
  return (FREEPI_MODEL_CATALOG as readonly string[]).includes(bare) ? bare : null;
}

type ModelRow = {
  id: number;
  platform: string;
  model_id: string;
  display_name: string;
};

type KeyRow = {
  id: number;
  platform: string;
  encrypted_key: string;
  iv: string;
  auth_tag: string;
};

const MAX_ATTEMPTS = 3;
const COOLDOWN_MS = 60_000;

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' };

export function apiErrorResponse(message: string, type: string, status: number): Response {
  return new Response(JSON.stringify({ error: { message, type } }), { status, headers: JSON_HEADERS });
}

function extractToken(request: Request): string | undefined {
  const bearer = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim();
  if (bearer) return bearer;
  const xApiKey = request.headers.get('x-api-key')?.trim();
  return xApiKey || undefined;
}

export function requireInferenceAuth(request: Request, env: Env): Response | null {
  if (!env.UNIFIED_API_KEY) {
    return apiErrorResponse(
      'Worker is missing the UNIFIED_API_KEY secret; inference endpoints are disabled until it is set',
      'configuration_error',
      503,
    );
  }
  if (extractToken(request) !== env.UNIFIED_API_KEY) {
    return apiErrorResponse('Invalid API key', 'authentication_error', 401);
  }
  return null;
}

export function requireAdminAuth(request: Request, env: Env): Response | null {
  if (!env.ADMIN_KEY) {
    return apiErrorResponse(
      'Worker is missing the ADMIN_KEY secret; key management endpoints are disabled until it is set',
      'configuration_error',
      503,
    );
  }
  if (extractToken(request) !== env.ADMIN_KEY) {
    return apiErrorResponse('Invalid admin key', 'authentication_error', 401);
  }
  return null;
}

interface ChatCallBody {
  model?: unknown;
  messages?: unknown;
  stream?: unknown;
  tools?: unknown;
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    return (await request.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function isAutoModel(modelId: unknown): boolean {
  if (typeof modelId !== 'string' || modelId.length === 0) return true;
  const lower = modelId.toLowerCase();
  return lower === 'auto' || lower.startsWith('auto:');
}

export async function candidateModels(db: D1Database, requestedId: string | null): Promise<ModelRow[]> {
  if (requestedId) {
    const row = await db
      .prepare(
        `SELECT m.id, m.platform, m.model_id, m.display_name FROM models m
         WHERE m.enabled = 1 AND m.model_id = ? LIMIT 1`,
      )
      .bind(requestedId)
      .first<ModelRow>();
    return row ? [row] : [];
  }
  const { results } = await db
    .prepare(
      `SELECT m.id, m.platform, m.model_id, m.display_name FROM models m
       WHERE m.enabled = 1
         AND EXISTS (
           SELECT 1 FROM api_keys k
           WHERE k.platform = m.platform
             AND k.enabled = 1
             AND k.status != 'disabled'
             AND NOT EXISTS (
               SELECT 1 FROM rate_limit_cooldowns c
               WHERE c.platform = k.platform AND c.key_id = k.id AND c.expires_at_ms > ?
             )
         )
       ORDER BY m.intelligence_rank ASC, m.speed_rank ASC
       LIMIT 25`,
    )
    .bind(Date.now())
    .all<ModelRow>();
  return results ?? [];
}

export async function keyForPlatform(db: D1Database, platform: string): Promise<KeyRow | null> {
  return db
    .prepare(
      `SELECT id, platform, encrypted_key, iv, auth_tag FROM api_keys
       WHERE platform = ? AND enabled = 1
         AND status != 'disabled'
         AND NOT EXISTS (
           SELECT 1 FROM rate_limit_cooldowns c
           WHERE c.platform = api_keys.platform AND c.key_id = api_keys.id AND c.expires_at_ms > ?
         )
       ORDER BY id LIMIT 1`,
    )
    .bind(platform, Date.now())
    .first<KeyRow>();
}

export async function recordRequest(
  db: D1Database,
  platform: string,
  modelId: string,
  keyId: number | null,
  status: string,
  usage: { input: number; output: number },
  latencyMs: number,
  error: string | null,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO requests (platform, model_id, key_id, status, input_tokens, output_tokens, latency_ms, error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(platform, modelId, keyId, status, usage.input, usage.output, latencyMs, error)
    .run();
  await db
    .prepare(`INSERT INTO rate_limit_usage (platform, model_id, key_id, kind, tokens, created_at_ms) VALUES (?, ?, ?, 'request', 1, ?)`)
    .bind(platform, modelId, keyId ?? 0, Date.now())
    .run();
}

export async function recordCooldown(db: D1Database, platform: string, modelId: string, keyId: number | null): Promise<void> {
  if (keyId === null) return;
  await db
    .prepare(
      `INSERT INTO rate_limit_cooldowns (platform, model_id, key_id, expires_at_ms) VALUES (?, ?, ?, ?)
       ON CONFLICT(platform, model_id, key_id) DO UPDATE SET expires_at_ms = excluded.expires_at_ms`,
    )
    .bind(platform, modelId, keyId, Date.now() + COOLDOWN_MS)
    .run();
}

/**
 * Serializes OpenAI-style messages for the free-pi CLI prompt without dropping
 * native tool-calling metadata: assistant tool_calls, tool_call_id, name,
 * toolName, finish_reason and tool definitions all round-trip as structured
 * lines. Plain text turns keep the historical `role: content` first line.
 */
export function buildFreePiPrompt(messages: unknown, tools?: unknown): string {
  const blocks: string[] = [];
  if (Array.isArray(tools) && tools.length > 0) {
    blocks.push(`[nora_tools]\n${JSON.stringify(tools)}\n[/nora_tools]`);
  }
  const list = Array.isArray(messages) ? messages : [];
  for (const entry of list) {
    const record =
      entry !== null && typeof entry === 'object' && !Array.isArray(entry)
        ? (entry as Record<string, unknown>)
        : {};
    const role = typeof record.role === 'string' ? record.role : 'user';
    const content = typeof record.content === 'string' ? record.content : '';
    const lines = [`${role}: ${content}`];
    if (Array.isArray(record.tool_calls) && record.tool_calls.length > 0) {
      lines.push(`tool_calls: ${JSON.stringify(record.tool_calls)}`);
    }
    if (typeof record.tool_call_id === 'string') lines.push(`tool_call_id: ${record.tool_call_id}`);
    if (typeof record.name === 'string') lines.push(`name: ${record.name}`);
    if (typeof record.toolName === 'string') lines.push(`toolName: ${record.toolName}`);
    if (typeof record.finish_reason === 'string') lines.push(`finish_reason: ${record.finish_reason}`);
    blocks.push(lines.join('\n'));
  }
  return blocks.join('\n\n');
}

export async function handleChatCompletions(request: Request, env: Env): Promise<Response> {
  if (!env.DB) return apiErrorResponse('D1 binding (DB) is not available', 'configuration_error', 503);
  const db = env.DB;

  const body = (await readJson(request)) as ChatCallBody;
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return apiErrorResponse("'messages' must be a non-empty array", 'invalid_request_error', 400);
  }
  const stream = body.stream === true;
  // FreePi runs through the CLI channel (local execution bridge), not an HTTP
  // upstream. The prompt is the flattened chat transcript.
  const freepiModel = freepiSelection(typeof body.model === 'string' ? body.model : null);
  let lastFailure: { status: number; message: string } | null = null;
  // Default execution route: auto/unspecified model runs on FreePi
  // (freepi:particle). If the bridge fails, auto falls through to the D1 model
  // pool below (which keeps freepi:deepseek-v4.1-flash and freepi:glm-5.3-flash
  // as FreeModel rows). Explicit freepi:* selections keep failing hard.
  const freepiIsDefault = freepiModel === null && isAutoModel(body.model);
  if (freepiModel || freepiIsDefault) {
    if (!Array.isArray(body.messages) || body.messages.length === 0) {
      return apiErrorResponse("'messages' must be a non-empty array", 'invalid_request_error', 400);
    }
    const prompt = buildFreePiPrompt(body.messages, body.tools);
    try {
      const cliModel = freepiCliModelId(freepiModel);
      if (freepiModel && cliModel === null && /[:/]/.test(freepiModel)) {
        const bare = freepiModel.toLowerCase().replace(/^freepi[:/]/, '');
        return apiErrorResponse(
          `Unknown FreePi CLI model '${bare}'; the CLI lists ${FREEPI_MODEL_CATALOG.join(', ')}`,
          'invalid_request_error',
          404,
        );
      }
      const fr0: Parameters<typeof runFreepiViaBridge>[3] = { model: cliModel };
      // A Nora/Agent Max caller may pin its own CLI conversation so its turns
      // never share the interactive chat session's history. The key must be a
      // plain id token the bridge accepts as a mission scope.
      const sessionHeader = request.headers.get('x-freepi-session') ?? '';
      if (/^[\w-]{3,64}$/.test(sessionHeader)) fr0.session = { key: sessionHeader };
      const fr = await runFreepiViaBridge(env, prompt, 240_000, fr0);
      // The CLI harness makes native tool calls inside its turn; they are part
      // of the answer and must reach the caller, or a consumer that needs tool
      // evidence (the orchestrator) sees a prose-only reply and retries.
      const nativeCalls = fr.tool_calls.map((c) => ({
        id: c.id,
        type: 'function',
        function: { name: c.name, arguments: JSON.stringify(c.arguments ?? {}) },
        result: c.result,
        is_error: c.is_error,
        executed: c.executed,
      }));
      const completion = {
        id: `chatcmpl-${crypto.randomUUID()}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: fr.model ?? freepiModel,
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: fr.text,
              ...(nativeCalls.length ? { tool_calls: nativeCalls } : {}),
            },
            finish_reason: nativeCalls.some((c) => c.executed === false) ? 'tool_calls' : 'stop',
          },
        ],
        usage: {
          prompt_tokens: fr.usage?.input ?? 0,
          completion_tokens: fr.usage?.output ?? 0,
          total_tokens: (fr.usage?.input ?? 0) + (fr.usage?.output ?? 0),
        },
      };
      return Response.json(completion, { headers: CORS });
    } catch (err) {
      const code = err instanceof FreepiBridgeError ? err.code : 'bridge_error';
      const message = `FreePi CLI channel failure (${code}): ${err instanceof Error ? err.message : String(err)}`;
      if (freepiIsDefault) {
        lastFailure = { status: 502, message };
      } else {
        return apiErrorResponse(
          message,
          'invalid_request_error',
          err instanceof FreepiBridgeError ? err.status : 502,
        );
      }
    }
  }
  const requestedId = isAutoModel(body.model) ? null : String(body.model);
  const candidates = await candidateModels(db, requestedId);
  if (candidates.length === 0) {
    return apiErrorResponse(
      requestedId
        ? `Model '${requestedId}' is not enabled or does not exist`
        : 'No enabled model has a registered API key yet — add one via POST /api/keys',
      'invalid_request_error',
      404,
    );
  }

  const attempts = candidates.slice(0, MAX_ATTEMPTS);

  for (const candidate of attempts) {
    const keyRow = await keyForPlatform(db, candidate.platform);
    if (!keyRow) continue;

    let providerKey: string;
    try {
      providerKey = await unsealKey(keyRow, env.ENCRYPTION_KEY);
    } catch {
      await recordRequest(db, candidate.platform, candidate.model_id, keyRow.id, 'decrypt_error', { input: 0, output: 0 }, 0, 'failed to decrypt stored key');
      lastFailure = { status: 503, message: 'Stored provider key could not be decrypted (check ENCRYPTION_KEY)' };
      continue;
    }

    const endpoint = endpointFor(candidate.platform, env.CLOUDFLARE_ACCOUNT_ID);
    if (!endpoint) {
      lastFailure = { status: 503, message: `Platform '${candidate.platform}' has no endpoint mapping` };
      continue;
    }

    const upstreamBody = JSON.stringify({ ...body, model: candidate.model_id });
    const started = Date.now();
    let upstream: Response;
    try {
      upstream = await fetch(`${endpoint.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${providerKey}`,
          ...(endpoint.extraHeaders ?? {}),
        },
        body: upstreamBody,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'network error';
      await recordRequest(db, candidate.platform, candidate.model_id, keyRow.id, 'network_error', { input: 0, output: 0 }, Date.now() - started, message);
      lastFailure = { status: 502, message: `Upstream fetch failed for ${candidate.model_id}: ${message}` };
      continue;
    }

    if (!upstream.ok) {
      const detail = (await upstream.text()).slice(0, 500);
      const rateLimited = upstream.status === 429 || upstream.status === 402 || upstream.status >= 500;
      if (rateLimited) await recordCooldown(db, candidate.platform, candidate.model_id, keyRow.id);
      await recordRequest(
        db,
        candidate.platform,
        candidate.model_id,
        keyRow.id,
        rateLimited ? 'rate_limited' : 'upstream_error',
        { input: 0, output: 0 },
        Date.now() - started,
        `HTTP ${upstream.status}: ${detail}`,
      );
      lastFailure = { status: rateLimited ? 502 : upstream.status, message: `Provider returned HTTP ${upstream.status}` };
      continue;
    }

    const routedHeaders = {
      'x-freellm-model': candidate.model_id,
      'x-freellm-platform': candidate.platform,
      'x-freellm-key-id': String(keyRow.id),
      'access-control-allow-origin': '*',
    };

    if (stream) {
      const passthrough = new Response(upstream.body, {
        status: 200,
        headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', ...routedHeaders },
      });
      // Log once the stream is drained; keep the response flowing meanwhile.
      const { readable, writable } = new TransformStream();
      passthrough.body?.pipeTo(writable).then(
        () => recordRequest(db, candidate.platform, candidate.model_id, keyRow.id, 'ok', { input: 0, output: 0 }, Date.now() - started, null),
        () => recordRequest(db, candidate.platform, candidate.model_id, keyRow.id, 'stream_error', { input: 0, output: 0 }, Date.now() - started, 'stream aborted'),
      );
      return new Response(readable, { status: 200, headers: passthrough.headers });
    }

    const json = (await upstream.json()) as Record<string, unknown>;
    const usage = (json.usage ?? {}) as { prompt_tokens?: number; completion_tokens?: number };
    await recordRequest(
      db,
      candidate.platform,
      candidate.model_id,
      keyRow.id,
      'ok',
      { input: usage.prompt_tokens ?? 0, output: usage.completion_tokens ?? 0 },
      Date.now() - started,
      null,
    );
    return new Response(JSON.stringify(json), { status: 200, headers: { ...JSON_HEADERS, ...routedHeaders } });
  }

  return apiErrorResponse(
    lastFailure?.message ?? 'All candidate models failed',
    'upstream_error',
    lastFailure?.status ?? 502,
  );
}

export async function createProviderKey(db: D1Database, env: Env, payload: Record<string, unknown>): Promise<Response> {
  const platform = typeof payload.platform === 'string' ? payload.platform.trim().toLowerCase() : '';
  const providerKey = typeof payload.key === 'string' ? payload.key.trim() : '';
  const label = typeof payload.label === 'string' ? payload.label.trim() : '';
  if (!platform || !providerKey) {
    return apiErrorResponse("Both 'platform' and 'key' are required", 'invalid_request_error', 400);
  }
  if (!endpointFor(platform, env.CLOUDFLARE_ACCOUNT_ID)) {
    return apiErrorResponse(`Platform '${platform}' is not supported by the Workers port`, 'invalid_request_error', 400);
  }
  const sealed = await sealKey(providerKey, env.ENCRYPTION_KEY);
  const result = await db
    .prepare(
      `INSERT INTO api_keys (platform, label, encrypted_key, iv, auth_tag, status) VALUES (?, ?, ?, ?, ?, 'unknown')`,
    )
    .bind(platform, label, sealed.encrypted_key, sealed.iv, sealed.auth_tag)
    .run();
  return Response.json({ id: result.meta.last_row_id, platform, label }, { status: 201, headers: JSON_HEADERS });
}

export async function listProviderKeys(db: D1Database): Promise<Response> {
  const { results } = await db
    .prepare(`SELECT id, platform, label, status, enabled, created_at, last_checked_at FROM api_keys ORDER BY id`)
    .all();
  return Response.json({ object: 'list', data: results ?? [] }, { headers: JSON_HEADERS });
}

export async function deleteProviderKey(db: D1Database, id: number): Promise<Response> {
  const result = await db.prepare(`DELETE FROM api_keys WHERE id = ?`).bind(id).run();
  if ((result.meta.changes ?? 0) === 0) return apiErrorResponse(`Key ${id} not found`, 'invalid_request_error', 404);
  return Response.json({ deleted: id }, { headers: JSON_HEADERS });
}
