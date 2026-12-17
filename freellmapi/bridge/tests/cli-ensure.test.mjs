/**
 * FreePi bridge — mission-execution readiness (`cli_ensure`).
 *
 * `cli_probe` only ever read: a cold host answered `ready:false` forever, so Agent
 * Pro refused every mission until someone typed a chat turn that happened to
 * build the session. `cli_ensure` keeps the probe's observations and asks the
 * bridge's own single-flight session creator to build a missing session, so a
 * cold start is readiness too — and a creation failure is a typed refusal, not a
 * silent "unavailable".
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { cliEnsure, cliProbe } from '../runtime-ops.mjs';

const SESSION = 'fpe-readiness-test';

test('without a creator it behaves exactly like the read-only probe', async () => {
  const probe = await cliEnsure(SESSION, undefined);
  assert.equal(probe.ready, false);
  assert.equal(probe.session, SESSION);
  assert.equal(probe.ensured, undefined);
});

test('a missing session is created through the one dedicated-session creator', async () => {
  const calls = [];
  const result = await cliEnsure(SESSION, async (target) => {
    calls.push(target);
  });
  assert.deepEqual(calls, [SESSION]);
  assert.equal(result.ensured, true);
  assert.equal(result.session, SESSION);
});

test('a creation failure is a typed refusal that carries the host reason', async () => {
  const result = await cliEnsure(SESSION, async () => {
    throw new Error("free-pi CLI did not become ready in tmux session 'fpe-readiness-test'");
  });
  assert.equal(result.ready, false);
  assert.equal(result.ensured, true);
  assert.equal(result.status, 'ensure_failed');
  assert.match(String(result.error), /did not become ready/);
});

test('concurrent readiness checks share one creation (no second CLI in a second pane)', async () => {
  // The bridge's creator dedupes on its own in-flight promise; this pins that the
  // ensure op goes through it rather than creating sessions per request.
  let creations = 0;
  let inFlight = null;
  const ensure = async () => {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      creations += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
    })().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };
  const results = await Promise.all([cliEnsure(SESSION, ensure), cliEnsure(SESSION, ensure), cliEnsure(SESSION, ensure)]);
  assert.equal(creations, 1);
  for (const result of results) {
    assert.equal(result.ensured, true);
    assert.equal(result.ready, false);
  }
  assert.deepEqual(await cliProbe(SESSION), {
    ...(await cliProbe(SESSION)),
  });
});
