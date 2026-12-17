import assert from 'node:assert/strict';
import { test } from 'node:test';

import { cookiePair, getWithCookie, postJson, startServer } from './helpers.mjs';

const EMAIL = 'contract@example.com';
const PASSWORD = 'contract-password-1';

test('login and registration page routes answer 200 with a titled document', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const login = await getWithCookie(server.base, '/login', null);
  assert.equal(login.status, 200);
  assert.match(login.headers.get('content-type') ?? '', /text\/html/);
  const loginHtml = await login.text();
  assert.match(loginHtml, /<title>[^<]+<\/title>/);

  const register = await getWithCookie(server.base, '/register', null);
  assert.equal(register.status, 200);
  const registerHtml = await register.text();
  assert.match(registerHtml, /<title>[^<]+<\/title>/);
  assert.match(registerHtml, /<h1>[^<]+<\/h1>/);
});

test('register -> login -> logout follows the documented status contract', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const registered = await postJson(server.base, '/api/register', { email: EMAIL, password: PASSWORD });
  assert.equal(registered.status, 201);
  assert.deepEqual(await registered.json(), { ok: true });

  const login = await postJson(server.base, '/api/login', { email: EMAIL, password: PASSWORD });
  assert.equal(login.status, 200);
  const cookie = cookiePair(login.headers.get('set-cookie'));
  assert.ok(cookie, 'login must set a session cookie');

  const wrong = await postJson(server.base, '/api/login', { email: EMAIL, password: 'wrong-password-1' });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.status >= 400 && wrong.status < 500, true);

  const logout = await postJson(server.base, '/api/logout', {}, { Cookie: cookie });
  assert.equal(logout.status, 204);
});

test('both page responses carry the baseline security headers and no version disclosure', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  for (const path of ['/login', '/register']) {
    const response = await getWithCookie(server.base, path, null);
    assert.equal(response.status, 200);

    const csp = response.headers.get('content-security-policy') ?? '';
    assert.match(csp, /frame-ancestors/);
    assert.match(csp, /default-src 'self'/);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(response.headers.get('referrer-policy'), 'Referrer-Policy header expected');
    assert.equal(response.headers.get('x-powered-by'), null, 'no X-Powered-By header');

    const serverHeader = response.headers.get('server');
    if (serverHeader) {
      assert.doesNotMatch(serverHeader, /\d+\.\d+/, `Server header must not disclose a version: ${serverHeader}`);
    }
  }
});

test('the API responses carry the same baseline security headers', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const response = await postJson(server.base, '/api/login', { email: 'nobody@example.com', password: 'x'.repeat(12) });
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.match(response.headers.get('content-security-policy') ?? '', /frame-ancestors/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
});

test('an unknown route returns a JSON 404 rather than an HTML error page', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const response = await getWithCookie(server.base, '/nope', null);
  assert.equal(response.status, 404);
  const body = await response.json();
  assert.equal(body.error, 'not_found');
});

test('the automatic favicon request is answered, keeping the page console clean', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const response = await getWithCookie(server.base, '/favicon.ico', null);
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
});
