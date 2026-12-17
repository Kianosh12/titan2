/**
 * FreePi bridge — per-session execution status (`session_status`).
 *
 * The capability exists so a recovery decision can ask "is this mission's CLI
 * turn still executing?" and get an answer that can be trusted: only a pane that
 * was actually inspected (and, for a recorded turn, a transcript that shows the
 * end) may yield "idle". A lost counter, an expired deadline, a restarted bridge
 * and a failed inspection must never do so.
 *
 * Two layers are tested: the pure derivation against every evidence combination,
 * and the real bridge path (`probeSessionStatus` / `handleSessionStatusMessage`)
 * against a fake tmux that records every command it receives, plus two tests on
 * a real tmux server where one is available.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deriveSessionStatus, SESSION_STATUS_STATES } from '../session-status.mjs';

const root = await mkdtemp(join(tmpdir(), 'fpe-session-status-'));
const fakeDir = join(root, 'bin');
const fakeRoot = join(root, 'fake');
await mkdir(fakeDir, { recursive: true });
await mkdir(fakeRoot, { recursive: true });

// A deterministic stand-in for tmux: its whole world is $FAKE_TMUX_DIR/state.json
// and every invocation is appended to $FAKE_TMUX_DIR/calls.log so a test can
// prove the probe never sends a mutating command.
const FAKE_TMUX_SOURCE = `#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const dir = process.env.FAKE_TMUX_DIR;
const argv = process.argv.slice(2);
appendFileSync(join(dir, 'calls.log'), argv.join(' ') + '\\n');
const ti = argv.indexOf('-t');
const target = ti >= 0 ? argv[ti + 1] : null;
let sessions = {};
try { sessions = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')).sessions ?? {}; } catch {}
const s = sessions[target];
const save = () => writeFileSync(join(dir, 'state.json'), JSON.stringify({ sessions }));
const fail = (msg) => { process.stderr.write(msg + '\\n'); process.exit(1); };
if (argv[0] === 'has-session') {
  if (!s || s.exists === false) fail("can't find session: " + target);
  process.exit(0);
}
if (argv[0] === 'new-session') {
  const si = argv.indexOf('-s');
  const name = si >= 0 ? argv[si + 1] : target;
  sessions[name] = { exists: true, dead: false, error: null, capture: 'Try \\"help\\" for commands' };
  save();
  process.exit(0);
}
if (argv[0] === 'kill-session') {
  if (s && s.killError) fail(s.killError);
  if (s) { delete sessions[target]; save(); }
  process.exit(0);
}
if (argv[0] === 'display-message') {
  if (!s || s.exists === false) fail("can't find session: " + target);
  if (s.error) fail(s.error);
  process.stdout.write((s.dead ? '1' : '0') + '\\t1234\\tbash\\n');
  process.exit(0);
}
if (argv[0] === 'capture-pane') {
  if (!s || s.exists === false) fail("can't find session: " + target);
  if (s.error) fail(s.error);
  if (s.captureError) fail(s.captureError);
  process.stdout.write((s.capture ?? '') + '\\n');
  process.exit(0);
}
process.exit(0);
`;
const fakeTmuxPath = join(fakeDir, 'tmux');
await writeFile(fakeTmuxPath, FAKE_TMUX_SOURCE);
await chmod(fakeTmuxPath, 0o755);

const originalPath = process.env.PATH ?? '';
const realTmux = (() => {
  try {
    return execFileSync('command', ['-v', 'tmux'], { shell: '/bin/bash', encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
})();

// Bridge configuration is read at import: point the session registry at this
// test's temp dir so the real ~/.free-pi registry is never read or written.
process.env.FAKE_TMUX_DIR = fakeRoot;
process.env.FREEPI_SESSION_STATE_PATH = join(root, 'state', 'bridge-sessions.json');
process.env.FREEPI_TMUX_SESSION = 'fpe-status-legacy';
process.env.PATH = `${fakeDir}:${originalPath}`;
// The real-tmux tests get their own tmux server socket: on the shared default
// socket, any other client killing the last session stops the server and a
// concurrent `new-session` fails with "server exited unexpectedly".
const tmuxTmpDir = join(root, 'tmux');
await mkdir(tmuxTmpDir, { recursive: true });
process.env.TMUX_TMPDIR = tmuxTmpDir;

const bridge = await import('../bridge.mjs');

const BUSY_CAPTURE = 'Working (12s · esc to interrupt)';
const KEY_A = 'mission:status-a';
const KEY_B = 'mission:status-b';
const KEY_RESTART = 'mission:status-restart';
const TMUX_A = bridge.sessionTmuxName(KEY_A);
const TMUX_B = bridge.sessionTmuxName(KEY_B);
const TMUX_RESTART = bridge.sessionTmuxName(KEY_RESTART);
const KEY_MISSING = 'mission:status-missing';
const TMUX_MISSING = bridge.sessionTmuxName(KEY_MISSING);

let panes = {};

function setPane(name, spec) {
  panes = { ...panes, [name]: { exists: true, dead: false, capture: '', error: null, ...spec } };
  writeFileSync(join(fakeRoot, 'state.json'), JSON.stringify({ sessions: panes }));
}

function resetFake() {
  panes = {};
  writeFileSync(join(fakeRoot, 'state.json'), JSON.stringify({ sessions: {} }));
  writeFileSync(join(fakeRoot, 'calls.log'), '');
}

function tmuxCalls() {
  return readFileSync(join(fakeRoot, 'calls.log'), 'utf8').split('\n').filter((l) => l.length > 0);
}

const openTurn = (text = 'working on it') =>
  `${JSON.stringify({ type: 'message', message: { role: 'assistant', content: [{ type: 'text', text }] } })}\n`;
const endedTurn = (text = 'all done') =>
  `${JSON.stringify({ type: 'message', message: { role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop' } })}\n`;

async function transcript(name, body) {
  const path = join(root, 'transcripts', name);
  await mkdir(join(root, 'transcripts'), { recursive: true });
  await writeFile(path, body);
  return path;
}

// ---------------------------------------------------------------------------
// 1. Pure derivation: one test per evidence combination
// ---------------------------------------------------------------------------

const idleProbe = { found: true, dead: false, busy: false, error: null, transcript: null, completed: null };
const busyProbe = { ...idleProbe, busy: true };

test('derive: a confirmed idle pane is the only source of "idle"', () => {
  const status = deriveSessionStatus({ key: KEY_A, tmux: TMUX_A, probe: idleProbe });
  assert.equal(status.state, 'idle');
  assert.equal(status.reason, 'pane_idle');
  assert.equal(status.evidence.pane_inspected, true);
  assert.equal(status.turn_identity, 'unknown');
  assert.equal(status.active_turn, null);
});

test('derive: an active turn on a busy pane is "busy" and keeps its identity', () => {
  const status = deriveSessionStatus({
    key: KEY_A,
    tmux: TMUX_A,
    turn: { turn_id: 'turn-1', started_at: 1_000, transcript_path: null, offset: 0 },
    turnSource: 'live',
    probe: busyProbe,
  });
  assert.equal(status.state, 'busy');
  assert.equal(status.reason, 'turn_running');
  assert.equal(status.turn_identity, 'known');
  assert.equal(status.active_turn.turn_id, 'turn-1');
  assert.equal(status.active_turn.source, 'live');
});

test('derive: a working pane with no named turn is "unknown", never "busy" or "idle"', () => {
  const status = deriveSessionStatus({ key: KEY_A, tmux: TMUX_A, probe: busyProbe });
  assert.equal(status.state, 'unknown');
  assert.equal(status.reason, 'turn_identity_unknown');
  assert.equal(status.turn_identity, 'unknown');
  assert.equal(status.active_turn, null);
  assert.equal(status.evidence.pane_busy, true);
  assert.notEqual(status.state, 'idle');
});

test('derive: after a restart a persisted turn on a busy pane is still "busy"', () => {
  const status = deriveSessionStatus({
    key: KEY_RESTART,
    tmux: TMUX_RESTART,
    turn: { turn_id: 'turn-restart', started_at: 2_000, transcript_path: '/nonexistent', offset: 0 },
    turnSource: 'persisted',
    probe: busyProbe,
  });
  assert.equal(status.state, 'busy');
  assert.equal(status.active_turn.turn_id, 'turn-restart');
  assert.equal(status.active_turn.source, 'persisted');
});

test('derive: a persisted turn on an idle-looking pane without end proof is "unknown", never "idle"', () => {
  const status = deriveSessionStatus({
    key: KEY_RESTART,
    tmux: TMUX_RESTART,
    turn: { turn_id: 'turn-restart', started_at: 2_000, transcript_path: '/nonexistent', offset: 0 },
    turnSource: 'persisted',
    probe: { ...idleProbe, completed: false },
  });
  assert.equal(status.state, 'unknown');
  assert.equal(status.reason, 'turn_end_unconfirmed');
  assert.notEqual(status.state, 'idle');
});

test('derive: a recorded turn with transcript end proof is "idle"', () => {
  const status = deriveSessionStatus({
    key: KEY_RESTART,
    tmux: TMUX_RESTART,
    turn: { turn_id: 'turn-restart', started_at: 2_000, transcript_path: '/somewhere', offset: 0 },
    probe: { ...idleProbe, completed: true },
  });
  assert.equal(status.state, 'idle');
  assert.equal(status.reason, 'turn_completed');
  assert.equal(status.evidence.turn_completed, true);
});

test('derive: an inspection error is "unknown" with the error reason, never "idle"', () => {
  const status = deriveSessionStatus({
    key: KEY_A,
    tmux: TMUX_A,
    probe: { found: false, dead: false, busy: false, error: 'permission denied on socket', transcript: null, completed: null },
  });
  assert.equal(status.state, 'unknown');
  assert.equal(status.reason, 'pane_inspection_failed');
  assert.equal(status.evidence.pane_inspected, false);
});

test('derive: an unknown key whose pane is gone is "unknown", not "idle"', () => {
  const status = deriveSessionStatus({ key: KEY_MISSING, tmux: TMUX_MISSING, registered: false, probe: { ...idleProbe, found: false } });
  assert.equal(status.state, 'unknown');
  assert.equal(status.reason, 'session_not_found');
});

test('derive: a queued job is "busy" even when the pane currently looks idle', () => {
  const status = deriveSessionStatus({ key: KEY_A, tmux: TMUX_A, queuedJobs: 1, probe: idleProbe });
  assert.equal(status.state, 'busy');
  assert.equal(status.reason, 'turn_queued');
  assert.equal(status.queued_jobs, 1);
});

test('derive: a dead pane with an unfinished turn is "unknown"', () => {
  const status = deriveSessionStatus({
    key: KEY_A,
    tmux: TMUX_A,
    turn: { turn_id: 'turn-1', started_at: 1_000, transcript_path: null, offset: 0 },
    probe: { ...idleProbe, dead: true, completed: false },
  });
  assert.equal(status.state, 'unknown');
  assert.equal(status.reason, 'pane_dead_turn_unconfirmed');
});

test('derive: every returned state is one of idle | busy | unknown', () => {
  const probes = [
    null,
    idleProbe,
    busyProbe,
    { found: false },
    { found: true, dead: true },
    { error: 'boom' },
  ];
  for (const probe of probes) {
    const status = deriveSessionStatus({ key: KEY_A, tmux: TMUX_A, probe });
    assert.ok(SESSION_STATUS_STATES.includes(status.state), `unexpected state ${status.state}`);
  }
});

// ---------------------------------------------------------------------------
// 2. The real bridge path against the recorded fake tmux
// ---------------------------------------------------------------------------

test('probe: confirmed idle pane', async () => {
  resetFake();
  setPane(TMUX_A, { capture: '$ ready' });
  const status = await bridge.probeSessionStatus(KEY_A);
  assert.equal(status.state, 'idle');
  assert.equal(status.reason, 'pane_idle');
  assert.equal(status.tmux_session, TMUX_A);
  assert.equal(status.evidence.pane_inspected, true);
  assert.equal(status.evidence.pane_busy, false);
});

test('probe: active CLI turn keeps its turn id and reports transcript offset', async () => {
  resetFake();
  const path = await transcript('turn-a.jsonl', openTurn());
  setPane(TMUX_A, { capture: BUSY_CAPTURE });
  const before = (await readFile(path)).length;
  await bridge.recordTurnStart(KEY_A, { turn_id: 'turn-active', started_at: Date.now(), transcript_path: path, offset: before });
  appendFileSync(path, openTurn('still streaming'));

  const status = await bridge.probeSessionStatus(KEY_A);
  assert.equal(status.state, 'busy');
  assert.equal(status.reason, 'turn_running');
  assert.equal(status.active_turn.turn_id, 'turn-active');
  assert.equal(status.turn_identity, 'known');
  assert.equal(status.transcript_offset, before);
  assert.ok(status.transcript_bytes > before, 'transcript bytes must be the live size');
  assert.ok(status.last_output_at, 'last output timestamp comes from the transcript mtime');
});

test('probe: the HTTP request timed out while the CLI turn is still active → busy, never idle', async () => {
  resetFake();
  const path = await transcript('turn-timeout.jsonl', '');
  setPane(TMUX_A, { capture: BUSY_CAPTURE });
  // execute() records the turn before waiting; on a timeout it deliberately
  // keeps the record (orphan) instead of clearing it.
  await bridge.recordTurnStart(KEY_A, { turn_id: 'turn-timeout', started_at: Date.now(), transcript_path: path, offset: 0 });
  appendFileSync(path, openTurn('tool running'));

  const status = await bridge.probeSessionStatus(KEY_A);
  assert.equal(status.state, 'busy');
  assert.equal(status.active_turn.turn_id, 'turn-timeout');
  assert.notEqual(status.reason, 'pane_idle');
});

test('probe: an orphaned turn keeps its identity until the transcript proves the end', async () => {
  resetFake();
  const path = await transcript('turn-orphan.jsonl', '');
  setPane(TMUX_A, { capture: BUSY_CAPTURE });
  await bridge.recordTurnStart(KEY_A, { turn_id: 'turn-orphan', started_at: Date.now(), transcript_path: path, offset: 0 });
  appendFileSync(path, openTurn('orphan narration'));

  const busy = await bridge.probeSessionStatus(KEY_A);
  assert.equal(busy.state, 'busy');
  assert.equal(busy.active_turn.turn_id, 'turn-orphan');

  // The pane goes quiet but the transcript has no terminal message yet: this is
  // exactly the shape a late flush produces, so it must not read as idle.
  setPane(TMUX_A, { capture: '$ ' });
  const quiet = await bridge.probeSessionStatus(KEY_A);
  assert.equal(quiet.state, 'unknown');
  assert.equal(quiet.reason, 'turn_end_unconfirmed');

  appendFileSync(path, endedTurn());
  const finished = await bridge.probeSessionStatus(KEY_A);
  assert.equal(finished.state, 'idle');
  assert.equal(finished.reason, 'turn_completed');
  assert.equal(finished.active_turn.turn_id, 'turn-orphan');
});

test('probe: a bridge restart never reports an active turn as idle', async () => {
  resetFake();
  const path = await transcript('turn-restart.jsonl', '');
  const statePath = process.env.FREEPI_SESSION_STATE_PATH;
  // Written with the production serializer: exactly what the bridge leaves on
  // disk before it dies mid-turn.
  await mkdir(join(root, 'state'), { recursive: true });
  await writeFile(statePath, JSON.stringify(bridge.serializeSessionState(new Map([[KEY_RESTART, {
    tmux: TMUX_RESTART,
    cliSessionId: '11111111-2222-3333-4444-555555555555',
    startedAt: 1,
    fresh: false,
    activeTurn: { turn_id: 'turn-restart', started_at: Date.now() - 5_000, transcript_path: path, offset: 0 },
  }]]))));
  appendFileSync(path, openTurn('was still running when the bridge died'));
  setPane(TMUX_RESTART, { capture: BUSY_CAPTURE });

  // A fresh module instance has empty memory: only the persisted registry and
  // the real pane can answer.
  const restarted = await import(`${pathToFileURL(join(import.meta.dirname, '..', 'bridge.mjs')).href}?restart=${Date.now()}`);
  const busy = await restarted.probeSessionStatus(KEY_RESTART);
  assert.equal(busy.state, 'busy');
  assert.equal(busy.reason, 'turn_running');
  assert.equal(busy.active_turn.turn_id, 'turn-restart');
  assert.equal(busy.active_turn.source, 'persisted');
  assert.notEqual(busy.state, 'idle');

  // The restarted bridge finds a quiet pane but no end evidence: unknown.
  setPane(TMUX_RESTART, { capture: '$ ' });
  const quiet = await restarted.probeSessionStatus(KEY_RESTART);
  assert.equal(quiet.state, 'unknown');
  assert.equal(quiet.reason, 'turn_end_unconfirmed');
  assert.notEqual(quiet.state, 'idle');

  appendFileSync(path, endedTurn());
  const finished = await restarted.probeSessionStatus(KEY_RESTART);
  assert.equal(finished.state, 'idle');
  assert.equal(finished.reason, 'turn_completed');
});

test('probe: a missing session is "unknown" and never creates anything', async () => {
  resetFake();
  const status = await bridge.probeSessionStatus(KEY_MISSING);
  assert.equal(status.state, 'unknown');
  assert.equal(status.reason, 'session_not_found');
  assert.equal(status.registered, false);
});

test('probe: a tmux inspection failure is "unknown", never "idle"', async () => {
  resetFake();
  setPane(TMUX_A, { error: 'permission denied on socket' });
  const status = await bridge.probeSessionStatus(KEY_A);
  assert.equal(status.state, 'unknown');
  assert.equal(status.reason, 'pane_inspection_failed');
  assert.equal(status.evidence.pane_inspected, false);
});

test('probe: a capture-pane failure with a live pane is "unknown", never "idle"', async () => {
  resetFake();
  setPane(TMUX_A, { captureError: 'need a terminal for capture-pane' });
  const status = await bridge.probeSessionStatus(KEY_A);
  assert.equal(status.state, 'unknown');
  assert.equal(status.reason, 'pane_inspection_failed');
});

test('probe: a working pane with no recorded turn (registry lost on restart) is unknown, never idle', async () => {
  resetFake();
  const key = 'mission:status-no-identity';
  setPane(bridge.sessionTmuxName(key), { capture: BUSY_CAPTURE });
  const status = await bridge.probeSessionStatus(key);
  assert.equal(status.state, 'unknown');
  assert.equal(status.reason, 'turn_identity_unknown');
  assert.equal(status.evidence.pane_busy, true);
  assert.notEqual(status.state, 'idle');
});

test('probe: multiple independent mission sessions report independent states', async () => {
  resetFake();
  assert.notEqual(TMUX_A, TMUX_B, 'each mission key owns its own pane name');
  setPane(TMUX_A, { capture: BUSY_CAPTURE });
  setPane(TMUX_B, { capture: '$ ready' });
  const pathA = await transcript('turn-parallel.jsonl', '');
  await bridge.recordTurnStart(KEY_A, { turn_id: 'turn-parallel', started_at: Date.now(), transcript_path: pathA, offset: 0 });
  const [a, b] = await Promise.all([bridge.probeSessionStatus(KEY_A), bridge.probeSessionStatus(KEY_B)]);
  assert.equal(a.state, 'busy');
  assert.equal(a.active_turn.turn_id, 'turn-parallel');
  assert.equal(b.state, 'idle');
  assert.equal(a.session_key, KEY_A);
  assert.equal(b.session_key, KEY_B);
});

test('probe: status is observational — only display-message, capture-pane and has-session are ever issued', async () => {
  resetFake();
  setPane(TMUX_A, { capture: BUSY_CAPTURE });
  await bridge.probeSessionStatus(KEY_A);
  const calls = tmuxCalls();
  assert.ok(calls.length > 0, 'the probe must inspect the real pane');
  for (const call of calls) {
    assert.match(call, /^(display-message|capture-pane|has-session)\b/, `unexpected tmux command: ${call}`);
  }
});

test('recordTurnEnd: only the owning request clears the turn', async () => {
  resetFake();
  const path = await transcript('turn-owner.jsonl', '');
  setPane(TMUX_A, { capture: BUSY_CAPTURE });
  await bridge.recordTurnStart(KEY_A, { turn_id: 'turn-owner', started_at: Date.now(), transcript_path: path, offset: 0 });

  assert.equal(await bridge.recordTurnEnd(KEY_A, 'some-other-request'), false);
  const kept = await bridge.probeSessionStatus(KEY_A);
  assert.equal(kept.active_turn.turn_id, 'turn-owner');

  appendFileSync(path, endedTurn());
  assert.equal(await bridge.recordTurnEnd(KEY_A, 'turn-owner'), true);
  setPane(TMUX_A, { capture: '$ ' });
  const cleared = await bridge.probeSessionStatus(KEY_A);
  assert.equal(cleared.state, 'idle');
  assert.equal(cleared.reason, 'pane_idle');
  assert.equal(cleared.active_turn, null);
});

test('session state round-trips the active turn through the production serializer', () => {
  const serialized = bridge.serializeSessionState(new Map([[KEY_RESTART, {
    tmux: TMUX_RESTART,
    cliSessionId: '11111111-2222-3333-4444-555555555555',
    startedAt: 10,
    fresh: true,
    activeTurn: { turn_id: 'turn-x', started_at: 20, transcript_path: '/tmp/t.jsonl', offset: 42 },
  }]]));
  const parsed = bridge.parseSessionState(JSON.parse(JSON.stringify(serialized)));
  const entry = parsed.get(KEY_RESTART);
  assert.deepEqual(entry.activeTurn, { turn_id: 'turn-x', started_at: 20, transcript_path: '/tmp/t.jsonl', offset: 42 });
  assert.equal(entry.fresh, true);
});

// ---------------------------------------------------------------------------
// 3. Protocol compatibility
// ---------------------------------------------------------------------------

test('protocol: the existing query_inflight reply shape is unchanged', () => {
  const snapshot = bridge.inflightSnapshot();
  assert.deepEqual(Object.keys(snapshot).sort(), ['inflight', 'queued']);
  assert.equal(typeof snapshot.inflight, 'number');
  assert.equal(typeof snapshot.queued, 'number');
});

test('protocol: session_status rejects a malformed key without probing', async () => {
  for (const msg of [
    { type: 'session_status', id: 'r1' },
    { type: 'session_status', id: 'r2', session: { key: 42 } },
    { type: 'session_status', id: 'r3', session: { key: 'x'.repeat(201) } },
  ]) {
    const reply = await bridge.handleSessionStatusMessage(msg);
    assert.equal(reply.type, 'session_status');
    assert.equal(reply.ok, false);
    assert.equal(reply.error_code, 'invalid_session');
    assert.equal(reply.id, msg.id);
  }
});

test('protocol: a valid request answers with a status document and no pane content', async () => {
  resetFake();
  setPane(TMUX_A, { capture: `${BUSY_CAPTURE}\nsecret prompt text that must not leak` });
  const path = await transcript('turn-protocol.jsonl', '');
  await bridge.recordTurnStart(KEY_A, { turn_id: 'turn-protocol', started_at: Date.now(), transcript_path: path, offset: 0 });
  const reply = await bridge.handleSessionStatusMessage({ type: 'session_status', id: 'r4', session: { key: KEY_A } });
  assert.equal(reply.ok, true);
  assert.equal(reply.id, 'r4');
  assert.equal(reply.status.state, 'busy');
  assert.equal(reply.status.active_turn.turn_id, 'turn-protocol');
  assert.equal(reply.status.session_key, KEY_A);
  const serialized = JSON.stringify(reply);
  assert.ok(!serialized.includes('secret prompt text'), 'pane contents must never be echoed');
  assert.ok(!serialized.includes('capture'), 'raw capture must not be returned');
});

// ---------------------------------------------------------------------------
// 3b. Session identity hardening (S4.1.1): the record exists before the prompt
//     is typed, survives a rebuild, and a lost registry is never papered over.
// ---------------------------------------------------------------------------

const KEY_ACK = 'mission:status-ack';
const TMUX_ACK = bridge.sessionTmuxName(KEY_ACK);
const KEY_NOT_STARTED = 'mission:status-not-started';

/** A fresh module instance (empty in-memory registry) pointed at `statePath`:
 *  exactly what a restarted bridge reads, without a real process restart. */
