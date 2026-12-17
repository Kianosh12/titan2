// src/api/server.mjs — HTTP boundary over the ledger domain.
// Contract: JSON in/out, explicit status codes, field-scoped validation errors, no delete routes.
//
//   200/201 ok · 400 validation (invalid field) · 404 unknown entity · 409 conflict (voided,
//   insufficient funds, duplicate) · 500 unexpected. Money is minor units on the wire.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, migrate, DEFAULT_DB_PATH } from '../db/migrate.mjs';
import { DomainError } from '../domain/errors.mjs';
import {
  authenticate, createSession, sessionUser, revokeSession, ensureBootstrapAdmin, purgeExpiredSessions,
} from '../domain/auth.mjs';
import { getCurrency, setCurrency } from '../domain/settings.mjs';
import { createInvoice, getInvoice, listInvoices, recordPayment, voidInvoice } from '../domain/invoices.mjs';
import { overview, charts, profitAndLoss, cashFlow, incomeExpenseBreakdown, outstandingReport } from '../domain/analytics.mjs';
import {
  createAccount, listAccounts, getAccount, accountActivity,
  createCategory, listCategories, archiveCategory,
  createParty, listParties,
  createTransaction, getTransaction, listTransactions, updateTransaction, voidTransaction,
  createTransfer, totals, OPERATIONS,
} from '../domain/ledger.mjs';

const PUBLIC_DIR = fileURLToPath(new URL('../../public/', import.meta.url));

const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/**
 * Static front-end assets: GET/HEAD only, resolved inside PUBLIC_DIR, never under /api.
 * Returns null for a missing file so the JSON 404 contract is preserved.
 */
async function readStaticFile(pathname) {
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const resolved = path.resolve(PUBLIC_DIR, relative);
  if (!resolved.startsWith(PUBLIC_DIR)) return null;
  try {
    const body = await readFile(resolved);
    return { body, type: STATIC_TYPES[path.extname(resolved).toLowerCase()] ?? 'application/octet-stream' };
  } catch {
    return null;
  }
}

