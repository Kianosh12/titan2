/**
 * Shared-session prompt acceptance (measured live 2026-12-13).
 *
 * A `sleep 50` shell turn on the legacy shared session was answered with HTTP
 * 502 in 20 s: while the turn ran, its transcript had not been flushed yet, so
 * the ack check was false, and the decision then read `sessionEntry.fresh`
 * while `sessionEntry` is null for an unscoped session. The TypeError
 * ("Cannot read properties of null (reading 'fresh')") travelled through the
 * hub as `bridge_error` 502 and the CLI turn was left orphaned.
 *
 * The guard below is the one place that decides whether a fresh mission
 * conversation may be adopted. A shared session must fall through to the
 * working-pane proof instead, which is what the live pane showed.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { canAdoptFreshConversation, confirmPromptAccepted } from '../bridge.mjs';
import { paneShowsWorking } from '../pane-state.mjs';

test('a shared session (null entry) never adopts a fresh conversation', () => {
  assert.equal(canAdoptFreshConversation(null), false);
  assert.equal(canAdoptFreshConversation(undefined), false);
  assert.equal(canAdoptFreshConversation({ fresh: false }), false);
  assert.equal(canAdoptFreshConversation({ fresh: true }), true);
});

test('a transcript that does not grow inside the ack window is not accepted', async () => {
  const accepted = await confirmPromptAccepted('unused', 'unchanged bytes'.length, 25, {
    read: async () => 'unchanged bytes',
    sleep: async () => {},
    pollMs: 1,
  });
  assert.equal(accepted, false);
});

test('a working pane is the acceptance proof when the transcript has not grown', () => {
  // Captured live from the CLI while the `sleep 50` turn ran.
  const working = [
    '> Use your shell tool to run exactly: sleep 50 ; echo SLEPT3_OK',
    '  Ran sleep 50 ; echo SLEPT3_OK',
    '── ⠏ Working · 7s ──────────────────────────────',
    '  Type to steer while it works',
  ];
  // Captured live while the same pane was idle.
  const idle = [
    '  Thought for 4s',
    '❯ ',
    '🔥 Particle-1 · free  73% context · 4,000 + 2,000 credits left · resets 12:00 AM',
  ];
  assert.equal(paneShowsWorking(working), true);
  assert.equal(paneShowsWorking(idle), false);
  // Shared session: no adoption is possible, so the pane decides acceptance.
  assert.equal(canAdoptFreshConversation(null), false);
});