async function freshBridge(tag, statePath) {
  const saved = process.env.FREEPI_SESSION_STATE_PATH;
  process.env.FREEPI_SESSION_STATE_PATH = statePath;
  try {
    return await import(`${pathToFileURL(join(import.meta.dirname, '..', 'bridge.mjs')).href}?${tag}=${Date.now()}-${Math.random()}`);
  } finally {
    process.env.FREEPI_SESSION_STATE_PATH = saved;
  }
}

test('beginTurn: a probe during the prompt-ack window already names the turn (no working marker yet)', async () => {
  resetFake();
  setPane(TMUX_ACK, { capture: '$ ' }); // the CLI has not drawn a working marker
  const path = await transcript('ack-window.jsonl', '');
  let observed = null;
  const started = await bridge.beginTurn({
    key: KEY_ACK,
    turnId: 'turn-ack',
    transcriptPath: path,
    offset: 0,
    transmit: async () => {
      // This runs between typing the prompt and the CLI's acknowledgement,
      // while the pane still looks idle.
      observed = await bridge.probeSessionStatus(KEY_ACK);
      return { outcome: 'started', transcript_path: path, offset: 0 };
    },
  });
  assert.equal(started.outcome, 'started');
  assert.ok(observed, 'the probe must run inside the transmission window');
  assert.notEqual(observed.state, 'idle', 'the ack window must never read as idle');
  assert.equal(observed.turn_identity, 'known');
  assert.equal(observed.active_turn.turn_id, 'turn-ack');
  assert.equal(observed.reason, 'turn_end_unconfirmed');
});

