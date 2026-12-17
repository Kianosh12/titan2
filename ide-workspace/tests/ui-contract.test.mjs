// UI contract regression tests.
//
// Two real defects were found by the browser audit in t4 and fixed; these tests keep
// them fixed. Levels are labelled honestly:
//   unit   — executes the shipped browser module (public/app/api.js) in Node
//   static — asserts the shape of the served source, because loadSection() needs a DOM
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { withRange, endpoints } from '../public/app/api.js';

test('unit: withRange merges into an existing query instead of adding a second "?"', () => {
  const url = withRange('/api/transactions?limit=8', { from: '2026-01-01', to: '2026-01-31' });
  assert.equal(url.split('?').length - 1, 1, 'exactly one query separator');
  const params = new URL(url, 'http://x').searchParams;
  assert.equal(params.get('limit'), '8');
  assert.equal(params.get('from'), '2026-01-01');
  assert.equal(params.get('to'), '2026-01-31');
});

test('unit: withRange keeps a bare path clean when no range is set', () => {
  assert.equal(withRange('/api/transactions', { from: null, to: null }), '/api/transactions');
  assert.equal(withRange('/api/overview?x=1', null), '/api/overview?x=1');
});

test('unit: the transactions endpoint sends limit plus range in one query string', async () => {
  const seen = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (path) => {
    seen.push(path);
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ items: [], total: 0 }),
    };
  };
  try {
    await endpoints.transactions({ from: '2026-01-01', to: '2026-01-31' }, 8);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(seen.length, 1);
  const [path] = seen;
  assert.equal(path.split('?').length - 1, 1, `single query separator in ${path}`);
  const params = new URL(path, 'http://x').searchParams;
  assert.equal(params.get('limit'), '8');
  assert.equal(params.get('from'), '2026-01-01');
  assert.equal(params.get('to'), '2026-01-31');
});

test('static: loadSection hands the payload (not the container) to every section render', () => {
  const state = readFileSync(new URL('../public/app/state.js', import.meta.url), 'utf8');
  assert.match(state, /render\(payload\);/, 'loadSection must call render(payload)');
  assert.doesNotMatch(state, /render\(container,\s*payload\)/, 'render must not receive the container as its payload');

  const main = readFileSync(new URL('../public/app/main.js', import.meta.url), 'utf8');
  const renderLines = main.split('\n').filter((line) => line.includes('render: ('));
  assert.ok(renderLines.length >= 6, `expected six section renders, found ${renderLines.length}`);
  for (const line of renderLines) {
    assert.match(line, /render: \(payload\)/, `section render must take one payload argument: ${line.trim()}`);
  }
});

test('static: no dashboard stylesheet rule uses physical left/right layout spacing', () => {
  const css = readFileSync(new URL('../public/styles/app.css', import.meta.url), 'utf8');
  const banned = /^\s*(margin|padding|border)-(left|right)\s*:/m;
  assert.doesNotMatch(css, banned);
  assert.doesNotMatch(css, /^\s*float\s*:/m);
});

test('static: every compact button keeps the 44px touch target token', () => {
  const css = readFileSync(new URL('../public/styles/app.css', import.meta.url), 'utf8');
  const small = css.slice(css.indexOf('.button--small'));
  const block = small.slice(0, small.indexOf('}'));
  assert.match(block, /min-block-size:\s*var\(--layout-tap-min\)/);
  assert.doesNotMatch(block, /min-block-size:\s*36px/);
});
