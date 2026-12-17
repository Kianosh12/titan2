/**
 * Live Preview proxy — the same-origin door between the Workspace IDE iframe and
 * the project's real dev server.
 *
 * Nothing new runs here: the dev server is started by the existing Terminal
 * Engine (`dev_server_*` in bridge/preview-ops.mjs) through the existing Bridge
 * Hub module channel. This module only (a) mints a signed base path for one
 * project, (b) checks that signature, (c) asks the bridge which loopback port
 * that project's dev server owns, and (d) forwards HTTP and WebSocket traffic to
 * `http://127.0.0.1:<port>` unchanged.
 *
 * Why a base path: Vite is started with `--base /v1/workspace/preview/<id>/t/<token>/`,
 * so the HTML it renders, every module it serves and its HMR WebSocket all carry
 * that prefix. The proxy therefore never rewrites response bodies — it forwards
 * the original path and Vite matches its own base.
 *
 * Security:
 *   - The host is always 127.0.0.1; the port comes from the bridge entry only.
 *   - The token is an HMAC over `preview/v1\n<id>\n<exp>` with the existing
 *     ATTACHMENT_SIGNING_KEY/UNIFIED_API_KEY secret, valid for 24h.
 *   - `id` is the workspace-relative project directory; the bridge re-resolves it
 *     with `inside(WORKSPACE_ROOT, ...)`, so a crafted id cannot leave the root.
 *   - The request path must equal the running entry's base, so a token for one
 *     project cannot be replayed against another project's server.
 */
import type { Env } from './chat';

const PREVIEW_PREFIX = '/v1/workspace/preview/';
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const ID_PATTERN = /^[A-Za-z0-9._~-]+$/;

function b64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function secretFor(env: Env): string | null {
  return env.ATTACHMENT_SIGNING_KEY || env.UNIFIED_API_KEY || null;
}