test('beginTurn: the resend path preserves the same turn identity', async () => {
  resetFake();
  setPane(TMUX_ACK, { capture: '$ ' });
  const path = await transcript('ack-resend.jsonl', '');
  const seen = [];
  let sends = 0;
  const started = await bridge.beginTurn({
    key: KEY_ACK,
    turnId: 'turn-resend',
    transcriptPath: path,
    offset: 0,
    transmit: async () => {
      sends += 1;
      seen.push((await bridge.probeSessionStatus(KEY_ACK)).active_turn?.turn_id ?? null);
      sends += 1;
      // The resend types the same prompt again: identity must not change.
      seen.push((await bridge.probeSessionStatus(KEY_ACK)).active_turn?.turn_id ?? null);
      return { outcome: 'started', transcript_path: path, offset: 0 };
    },
  });
  assert.equal(started.outcome, 'started');
  assert.equal(sends, 2);
  assert.deepEqual(seen, ['turn-resend', 'turn-resend']);
  const after = await bridge.probeSessionStatus(KEY_ACK);
  assert.equal(after.active_turn.turn_id, 'turn-resend');
  assert.equal(after.transcript_offset, 0);
});

test('beginTurn: a definitive not_started clears only its own turn record', async () => {
  resetFake();
  setPane(TMUX_A, { capture: '$ ' });
  const path = await transcript('not-started.jsonl', '');

  // A newer turn on the same session appeared while this request was failing.
  const older = await bridge.beginTurn({
    key: KEY_NOT_STARTED,
    turnId: 'turn-old',
    transcriptPath: path,
    offset: 0,
    transmit: async () => {
      await bridge.recordTurnStart(KEY_NOT_STARTED, {
        turn_id: 'turn-new', started_at: Date.now(), transcript_path: path, offset: 0,
      });
      return { outcome: 'not_started' };
    },
  });
  assert.equal(older.outcome, 'not_started');
  const kept = await bridge.probeSessionStatus(KEY_NOT_STARTED);
  assert.equal(kept.active_turn.turn_id, 'turn-new', 'a newer turn must never be cleared by an older failure');

  // With no newer turn, the not_started record is cleared and a confirmed idle
  // pane is idle again.
  const key2 = 'mission:status-not-started-clear';
  setPane(bridge.sessionTmuxName(key2), { capture: '$ ' });
  const cleared = await bridge.beginTurn({
    key: key2,
    turnId: 'turn-gone',
    transcriptPath: path,
    offset: 0,
    transmit: async () => {
      const during = await bridge.probeSessionStatus(key2);
      assert.equal(during.active_turn.turn_id, 'turn-gone', 'the record exists before the outcome is known');
      return { outcome: 'not_started' };
    },
  });
  assert.equal(cleared.outcome, 'not_started');
  const idle = await bridge.probeSessionStatus(key2);
  assert.equal(idle.state, 'idle');
  assert.equal(idle.reason, 'pane_idle');
  assert.equal(idle.active_turn, null);
});

