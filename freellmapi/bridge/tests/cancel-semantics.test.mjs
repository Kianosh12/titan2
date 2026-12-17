import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCancel } from '../bridge.mjs';

// A hub cancel is cooperative: a queued job is dropped, and a turn already
// running is marked so its late reply is reported as cancelled, never success.
function state(queue, running) {
  return { queue, running: new Set(running), cancelled: new Set() };
}

test('drops a queued job that has not started', () => {
  const s = state([{ id: 'a' }, { id: 'b' }], []);
  const out = applyCancel('a', s);
  assert.deepEqual(out, { dropped: true, wasRunning: false });
  assert.deepEqual(s.queue.map((j) => j.id), ['b']);
  assert.equal(s.cancelled.size, 0);
});

test('marks a running turn so its late reply is discarded', () => {
  const s = state([], ['run-1']);
  const out = applyCancel('run-1', s);
  assert.deepEqual(out, { dropped: false, wasRunning: true });
  assert.equal(s.cancelled.has('run-1'), true);
});

test('an unknown id changes nothing', () => {
  const s = state([{ id: 'a' }], ['run-1']);
  const out = applyCancel('nope', s);
  assert.deepEqual(out, { dropped: false, wasRunning: false });
  assert.equal(s.queue.length, 1);
  assert.equal(s.cancelled.size, 0);
});
