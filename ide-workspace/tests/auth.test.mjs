// tests/auth.test.mjs — login boundary: real scrypt hashes, cookie sessions, no user enumeration.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openDb, migrate } from '../src/db/migrate.mjs';
import { createServer } from '../src/api/server.mjs';
import { ensureBootstrapAdmin, hashPassword, verifyPassword } from '../src/domain/auth.mjs';

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'auth-'));
  const db = openDb(join(dir, 'auth.db'));
  migrate(db);
  ensureBootstrapAdmin(db, { username: 'admin', password: 'admin12345' });
  const server = createServer({ db });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    db,
    call: async (method, path, body, headers = {}) => {
      const res = await fetch(base + path, {
        method,
        headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null, setCookie: res.headers.get('set-cookie') };
    },
    close: async () => {
      await new Promise((r) => server.close(r));
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('scrypt hash verifies the password and rejects a different one', () => {
  const stored = hashPassword('correct horse battery');
  assert.equal(verifyPassword('correct horse battery', stored), true);
  assert.equal(verifyPassword('wrong password', stored), false);
  assert.equal(verifyPassword('correct horse battery', 'not-a-hash'), false);
});

test('login with wrong credentials is 401 and sets no cookie', async () => {
  const app = await boot();
  try {
    const res = await app.call('POST', '/api/auth/login', { username: 'admin', password: 'nope-nope' });
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'INVALID_CREDENTIALS');
    assert.equal(res.setCookie, null);
  } finally { await app.close(); }
});

test('unknown user and wrong password return the same code (no enumeration)', async () => {
  const app = await boot();
  try {
    const unknown = await app.call('POST', '/api/auth/login', { username: 'ghost', password: 'whatever1' });
    const wrong = await app.call('POST', '/api/auth/login', { username: 'admin', password: 'whatever1' });
    assert.equal(unknown.status, wrong.status);
    assert.deepEqual(unknown.body, wrong.body);
  } finally { await app.close(); }
});

test('login sets an HttpOnly cookie; me returns the user; logout revokes it', async () => {
  const app = await boot();
  try {
    const login = await app.call('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
    assert.equal(login.status, 200);
    assert.equal(login.body.user.username, 'admin');
    assert.match(login.setCookie, /^sid=[0-9a-f]{64};/);
    assert.match(login.setCookie, /HttpOnly/);
    assert.match(login.setCookie, /SameSite=Lax/);

    const cookie = login.setCookie.split(';')[0];
    const me = await app.call('GET', '/api/auth/me', undefined, { cookie });
    assert.equal(me.status, 200);
    assert.equal(me.body.user.username, 'admin');

    const anon = await app.call('GET', '/api/auth/me');
    assert.equal(anon.status, 401);
    assert.equal(anon.body.error.code, 'UNAUTHENTICATED');

    const logout = await app.call('POST', '/api/auth/logout', undefined, { cookie });
    assert.equal(logout.status, 200);
    const after = await app.call('GET', '/api/auth/me', undefined, { cookie });
    assert.equal(after.status, 401);
  } finally { await app.close(); }
});

test('expired sessions are rejected and removed', async () => {
  const app = await boot();
  try {
    const login = await app.call('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
    const cookie = login.setCookie.split(';')[0];
    const token = cookie.slice('sid='.length);
    app.db.prepare("UPDATE sessions SET expires_at = '2000-01-01T00:00:00.000Z' WHERE token = ?").run(token);
    const me = await app.call('GET', '/api/auth/me', undefined, { cookie });
    assert.equal(me.status, 401);
    const left = app.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE token = ?').get(token).n;
    assert.equal(left, 0);
  } finally { await app.close(); }
});