test('beginTurn: an ambiguous transmission keeps an uncertain record, never idle', async () => {
  resetFake();
  setPane(TMUX_ACK, { capture: '$ ' });
  const path = await transcript('ack-ambiguous.jsonl', '');
  let cleared = 0;
  const result = await bridge.beginTurn({
    key: KEY_ACK,
    turnId: 'turn-ambiguous',
    transcriptPath: path,
    offset: 0,
    recordEnd: async () => { cleared += 1; return true; },
    transmit: async () => { throw new Error('tmux pane died mid-paste'); },
  });
  assert.equal(result.outcome, 'ambiguous');
  assert.equal(cleared, 0, 'an ambiguous send must never clear the record');
  const status = await bridge.probeSessionStatus(KEY_ACK);
  assert.notEqual(status.state, 'idle');
  assert.equal(status.active_turn.turn_id, 'turn-ambiguous');
  assert.equal(status.reason, 'turn_end_unconfirmed');
});

test('derive: a lost registry answers registry_lost and no pane observation overrides it', () => {
  const idle = deriveSessionStatus({ key: KEY_MISSING, tmux: TMUX_MISSING, registered: false, registryLost: true, probe: idleProbe });
  assert.equal(idle.state, 'unknown');
  assert.equal(idle.reason, 'registry_lost');
  assert.equal(idle.evidence.registry_lost, true);
  const busy = deriveSessionStatus({ key: KEY_MISSING, tmux: TMUX_MISSING, registryLost: true, probe: busyProbe });
  assert.equal(busy.state, 'unknown');
  assert.equal(busy.reason, 'registry_lost');
  assert.notEqual(busy.state, 'idle');
});

