#!/usr/bin/env node
// probe-stats.mjs — latency percentile + failure-rate reporter.
// Normative contract: artifacts/nc-acceptance/spec.md
// Dependency rule: node: builtins only. No npm, no package.json.

import { readFileSync } from 'node:fs';

const USAGE = 'usage: node probe-stats.mjs <file.jsonl>';

function fail(message, code) {
  process.stderr.write(`probe-stats: ${message}\n`);
  process.exit(code);
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

// spec 4.1 — nearest-rank, no interpolation, clamped to [0, n-1].
// Both percentiles are always observed ms values; for n = 20 that is the
// 10th value ascending for p50 and the 19th for p95, never the maximum.
function nearestRank(sorted, p) {
  const n = sorted.length;
  const rank = Math.ceil((p / 100) * n) - 1;
  const index = Math.min(Math.max(rank, 0), n - 1);
  return sorted[index];
}

function round4(value) {
  return Math.round(value * 10000) / 10000;
}

function parseRecords(text) {
  const records = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (line === '') continue; // spec 3: blank lines are skipped
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(`line ${i + 1}: invalid JSON`);
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`line ${i + 1}: record is not a JSON object`);
    }
    const { status, ms } = parsed;
    if (!isFiniteNumber(status)) throw new Error(`line ${i + 1}: missing or non-numeric "status"`);
    if (!isFiniteNumber(ms)) throw new Error(`line ${i + 1}: missing or non-numeric "ms"`);
    records.push({ status, ms });
  }
  return records;
}

function main(argv) {
  const args = argv.slice(2);
  if (args.length !== 1) fail(`expected exactly 1 argument, got ${args.length}. ${USAGE}`, 1);

  const path = args[0];
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    fail(`cannot read ${path}: ${err.code || err.message}`, 1);
  }

  let records;
  try {
    records = parseRecords(text);
  } catch (err) {
    fail(`${path}: ${err.message}`, 1);
  }

  const n = records.length;
  if (n === 0) fail(`${path}: no records (empty input is an error)`, 1);

  const sorted = records.map((r) => r.ms).sort((a, b) => a - b);

  // spec 4.2 — failure is status >= 400; failure_rate is a fraction in [0,1].
  const failures = records.reduce((count, r) => (r.status >= 400 ? count + 1 : count), 0);
  const failureRate = round4(failures / n);

  // spec 5 — one line of JSON, exactly these three keys, in this order.
  process.stdout.write(
    `${JSON.stringify({ p50: nearestRank(sorted, 50), p95: nearestRank(sorted, 95), failure_rate: failureRate })}\n`,
  );
  return 0;
}

try {
  process.exitCode = main(process.argv);
} catch (err) {
  fail(`internal error: ${err && err.message ? err.message : String(err)}`, 2);
}
