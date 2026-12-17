/**
 * Live acceptance tests for the Execution Infrastructure Module's bridge-side
 * engines (Terminal, Test Runner). These execute real commands against a real
 * temporary workspace — no mocks. Run: node --test tests/module-ops.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const WORKSPACE = realpathSync(mkdtempSync(path.join(tmpdir(), 'freepi-module-')));
process.env.FREEPI_WORKSPACE_ROOT = WORKSPACE;

const { moduleOps, redact, runModuleOp, moduleAudit } = await import('../module-ops.mjs');
const { WorkspaceAccessError } = await import('../fs-ops.mjs');

// Secret-shaped fixtures are assembled at runtime so no credential-shaped
// literal ever lands in the repository.
const fake = {
  openai: ['sk', 'abcdef1234567890abcd'].join('-'),
  slack: ['xox' + 'b', '1234567890', 'abcdef'].join('-'),
  github: ['gh' + 'p', 'A'.repeat(36)].join('_'),
  aws: 'AK' + 'IA' + 'Q'.repeat(16),
};

test.after(() => {
  try { rmSync(WORKSPACE, { recursive: true, force: true }); } catch {}
});

test('terminal_exec runs a real command and reports exit code and output', async () => {
  const r = await moduleOps.terminal_exec({ argv: ['node', '-e', 'console.log("module-ok-" + (6*7))'] });
  assert.equal(r.exit_code, 0);
  assert.equal(r.engine, 'terminal');
  assert.match(r.stdout, /module-ok-42/);
  assert.equal(r.timed_out, false);
});

test('terminal_exec reports a failing command with its real exit code', async () => {
  const r = await moduleOps.terminal_exec({ argv: ['node', '-e', 'process.exit(3)'] });
  assert.equal(r.exit_code, 3);
});

test('terminal_exec rejects cwd escapes outside the workspace', async () => {
  for (const cwd of ['../', '/etc', 'a/../../x']) {
    await assert.rejects(
      () => moduleOps.terminal_exec({ argv: ['pwd'], cwd }),
      (err) => err instanceof WorkspaceAccessError && err.code === 'outside_workspace',
    );
  }
});

test('terminal_exec runs in a real workspace subdirectory', async () => {
  mkdirSync(path.join(WORKSPACE, 'sub'));
  const r = await moduleOps.terminal_exec({ argv: ['pwd'], cwd: 'sub' });
  assert.equal(r.exit_code, 0);
  assert.equal(r.stdout.trim(), path.join(WORKSPACE, 'sub'));
});

test('terminal_exec enforces the wall-clock deadline', async () => {
  const r = await moduleOps.terminal_exec({ argv: ['node', '-e', 'setTimeout(()=>{},60000)'], timeout_ms: 500 });
  assert.equal(r.timed_out, true);
  assert.notEqual(r.exit_code, 0);
});

test('terminal_exec redacts secrets in captured output', async () => {
  const r = await moduleOps.terminal_exec({ argv: ['node', '-e', `console.log(${JSON.stringify(`a ${fake.openai} b ${fake.slack}`)})`] });
  assert.ok(!r.stdout.includes(fake.openai));
  assert.ok(!r.stdout.includes(fake.slack));
  assert.match(r.stdout, /\*\*\*/);
});

test('terminal_exec does not leak host env (only PATH/HOME/CI)', async () => {
  process.env.MODULE_TEST_LEAK_PROBE = 'should-not-appear';
  const r = await moduleOps.terminal_exec({ argv: ['node', '-e', 'console.log(process.env.MODULE_TEST_LEAK_PROBE ?? "absent")'] });
  delete process.env.MODULE_TEST_LEAK_PROBE;
  assert.equal(r.stdout.trim(), 'absent');
});

test('terminal_exec refuses unapproved system binaries', async () => {
  await assert.rejects(
    () => moduleOps.terminal_exec({ argv: ['curl', 'https://example.com'] }),
    (err) => err instanceof WorkspaceAccessError && err.code === 'forbidden_binary',
  );
});

test('terminal_exec caps output size', async () => {
  const r = await moduleOps.terminal_exec({ argv: ['node', '-e', 'process.stdout.write("x".repeat(600000))'] });
  assert.equal(r.truncated, true);
  assert.ok(r.stdout.length < 600000);
});

test('test_run kind=tests executes the workspace test script and reports real pass/fail', async () => {
  writeFileSync(path.join(WORKSPACE, 'package.json'), JSON.stringify({
    name: 'fixture', version: '1.0.0', scripts: { test: 'node check.js' },
  }));
  writeFileSync(path.join(WORKSPACE, 'check.js'), 'process.exit(0)');
  const ok = await moduleOps.test_run({ kind: 'tests' });
  assert.equal(ok.engine, 'test_runner');
  assert.equal(ok.passed, true);

  writeFileSync(path.join(WORKSPACE, 'check.js'), 'console.error("assert boom");process.exit(1)');
  const bad = await moduleOps.test_run({ kind: 'tests' });
  assert.equal(bad.passed, false);
  assert.equal(bad.exit_code, 1);
  assert.match(bad.stderr, /boom/);
});

test('test_run kind=typecheck with no script is a real no-op pass (--if-present)', async () => {
  const r = await moduleOps.test_run({ kind: 'typecheck' });
  assert.equal(r.passed, true);
});

test('test_run rejects unknown kinds and custom without argv', async () => {
  await assert.rejects(() => moduleOps.test_run({ kind: 'vibes' }), WorkspaceAccessError);
  await assert.rejects(() => moduleOps.test_run({ kind: 'custom' }), WorkspaceAccessError);
});

test('runModuleOp audits executions without recording output', async () => {
  await runModuleOp('terminal', 'terminal_exec', { argv: ['pwd'] });
  const last = moduleAudit().filter((e) => e.op === 'terminal_exec').at(-1);
  assert.equal(last.outcome, 'ok');
  assert.ok(!('stdout' in last));
});

test('redact covers common secret shapes', () => {
  assert.ok(!redact(fake.github).includes(fake.github));
  assert.ok(!redact(fake.aws).includes(fake.aws));
  assert.match(redact('Authorization: Bearer abc'), /\*\*\*/);
});
