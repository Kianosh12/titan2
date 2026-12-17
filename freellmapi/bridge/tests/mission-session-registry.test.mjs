/**
 * Agent Pro — mission-scoped CLI session registry (bridge side).
 *
 * Deterministic tmux names per mission key (concurrent missions can never
 * collide), session ids read from transcript filenames, and a release that is
 * a safe no-op for an unknown key. Pure functions only: no tmux, no CLI.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CFG,
  resolveCliBin,
  sessionTmuxName,
  sessionIdFromTranscriptPath,
  releaseMissionSession,
  ensureDedicatedSession,
  pasteBufferName,
} from '../bridge.mjs';

test('session tmux name is deterministic per key and distinct across keys', () => {
  assert.equal(sessionTmuxName('mission:a'), sessionTmuxName('mission:a'));
  assert.notEqual(sessionTmuxName('mission:a'), sessionTmuxName('mission:b'));
  assert.match(sessionTmuxName('mission:a'), /^fpe-[0-9a-f]{12}$/);
});

test('every mission key owns one pane and one prompt buffer, distinct from any other', () => {
  const a = sessionTmuxName('mission:a');
  const b = sessionTmuxName('mission:b');
  assert.notEqual(a, b);
  // The paste buffer is derived from the pane, so a prompt staged for one
  // mission can never be pasted into another mission's pane.
  assert.notEqual(pasteBufferName(a), pasteBufferName(b));
  assert.equal(pasteBufferName(a), pasteBufferName(sessionTmuxName('mission:a')));
});

test('session id is read from the CLI transcript filename', () => {
  assert.equal(sessionIdFromTranscriptPath('/ws/.free-pi/2026-12-11T08_00_00.000Z_abcd1234-5678-90ab-cdef-112233445566.jsonl'), 'abcd1234-5678-90ab-cdef-112233445566');
  assert.equal(sessionIdFromTranscriptPath('/ws/.free-pi/plain.jsonl'), 'plain');
  assert.equal(sessionIdFromTranscriptPath('/ws/.free-pi/no-extension'), 'no-extension');
});

test('releasing an unknown mission key is a no-op, not an error', async () => {
  const out = await releaseMissionSession('mission:no-such-key-ever');
  assert.deepEqual(out, { released: false });
});

/** Fake `tmux` that records every argument separately, so an argument that
 *  should be one typed command cannot be mistaken for several. */
async function fakeTmux() {
  const dir = await mkdtemp(join(tmpdir(), 'fpe-launch-'));
  const log = join(dir, 'calls.log');
  const mark = join(dir, 'created');
  const fake = join(dir, 'tmux');
  await writeFile(
    fake,
    `#!/bin/sh
printf 'CALL' >> ${log}
for a in "$@"; do printf '[%s]' "$a" >> ${log}; done
printf '\\n' >> ${log}
case "$1" in
  has-session) [ -f ${mark} ] && exit 0 || exit 1 ;;
  new-session) : > ${mark}; exit 0 ;;
  capture-pane) echo 'Try "help"'; exit 0 ;;
esac
exit 0
`,
  );
  await chmod(fake, 0o755);
  return { log, path: `${dir}:${process.env.PATH}` };
}

async function launchCommands(launch) {
  const fake = await fakeTmux();
  const prev = process.env.PATH;
  process.env.PATH = fake.path;
  try {
    await ensureDedicatedSession('fpe-launch-probe', launch);
  } finally {
    process.env.PATH = prev;
  }
  const calls = (await readFile(fake.log, 'utf8')).trim().split('\n');
  return calls.filter((c) => c.startsWith('CALL[send-keys]'));
}

// Observed live: `send-keys` typed its arguments back to back and the pane ran
// `free-pi-cli--new`, so the mission pane sat at a bash prompt and every turn
// died on "model picker did not open". The command must be ONE typed argument.
test('a fresh mission pane types the CLI launch as a single command', async () => {
  const calls = await launchCommands({ mode: 'new' });
  assert.deepEqual(calls, [`CALL[send-keys][-t][fpe-launch-probe][${CFG.cliBin} --new][Enter]`]);
});

test('a resumed mission pane types --session with the id as its own word', async () => {
  const calls = await launchCommands({ mode: 'session', id: 'abcd-1234' });
  assert.deepEqual(calls, [`CALL[send-keys][-t][fpe-launch-probe][${CFG.cliBin} --session abcd-1234][Enter]`]);
});

test('the legacy shared pane still types a bare cli command', async () => {
  const calls = await launchCommands({ mode: 'default' });
  assert.deepEqual(calls, [`CALL[send-keys][-t][fpe-launch-probe][${CFG.cliBin}][Enter]`]);
});

// Observed live: a pane started by the supervisor's tmux server answered
// `free-pi-cli: command not found` while the same binary resolved for the
// bridge process, because the CLI lives in a .venv that is only on an
// interactive PATH. The launch must carry an absolute path.
test('the CLI binary is resolved to a path the pane can execute', () => {
  assert.equal(resolveCliBin({ FREEPI_CLI_BIN: '/opt/cli/free-pi-cli', PATH: '/nope' }), '/opt/cli/free-pi-cli');
  const hit = join(homedir(), '.venv', 'bin', 'free-pi-cli');
  assert.equal(resolveCliBin({ PATH: '/nope' }, (p) => p === hit), hit);
  assert.equal(resolveCliBin({ PATH: '/nope' }, () => false), 'free-pi-cli');
});
