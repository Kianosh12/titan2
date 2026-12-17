import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PASSWORD_MAX, PASSWORD_MIN, isEmail, normalizeEmail } from '../src/validate.mjs';
import { postJson, readStore, startServer } from './helpers.mjs';

test('normalization collapses case and whitespace into one canonical identifier', () => {
  assert.equal(normalizeEmail('  User@Example.COM '), 'user@example.com');
  assert.equal(normalizeEmail('USER@example.com'), 'user@example.com');
  assert.equal(normalizeEmail('   '), null);
  assert.equal(normalizeEmail(42), null);
  assert.equal(isEmail('user@example.com'), true);
  assert.equal(isEmail('user@localhost'), false);
  assert.equal(isEmail('user@@example.com'), false);
});

test('malformed and empty fields are rejected per field, with no record created', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const response = await postJson(server.base, '/api/register', { email: 'not-an-email', password: '' });
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.error, 'validation_error');
  assert.ok(body.fields.email, 'email field error expected');
  assert.ok(body.fields.password, 'password field error expected');
  assert.equal(server.app.users.size, 0, 'no account may be created from an invalid payload');
});

test('an over-length password is rejected with a password field error', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const tooLong = 'a'.repeat(PASSWORD_MAX + 1);
  const response = await postJson(server.base, '/api/register', { email: 'long@example.com', password: tooLong });
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.ok(body.fields.password);
  assert.equal(server.app.users.size, 0);
});

test('a password shorter than the minimum is rejected', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const response = await postJson(server.base, '/api/register', {
    email: 'short@example.com',
    password: 'a'.repeat(PASSWORD_MIN - 1),
  });
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.ok(body.fields.password);
});

test('the same identifier in different case/whitespace is one account (conflict on the second attempt)', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const first = await postJson(server.base, '/api/register', {
    email: 'User@Example.com ',
    password: 'valid-password-1',
  });
  assert.equal(first.status, 201);

  const second = await postJson(server.base, '/api/register', {
    email: 'user@example.com',
    password: 'valid-password-2',
  });
  assert.equal(second.status, 409);
  const body = await second.json();
  assert.equal(body.error, 'account_exists');
  assert.equal(server.app.users.size, 1);
});

test('the persisted store holds only encoded hashes, never the plaintext', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const password = 'Plaintext-Canary-9f3c';
  const response = await postJson(server.base, '/api/register', {
    email: 'canary@example.com',
    password,
  });
  assert.equal(response.status, 201);

  const raw = await readStore(server.usersFile);
  assert.ok(raw.includes('scrypt$'), 'store must contain an encoded scrypt hash');
  assert.ok(!raw.includes(password), 'store must never contain the plaintext password');

  const logs = server.logs.join('\n');
  assert.ok(!logs.includes(password), 'logs must never contain the plaintext password');
  assert.ok(logs.length > 0, 'request logging must be active so redaction is meaningful');
});

test('invalid JSON is rejected with 400 instead of throwing', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const response = await postJson(server.base, '/api/register', '{"email":');
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.error, 'invalid_json');
});
