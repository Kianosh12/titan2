/**
 * Storm Connect — shared HTTP layer for Phase 2 connectors.
 *
 * Every network-capable connector (GitHub, Cloudflare, generic HTTP/OpenAPI,
 * TeleBotHost) goes through `httpCall`, so the security and reliability rules
 * exist once:
 *
 *   - only http(s), never userinfo, never a private/loopback/link-local host;
 *   - every redirect hop is re-validated against the same rules;
 *   - a hard per-call timeout and a bounded retry with `Retry-After` respect;
 *   - response bodies capped in size and never trusted beyond `maxBytes`;
 *   - error messages carry status + a short snippet, which the Connection
 *     Manager scrubs again on the way out.
 *
 * DNS is resolved by the runtime, so a hostname that resolves to a private
 * address is not observable here; a Worker's outbound fetch cannot reach those
 * networks in the first place. Literal private addresses, numeric-encoded
 * addresses and known private names are refused before any request is made.
 */

import { ConnectError } from '../contracts';
import { looksLikeSecret } from '../vault';

export type HttpFailureKind = 'invalid' | 'blocked' | 'timeout' | 'network' | 'http' | 'too_large';

export class ConnectorRequestError extends Error {
  constructor(
    message: string,
    readonly kind: HttpFailureKind,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ConnectorRequestError';
  }
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_RETRIES = 2;
const MAX_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_BYTES = 2_000_000;
const DEFAULT_USER_AGENT = 'storm-connect/1.0';
const MAX_REDIRECTS = 3;
const RETRY_BASE_MS = 120;
const RETRY_CAP_MS = 2_000;

const PRIVATE_V4 = [
  /^0\./,
  /^10\./,
  /^127\./,
  /^169\.254\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^198\.1[89]\./,
  /^22[4-9]\.|^2[3-5]\d\./,
];

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata',
  'metadata.google.internal',
  'instance-data',
  '169.254.169.254',
]);

function isPrivateIPv4(host: string): boolean {
  return PRIVATE_V4.some((re) => re.test(host));
}

