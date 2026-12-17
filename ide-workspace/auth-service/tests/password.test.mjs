import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  SCRYPT_PARAMS,
  hashPassword,
  initDummyHash,
  kdfStats,
  parseHash,
  resetKdfStats,
  verifyDummy,
  verifyPassword,
} from '../src/password.mjs';

test('encoded hash is self-describing and carries per-user salt and cost parameters', async () => {
  const encoded = await hashPassword('correct horse battery staple');
  const parsed = parseHash(encoded);
  assert.ok(parsed, 'hash must parse');
  assert.equal(encoded.split('$')[0], 'scrypt');
  assert.equal(parsed.N, SCRYPT_PARAMS.N);
  assert.equal(parsed.r, SCRYPT_PARAMS.r);
  assert.equal(parsed.p, SCRYPT_PARAMS.p);
  assert.equal(parsed.salt.length, SCRYPT_PARAMS.saltBytes);
  assert.equal(parsed.hash.length, SCRYPT_PARAMS.keylen);
});

test('the same password hashed twice yields different stored values (per-user salt)', async () => {
  const a = await hashPassword('repeatable-secret-value');
  const b = await hashPassword('repeatable-secret-value');
  assert.notEqual(a, b);
  const saltA = parseHash(a).salt.toString('base64');
  const saltB = parseHash(b).salt.toString('base64');
  assert.notEqual(saltA, saltB);
});

test('verification accepts the original password and rejects a modified one', async () => {
  const encoded = await hashPassword('s3cret-Passw0rd!');
  assert.equal(await verifyPassword('s3cret-Passw0rd!', encoded), true);
  assert.equal(await verifyPassword('s3cret-Passw0rd?', encoded), false);
  assert.equal(await verifyPassword('', encoded), false);
});

test('a malformed encoded hash is rejected rather than treated as valid', async () => {
  assert.equal(parseHash('not-a-hash'), null);
  assert.equal(parseHash('bcrypt$10$abc'), null);
  assert.equal(await verifyPassword('anything', 'not-a-hash'), false);
});

test('the unknown-subject path performs real KDF work and is counted', async () => {
  await initDummyHash();
  resetKdfStats();
  const result = await verifyDummy('whatever-the-attacker-sent');
  assert.equal(result, false);
  assert.equal(kdfStats.dummyVerifications, 1);
});