async function hmac(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return b64url(new Uint8Array(mac)).slice(0, 32);
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Project id for a workspace-relative directory: '.' becomes `_root`. */
export function projectIdFor(relDir: string): string {
  const clean = relDir.replace(/^\.\/+/, '').replace(/\/+$/, '');
  if (!clean || clean === '.') return '_root';
  return clean.split('/').map((part) => encodeURIComponent(part)).join('~');
}

function cwdFor(projectId: string): string | null {
  if (projectId === '_root') return '.';
  if (!ID_PATTERN.test(projectId)) return null;
  const parts = projectId.split('~').map((part) => decodeURIComponent(part));
  if (parts.some((part) => !part || part === '.' || part === '..')) return null;
  return parts.join('/');
}

/** Mint the signed base path the dev server must be started with. */
export async function mintPreviewBase(env: Env, projectId: string): Promise<string | null> {
  const secret = secretFor(env);
  if (!secret) return null;
  // Stable expiry bucket, not `now + ttl`: a token that changed on every call
  // made each Preview open look like a new base, so the bridge restarted the
  // dev server and blanked the iframe every time.
  const exp = (Math.floor(Date.now() / TOKEN_TTL_MS) + 1) * TOKEN_TTL_MS;
  const sig = await hmac(secret, `preview/v1\n${projectId}\n${exp}`);
  return `${PREVIEW_PREFIX}${projectId}/t/${exp}.${sig}/`;
}

async function verifyToken(env: Env, projectId: string, token: string): Promise<boolean> {
  const secret = secretFor(env);
  if (!secret) return false;
  const dot = token.indexOf('.');
  if (dot <= 0) return false;
  const exp = Number(token.slice(0, dot));
  const sig = token.slice(dot + 1);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  const expected = await hmac(secret, `preview/v1\n${projectId}\n${exp}`);
  return timingSafeEqual(sig, expected);
}

interface BridgeEntry {
  id: string;
  state: string;
  port: number | null;
  base: string | null;
}

/** Ask the Terminal Engine which port this project's dev server owns. */
async function lookupEntry(env: Env, cwd: string): Promise<BridgeEntry | null> {
  if (!env.FREEPI_BRIDGE_HUB) return null;
  const stub = env.FREEPI_BRIDGE_HUB.get(env.FREEPI_BRIDGE_HUB.idFromName('primary'));
  const upstream = await stub.fetch(
    new Request('https://hub/module', {
      method: 'POST',
      body: JSON.stringify({ engine: 'terminal', op: 'dev_server_status', args: { id: cwd } }),
      headers: { 'content-type': 'application/json' },
    }),
  );
  if (!upstream.ok) return null;
  const envelope = (await upstream.json()) as { result?: Partial<BridgeEntry> } | Partial<BridgeEntry>;
  const result = (envelope && 'result' in envelope && envelope.result ? envelope.result : envelope) as Partial<BridgeEntry>;
  if (!result || typeof result.port !== 'number') {
    return { id: cwd, state: String(result?.state ?? 'stopped'), port: null, base: null };
  }
  return {
    id: cwd,
    state: String(result.state ?? 'stopped'),
    port: result.port,
    base: typeof result.base === 'string' ? result.base : null,
  };
}

const PASS_HEADERS = [
  'content-type',
  'content-length',
  'cache-control',
  'etag',
  'last-modified',
  'accept-ranges',
  'content-range',
];

const DROP_REQUEST_HEADERS = new Set([
  'host',
  'connection',
  'upgrade',
  'keep-alive',
  'transfer-encoding',
  'proxy-connection',
  'accept-encoding',
  'cookie',
  'authorization',
  'origin',
  'referer',
  'cf-connecting-ip',
]);

function previewMessagePage(title: string, detail: string, status: number): Response {
  const html = `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  :root { color-scheme: dark; }
  body { margin:0; min-height:100vh; display:grid; place-content:center; gap:10px; text-align:center;
         background:#0a0c16; color:#e9ecfb; font:14px/1.7 system-ui, "Vazirmatn", sans-serif; padding:24px; }
  h1 { font-size:16px; margin:0; color:#cfc9ff; }
  p { margin:0; color:#8d93b8; max-width:42ch; }
</style></head><body><h1>${title}</h1><p>${detail}</p></body></html>`;
  return new Response(html, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/**
 * Handle every request under `/v1/workspace/preview/<id>/t/<token>/…`:
 * HTTP, assets and the HMR WebSocket. Returns null when the URL is not a
 * preview-proxy URL so the Worker router can keep going.
 */
export async function handlePreviewProxy(url: URL, request: Request, env: Env): Promise<Response | null> {
  if (!url.pathname.startsWith(PREVIEW_PREFIX)) return null;
  const match = url.pathname.slice(PREVIEW_PREFIX.length).match(/^([^/]+)\/t\/([^/]+)(\/.*)?$/);
  if (!match) {
    return previewMessagePage('مسیر Preview نامعتبر است', 'این مسیر با هیچ پروژه‌ای در Workspace تطبیق نداشت.', 404);
  }
  const projectId = match[1] ?? '';
  const token = match[2] ?? '';
  if (!projectId || !token) return previewMessagePage('مسیر Preview نامعتبر است', 'این مسیر با هیچ پروژه‌ای در Workspace تطبیق نداشت.', 404);
  const cwd = cwdFor(projectId);
  if (!cwd) return previewMessagePage('شناسه پروژه نامعتبر است', 'شناسه پروژه قابل تفسیر نبود.', 400);
  if (!(await verifyToken(env, projectId, token))) {
    return previewMessagePage('دسترسی Preview منقضی شده است', 'صفحه را دوباره باز کنید تا آدرس تازه صادر شود.', 403);
  }

  const entry = await lookupEntry(env, cwd);
  if (!entry || entry.state !== 'ready' || !entry.port) {
    return previewMessagePage('Dev Server در حال اجرا نیست', 'پروژه را در همین صفحه اجرا کنید و دوباره تلاش کنید.', 503);
  }
  if (!entry.base || entry.base !== `${PREVIEW_PREFIX}${projectId}/t/${token}/`) {
    return previewMessagePage('Preview با این آدرس هم‌خوان نیست', 'سرور پروژه با آدرس دیگری اجرا شده است؛ یک‌بار Reload کنید.', 409);
  }

  const target = new URL(`http://127.0.0.1:${entry.port}${url.pathname}${url.search}`);
  const headers = new Headers();
  for (const [name, value] of request.headers) {
    if (!DROP_REQUEST_HEADERS.has(name.toLowerCase())) headers.set(name, value);
  }
  const upgrade = (request.headers.get('upgrade') ?? '').toLowerCase() === 'websocket';
  if (upgrade) {
    headers.set('upgrade', 'websocket');
    headers.set('connection', 'upgrade');
  }

  let upstream: Response;
  try {
    upstream = await fetch(target.toString(), {
      method: request.method,
      headers,
      body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
      redirect: 'manual',
    });
  } catch (err) {
    return previewMessagePage(
      'سرور پروژه پاسخ نداد',
      `اتصال به Dev Server برقرار نشد (${err instanceof Error ? err.message : String(err)}).`,
      502,
    );
  }

  if (upgrade) {
    const socket = upstream.webSocket;
    if (!socket) return previewMessagePage('ارتقای WebSocket ناموفق بود', 'Dev Server اتصال HMR را نپذیرفت.', 502);
    // Returning the socket in a 101 Response is what accepts it. Calling
    // socket.accept() first throws "Can't return WebSocket in a Response
    // after calling accept()", which killed HMR behind the proxy.
    // The selected subprotocol must be echoed: a browser that asked for
    // `vite-hmr` rejects a handshake that comes back without it.
    const wsHeaders = new Headers();
    const protocol = upstream.headers.get('sec-websocket-protocol');
    if (protocol) wsHeaders.set('sec-websocket-protocol', protocol);
    return new Response(null, { status: 101, webSocket: socket, headers: wsHeaders });
  }

  const outHeaders = new Headers();
  for (const name of PASS_HEADERS) {
    const value = upstream.headers.get(name);
    if (value !== null) outHeaders.set(name, value);
  }
  if (!outHeaders.has('cache-control')) outHeaders.set('cache-control', 'no-store');
  outHeaders.set('x-preview-project', projectId);
  return new Response(upstream.body, { status: upstream.status, headers: outHeaders });
}

/** JSON fields the IDE needs to point its iframe at the proxy. */
export function previewProxyInfo(base: string | null): { proxy_path: string | null; proxy_url: string | null } {
  if (!base) return { proxy_path: null, proxy_url: null };
  return { proxy_path: base, proxy_url: base };
}
