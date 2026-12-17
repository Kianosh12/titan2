import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureDedicatedSession, isSessionGoneError } from '../bridge.mjs';

// The bridge refuses a request only when the failure is NOT a dead tmux
// session; a gone session must trigger ensureDedicatedSession() and a retry.
test('detects every real tmux dead-session error text as rebuildable', () => {
  assert.equal(isSessionGoneError('Command failed: tmux capture-pane -p -t fpe2e\nno server running on /tmp/tmux-1000/default'), true);
  assert.equal(isSessionGoneError("can't find session fpe2e"), true);
  assert.equal(isSessionGoneError("tmux load-buffer failed: can't find session fpe2e"), true);
  assert.equal(isSessionGoneError('No such session: fpe2e'), true);
});

// Observed live: the tmux server's socket file itself was removed, and every
// tmux invocation failed with this exact line instead of "no server running".
test('detects a vanished tmux socket as rebuildable', () => {
  assert.equal(
    isSessionGoneError('Command failed: tmux capture-pane -p -t fpe2e\nerror connecting to /tmp/tmux-1000/default (No such file or directory)'),
    true,
  );
  assert.equal(isSessionGoneError('error connecting to /tmp/tmux-1000/default (No such file or directory)'), true);
});

test('does not treat unrelated failures as rebuildable', () => {
  assert.equal(isSessionGoneError('free-pi CLI is busy (pane tail: "…")'), false);
  assert.equal(isSessionGoneError('tmux paste-buffer into fpe2e failed: exit 1'), false);
  assert.equal(isSessionGoneError('free-pi CLI did not become ready in tmux session fpe2e'), false);
  assert.equal(isSessionGoneError(''), false);
  // Same socket, different failure: never a dead session.
  assert.equal(isSessionGoneError('error connecting to /tmp/tmux-1000/default (Permission denied)'), false);
  assert.equal(isSessionGoneError('error connecting to /tmp/tmux-1000/default (Connection refused)'), false);
  assert.equal(isSessionGoneError('duplicate session: fpe2e'), false);
  assert.equal(isSessionGoneError('tmux: server exited unexpectedly'), false);
  assert.equal(isSessionGoneError('exec: tmux: command not found'), false);
});

/** Fake `tmux` on PATH. `has-session` succeeds only once `new-session` ran
 *  (or `precreated`), so a real rebuild sequence is exercised without touching
 *  the machine's tmux server. */
async function fakeTmux({ duplicate = false, precreated = false, createError = '' } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'fpe-tmux-'));
  const log = join(dir, 'calls.log');
  const mark = join(dir, 'created');
  if (precreated) await writeFile(mark, '');
  const fake = join(dir, 'tmux');
  await writeFile(
    fake,
    `#!/bin/sh
echo "$*" >> ${log}
case "$1" in
  has-session) [ -f ${mark} ] && exit 0 || exit 1 ;;
  new-session)
    sleep 0.2
    ${createError ? `echo '${createError}' >&2; exit 1` : duplicate ? `echo 'duplicate session: fpe2e' >&2; : > ${mark}; exit 1` : `: > ${mark}; exit 0`} ;;
  send-keys) exit 0 ;;
  capture-pane) echo 'Try "help"'; exit 0 ;;
esac
exit 0
`,
  );
  await chmod(fake, 0o755);
  return { dir, log, path: `${dir}:${process.env.PATH}` };
}

async function withFakeTmux(options, run) {
  const fake = await fakeTmux(options);
  const prev = process.env.PATH;
  process.env.PATH = fake.path;
  try {
    return await run(fake);
  } finally {
    process.env.PATH = prev;
  }
}

const callsIn = async (log) => (await readFile(log, 'utf8')).trim().split('\n');

test('concurrent callers share one rebuild: one new-session, one CLI, one session', async () => {
  await withFakeTmux({}, async ({ log }) => {
    await Promise.all([ensureDedicatedSession(), ensureDedicatedSession(), ensureDedicatedSession()]);
    const calls = await callsIn(log);
    assert.equal(calls.filter((c) => c.startsWith('new-session')).length, 1);
    assert.equal(calls.filter((c) => c.startsWith('send-keys')).length, 1);
    // The rebuild only returns after tmux confirms the session and the CLI.
    assert.ok(calls.some((c) => c.startsWith('capture-pane')));
    assert.equal(calls.at(-1).startsWith('has-session'), true);
  });
});

test('a losing race (duplicate session) is success, not a second CLI', async () => {
  await withFakeTmux({ duplicate: true }, async ({ log }) => {
    await ensureDedicatedSession();
    const calls = await callsIn(log);
    assert.equal(calls.filter((c) => c.startsWith('new-session')).length, 1);
    assert.equal(calls.filter((c) => c.startsWith('send-keys')).length, 0);
  });
});

test('an unrelated tmux failure is not swallowed', async () => {
  await withFakeTmux({ createError: 'error connecting to /tmp/tmux-1000/default (Permission denied)' }, async () => {
    await assert.rejects(ensureDedicatedSession(), /Permission denied/);
  });
});

test('a session that already exists is left alone', async () => {
  await withFakeTmux({ precreated: true }, async ({ log }) => {
    await ensureDedicatedSession();
    const calls = await callsIn(log);
    assert.deepEqual(calls, ['has-session -t fpe2e']);
  });
});
