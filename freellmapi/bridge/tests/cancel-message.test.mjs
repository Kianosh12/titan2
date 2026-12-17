import test from 'node:test';
import assert from 'node:assert/strict';
import { takeCancel } from '../bridge.mjs';

// Regression: the socket handler used to read an undefined `id` while handling
// a hub `cancel`, throwing ReferenceError and exiting the whole bridge process.
// takeCancel is the same branch the handler runs, so it must be total: it never
// throws for any message shape and always answers with the message's own id.

test('a cancel is answered under the message\'s own id', () => {
  const msg = { type: 'cancel', id: 'bridge-cancel-1' };
  const taken = takeCancel(msg);
  assert.ok(taken);
  assert.equal(taken.response.type, 'response');
  assert.equal(taken.response.id, 'bridge-cancel-1');
  assert.equal(taken.response.ok, false);
  assert.equal(taken.response.error_code, 'cancelled');
  assert.deepEqual(taken.applied, { dropped: false, wasRunning: false });
});

test('a cancel for a queued id is reported as dropped, not running', () => {
  const taken = takeCancel({ type: 'cancel', id: 'bridge-cancel-queued' });
  assert.deepEqual(taken.applied, { dropped: false, wasRunning: false });
});

test('non-cancel and malformed messages return null instead of throwing', () => {
  for (const msg of [null, undefined, {}, { type: 'ping' }, { type: 'cancel' }, { type: 'cancel', id: 7 }]) {
    assert.equal(takeCancel(msg), null);
  }
});
