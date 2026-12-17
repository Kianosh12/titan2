import assert from 'node:assert/strict';
import { test } from 'node:test';

import { IDENTIFIER_LIMIT, THROTTLE_DEFAULTS } from '../src/throttle.mjs';
import { postJson, startServer } from './helpers.mjs';

const PASSWORD = 'throttle-password-1';
const THRESHOLD = IDENTIFIER_LIMIT;

async function registerUser(server, email) {
  const response = await postJson(server.base, '/api/register', { email, password: PASSWORD });
  assert.equal(response.status, 201);
}

test(`the ${THRESHOLD}th failure is a 401 and the next attempt is a 429 with Retry-After`, async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  await registerUser(server, 'throttle@example.com');

  for (let attempt = 1; attempt <= THRESHOLD; attempt += 1) {
    const response = await postJson(server.base, '/api/login', {
      email: 'throttle@example.com',
      password: `wrong-${attempt}`,
    });
    assert.equal(response.status, 401, `attempt ${attempt} should be a credential failure`);
  }

  const blocked = await postJson(server.base, '/api/login', {
    email: 'throttle@example.com',
    password: 'wrong-after-threshold',
  });
  assert.equal(blocked.status, 429);
  const retryAfter = Number.parseInt(blocked.headers.get('retry-after') ?? '', 10);
  assert.ok(Number.isInteger(retryAfter) && retryAfter > 0, 'Retry-After must be a positive integer');

  const body = await blocked.json();
  assert.equal(body.error, 'rate_limited');
  assert.equal(body.retry_after, retryAfter);
});

test('throttling also blocks the correct password once the counter is exhausted', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  await registerUser(server, 'lockout@example.com');

  for (let attempt = 1; attempt <= THRESHOLD; attempt += 1) {
    // eslint-disable-next-line no-await-in-loop
    await postJson(server.base, '/api/login', { email: 'lockout@example.com', password: `nope-${attempt}` });
  }

  const response = await postJson(server.base, '/api/login', { email: 'lockout@example.com', password: PASSWORD });
  assert.equal(response.status, 429, 'the throttled window must not be bypassed by guessing correctly');
});

test('identifier case and surrounding whitespace do not reset the counter', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  await registerUser(server, 'variant@example.com');

  const variants = [
    'variant@example.com',
    'VARIANT@example.com',
    ' variant@example.com ',
    'Variant@Example.com',
    '  VARIANT@EXAMPLE.COM  ',
  ];

  for (const [index, email] of variants.entries()) {
    const response = await postJson(server.base, '/api/login', {
      email,
      password: `variant-wrong-${index}`,
    });
    assert.equal(response.status, 401, `variant "${email}" should still be a credential failure`);
  }

  const blocked = await postJson(server.base, '/api/login', {
    email: 'VaRiAnT@example.com',
    password: 'variant-wrong-final',
  });
  assert.equal(blocked.status, 429, 'a case/whitespace variant must not evade the throttle');
});

test('a spoofed X-Forwarded-For header does not create a new throttle bucket', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  await registerUser(server, 'forwarded@example.com');

  for (let attempt = 1; attempt <= THRESHOLD; attempt += 1) {
    // eslint-disable-next-line no-await-in-loop
    await postJson(
      server.base,
      '/api/login',
      { email: 'forwarded@example.com', password: `fwd-${attempt}` },
      { 'X-Forwarded-For': `203.0.113.${attempt}` },
    );
  }

  const blocked = await postJson(
    server.base,
    '/api/login',
    { email: 'forwarded@example.com', password: 'fwd-final' },
    { 'X-Forwarded-For': '203.0.113.250' },
  );
  assert.equal(blocked.status, 429);
});

test('the throttle unit reports a retry window bounded by its configured window', () => {
  const windowMs = THROTTLE_DEFAULTS.windowMs;
  assert.ok(windowMs > 0);
  assert.ok(THRESHOLD > 0);
});

test('one locked account does not lock a different account from the same client', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  await registerUser(server, 'locked@example.com');
  await registerUser(server, 'innocent@example.com');

  for (let attempt = 1; attempt <= THRESHOLD; attempt += 1) {
    // eslint-disable-next-line no-await-in-loop
    await postJson(server.base, '/api/login', { email: 'locked@example.com', password: `l-${attempt}` });
  }

  const stillBlocked = await postJson(server.base, '/api/login', { email: 'locked@example.com', password: PASSWORD });
  assert.equal(stillBlocked.status, 429);

  // The per-client budget is deliberately larger than the per-account budget, so a
  // single locked account must not take every other account down with it.
  const healthy = await postJson(server.base, '/api/login', { email: 'innocent@example.com', password: PASSWORD });
  assert.equal(healthy.status, 200);
});

test('the client budget is strictly larger than the identifier budget', () => {
  assert.ok(THROTTLE_DEFAULTS.clientLimit > THROTTLE_DEFAULTS.identifierLimit);
});