function toInt(value) {
  const n = Number(value);
  return Number.isInteger(n) ? n : null;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) reject(new DomainError('PAYLOAD_TOO_LARGE', 'body too large', { status: 413 }));
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new DomainError('INVALID_JSON', 'request body is not valid JSON', { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function send(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(body);
}

function parseCookies(req) {
  const header = req.headers.cookie ?? '';
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function sessionCookie(token, maxAgeSeconds) {
  return `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`;
}

function clearSessionCookie() {
  return 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0';
}

// [method, pattern, handler(ctx)] — patterns use :param segments.
export const ROUTES = [
  ['GET', '/api/health', ({ db }) => ({ status: 'ok', currency: getCurrency(db), operations: OPERATIONS })],

  // --- authentication (cookie session; the client never stores a credential)
  ['POST', '/api/auth/login', async ({ db, body, res }) => {
    const user = authenticate(db, body.username, body.password);
    if (!user) {
      await new Promise((r) => setTimeout(r, 120)); // flatten the timing of unknown user vs wrong password
      throw new DomainError('INVALID_CREDENTIALS', 'username or password is incorrect', { status: 401 });
    }
    const session = createSession(db, user.id);
    purgeExpiredSessions(db);
    res.setHeader('set-cookie', sessionCookie(session.token, session.maxAgeSeconds));
    return { user, expiresAt: session.expiresAt };
  }],
  ['POST', '/api/auth/logout', ({ db, req, res }) => {
    revokeSession(db, parseCookies(req).sid);
    res.setHeader('set-cookie', clearSessionCookie());
    return { ok: true };
  }],
  ['GET', '/api/auth/me', ({ db, req }) => {
    const user = sessionUser(db, parseCookies(req).sid);
    if (!user) throw new DomainError('UNAUTHENTICATED', 'login required', { status: 401 });
    return { user };
  }],

  ['GET', '/api/currency', ({ db }) => getCurrency(db)],
  ['PATCH', '/api/currency', ({ db, body }) => setCurrency(db, body)],

  ['GET', '/api/accounts', ({ db }) => ({ items: listAccounts(db) })],
  ['POST', '/api/accounts', ({ db, body }) => ({ __created: true, data: createAccount(db, body) })],
  ['GET', '/api/accounts/:id', ({ db, params }) => getAccount(db, toInt(params.id))],
  ['GET', '/api/accounts/:id/activity', ({ db, params, query }) =>
    ({ items: accountActivity(db, toInt(params.id), { from: query.from, to: query.to }) })],

  ['GET', '/api/categories', ({ db, query }) => ({ items: listCategories(db, { activeOnly: query.active === '1' }) })],
  ['POST', '/api/categories', ({ db, body }) => ({ __created: true, data: createCategory(db, body) })],
  ['POST', '/api/categories/:id/archive', ({ db, params }) => archiveCategory(db, toInt(params.id))],

  ['GET', '/api/parties', ({ db, query }) => ({ items: listParties(db, { kind: query.kind }) })],
  ['POST', '/api/parties', ({ db, body }) => ({ __created: true, data: createParty(db, body) })],

  ['GET', '/api/transactions', ({ db, query }) =>
    listTransactions(db, {
      // The UI's filter bar sends `q`; the documented parameter is `search`.
      // Both are accepted so a free-text filter can never be silently dropped.
      search: query.q ?? query.search,
      type: query.type,
      status: query.status,
      categoryId: toInt(query.categoryId),
      accountId: toInt(query.accountId),
      from: query.from,
      to: query.to,
      sort: query.sort,
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    })],
  ['POST', '/api/transactions', ({ db, body }) => ({ __created: true, data: createTransaction(db, body) })],
  ['GET', '/api/transactions/:id', ({ db, params }) => getTransaction(db, toInt(params.id))],
  ['PATCH', '/api/transactions/:id', ({ db, params, body }) => updateTransaction(db, toInt(params.id), body)],
  ['POST', '/api/transactions/:id/void', ({ db, params }) => voidTransaction(db, toInt(params.id))],

  ['POST', '/api/transfers', ({ db, body }) => ({ __created: true, data: createTransfer(db, body) })],
  ['GET', '/api/totals', ({ db, query }) => totals(db, { from: query.from, to: query.to })],
  ['GET', '/api/overview', ({ db, query }) => overview(db, { from: query.from, to: query.to })],
  ['GET', '/api/charts', ({ db, query }) => charts(db, { from: query.from, to: query.to })],
  ['GET', '/api/reports/profit-and-loss', ({ db, query }) => profitAndLoss(db, { from: query.from, to: query.to })],
  ['GET', '/api/reports/cash-flow', ({ db, query }) => cashFlow(db, { from: query.from, to: query.to })],
  ['GET', '/api/reports/breakdown', ({ db, query }) => incomeExpenseBreakdown(db, { from: query.from, to: query.to })],
  ['GET', '/api/reports/outstanding', ({ db }) => outstandingReport(db)],
  ['GET', '/api/invoices', ({ db, query }) => listInvoices(db, { status: query.status, partyId: toInt(query.partyId) })],
  ['POST', '/api/invoices', ({ db, body }) => ({ __created: true, data: createInvoice(db, body) })],
  ['GET', '/api/invoices/:id', ({ db, params }) => getInvoice(db, toInt(params.id))],
  ['POST', '/api/invoices/:id/payments', ({ db, params, body }) => ({ __created: true, data: recordPayment(db, toInt(params.id), body) })],
  ['POST', '/api/invoices/:id/void', ({ db, params }) => voidInvoice(db, toInt(params.id))],
];

function match(pattern, pathname) {
  const p = pattern.split('/').filter(Boolean);
  const s = pathname.split('/').filter(Boolean);
  if (p.length !== s.length) return null;
  const params = {};
  for (let i = 0; i < p.length; i += 1) {
    if (p[i].startsWith(':')) params[p[i].slice(1)] = decodeURIComponent(s[i]);
    else if (p[i] !== s[i]) return null;
  }
  return params;
}

export function createServer({ db }) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    const query = Object.fromEntries(url.searchParams.entries());

    try {
      // Static dashboard assets (never under /api, so the JSON contract stays untouched).
      if ((req.method === 'GET' || req.method === 'HEAD') && !pathname.startsWith('/api')) {
        const asset = await readStaticFile(pathname);
        if (asset) {
          res.writeHead(200, {
            'content-type': asset.type,
            'content-length': asset.body.length,
            'cache-control': pathname === '/' ? 'no-store' : 'public, max-age=300',
          });
          res.end(req.method === 'HEAD' ? undefined : asset.body);
          return;
        }
      }

      // Financial rows are voided, never deleted: refuse DELETE before route matching.
      if (req.method === 'DELETE') {
        send(res, 405, {
          error: { code: 'DELETE_NOT_SUPPORTED', message: 'financial records are voided, never deleted' },
        });
        return;
      }

      const pathMatches = [];
      let allowed = null;
      for (const [method, pattern, handler] of ROUTES) {
        const params = match(pattern, pathname);
        if (!params) continue;
        pathMatches.push(method);
        if (method !== req.method) continue;
        const body = method === 'GET' ? {} : await readJson(req);
        const result = await handler({ db, params, query, body, req, res });
        if (result === undefined || result === null) {
          throw new DomainError('UNAUTHENTICATED', 'login required', { status: 401 });
        }
        if (result && result.__created) send(res, 201, result.data);
        else send(res, 200, result);
        return;
      }

      if (pathMatches.length > 0) {
        allowed = pathMatches.join(', ');
        send(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: `${allowed} allowed for ${pathname}` } });
        return;
      }
      send(res, 404, { error: { code: 'NO_ROUTE', message: `no route for ${req.method} ${pathname}` } });
    } catch (err) {
      if (err instanceof DomainError) {
        send(res, err.status, err.toJSON());
        return;
      }
      send(res, 500, { error: { code: 'INTERNAL', message: String(err.message ?? err) } });
    }
  });
}

export function startServer({ dbPath = DEFAULT_DB_PATH, port = 0 } = {}) {
  const db = openDb(dbPath);
  migrate(db);
  purgeExpiredSessions(db);
  ensureBootstrapAdmin(db, {
    username: process.env.ADMIN_USER ?? 'admin',
    password: process.env.ADMIN_PASSWORD ?? 'admin12345',
  });
  const server = createServer({ db });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      resolve({ server, db, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

if (process.argv[1] && process.argv[1].endsWith('server.mjs')) {
  const port = Number(process.env.PORT ?? 4173);
  startServer({ port }).then(({ url }) => {
    console.log(JSON.stringify({ listening: url, routes: ROUTES.length }));
  });
}