test('derive: unknown transcript evidence stays null, never false', () => {
  const status = deriveSessionStatus({
    key: KEY_A,
    tmux: TMUX_A,
    turn: { turn_id: 'turn-1', started_at: 1_000, transcript_path: '/unreadable', offset: 0 },
    probe: { ...idleProbe, completed: null },
  });
  assert.equal(status.evidence.turn_completed, null);
  assert.equal(status.state, 'unknown');
  assert.equal(status.reason, 'turn_end_unconfirmed');
});

test('registry: a corrupt file answers unknown/registry_lost, never pane-only idle', async () => {
  resetFake();
  const dir = join(root, 'registry-corrupt');
  await mkdir(dir, { recursive: true });
  const statePath = join(dir, 'sessions.json');
  await writeFile(statePath, '{"sessions":{"mission:truncated":{"tmux":"t-x","cliS');
  const mod = await freshBridge('corrupt', statePath);
  setPane(TMUX_MISSING, { capture: '$ ' });
  const idleLooking = await mod.probeSessionStatus(KEY_MISSING);
  assert.equal(idleLooking.state, 'unknown');
  assert.equal(idleLooking.reason, 'registry_lost');
  assert.equal(idleLooking.evidence.registry_lost, true);
  assert.notEqual(idleLooking.state, 'idle');
  assert.equal(mod.sessionRegistryHealth().ok, false);
  assert.equal(mod.sessionRegistryHealth().reason, 'parse_failed');

  setPane(TMUX_MISSING, { capture: BUSY_CAPTURE });
  const working = await mod.probeSessionStatus(KEY_MISSING);
  assert.equal(working.state, 'unknown', 'a working pane cannot override a lost registry');
  assert.equal(working.reason, 'registry_lost');

  // Explicit recovery against a repaired file restores persisted identity; the
  // pane still cannot supply it.
  const transcriptPath = await transcript('registry-recovered.jsonl', openTurn());
  await writeFile(statePath, JSON.stringify(bridge.serializeSessionState(new Map([[KEY_MISSING, {
    tmux: TMUX_MISSING,
    cliSessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    startedAt: 1,
    fresh: false,
    activeTurn: { turn_id: 'turn-recovered', started_at: Date.now() - 1_000, transcript_path: transcriptPath, offset: 0 },
  }]]))));
  const health = await mod.recoverSessionRegistry();
  assert.equal(health.ok, true);
  setPane(TMUX_MISSING, { capture: '$ ' });
  const recovered = await mod.probeSessionStatus(KEY_MISSING);
  assert.equal(recovered.turn_identity, 'known');
  assert.equal(recovered.active_turn.turn_id, 'turn-recovered');
  assert.equal(recovered.reason, 'turn_end_unconfirmed');
  assert.notEqual(recovered.state, 'idle');
});

