#!/usr/bin/env node
// Static conformance check for the mission deliverable login.html.
// Fails (exit 1) if any acceptance-relevant property of the file is violated.
import { readFileSync } from 'node:fs';

const file = process.argv[2] ?? 'login.html';
const html = readFileSync(file, 'utf8');
const count = (needle) => html.split(needle).length - 1;

const checks = [
  ['lang="fa" appears exactly once', count('lang="fa"'), 1],
  ['dir="rtl" appears exactly once', count('dir="rtl"'), 1],
  ['exactly one password input', count('type="password"'), 1],
  ['two aria-describedby links', count('aria-describedby'), 2],
  ['no fetch call', count('fetch('), 0],
  ['no XMLHttpRequest', count('XMLHttpRequest'), 0],
  ['no new WebSocket', count('new WebSocket'), 0],
  ['no form action to http', count('action="http'), 0],
  ['no external script tag', count('<script src='), 0],
  ['no external href', count('href="http'), 0],
  ['no external src', count('src="http'), 0],
  ['no remote css import', count('@import url(http'), 0],
];

let failures = 0;
for (const [label, actual, expected] of checks) {
  const ok = actual === expected;
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label} (expected ${expected}, actual ${actual})`);
}

const script = html.match(/<script>([\s\S]*?)<\/script>/);
if (!script) {
  failures += 1;
  console.log('FAIL inline script block missing');
} else {
  try {
    new Function(script[1]);
    console.log('PASS inline script parses as JavaScript');
  } catch (error) {
    failures += 1;
    console.log(`FAIL inline script syntax: ${error.message}`);
  }
}

console.log(`bytes=${Buffer.byteLength(html)} lines=${html.split('\n').length} failures=${failures}`);
process.exit(failures === 0 ? 0 : 1);
