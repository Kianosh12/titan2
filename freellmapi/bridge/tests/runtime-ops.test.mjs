import test from 'node:test';
import assert from 'node:assert/strict';
import { afterEach } from 'node:test';
import {
  __resetRuntimeForTests,
  killExec,
  listProcesses,
  pollExec,
  runtimeInfo,
  startExec,
} from '../runtime-ops.mjs';

afterEach(() => __resetRuntimeForTests());

async function waitFor(id, predicate = (r) => r.state !== 'running', timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let last = pollExec(id);
  while (Date.now() < deadline) {
    last = pollExec(id);
    if (predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return last;
}

test('runtime identity reports real OS, arch, disk and tools', async () => {
  const info = await runtimeInfo();
  assert.equal(info.agent, 'storm-runtime-agent');
  assert.match(info.id, /^rt-[0-9a-f]{12}$/);
  assert.equal(info.arch, process.arch);
  assert.ok(info.os.length > 0);
  assert.ok(info.memory.total_mb > 0);
  assert.ok(info.disk && info.disk.total_gb > 0, 'disk stats come from statfs');
  assert.ok(Object.keys(info.tools).includes('node'), 'node is detected on this host');
  assert.equal(JSON.stringify(info).includes(process.env.FREEPI_BRIDGE_TOKEN ?? '\u0000'), false);
});

test('a real command runs and returns its exit code and stdout', async () => {
  const started = await startExec({ command: 'printf "runtime-ok\\n"' });
  assert.equal(started.state, 'running');
  const done = await waitFor(started.id);
  assert.equal(done.state, 'exited');
  assert.equal(done.exit_code, 0);
  assert.equal(done.stdout, 'runtime-ok\n');
  assert.equal(done.stderr, '');
  assert.ok(done.duration_ms >= 0);
});

test('output is visible while the command is still running (live polling)', async () => {
  const started = await startExec({ command: 'printf first; sleep 1.2; printf second' });
  const early = await waitFor(started.id, (result) => result.stdout.includes('first'), 3_000);
  assert.match(early.stdout, /first/);
  assert.equal(early.state, 'running');
  const done = await waitFor(started.id);
  assert.equal(done.stdout, 'firstsecond');
});

test('stderr is captured separately', async () => {
  const started = await startExec({ command: 'echo oops >&2; exit 3' });
  const done = await waitFor(started.id);
  assert.equal(done.exit_code, 3);
  assert.match(done.stderr, /oops/);
});

test('a command that outlives its deadline is killed', async () => {
  const started = await startExec({ command: 'sleep 5', timeout_ms: 1_000 });
  const done = await waitFor(started.id, (result) => result.state !== 'running', 8_000);
  assert.equal(done.state, 'killed');
  assert.equal(done.timed_out, true);
});

test('a running command can be killed from the panel', async () => {
  const started = await startExec({ command: 'sleep 30' });
  await new Promise((resolve) => setTimeout(resolve, 150));
  const killed = killExec(started.id);
  assert.equal(killed.state, 'killed');
  const done = await waitFor(started.id);
  assert.equal(done.state, 'killed');
});

test('child processes never see the bridge secrets', async () => {
  const previous = process.env.FREEPI_BRIDGE_TOKEN;
  process.env.FREEPI_BRIDGE_TOKEN = 'super-secret-bridge-token';
  process.env.UNIFIED_API_KEY = 'model-key-that-must-not-leak';
  try {
    const started = await startExec({ command: 'printf "[%s][%s]" "$FREEPI_BRIDGE_TOKEN" "$UNIFIED_API_KEY"' });
    const done = await waitFor(started.id);
    assert.equal(done.stdout, '[][]', 'both variables are empty in the child');
  } finally {
    if (previous === undefined) delete process.env.FREEPI_BRIDGE_TOKEN;
    else process.env.FREEPI_BRIDGE_TOKEN = previous;
    delete process.env.UNIFIED_API_KEY;
  }
});

test('credential-shaped output is redacted before it leaves the host', async () => {
  const started = await startExec({ command: "printf 'sk-abcdefghijklmnop1234'" });
  const done = await waitFor(started.id);
  assert.equal(done.stdout.includes('sk-abcdefghijklmnop1234'), false);
  assert.match(done.stdout, /sk-\*\*\*/);
});

test('output is capped and flagged as truncated', async () => {
  const started = await startExec({ command: "head -c 400000 /dev/zero | tr '\\0' 'x'" });
  const done = await waitFor(started.id, (result) => result.state !== 'running', 20_000);
  assert.equal(done.truncated, true);
  assert.ok(Buffer.byteLength(done.stdout) <= 256 * 1024 + 16);
});

test('a cwd outside $HOME and the workspace is refused', async () => {
  await assert.rejects(() => startExec({ command: 'ls', cwd: '/etc' }), (err) => err.code === 'outside_home');
});

test('a missing cwd is refused', async () => {
  await assert.rejects(() => startExec({ command: 'ls', cwd: '/definitely-missing-dir' }), (err) => err.code === 'not_found');
});

test('empty and oversized commands are refused', async () => {
  await assert.rejects(() => startExec({ command: '   ' }), (err) => err.code === 'invalid_args');
  await assert.rejects(() => startExec({ command: 'x'.repeat(8_001) }), (err) => err.code === 'invalid_args');
});

test('polling an unknown exec id is a clear 404-style error', () => {
  assert.throws(() => pollExec('e-nope'), (err) => err.code === 'not_found');
});

test('the process list is real and bounded', () => {
  const rows = listProcesses({ limit: 3 });
  assert.ok(rows.length > 0 && rows.length <= 3);
  for (const row of rows) {
    assert.equal(typeof row.pid, 'number');
    assert.equal(typeof row.command, 'string');
  }
  assert.ok(rows.some((row) => row.pid > 0));
});