test('registry: a write failure is observable and cannot produce pane-only idle', async () => {
  resetFake();
  const dir = join(root, 'registry-unwritable');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'blocker'), 'not a directory');
  const statePath = join(dir, 'blocker', 'nested', 'sessions.json');
  const mod = await freshBridge('writer', statePath);
  assert.equal(await mod.persistSessionState(), false);
  assert.equal(mod.sessionRegistryHealth().ok, false);
  assert.equal(mod.sessionRegistryHealth().reason, 'write_failed');
  setPane(TMUX_MISSING, { capture: '$ ' });
  const status = await mod.probeSessionStatus(KEY_MISSING);
  assert.equal(status.state, 'unknown');
  assert.equal(status.reason, 'registry_lost');
  assert.notEqual(status.state, 'idle');
});

test('registry: an interrupted write (temp file, no rename) never becomes the registry', async () => {
  resetFake();
  const dir = join(root, 'registry-atomic');
  await mkdir(dir, { recursive: true });
  const statePath = join(dir, 'sessions.json');
  const key = 'mission:atomic';
  const tmux = bridge.sessionTmuxName(key);
  const path = await transcript('atomic.jsonl', openTurn());
  await writeFile(statePath, JSON.stringify(bridge.serializeSessionState(new Map([[key, {
    tmux,
    cliSessionId: 'atomic-client',
    startedAt: 1,
    fresh: false,
    activeTurn: { turn_id: 'turn-before-crash', started_at: Date.now() - 1_000, transcript_path: path, offset: 0 },
  }]]))));
  // A writer died after filling its temp file and before the rename.
  const staleTmp = `${statePath}.999.1.tmp`;
  await writeFile(staleTmp, '{"sessions": {"broken": ');

  const mod = await freshBridge('atomic', statePath);
  setPane(tmux, { capture: '$ ' });
  const loaded = await mod.probeSessionStatus(key);
  assert.equal(loaded.active_turn.turn_id, 'turn-before-crash', 'the temp file must never be read as state');
  assert.equal(loaded.reason, 'turn_end_unconfirmed');

  // The next write replaces the real file atomically and consumes its own temp.
  const before = await stat(statePath);
  await mod.recordTurnStart(key, { turn_id: 'turn-after-crash', started_at: Date.now(), transcript_path: path, offset: 0 });
  const after = await stat(statePath);
  assert.notEqual(after.ino, before.ino, 'the registry is replaced by rename, never rewritten in place');
  const remainingTemps = (await readdir(dir)).filter((f) => f.endsWith('.tmp'));
  assert.deepEqual(remainingTemps, [staleTmp.slice(dir.length + 1)], 'a completed write leaves no temp of its own');
  const onDisk = JSON.parse(await readFile(statePath, 'utf8'));
  assert.equal(onDisk.sessions[key].activeTurn.turn_id, 'turn-after-crash');
});

