/**
 * The HTTP application: routes, contract, headers and failure behaviour.
 *
 * Contract (canonical):
 *   GET  /                302 -> /login
 *   GET  /login           200 text/html
 *   GET  /register        200 text/html
 *   GET  /account         200 when authenticated, 302 -> /login otherwise
 *   GET  /api/session     200 {authenticated, email?}
 *   POST /api/register    201 {ok:true} | 400 validation_error | 409 account_exists | 413 | 415
 *   POST /api/login       200 {ok:true} | 400 validation_error | 401 invalid_credentials | 429 rate_limited
 *   POST /api/logout      204 (idempotent)
 *
 * All responses carry the baseline security headers; nothing carries a version
 * string, and no response body or log line contains a password or a session token.
 */
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { hashPassword, kdfStats, verifyDummy, verifyPassword } from './password.mjs';
import { SessionStore, readCookie, serializeClearedCookie, serializeSessionCookie } from './sessions.mjs';
import { UserStore } from './store.mjs';
import { THROTTLE_DEFAULTS, Throttle, identifierKey } from './throttle.mjs';
import { validateLogin, validateRegistration } from './validate.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const ROOT = join(HERE, '..');
const PAGES = join(ROOT, 'pages');
const PUBLIC = join(ROOT, 'public');

const MAX_BODY_BYTES = 16 * 1024;

/** One wording for every credential failure: unknown user and wrong password are indistinguishable. */
const INVALID_CREDENTIALS_MESSAGE = 'ایمیل یا رمز عبور نادرست است.';

const SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cache-Control': 'no-store',
});

const STATIC_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
};

function send(res, status, headers, body) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  if (body === undefined || body === null || res.__headOnly === true) {
    res.end();
    return;
  }
  res.end(body);
}

function sendJson(res, status, payload, headers = {}) {
  send(
    res,
    status,
    { 'Content-Type': 'application/json; charset=utf-8', ...headers },
    JSON.stringify(payload),
  );
}

function sendHtml(res, status, html, headers = {}) {
  send(res, status, { 'Content-Type': 'text/html; charset=utf-8', ...headers }, html);
}

function redirect(res, location) {
  send(res, 302, { Location: location, 'Content-Type': 'text/plain; charset=utf-8' }, 'redirecting');
}

class HttpError extends Error {
  constructor(status, code, extra = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let done = false;
    req.on('data', (chunk) => {
      if (done) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        done = true;
        reject(new HttpError(413, 'payload_too_large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw.trim().length === 0) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new HttpError(400, 'invalid_json'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new HttpError(400, 'invalid_json'));
      }
    });
    req.on('error', (error) => {
      if (done) return;
      done = true;
      reject(error);
    });
  });
}

function clientIp(req) {
  const address = req.socket?.remoteAddress ?? 'unknown';
  return address.startsWith('::ffff:') ? address.slice(7) : address;
}

function isSecureRequest(req) {
  if (req.socket?.encrypted) return true;
  // Only honour the proxy header when the deployment explicitly declares a trusted terminator.
  if (process.env.AUTH_TRUST_PROXY === '1') {
    return String(req.headers['x-forwarded-proto'] ?? '').toLowerCase() === 'https';
  }
  return false;
}

function defaultLogger(event) {
  const line = JSON.stringify(event);
  // Log lines name the request and its status only; bodies are never logged.
  process.stdout.write(`${line}\n`);
}

