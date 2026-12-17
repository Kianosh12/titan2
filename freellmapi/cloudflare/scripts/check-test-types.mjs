#!/usr/bin/env node
/**
 * Measurable test-typecheck gate (Stage 1 closure, section H).
 *
 * This gate does not suppress anything: it runs the real compiler over the real
 * tests and compares the exact error set against a pinned baseline. A new error,
 * a new file, or a changed count fails the gate; the known debt stays visible
 * instead of being hidden behind skipLibCheck or @ts-ignore.
 *
 * The baseline is zero since 2026-12-12. It previously pinned 74 diagnostics
 * (2026-12-10): 31 TS7016 (better-sqlite3 had no resolvable types), 23 TS18048,
 * 15 TS2532, 4 TS2322 and 1 TS2339 in 33 test files. Those were repaired by
 * typing the tests against the real contracts, not by suppressing them; the
 * gate stays at zero so any new diagnostic fails it.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolveRoot();
const baselinePath = join(root, 'tests-typecheck-baseline.json');

function resolveRoot() {
  return join(dirname(fileURLToPath(import.meta.url)), '..');
}

function runTsc() {
  try {
    execFileSync('npx', ['tsc', '--noEmit', '--pretty', 'false', '-p', 'tsconfig.test.json'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return '';
  } catch (error) {
    return `${error.stdout ?? ''}${error.stderr ?? ''}`;
  }
}

function classify(output) {
  const byCode = {};
  const byPath = {};
  const total = [];
  for (const line of output.split('\n')) {
    const match = line.match(/^(.+?)\((\d+),(\d+)\): error (TS\d+): (.+)$/);
    if (!match) continue;
    const [, file, , , code] = match;
    const relPath = relative(root, file).split('\\').join('/');
    byCode[code] = (byCode[code] ?? 0) + 1;
    byPath[relPath] = (byPath[relPath] ?? 0) + 1;
    total.push(`${relPath}|${code}`);
  }
  return { total: total.length, byCode, byPath };
}

function sortObject(object) {
  return Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : 1)));
}

const current = classify(runTsc());

if (process.argv.includes('--write')) {
  const payload = { recorded_at: new Date().toISOString(), total: current.total, by_code: sortObject(current.byCode), by_path: sortObject(current.byPath) };
  writeFileSync(baselinePath, `${JSON.stringify(payload, null, 2)}\n`);
  console.log(`baseline written: ${current.total} errors`);
  process.exit(0);
}

const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
const problems = [];
if (current.total !== baseline.total) problems.push(`total ${current.total} != baseline ${baseline.total}`);
for (const [code, count] of Object.entries(current.byCode)) {
  if ((baseline.by_code[code] ?? 0) !== count) problems.push(`${code}: ${count} != ${baseline.by_code[code] ?? 0}`);
}
for (const [path, count] of Object.entries(current.byPath)) {
  if ((baseline.by_path[path] ?? 0) !== count) problems.push(`${path}: ${count} != ${baseline.by_path[path] ?? 0}`);
}
for (const code of Object.keys(baseline.by_code)) if (!(code in current.byCode)) problems.push(`${code}: disappeared (baseline ${baseline.by_code[code]}), re-record the baseline`);
for (const path of Object.keys(baseline.by_path)) if (!(path in current.byPath)) problems.push(`${path}: no longer reports errors, re-record the baseline`);

const summary = Object.entries(sortObject(current.byCode)).map(([code, count]) => `${code}×${count}`).join(' ');
if (problems.length) {
  console.error(`test typecheck gate FAILED (${current.total} errors: ${summary})`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(`test typecheck gate passed: ${current.total} known errors unchanged (${summary}) across ${Object.keys(current.byPath).length} files`);