test('resolve: a session rebuild keeps an unconfirmed turn as stale identity', async () => {
  resetFake();
  const dir = join(root, 'registry-rebuild');
  await mkdir(dir, { recursive: true });
  const statePath = join(dir, 'sessions.json');
  const key = 'mission:rebuild';
  const tmux = bridge.sessionTmuxName(key);
  const path = await transcript('rebuild.jsonl', openTurn());
  await writeFile(statePath, JSON.stringify(bridge.serializeSessionState(new Map([[key, {
    tmux,
    cliSessionId: '11111111-2222-3333-4444-555555555555',
    startedAt: 1,
    fresh: false,
    activeTurn: { turn_id: 'turn-rebuild', started_at: Date.now() - 1_000, transcript_path: path, offset: 0 },
  }]]))));
  writeFileSync(join(fakeRoot, 'state.json'), JSON.stringify({ sessions: {} })); // the pane is gone

  const mod = await freshBridge('rebuild', statePath);
  const entry = await mod.resolveMissionSession({ key, id: '11111111-2222-3333-4444-555555555555' });
  assert.equal(entry.activeTurn.turn_id, 'turn-rebuild');
  assert.equal(entry.activeTurn.stale, true);
  const status = await mod.probeSessionStatus(key);
  assert.notEqual(status.state, 'idle');
  assert.equal(status.active_turn.turn_id, 'turn-rebuild');
  assert.equal(status.active_turn.stale, true);
  assert.equal(status.reason, 'turn_end_unconfirmed');
  const onDisk = JSON.parse(await readFile(statePath, 'utf8'));
  assert.equal(onDisk.sessions[key].activeTurn.turn_id, 'turn-rebuild');
  assert.equal(onDisk.sessions[key].activeTurn.stale, true);
});

