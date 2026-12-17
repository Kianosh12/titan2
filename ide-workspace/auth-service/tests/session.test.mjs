import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SESSION_DEFAULTS } from '../src/sessions.mjs';
import { cookiePair, getWithCookie, postJson, startServer } from './helpers.mjs';

const PASSWORD = 'session-password-1';

async function registerUser(server, email) {
  const response = await postJson(server.base, '/api/register', { email, password: PASSWORD });
  assert.equal(response.status, 201);
}

async function login(server, email, cookie) {
  const headers = cookie ? { Cookie: cookie } : {};
  return postJson(server.base, '/api/login', { email, password: PASSWORD }, headers);
}

test('the session cookie is HttpOnly, SameSite, scoped and absent from the body', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  await registerUser(server, 'cookie@example.com');
  const response = await login(server, 'cookie@example.com');

  assert.equal(response.status, 200);
  const raw = response.headers.get('set-cookie') ?? '';
  assert.match(raw, /HttpOnly/i);
  assert.match(raw, /SameSite=(Lax|Strict)/i);
  assert.match(raw, /Path=\//);
  assert.match(raw, new RegExp(`Max-Age=\\d+`));

  const token = cookiePair(raw).split('=')[1];
  const body = await response.text();
  assert.ok(!body.includes(token), 'the session token must not appear in the response body');
  assert.deepEqual(JSON.parse(body), { ok: true });
});

test('login rotates the session identifier and the previous token stops resolving', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  await registerUser(server, 'rotate@example.com');

  const first = await login(server, 'rotate@example.com');
  const firstCookie = cookiePair(first.headers.get('set-cookie'));
  assert.ok(firstCookie);

  const beforeRotation = await getWithCookie(server.base, '/api/session', firstCookie);
  assert.deepEqual(await beforeRotation.json(), { authenticated: true, email: 'rotate@example.com' });

  const second = await login(server, 'rotate@example.com', firstCookie);
  const secondCookie = cookiePair(second.headers.get('set-cookie'));
  assert.ok(secondCookie);
  assert.notEqual(secondCookie, firstCookie, 'the session identifier must be rotated on login');

  const replayFirst = await getWithCookie(server.base, '/api/session', firstCookie);
  assert.deepEqual(await replayFirst.json(), { authenticated: false }, 'the rotated-out token must be dead');

  const withSecond = await getWithCookie(server.base, '/api/session', secondCookie);
  assert.deepEqual(await withSecond.json(), { authenticated: true, email: 'rotate@example.com' });
});

test('logout invalidates the session server-side and a replayed cookie is unauthenticated', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  await registerUser(server, 'logout@example.com');
  const loginResponse = await login(server, 'logout@example.com');
  const cookie = cookiePair(loginResponse.headers.get('set-cookie'));

  const account = await getWithCookie(server.base, '/account', cookie);
  assert.equal(account.status, 200, 'an authenticated request must reach the account page');

  const logout = await postJson(server.base, '/api/logout', {}, { Cookie: cookie });
  assert.equal(logout.status, 204);
  const cleared = logout.headers.get('set-cookie') ?? '';
  assert.match(cleared, /Max-Age=0/);

  const replay = await getWithCookie(server.base, '/api/session', cookie);
  assert.deepEqual(await replay.json(), { authenticated: false });

  const accountAfterLogout = await getWithCookie(server.base, '/account', cookie);
  assert.equal(accountAfterLogout.status, 302);
  assert.equal(accountAfterLogout.headers.get('location'), '/login');
});

test('a fixated pre-login session token never becomes authenticated', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  await registerUser(server, 'fixation@example.com');

  // Attacker plants a token of their choosing; the login must rotate it away.
  const attackerCookie = `${SESSION_DEFAULTS.cookieName}=attacker-chosen-token-value`;
  const loginResponse = await login(server, 'fixation@example.com', attackerCookie);
  assert.equal(loginResponse.status, 200);

  const issued = cookiePair(loginResponse.headers.get('set-cookie'));
  assert.notEqual(issued, attackerCookie);
  assert.ok(!issued.includes('attacker-chosen-token-value'));

  const planted = await getWithCookie(server.base, '/api/session', attackerCookie);
  assert.deepEqual(await planted.json(), { authenticated: false });
});

test('expired sessions are rejected on the server', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  await registerUser(server, 'expiry@example.com');
  const loginResponse = await login(server, 'expiry@example.com');
  const cookie = cookiePair(loginResponse.headers.get('set-cookie'));
  const token = cookie.split('=')[1];

  // Simulate the idle clock running out by revoking the store-side record.
  server.app.sessions.revoke(token);

  const response = await getWithCookie(server.base, '/api/session', cookie);
  assert.deepEqual(await response.json(), { authenticated: false });
});

test('the account route is not reachable without a session', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const response = await getWithCookie(server.base, '/account', null);
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), '/login');
});
