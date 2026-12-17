import assert from 'node:assert/strict';
import { test } from 'node:test';

import { kdfStats, resetKdfStats } from '../src/password.mjs';
import { getWithCookie, postJson, startServer } from './helpers.mjs';

const PASSWORD = 'enumeration-password-1';

async function registerUser(server, email) {
  const response = await postJson(server.base, '/api/register', { email, password: PASSWORD });
  assert.equal(response.status, 201);
}

test('unknown identifier and wrong password are indistinguishable in status and body', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  await registerUser(server, 'known@example.com');

  const knownWrongPassword = await postJson(server.base, '/api/login', {
    email: 'known@example.com',
    password: 'definitely-not-the-password',
  });
  const unknownIdentifier = await postJson(server.base, '/api/login', {
    email: 'missing@example.com',
    password: 'definitely-not-the-password',
  });

  assert.equal(unknownIdentifier.status, knownWrongPassword.status);
  assert.equal(knownWrongPassword.status, 401);

  const knownBody = await knownWrongPassword.text();
  const unknownBody = await unknownIdentifier.text();
  assert.equal(unknownBody, knownBody, 'failure bodies must be byte-identical');

  const knownHeaders = knownWrongPassword.headers;
  const unknownHeaders = unknownIdentifier.headers;
  for (const header of ['content-type', 'content-length', 'cache-control']) {
    assert.equal(unknownHeaders.get(header), knownHeaders.get(header), `header ${header} must match`);
  }
});

test('the unknown-identifier branch still performs a KDF verification', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  await registerUser(server, 'known2@example.com');

  resetKdfStats();
  const unknown = await postJson(server.base, '/api/login', {
    email: 'not-registered@example.com',
    password: 'some-candidate-password',
  });
  assert.equal(unknown.status, 401);
  assert.equal(kdfStats.dummyVerifications, 1, 'unknown subject must still pay for one KDF verification');
  assert.equal(kdfStats.verifications, 0);

  resetKdfStats();
  const known = await postJson(server.base, '/api/login', {
    email: 'known2@example.com',
    password: 'some-candidate-password',
  });
  assert.equal(known.status, 401);
  assert.equal(kdfStats.verifications, 1, 'known subject must verify against the stored hash');
  assert.equal(kdfStats.dummyVerifications, 0);
});

test('a successful login is not reported as a failure and does not increment failures', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  await registerUser(server, 'success@example.com');

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const failed = await postJson(server.base, '/api/login', {
      email: 'success@example.com',
      password: 'wrong-password-value',
    });
    assert.equal(failed.status, 401);
  }

  const success = await postJson(server.base, '/api/login', {
    email: 'success@example.com',
    password: PASSWORD,
  });
  assert.equal(success.status, 200);

  // A successful login resets the identifier counter, so a fresh failure is 401 rather than 429.
  const afterReset = await postJson(server.base, '/api/login', {
    email: 'success@example.com',
    password: 'wrong-password-value',
  });
  assert.equal(afterReset.status, 401);
});

test('login failures never reveal the password policy or the stored hash', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  await registerUser(server, 'policy@example.com');

  const response = await postJson(server.base, '/api/login', { email: 'policy@example.com', password: 'short' });
  assert.equal(response.status, 401);
  const body = await response.text();
  assert.doesNotMatch(body, /scrypt\$/);
  assert.doesNotMatch(body, /at least \d+ characters/);

  const session = await getWithCookie(server.base, '/api/session', null);
  assert.equal(session.status, 200);
  assert.deepEqual(await session.json(), { authenticated: false });
});
