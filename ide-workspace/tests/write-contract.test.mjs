import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  parseMinor,
  formatMinor,
  majorString,
  normalizeDigits
} from '../public/app/write.js';

const writeSource = fs.readFileSync(new URL('../public/app/write.js', import.meta.url), 'utf8');
const appCss = fs.readFileSync(new URL('../public/styles/app.css', import.meta.url), 'utf8');

test('parseMinor accepts Persian digits and returns integer minor units', () => {
  assert.equal(parseMinor('۱۵۰۰', 0).minor, 1500);
  assert.equal(parseMinor('1,500', 0).minor, 1500);
  assert.equal(parseMinor('10', 2).minor, 1000);
});

test('parseMinor rejects non-numeric, zero and negative input', () => {
  assert.equal(parseMinor('abc', 0).ok, false);
  assert.equal(parseMinor('', 0).ok, false);
  assert.equal(parseMinor('0', 0).ok, false);
  assert.equal(parseMinor('-20', 0).ok, false);
});

test('majorString converts minor units back to an exact decimal string', () => {
  assert.equal(majorString(250000, 0), '250000');
  assert.equal(majorString(1234, 2), '12.34');
  assert.equal(majorString(5, 2), '0.05');
});

test('formatMinor renders Persian digits for the configured scale', () => {
  const rendered = normalizeDigits(formatMinor(1500, 0)).replace(/[^\d]/g, '');
  assert.equal(rendered, '1500');
});

test('money payloads use the documented `amount` field, never `amountMinor`', () => {
  assert.ok(!/amountMinor:/.test(writeSource), 'write.js must not post amountMinor');
  const posts = writeSource.match(/method: \x27POST\x27/g) || [];
  assert.ok(posts.length >= 4, 'expected at least four POST call sites');
});

test('account selects are refreshed after the forms are mounted', () => {
  const mountIndex = writeSource.indexOf('section__grid');
  const refreshIndex = writeSource.indexOf('refreshSelects();', mountIndex);
  assert.ok(mountIndex > -1 && refreshIndex > mountIndex, 'refreshSelects must run after the form grid is appended');
});

test('a successful payment keeps its idempotency key so a repeated submit is refused', () => {
  const successBlock = writeSource.slice(writeSource.indexOf('پرداخت ثبت شد'));
  assert.ok(
    !/idempotencyKey\.value = \x27pay-\x27 \+ Date\.now\(\);\s*\n\s*await loadLookups\(\)/.test(writeSource),
    'the key must not rotate as part of the success path; only the explicit «پرداخت جدید» action rotates it'
  );
  assert.ok(writeSource.includes('پرداخت جدید'), 'an explicit new-payment action must rotate the key');
  assert.ok(successBlock.includes('پرداخت ثبت شد'));
});

test('duplicate and insufficient-funds responses are mapped to visible messages', () => {
  assert.ok(writeSource.includes('DUPLICATE_PAYMENT'), 'duplicate payment code must be handled');
  assert.ok(writeSource.includes('INSUFFICIENT_FUNDS'), 'insufficient funds code must be handled');
  assert.ok(writeSource.includes('sameAccount'), 'distinct-account rule must be enforced client-side too');
});

test('the t5 stylesheet block uses logical properties only', () => {
  const start = appCss.indexOf('t5 write workflows');
  const block = start > -1 ? appCss.slice(start) : '';
  assert.ok(block.length > 0, 't5 css block must exist');
  const physical = block.match(/(margin|padding)-(left|right)\s*:|(?<![\w-])left\s*:|(?<![\w-])right\s*:/g) || [];
  assert.deepEqual(physical, [], 't5 css must not use physical left/right spacing');
  assert.ok(block.includes('--layout-tap-min'), 'controls must honour the 44px tap token');
});
