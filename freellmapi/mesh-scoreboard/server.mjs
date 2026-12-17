import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8791);

// In-memory scoreboard state. Reset on every process start (explicitly non-persistent).
const state = {
  home: { name: 'HOME', score: 0 },
  away: { name: 'AWAY', score: 0 },
  period: 1,
  updatedAt: new Date().toISOString(),
};

function send(res, status, body, contentType = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': contentType, 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
  res.end(body);
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    ...extraHeaders,
  });
  res.end(body);
}

function fail(res, status, code, message, extraHeaders = {}) {
  sendJson(res, status, { error: { code, message } }, extraHeaders);
}

function snapshot() {
  return {
    score: { home: state.home.score, away: state.away.score },
    period: state.period,
    updatedAt: state.updatedAt,
  };
}

async function readBody(req, limitBytes = 4096) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limitBytes) {
      const err = new Error('body too large');
      err.code = 'BODY_TOO_LARGE';
      throw err;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// Strict validation: every input is checked, failures are explicit 4xx, never a silent 200.
function validateIncrement(raw) {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, status: 400, code: 'INVALID_JSON', message: 'body must be a JSON object' };
  }
  const allowed = new Set(['player', 'delta']);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      return { ok: false, status: 400, code: 'UNKNOWN_FIELD', message: `unknown field: ${key}` };
    }
  }
  const { player, delta } = raw;
  if (player !== 'home' && player !== 'away') {
    return { ok: false, status: 400, code: 'INVALID_PLAYER', message: 'player must be "home" or "away"' };
  }
  if (!Number.isInteger(delta) || delta < 1 || delta > 99) {
    return { ok: false, status: 400, code: 'INVALID_DELTA', message: 'delta must be an integer between 1 and 99' };
  }
  return { ok: true, player, delta };
}

const staticRoutes = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/CONTRACT.md': { file: 'CONTRACT.md', type: 'text/markdown; charset=utf-8' },
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const path = url.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
      'access-control-max-age': '600',
    });
    return res.end();
  }

  if (path === '/api/score') {
    if (req.method === 'GET') {
      return sendJson(res, 200, snapshot());
    }
    if (req.method === 'POST') {
      let raw;
      try {
        raw = await readBody(req);
      } catch (err) {
        if (err.code === 'BODY_TOO_LARGE') {
          return fail(res, 413, 'BODY_TOO_LARGE', 'request body must be <= 4096 bytes');
        }
        return fail(res, 400, 'INVALID_JSON', 'could not read request body');
      }
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return fail(res, 400, 'INVALID_JSON', 'request body must be valid JSON');
      }
      const check = validateIncrement(parsed);
      if (!check.ok) {
        return fail(res, check.status, check.code, check.message);
      }
      state[check.player].score += check.delta;
      state.updatedAt = new Date().toISOString();
      return sendJson(res, 200, snapshot());
    }
    return fail(res, 405, 'METHOD_NOT_ALLOWED', `method ${req.method} not allowed on /api/score`, {
      allow: 'GET, POST, OPTIONS',
    });
  }

  const route = staticRoutes[path];
  if (route) {
    if (req.method !== 'GET') {
      return fail(res, 405, 'METHOD_NOT_ALLOWED', `method ${req.method} not allowed on ${path}`, {
        allow: 'GET, OPTIONS',
      });
    }
    try {
      const body = await readFile(join(__dirname, route.file));
      return send(res, 200, body, route.type);
    } catch {
      return fail(res, 404, 'NOT_FOUND', `asset ${path} not found`);
    }
  }

  return fail(res, 404, 'NOT_FOUND', `no route for ${path}`);
});

server.listen(PORT, '127.0.0.1', () => {
  // In-memory only: score resets to 0-0 on every restart.
  process.stdout.write(`mesh-scoreboard listening on http://127.0.0.1:${PORT}\n`);
});

export { server, state };