async function readPage(name) {
  return readFile(join(PAGES, name), 'utf8');
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderAccountPage(email) {
  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>حساب کاربری</title>
<link rel="stylesheet" href="/assets/tokens.css">
<link rel="stylesheet" href="/assets/base.css">
</head>
<body class="page">
<main class="card">
<h1>خوش آمدید</h1>
<p>شما با حساب <strong dir="ltr">${escapeHtml(email)}</strong> وارد شده‌اید.</p>
<form method="post" action="/api/logout" class="form" data-logout-form>
<button type="submit" class="btn">خروج از حساب</button>
</form>
</main>
<script src="/assets/app.js" defer></script>
</body>
</html>`;
}

/**
 * Build the request handler plus its collaborators.
 * Tests inject a temp data directory and a logger that captures lines.
 */
export async function createApp(options = {}) {
  const dataDir = options.dataDir ?? join(ROOT, 'data');
  const logger = options.logger ?? defaultLogger;
  const users = new UserStore(join(dataDir, 'users.json'));
  await users.load();
  const sessions = new SessionStore(options.sessionOptions);
  const throttle = new Throttle({ ...THROTTLE_DEFAULTS, ...(options.throttleOptions ?? {}) });
  const cookieName = sessions.options.cookieName;

  async function handleRegister(req, res) {
    const body = await readJsonBody(req);
    const { ok, values, fields } = validateRegistration(body);
    if (!ok) {
      sendJson(res, 400, { error: 'validation_error', fields });
      return;
    }
    const passwordHash = await hashPassword(values.password);
    try {
      await users.create({ email: values.email, passwordHash });
      sendJson(res, 201, { ok: true });
    } catch (error) {
      if (error.code === 'DUPLICATE_EMAIL') {
        sendJson(res, 409, { error: 'account_exists' });
        return;
      }
      throw error;
    }
  }

  async function handleLogin(req, res) {
    const body = await readJsonBody(req);
    const { ok, values, fields } = validateLogin(body);
    if (!ok) {
      sendJson(res, 400, { error: 'validation_error', fields });
      return;
    }

    const buckets = throttle.buckets(values.email, clientIp(req));
    const state = throttle.status(buckets);
    if (state.blocked) {
      sendJson(
        res,
        429,
        { error: 'rate_limited', retry_after: state.retryAfter },
        { 'Retry-After': String(state.retryAfter) },
      );
      return;
    }

    const user = users.findByEmail(values.email);
    let valid = false;
    if (user) {
      kdfStats.verifications += 1;
      valid = await verifyPassword(values.password, user.passwordHash);
    } else {
      // Same work for a subject that does not exist; never return before the KDF runs.
      await verifyDummy(values.password);
    }

    if (!valid) {
      throttle.recordFailure(buckets);
      sendJson(res, 401, { error: 'invalid_credentials', message: INVALID_CREDENTIALS_MESSAGE });
      return;
    }

    throttle.reset([identifierKey(values.email)]);
    const presentedToken = readCookie(req.headers.cookie, cookieName);
    const token = sessions.rotate(presentedToken, values.email);
    sendJson(
      res,
      200,
      { ok: true },
      {
        'Set-Cookie': serializeSessionCookie({
          name: cookieName,
          token,
          maxAgeSeconds: Math.floor(sessions.options.idleMs / 1000),
          secure: isSecureRequest(req),
        }),
      },
    );
  }

  function handleLogout(req, res) {
    const presentedToken = readCookie(req.headers.cookie, cookieName);
    sessions.revoke(presentedToken);
    send(
      res,
      204,
      {
        'Set-Cookie': serializeClearedCookie({ name: cookieName, secure: isSecureRequest(req) }),
      },
      null,
    );
  }

  async function handleSession(req, res) {
    const token = readCookie(req.headers.cookie, cookieName);
    const session = sessions.get(token);
    if (!session) {
      sendJson(res, 200, { authenticated: false });
      return;
    }
    sendJson(res, 200, { authenticated: true, email: session.email });
  }

  async function handleStatic(res, pathname) {
    const relative = pathname.slice('/assets/'.length);
    if (relative.includes('..') || relative.startsWith('/')) {
      sendJson(res, 404, { error: 'not_found' });
      return;
    }
    const type = STATIC_TYPES[extname(relative).toLowerCase()];
    if (!type) {
      sendJson(res, 404, { error: 'not_found' });
      return;
    }
    try {
      const file = await readFile(join(PUBLIC, relative));
      send(res, 200, { 'Content-Type': type }, file);
    } catch {
      sendJson(res, 404, { error: 'not_found' });
    }
  }

  async function route(req, res) {
    const rawMethod = (req.method ?? 'GET').toUpperCase();
    // HEAD is answered exactly like GET, minus the body (health probes use it).
    const method = rawMethod === 'HEAD' ? 'GET' : rawMethod;
    const url = new URL(req.url ?? '/', 'http://localhost');
    const pathname = url.pathname;

    if (pathname === '/') {
      redirect(res, '/login');
      return;
    }

    if (method === 'GET' && pathname === '/login') {
      sendHtml(res, 200, await readPage('login.html'));
      return;
    }
    if (method === 'GET' && pathname === '/register') {
      sendHtml(res, 200, await readPage('register.html'));
      return;
    }
    if (method === 'GET' && pathname === '/account') {
      const session = sessions.get(readCookie(req.headers.cookie, cookieName));
      if (!session) {
        redirect(res, '/login');
        return;
      }
      sendHtml(res, 200, renderAccountPage(session.email));
      return;
    }
    if (method === 'GET' && pathname === '/favicon.ico') {
      // Browsers request this automatically; answer it so the page console stays clean.
      send(res, 204, { 'Cache-Control': 'public, max-age=86400' }, null);
      return;
    }
    if (method === 'GET' && pathname === '/api/session') {
      await handleSession(req, res);
      return;
    }
    if (method === 'POST' && pathname === '/api/register') {
      await handleRegister(req, res);
      return;
    }
    if (method === 'POST' && pathname === '/api/login') {
      await handleLogin(req, res);
      return;
    }
    if (method === 'POST' && pathname === '/api/logout') {
      handleLogout(req, res);
      return;
    }
    if (method === 'GET' && pathname.startsWith('/assets/')) {
      await handleStatic(res, pathname);
      return;
    }

    sendJson(res, 404, { error: 'not_found' });
  }

  async function handler(req, res) {
    const startedAt = Date.now();
    if ((req.method ?? '').toUpperCase() === 'HEAD') res.__headOnly = true;
    let status = 500;
    const originalWriteHead = res.writeHead.bind(res);
    res.writeHead = (code, ...rest) => {
      status = code;
      return originalWriteHead(code, ...rest);
    };
    try {
      await route(req, res);
    } catch (error) {
      if (error instanceof HttpError) {
        sendJson(res, error.status, { error: error.code, ...error.extra });
      } else {
        // Never leak stack traces or internals to the client.
        logger({ event: 'error', message: String(error?.message ?? error) });
        sendJson(res, 500, { error: 'internal_error' });
      }
    } finally {
      logger({
        event: 'request',
        method: (req.method ?? '').toUpperCase(),
        path: (req.url ?? '').split('?')[0],
        status,
        durationMs: Date.now() - startedAt,
      });
    }
  }

  return { handler, users, sessions, throttle, cookieName };
}
