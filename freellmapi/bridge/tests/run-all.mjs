/**
 * Entry point for `node --test tests/`: this Node does not expand a directory
 * argument, and the bridge tests mutate process env / workspace root, so each
 * file must keep its own process. `npm test` (`tests/*.test.mjs`) stays the
 * primary command; both run exactly the same files.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const dir = fileURLToPath(new URL('.', import.meta.url));
const files = readdirSync(dir).filter((name) => name.endsWith('.test.mjs')).sort();

test('bridge test files, one process each', () => {
  // The outer runner marks its child's env as an in-test context; without
  // clearing it the inner runner refuses to run and reports a false green.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['--test', ...files], { cwd: dir, env, stdio: 'inherit' });
  assert.equal(result.status, 0, 'a bridge test file failed; see its output above');
});
