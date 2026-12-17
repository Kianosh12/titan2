import test from 'node:test';
import assert from 'node:assert/strict';
import { transcriptBaseline } from '../bridge.mjs';

// A request that arrives before any CLI session has written a transcript used
// to throw out of execute(); pump() attaches only `finally`, so that throw was
// an unhandled rejection which exited the whole bridge (and every other
// request with it). The baseline probe must report a reason instead.
test('a missing transcript is reported, not thrown', async () => {
  const out = await transcriptBaseline(async () => null, async () => ({ size: 0 }));
  assert.equal(out.ok, false);
  assert.match(out.reason, /transcript path is object/);
});

test('a probe that rejects is reported, not thrown', async () => {
  const out = await transcriptBaseline(async () => { throw new Error('EACCES: permission denied'); }, async () => ({ size: 0 }));
  assert.equal(out.ok, false);
  assert.match(out.reason, /EACCES/);
});

test('an unreadable transcript file is reported, not thrown', async () => {
  const out = await transcriptBaseline(async () => '/tmp/transcript.jsonl', async () => { throw new Error('ENOENT'); });
  assert.equal(out.ok, false);
  assert.match(out.reason, /ENOENT/);
});

test('a readable transcript returns its real path and byte size', async () => {
  const out = await transcriptBaseline(async () => '/tmp/transcript.jsonl', async () => ({ size: 4096 }));
  assert.deepEqual(out, { ok: true, path: '/tmp/transcript.jsonl', size: 4096 });
});
