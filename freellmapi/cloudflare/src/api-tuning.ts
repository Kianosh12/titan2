/**
 * API Tuning Engine — the worker-side engine of the Execution Infrastructure
 * Module. Real operations against D1 and the live provider endpoints:
 *
 *   provider_health {}        -> probe every enabled api_keys row against its
 *                                platform endpoint (real HTTP call), update
 *                                status + last_checked_at, report per-key result
 *   key_status {}             -> current api_keys rows (never key material)
 *   tune_model {model_id, enabled} -> enable/disable a model row and report it
 *
 * No key material is ever returned: responses carry ids, statuses and latency
 * only. Probes authenticate with the unsealed key server-side.
 */
import { apiErrorResponse, type Env } from './chat';
import { unsealKey } from './crypto';
import { endpointFor } from './providers';

interface KeyRow {  id: number;
  platform: string;
  label: string | null;
  enabled: number;
  encrypted_key: string;
  iv: string;
  auth_tag: string;
  status?: string;
}

/** Probe one platform endpoint with the platform's real key. Returns status/latency, never the key. */
async function probePlatform(platform: string, key: string, accountId?: string): Promise<{ ok: boolean; http_status: number | null; latency_ms: number; detail: string }> {
  const endpoint = endpointFor(platform, accountId);
  if (!endpoint) return { ok: false, http_status: null, latency_ms: 0, detail: `platform '${platform}' has no endpoint` };
  const started = Date.now();
  try {
    const res = await fetch(endpoint.baseUrl.replace(/\/$/, '') + '/models', {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(10_000),
    });
    const latency_ms = Date.now() - started;
    // 401/403 = the key is real but rejected; 200 = healthy. Both are honest results.
    return {
      ok: res.status === 200,
      http_status: res.status,
      latency_ms,
      detail: res.status === 200 ? 'models list ok' : res.status === 401 || res.status === 403 ? 'key rejected by platform' : `unexpected status ${res.status}`,
    };
  } catch (err) {
    return { ok: false, http_status: null, latency_ms: Date.now() - started, detail: err instanceof Error ? err.message : String(err) };
  }
}

export async function runApiTuningOp(db: D1Database, op: string, args: Record<string, unknown>, env: Env): Promise<Response> {  switch (op) {
    case 'key_status': {
      const { results } = await db
        .prepare(`SELECT id, platform, label, status, enabled, created_at, last_checked_at FROM api_keys ORDER BY id`)
        .all();
      return Response.json({ engine: 'api_tuning', op, object: 'list', data: results ?? [] });
    }

    case 'provider_health': {
      const { results } = await db
        .prepare(`SELECT id, platform, label, enabled, encrypted_key, iv, auth_tag FROM api_keys WHERE enabled = 1 ORDER BY id`)
        .all();
      const rows = (results ?? []) as unknown as KeyRow[];
      const checks = [] as Array<Record<string, unknown>>;
      for (const row of rows) {
        let probe: Awaited<ReturnType<typeof probePlatform>>;
        try {
          const key = await unsealKey(row, env.ENCRYPTION_KEY);
          probe = await probePlatform(row.platform, key, env.CLOUDFLARE_ACCOUNT_ID);
        } catch (err) {
          probe = { ok: false, http_status: null, latency_ms: 0, detail: `unseal failed: ${err instanceof Error ? err.message : String(err)}` };
        }
        await db
          .prepare(`UPDATE api_keys SET status = ?, last_checked_at = CURRENT_TIMESTAMP WHERE id = ?`)
          .bind(probe.ok ? 'ok' : 'error', row.id)
          .run();
        checks.push({ id: row.id, platform: row.platform, label: row.label, ok: probe.ok, http_status: probe.http_status, latency_ms: probe.latency_ms, detail: probe.detail });
      }
      return Response.json({ engine: 'api_tuning', op, object: 'list', data: checks, healthy: checks.filter((c) => c.ok).length, total: checks.length });
    }

    case 'tune_model': {
      const modelId = typeof args.model_id === 'string' ? args.model_id : '';
      const enabled = args.enabled === true;
      if (!modelId) return apiErrorResponse("'model_id' is required", 'invalid_request_error', 400);
      const result = await db
        .prepare(`UPDATE models SET enabled = ? WHERE id = ?`)
        .bind(enabled ? 1 : 0, modelId)
        .run();
      if ((result.meta.changes ?? 0) === 0) return apiErrorResponse(`Model '${modelId}' not found`, 'invalid_request_error', 404);
      const row = await db.prepare(`SELECT id, enabled FROM models WHERE id = ?`).bind(modelId).first();
      return Response.json({ engine: 'api_tuning', op, model: row });
    }

    default:
      return apiErrorResponse(`Unknown api_tuning op '${op}'`, 'invalid_request_error', 400);
  }
}

/**
 * Adapter for the existing Tool Registry: the `api_tuning` tool calls this and
 * therefore runs through the same dispatch, D1 rows and provider probes as
 * `POST /v1/module` — no second engine and no second dispatch surface.
 * A failed op throws with the engine's own error, so the gateway records it.
 */
export function apiTuningRunner(
  db: D1Database,
  env: Env,
): (op: string, args: Record<string, unknown>) => Promise<unknown> {
  return async (op, args) => {
    const res = await runApiTuningOp(db, op, args, env);
    const body = (await res.json().catch(() => null)) as { error?: { message?: string } | string } | null;
    if (!res.ok) {
      const message =
        !body || body.error === undefined
          ? `HTTP ${res.status}`
          : typeof body.error === 'string'
            ? body.error
            : body.error.message ?? `HTTP ${res.status}`;
      throw new Error(`api_tuning '${op}' failed: ${message}`);
    }
    return body;
  };
}
