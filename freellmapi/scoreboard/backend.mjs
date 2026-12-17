// scoreboard/backend.mjs — Stage 2 mesh end-to-end live check.
// Dependency-free Node module. Exports getScore(); when executed directly it also
// serves the score endpoint plus the static frontend page.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8788);
const HOST = '127.0.0.1';

// In-memory only: resets to 0-0 on every process start (no persistence by design).
const state = { home: 0, away: 0, updatedAt: new Date().toISOString() };

/**
 * getScore() — the module-level contract.
 * @returns {{home:number, away:number, updatedAt:string}}
 */
export function getScore() {
  return { home: state.home, away: state.away, updatedAt: state.updatedAt };
}

export function setScore(home, away) {
  state.home = home;
  state.away = away;
  state.updatedAt = new Date().toISOString();
  return getScore();
}

function payload() {
  const s = getScore();
  return { score: { home: s.home, away: s.away }, updatedAt: s.updatedAt };
}

function json(res, status, body, extraHeaders = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    ...extraHeaders,
  });
  res.end(text);
}

function error(res, status, code, message, extraHeaders = {}) {
  json(res, status, { error: { code, message } }, extraHeaders);
}

const STATIC = {
  '/': { file: 'frontend.html', type: 'text/html; charset=utf-8' },
  '/frontend.html': { file: 'frontend.html', type: 'text/html; charset=utf-8' },
  '/scoreboard/frontend.html': { file: 'frontend.html', type: 'text/html; charset=utf-8' },
  '/CONTRACT.md': { file: 'CONTRACT.md', type: 'text/markdown; charset=utf-8' },
};

// Strict query validation: a bad value is a 400, never a silently ignored 200.
function parseScoreQuery(params) {
  const out = {};
  for (const key of ['home', 'away']) {
    if (!params.has(key)) continue;
    const raw = params.get(key);
    if (!/^\d{1,4}$/.test(raw)) {
      return { ok: false, message: `${key} must be a non-negative integer between 0 and 9999` };
    }
    out[key] = Number(raw);
  }
  return { ok: true, values: out };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || HOST}`);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, OPTIONS',
      'access-control-allow-headers': 'content-type',
    });
    return res.end();
  }

  if (url.pathname === '/api/score') {
    if (req.method !== 'GET') {
      return error(res, 405, 'METHOD_NOT_ALLOWED', `method ${req.method} not allowed on /api/score`, {
        allow: 'GET, OPTIONS',
      });
    }
    const parsed = parseScoreQuery(url.searchParams);
    if (!parsed.ok) return error(res, 400, 'INVALID_QUERY', parsed.message);
    if ('home' in parsed.values) state.home = parsed.values.home;
    if ('away' in parsed.values) state.away = parsed.values.away;
    if ('home' in parsed.values || 'away' in parsed.values) state.updatedAt = new Date().toISOString();
    return json(res, 200, payload());
  }

  const route = STATIC[url.pathname];
  if (route) {
    if (req.method !== 'GET') {
      return error(res, 405, 'METHOD_NOT_ALLOWED', `method ${req.method} not allowed on ${url.pathname}`, {
        allow: 'GET, OPTIONS',
      });
    }
    try {
      const body = await readFile(join(HERE, route.file));
      res.writeHead(200, { 'content-type': route.type, 'cache-control': 'no-store' });
      return res.end(body);
    } catch {
      return error(res, 404, 'NOT_FOUND', `asset ${url.pathname} not found`);
    }
  }

  return error(res, 404, 'NOT_FOUND', `no route for ${url.pathname}`);
});

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  server.listen(PORT, HOST, () => {
    process.stdout.write(`scoreboard backend listening on http://${HOST}:${PORT}\n`);
  });
}

export { server, state };
