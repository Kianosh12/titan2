import assert from 'node:assert/strict';
import test from 'node:test';

import {
  modelFilterQuery,
  normalizeModelName,
  modelNameMatches,
  highlightedModelEntry,
  highlightedModelName,
  paneModelNames,
} from '../bridge.mjs';

test('types the CLI model id as picker filter text', () => {
  assert.equal(modelFilterQuery('particle'), 'particle');
  assert.equal(modelFilterQuery('deepseek-v4.1-flash'), 'deepseek-v4.1-flash');
  assert.equal(modelFilterQuery('  glm-5.3-flash  '), 'glm-5.3-flash');
});

test('refuses anything that is not a plain model id, so nothing else reaches the TUI', () => {
  for (const bad of [null, undefined, '', '   ', 'glm 5.3', 'glm-5.3-flash\n/quit', '../x', '--model', 'a'.repeat(65)]) {
    assert.equal(modelFilterQuery(bad), null, `accepted ${JSON.stringify(bad)}`);
  }
});

test('normalizes CLI display names to the same token as model ids', () => {
  assert.equal(normalizeModelName('GLM 5.3 Flash'), 'glm53flash');
  assert.equal(normalizeModelName('glm-5.3-flash'), 'glm53flash');
  assert.equal(normalizeModelName('DeepSeek V4.1 Flash'), 'deepseekv41flash');
  assert.equal(normalizeModelName(null), '');
});

test('matches the picker name the CLI shows against the requested model id', () => {
  assert.ok(modelNameMatches('GLM 5.3 Flash', 'glm-5.3-flash'));
  assert.ok(modelNameMatches('DeepSeek V4.1 Flash', 'deepseek-v4.1-flash'));
  // Particle-1's display name carries a suffix the id does not.
  assert.ok(modelNameMatches('Particle-1', 'particle'));
  assert.ok(!modelNameMatches('DeepSeek V4 Pro', 'deepseek-v4.1-flash'));
  assert.ok(!modelNameMatches('DeepSeek V4.1 Flash 600tps', 'deepseek-v4.1-flash'));
  assert.ok(!modelNameMatches('GLM 5.4', 'glm-5.3-flash'));
  assert.ok(!modelNameMatches(null, 'particle'));
  assert.ok(!modelNameMatches('Particle-1', null));
});

const PICKER = [
  '›π Freepi v0.6.34 · 🔥 Particle-1 · Free Unlimited: limited time',
  'Scope: all | scoped',
  '> glm-5.3-flash',
  '→ ✓ 🔥 GLM 5.3 Flash [Free Unlimited - limited time]',
  '  ──────────',
  '    GLM 5.4 [Premium Credits Only] ~12x',
  '  Model Name: GLM 5.3 Flash · Free; keeps working on spare capacity after your',
  '  Enter to select · Ctrl+S to set as default · Escape/Ctrl+C to cancel',
].join('\n');

test('reads the highlighted picker entry and its model name', () => {
  assert.equal(highlightedModelEntry(PICKER), '🔥 GLM 5.3 Flash [Free Unlimited - limited time]');
  assert.equal(highlightedModelName(PICKER), 'GLM 5.3 Flash');
  assert.ok(modelNameMatches(highlightedModelName(PICKER), 'glm-5.3-flash'));
  assert.ok(!modelNameMatches(highlightedModelName(PICKER), 'deepseek-v4.1-flash'));
});

test('reports nothing when no entry is highlighted', () => {
  const idle = '🔥 Particle-1 · free  ~/repo 4,000 credits left';
  assert.equal(highlightedModelEntry(idle), null);
  assert.equal(highlightedModelName(idle), null);
});

test('finds the switched model even while the header still names the old one', () => {
  // Real pane right after a switch: header lags, footer and confirmation move.
  const pane = [
    '›π Freepi v0.6.34 · 🔥 Particle-1 · Free Unlimited: limited time',
    ' ✓ Model set to DeepSeek V4.1 Flash',
    '────────────────────────────────────────',
    '🔥 DeepSeek V4.1 Flash · free   4,000 credits left · resets 12:00 AM',
  ].join('\n');
  const names = paneModelNames(pane);
  assert.deepEqual(names, ['DeepSeek V4.1 Flash', 'Particle-1', 'DeepSeek V4.1 Flash']);
  assert.ok(names.some((n) => modelNameMatches(n, 'deepseek-v4.1-flash')));
  assert.ok(names.some((n) => modelNameMatches(n, 'particle')));
  assert.ok(!names.some((n) => modelNameMatches(n, 'glm-5.3-flash')));
});