test('resolve: a failed tmux kill does not erase the prior turn identity', async () => {
  resetFake();
  const dir = join(root, 'registry-kill-fails');
  await mkdir(dir, { recursive: true });
  const statePath = join(dir, 'sessions.json');
  const key = 'mission:kill-fails';
  const tmux = bridge.sessionTmuxName(key);
  const path = await transcript('kill-fails.jsonl', openTurn());
  await writeFile(statePath, JSON.stringify(bridge.serializeSessionState(new Map([[key, {
    tmux,
    cliSessionId: '66666666-7777-8888-9999-000000000000',
    startedAt: 1,
    fresh: false,
    activeTurn: { turn_id: 'turn-kill', started_at: Date.now() - 1_000, transcript_path: path, offset: 0 },
  }]]))));
  // has-session fails (the pane is gone) and kill-session fails too.
  writeFileSync(join(fakeRoot, 'state.json'), JSON.stringify({
    sessions: { [tmux]: { exists: false, killError: 'permission denied on socket' } },
  }));

  const mod = await freshBridge('kill-fails', statePath);
  const entry = await mod.resolveMissionSession({ key, id: '66666666-7777-8888-9999-000000000000' });
  assert.equal(entry.activeTurn.turn_id, 'turn-kill');
  assert.equal(entry.activeTurn.stale, true);
  const status = await mod.probeSessionStatus(key);
  assert.equal(status.active_turn.turn_id, 'turn-kill');
  assert.notEqual(status.state, 'idle');
  const calls = tmuxCalls();
  assert.ok(calls.some((c) => c.startsWith(`kill-session -t ${tmux}`)), 'the stale pane was killed (and failed)');
  assert.ok(calls.some((c) => c.startsWith('new-session')), 'the rebuild still created the pane');
});

test('probe: an unreadable transcript keeps completed as null, never false', async () => {
  resetFake();
  const dir = join(root, 'unreadable-transcript');
  await mkdir(dir, { recursive: true });
  setPane(TMUX_A, { capture: '$ ' });
  await bridge.recordTurnStart(KEY_A, {
    turn_id: 'turn-unreadable', started_at: Date.now(), transcript_path: dir, offset: 0,
  });
  const status = await bridge.probeSessionStatus(KEY_A);
  assert.equal(status.evidence.turn_completed, null);
  assert.equal(status.reason, 'turn_end_unconfirmed');
  assert.notEqual(status.state, 'idle');
});

// ---------------------------------------------------------------------------
// 4. Real tmux (skipped where the binary is unavailable)
// ---------------------------------------------------------------------------

async function realTmuxProbe(key, paneCommand) {
  const name = bridge.sessionTmuxName(key);
  execFileSync(realTmux, ['new-session', '-d', '-s', name, paneCommand], { stdio: 'pipe' });
  const savedPath = process.env.PATH;
  process.env.PATH = originalPath;
  try {
    // Let the pane print its first frames before it is inspected.
    await new Promise((r) => setTimeout(r, 400));
    return { name, status: await bridge.probeSessionStatus(key) };
  } finally {
    process.env.PATH = savedPath;
  }
}

test('real tmux: an idle pane is reported idle', { skip: realTmux ? false : 'tmux is not installed' }, async () => {
  const { status } = await realTmuxProbe(`mission:real-idle-${process.pid}`, 'sleep 60');
  assert.equal(status.state, 'idle');
  assert.equal(status.reason, 'pane_idle');
  assert.equal(status.evidence.pane_present, true);
});

test('real tmux: a pane printing CLI working markers with no named turn is unknown', { skip: realTmux ? false : 'tmux is not installed' }, async () => {
  const { status } = await realTmuxProbe(
    `mission:real-busy-${process.pid}`,
    'sh -c "while true; do printf \'Working (12s · esc to interrupt)\\n\'; sleep 0.2; done"',
  );
  assert.equal(status.state, 'unknown');
  assert.equal(status.reason, 'turn_identity_unknown');
  assert.equal(status.evidence.pane_busy, true);
});

after(async () => {
  // Sessions stay up for the whole run: killing the last one inside a test
  // stops the private server, and the next `new-session` can fail with
  // "server exited unexpectedly". Tear the server down here, before the
  // socket directory is removed, where no test can race it.
  if (realTmux) {
    try {
      execFileSync(realTmux, ['kill-server'], { stdio: 'pipe' });
    } catch {
      /* server already gone */
    }
  }
  await rm(root, { recursive: true, force: true });
});
