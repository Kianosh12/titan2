/**
 * Nora ↔ Worker request integrity (Agent Max only).
 *
 * A signed request is an HMAC-SHA256 over the method, path, timestamp, nonce,
 * authenticated Nora execution context and the raw body. The nonce is consumed
 * once (D1 `nora_request_nonces`, in-memory when no D1 binding exists), so a
 * captured request cannot be replayed. Unsigned requests never enter the Nora
 * authorization path; a request carrying Nora signature headers that do not
 * verify is rejected instead of falling back.
 */

export const NORA_HMAC_KEY_ENV = 'NORA_WORKER_HMAC_KEY';

export const NORA_HEADERS = {
  timestamp: 'x-nora-timestamp',
  nonce: 'x-nora-nonce',
  owner: 'x-nora-owner',
  executionId: 'x-nora-execution-id',
  botId: 'x-nora-bot-id',
  groupId: 'x-nora-group-id',
  agentId: 'x-nora-agent-id',
  signature: 'x-nora-signature',
} as const;

export const NORA_MAX_SKEW_SECONDS = 300;

const OWNER_PATTERN = /^[a-zA-Z0-9._@-]{1,64}$/;
const CONTEXT_PATTERN = /^[a-zA-Z0-9._:@-]{1,128}$/;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{16,80}$/;

export interface NoraRequestContext {
  owner: string;
  executionId: string;
  botId: string;
  groupId: string;
  agentId: string;
}

export interface VerifiedNoraRequest {
  context: NoraRequestContext;
  nonce: string;
  timestamp: number;
}

export type NoraAuthResult =
  | { status: 'unsigned' }
  | { status: 'verified'; request: VerifiedNoraRequest }
  | { status: 'rejected'; reason: string; httpStatus: number };

export interface NoraAuthEnv {
  DB?: D1Database;
  NORA_WORKER_HMAC_KEY?: string;
}

export function buildNoraCanonical(input: {
  method: string;
  pathname: string;
  timestamp: string;
  nonce: string;
  owner: string;
  executionId: string;
  botId: string;
  groupId: string;
  agentId: string;
  bodyHash: string;
}): string {
  return [
    'nora-v1',
    input.method.toUpperCase(),
    input.pathname,
    input.timestamp,
    input.nonce,
    input.owner,
    input.executionId,
    input.botId,
    input.groupId,
    input.agentId,
    input.bodyHash,
  ].join('\n');
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return toHex(digest);
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return toHex(signature);
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Process-local fallback when the Worker has no D1 binding (tests only). */
const memoryNonces = new Map<string, number>();

function pruneMemoryNonces(nowMs: number): void {
  for (const [nonce, expiresAt] of memoryNonces) {
    if (expiresAt <= nowMs) memoryNonces.delete(nonce);
    else break;
  }
}

async function consumeNonce(
  env: NoraAuthEnv,
  nonce: string,
  executionId: string,
  nowMs: number,
): Promise<{ ok: true } | { ok: false; reason: string; httpStatus: number }> {
  const expiresMs = nowMs + (NORA_MAX_SKEW_SECONDS + 60) * 1000;
  if (env.DB) {
    try {
      await env.DB.prepare('DELETE FROM nora_request_nonces WHERE expires_at < ?')
        .bind(new Date(nowMs).toISOString())
        .run();
      await env.DB.prepare(
        'INSERT INTO nora_request_nonces (nonce, execution_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
      )
        .bind(nonce, executionId, new Date(nowMs).toISOString(), new Date(expiresMs).toISOString())
        .run();
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/UNIQUE|PRIMARY KEY|constraint/i.test(message)) {
        return { ok: false, reason: 'replayed Nora request (nonce already used)', httpStatus: 401 };
      }
      return { ok: false, reason: 'Nora replay-protection store is unavailable', httpStatus: 503 };
    }
  }
  pruneMemoryNonces(nowMs);
  if (memoryNonces.has(nonce)) {
    return { ok: false, reason: 'replayed Nora request (nonce already used)', httpStatus: 401 };
  }
  memoryNonces.set(nonce, expiresMs);
  return { ok: true };
}