/** `::1`, `fc00::/7`, `fe80::/10`, and IPv4-mapped forms of any of those. */
function isPrivateIPv6(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === '::' || h === '::1') return true;
  if (/^f[cd][0-9a-f]{2}:/.test(h)) return true;
  if (/^fe[89ab][0-9a-f]:/.test(h)) return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h);
  if (mapped) return isPrivateIPv4(mapped[1] ?? '');
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1] ?? '0', 16);
    const lo = parseInt(mappedHex[2] ?? '0', 16);
    const dotted = `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
    return isPrivateIPv4(dotted);
  }
  return false;
}

/**
 * Refuses anything that is not a public http(s) URL. `label` names the field in
 * the error so a caller learns which argument was rejected.
 */
export function assertPublicHttpUrl(raw: string, label = 'url'): URL {
  let url: URL;
  try {
    url = new URL(String(raw));
  } catch {
    throw new ConnectorRequestError(`'${label}' must be an absolute URL`, 'invalid');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConnectorRequestError(`'${label}' must use http or https`, 'invalid');
  }
  if (url.username || url.password) {
    throw new ConnectorRequestError(`'${label}' must not embed credentials`, 'invalid');
  }
  const host = url.hostname.toLowerCase();
  if (!host) throw new ConnectorRequestError(`'${label}' has no host`, 'invalid');
  if (BLOCKED_HOSTNAMES.has(host) || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new ConnectorRequestError(`'${label}' points at a private host '${host}'`, 'blocked');
  }
  if (/^[\d.]+$/.test(host) && isPrivateIPv4(host)) {
    throw new ConnectorRequestError(`'${label}' points at a private address '${host}'`, 'blocked');
  }
  // Decimal / octal / hex encoded IPv4 (e.g. http://2130706433/) bypasses a
  // dotted-quad check but resolves to the same address.
  if (/^(0x[0-9a-f]+|\d+)$/.test(host.replace(/\.$/, ''))) {
    throw new ConnectorRequestError(`'${label}' uses a numeric host '${host}'`, 'blocked');
  }
  if (url.port === '0') throw new ConnectorRequestError(`'${label}' uses port 0`, 'invalid');
  if (isPrivateIPv6(host)) {
    throw new ConnectorRequestError(`'${label}' points at a private address '${host}'`, 'blocked');
  }
  return url;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryAfterMs(headers: Headers): number | null {
  const raw = headers.get('retry-after');
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, RETRY_CAP_MS);
  const date = Date.parse(raw);
  if (!Number.isNaN(date)) return Math.max(0, Math.min(date - Date.now(), RETRY_CAP_MS));
  return null;
}

export interface HttpCallOptions {
  fetchImpl: typeof fetch;
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array | null;
  timeoutMs?: number;
  maxRetries?: number;
  maxBytes?: number;
  signal?: AbortSignal;
  /** Statuses that are returned instead of thrown (e.g. 404 for "does it exist"). */
  acceptStatus?: number[];
  label?: string;
}

export interface HttpCallResult {
  status: number;
  headers: Headers;
  text: string;
  json: unknown;
  url: string;
  attempts: number;
}

/**
 * Wraps a `fetch` implementation so it is always invoked with the global scope
 * as its receiver.
 *
 * In the Workers runtime `fetch` is an own method of the global object, and
 * calling it detached — `ctx.fetchImpl(...)` where the function sits on a
 * context/options object — throws `TypeError: Illegal invocation`. Every
 * connector keeps the implementation on a plain object, so the call has to be
 * re-attached to `globalThis` before it reaches the runtime. Arrow-function
 * stubs do not care; a runtime fetch (and any implementation that reads `this`)
 * does.
 */
export function bindFetch(impl: typeof fetch): typeof fetch {
  return ((...args: Parameters<typeof fetch>) => Reflect.apply(impl, globalThis, args)) as typeof fetch;
}

function snippet(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 240 ? `${flat.slice(0, 240)}…` : flat;
}

/** One HTTP call with timeout, redirect validation and bounded retries. */
export async function httpCall(options: HttpCallOptions): Promise<HttpCallResult> {
  const method = (options.method ?? 'GET').toUpperCase();
  const label = options.label ?? 'url';
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1), MAX_TIMEOUT_MS);
  const maxRetries = Math.max(0, Math.min(options.maxRetries ?? DEFAULT_RETRIES, 5));
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const acceptStatus = new Set(options.acceptStatus ?? []);
  const doFetch = bindFetch(options.fetchImpl);
  // Some providers refuse requests that carry no User-Agent (GitHub answers
  // 403), so send a default unless the caller set one explicitly.
  const headers: Record<string, string> = { 'user-agent': DEFAULT_USER_AGENT, ...(options.headers ?? {}) };

  let current = assertPublicHttpUrl(options.url, label);
  let attempts = 0;
  let lastError: unknown = null;

  for (let retry = 0; retry <= maxRetries; retry += 1) {
    attempts += 1;
    let redirects = 0;
    current = assertPublicHttpUrl(options.url, label);

    for (;;) {
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      const onExternalAbort = () => controller.abort();
      options.signal?.addEventListener('abort', onExternalAbort);
      if (options.signal?.aborted) controller.abort();

      let response: Response;
      try {
        response = await doFetch(current.href, {
          method,
          headers,
          body: (options.body ?? null) as BodyInit | null,
          redirect: 'manual',
          signal: controller.signal,
        });
      } catch (error) {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onExternalAbort);
        if (options.signal?.aborted) throw new ConnectorRequestError(`${label}: request aborted`, 'network');
        lastError = error;
        if (timedOut) {
          lastError = new ConnectorRequestError(`${label}: request timed out after ${timeoutMs}ms`, 'timeout');
          break;
        }
        // Network-level failures are retried; the loop decides how many times.
        lastError = new ConnectorRequestError(
          `${label}: network error (${error instanceof Error ? error.message : String(error)})`,
          'network',
        );
        break;
      }
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onExternalAbort);

      if (response.status >= 300 && response.status < 400 && response.headers.get('location')) {
        if (redirects >= MAX_REDIRECTS) {
          throw new ConnectorRequestError(`${label}: too many redirects`, 'blocked', response.status);
        }
        redirects += 1;
        const next = new URL(response.headers.get('location') as string, current);
        current = assertPublicHttpUrl(next.href, `${label} redirect`);
        continue;
      }

      const buffer = await response.arrayBuffer().catch(() => null);
      if (buffer === null) throw new ConnectorRequestError(`${label}: response body could not be read`, 'network');
      if (buffer.byteLength > maxBytes) {
        throw new ConnectorRequestError(`${label}: response exceeds ${maxBytes} bytes`, 'too_large', response.status);
      }
      const text = new TextDecoder().decode(buffer);
      let json: unknown;
      if (text.trim().length > 0 && (response.headers.get('content-type') ?? '').includes('json')) {
        try {
          json = JSON.parse(text);
        } catch {
          json = undefined;
        }
      }

      if (response.status >= 200 && response.status < 300) {
        return { status: response.status, headers: response.headers, text, json, url: current.href, attempts };
      }
      if (acceptStatus.has(response.status)) {
        return { status: response.status, headers: response.headers, text, json, url: current.href, attempts };
      }

      const error = new ConnectorRequestError(
        `${label}: HTTP ${response.status} from ${current.host} — ${snippet(text)}`,
        'http',
        response.status,
      );
      const retryable = response.status === 429 || response.status === 502 || response.status === 503 || response.status === 504;
      if (!retryable || retry >= maxRetries) throw error;
      lastError = error;
      const wait = retryAfterMs(response.headers) ?? Math.min(RETRY_BASE_MS * 2 ** retry, RETRY_CAP_MS);
      await sleep(wait);
      break;
    }

    if (retry < maxRetries) {
      const wait = Math.min(RETRY_BASE_MS * 2 ** retry, RETRY_CAP_MS);
      await sleep(wait);
    }
  }

  throw lastError instanceof Error ? lastError : new ConnectorRequestError(`${label}: request failed`, 'network');
}

/* ------------------------------------------------------------------ */
/* Argument validation for connectors                                  */
/* ------------------------------------------------------------------ */

export function requireString(args: Record<string, unknown>, name: string, opts: { max?: number; pattern?: RegExp } = {}): string {
  const raw = args[name];
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new ConnectError('invalid_request', `'${name}' is required and must be a non-empty string`, 400);
  }
  const value = raw.trim();
  if (opts.max && value.length > opts.max) {
    throw new ConnectError('invalid_request', `'${name}' must be at most ${opts.max} characters`, 400);
  }
  if (opts.pattern && !opts.pattern.test(value)) {
    throw new ConnectError('invalid_request', `'${name}' has an invalid format`, 400);
  }
  return value;
}

export function optionalString(args: Record<string, unknown>, name: string, opts: { max?: number; pattern?: RegExp } = {}): string | undefined {
  if (args[name] === undefined || args[name] === null || args[name] === '') return undefined;
  return requireString(args, name, opts);
}

export function optionalBoolean(args: Record<string, unknown>, name: string): boolean | undefined {
  const raw = args[name];
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'boolean') throw new ConnectError('invalid_request', `'${name}' must be a boolean`, 400);
  return raw;
}

export function optionalInt(args: Record<string, unknown>, name: string, min: number, max: number): number | undefined {
  const raw = args[name];
  if (raw === undefined || raw === null || raw === '') return undefined;
  const value = typeof raw === 'string' ? Number(raw) : raw;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new ConnectError('invalid_request', `'${name}' must be an integer between ${min} and ${max}`, 400);
  }
  return value;
}

export function requireRecord(args: Record<string, unknown>, name: string): Record<string, unknown> {
  const raw = args[name];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ConnectError('invalid_request', `'${name}' must be an object`, 400);
  }
  return raw as Record<string, unknown>;
}

/* ------------------------------------------------------------------ */
/* Sanitising connector output                                         */
/* ------------------------------------------------------------------ */

const SENSITIVE_KEY = /^(access_token|refresh_token|token|token_id|secret|client_secret|password|private_key|privatekey|api_key|apikey|authorization|auth_header|ssh_private_key|passphrase)$/i;

/**
 * Removes credential-shaped fields from a connector result before it can reach
 * the gateway (which scrubs again with the known secret values). Providers do
 * return token-ish fields — GitHub installation tokens, Cloudflare secrets —
 * and those are dropped here rather than shown.
 */
export function sanitize<T>(value: T): T {
  return walk(value) as T;
}

function walk(value: unknown): unknown {
  if (typeof value === 'string') return looksLikeSecret(value) ? '[redacted]' : value;
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map(walk);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY.test(key)) {
        out[key] = '[redacted]';
        continue;
      }
      out[key] = walk(item);
    }
    return out;
  }
  return value;
}

/** Trims a provider payload to the fields a caller needs; keeps responses small. */
export function pick<T extends Record<string, unknown>>(source: T, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (source[key] !== undefined) out[key] = source[key];
  }
  return out;
}
