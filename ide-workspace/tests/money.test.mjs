// tests/money.test.mjs — money boundary round-trip (unit tests, no database).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMoneyToMinor,
  formatMinor,
  formatWithCurrency,
  isValidMoney,
  sumMinor,
  MoneyError,
} from '../src/domain/money.mjs';

test('parses thousands separators at scale 0', () => {
  assert.equal(parseMoneyToMinor('1,234,567', 0), 1234567);
  assert.equal(parseMoneyToMinor('1٬234٬567', 0), 1234567);
  assert.equal(parseMoneyToMinor('1،234،567', 0), 1234567);
});

test('parses Persian-Arabic digits', () => {
  assert.equal(parseMoneyToMinor('۱۲۳۴۵۶۷', 0), 1234567);
  assert.equal(parseMoneyToMinor('١٢٣٤٥٦٧', 0), 1234567);
});

test('parses negative amounts including the Persian minus sign', () => {
  assert.equal(parseMoneyToMinor('-250,000', 0), -250000);
  assert.equal(parseMoneyToMinor('\u2212250,000', 0), -250000);
  assert.equal(parseMoneyToMinor('250,000', 0), 250000);
});

test('parses fractional input at scale 2 without floating point drift', () => {
  assert.equal(parseMoneyToMinor('1234.56', 2), 123456);
  assert.equal(parseMoneyToMinor('1234.5', 2), 123450);
  assert.equal(parseMoneyToMinor('1234٫56', 2), 123456);
  assert.equal(Number.isInteger(parseMoneyToMinor('0.07', 2)), true);
  assert.equal(parseMoneyToMinor('0.07', 2), 7);
});

test('fractional overflow rounds half away from zero (documented rule)', () => {
  assert.equal(parseMoneyToMinor('1234.565', 2), 123457);
  assert.equal(parseMoneyToMinor('1234.564', 2), 123456);
  assert.equal(parseMoneyToMinor('0.5', 0), 1);
  assert.equal(parseMoneyToMinor('-0.5', 0), -1);
  assert.equal(parseMoneyToMinor('0.4', 0), 0);
});

test('invalid input throws an explicit MoneyError, not a silent zero', () => {
  for (const bad of ['', '   ', 'abc', '1.2.3', '--1', '12,34x', null, undefined, Infinity]) {
    assert.throws(() => parseMoneyToMinor(bad, 0), (err) => err instanceof MoneyError, String(bad));
  }
  assert.equal(isValidMoney('abc', 0), false);
  assert.equal(isValidMoney('1234', 0), true);
});

test('formats integers as grouped Persian digits without dividing floats', () => {
  assert.equal(formatMinor(1234567, { scale: 0 }), '۱٬۲۳۴٬۵۶۷');
  assert.equal(formatMinor(-250000, { scale: 0 }), '\u2212۲۵۰٬۰۰۰');
  assert.equal(formatMinor(123456, { scale: 2 }), '۱٬۲۳۴٫۵۶');
  assert.equal(formatMinor(5, { scale: 2 }), '۰٫۰۵');
  assert.equal(formatMinor(1234567, { scale: 0, digits: 'latin' }), '1,234,567');
});

test('round-trips display strings back to the same minor units', () => {
  for (const [minor, scale] of [
    [1234567, 0],
    [-250000, 0],
    [123456, 2],
    [5, 2],
    [100, 1],
  ]) {
    const shown = formatMinor(minor, { scale, digits: 'latin' });
    assert.equal(parseMoneyToMinor(shown, scale), minor, `round-trip failed for ${minor}@${scale}`);
  }
});

test('formatWithCurrency requires and uses the configured code', () => {
  assert.equal(formatWithCurrency(1000, { code: 'IRT', scale: 0, digits: 'latin' }), '1,000 IRT');
  assert.throws(() => formatWithCurrency(1000, { code: '', scale: 0 }), MoneyError);
});

test('sumMinor rejects non-integers and sums exactly', () => {
  assert.equal(sumMinor([100, -30, 7]), 77);
  assert.throws(() => sumMinor([1.5]), MoneyError);
});