function header(request: Request, name: string): string {
  return request.headers.get(name)?.trim() ?? '';
}

export async function verifyNoraRequest(
  request: Request,
  env: NoraAuthEnv,
  rawBody: string,
  nowMs: number = Date.now(),
): Promise<NoraAuthResult> {
  const timestamp = header(request, NORA_HEADERS.timestamp);
  const nonce = header(request, NORA_HEADERS.nonce);
  const signature = header(request, NORA_HEADERS.signature).toLowerCase();
  const hasAnySignatureField = timestamp.length > 0 || nonce.length > 0 || signature.length > 0;
  if (!hasAnySignatureField) return { status: 'unsigned' };

  const secret = env.NORA_WORKER_HMAC_KEY?.trim();
  if (!secret) {
    return { status: 'rejected', reason: 'Nora request signing key is not configured on this Worker', httpStatus: 503 };
  }
  if (!/^\d{1,12}$/.test(timestamp) || !NONCE_PATTERN.test(nonce) || !/^[0-9a-f]{64}$/.test(signature)) {
    return { status: 'rejected', reason: 'malformed Nora request signature headers', httpStatus: 401 };
  }
  const timestampSeconds = Number(timestamp);
  const nowSeconds = Math.floor(nowMs / 1000);
  if (Math.abs(nowSeconds - timestampSeconds) > NORA_MAX_SKEW_SECONDS) {
    return { status: 'rejected', reason: 'stale or future-dated Nora request timestamp', httpStatus: 401 };
  }

  const owner = header(request, NORA_HEADERS.owner);
  const executionId = header(request, NORA_HEADERS.executionId);
  const botId = header(request, NORA_HEADERS.botId);
  const groupId = header(request, NORA_HEADERS.groupId);
  const agentId = header(request, NORA_HEADERS.agentId);
  if (!OWNER_PATTERN.test(owner)) {
    return { status: 'rejected', reason: 'signed Nora request is missing a valid owner identity', httpStatus: 401 };
  }
  if (!CONTEXT_PATTERN.test(executionId) || !CONTEXT_PATTERN.test(agentId)) {
    return { status: 'rejected', reason: 'signed Nora request is missing execution or agent identity', httpStatus: 401 };
  }
  if ((botId.length > 0 && !CONTEXT_PATTERN.test(botId)) || (groupId.length > 0 && !CONTEXT_PATTERN.test(groupId))) {
    return { status: 'rejected', reason: 'signed Nora request carries an invalid bot or group identity', httpStatus: 401 };
  }

  const url = new URL(request.url);
  const canonical = buildNoraCanonical({
    method: request.method,
    pathname: url.pathname,
    timestamp,
    nonce,
    owner,
    executionId,
    botId,
    groupId,
    agentId,
    bodyHash: await sha256Hex(rawBody),
  });
  const expected = await hmacHex(secret, canonical);
  if (!timingSafeEqualHex(expected, signature)) {
    return { status: 'rejected', reason: 'invalid Nora request signature', httpStatus: 401 };
  }

  const consumed = await consumeNonce(env, nonce, executionId, nowMs);
  if (!consumed.ok) return { status: 'rejected', reason: consumed.reason, httpStatus: consumed.httpStatus };

  return {
    status: 'verified',
    request: {
      context: { owner, executionId, botId, groupId, agentId },
      nonce,
      timestamp: timestampSeconds,
    },
  };
}

/** True when a request carries Nora signature headers (valid or not). */
export function hasNoraSignatureHeaders(request: Request): boolean {
  return (
    request.headers.has(NORA_HEADERS.timestamp) ||
    request.headers.has(NORA_HEADERS.nonce) ||
    request.headers.has(NORA_HEADERS.signature)
  );
}
