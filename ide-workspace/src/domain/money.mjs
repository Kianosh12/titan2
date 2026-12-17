// src/domain/money.mjs — THE single money boundary (D1).
//
// Stored and computed money is an integer number of minor units. This module is the only place
// where a human string becomes an integer and where an integer becomes a display string.
// No floating-point arithmetic is used anywhere in this file: parsing works on digit strings and
// BigInt, formatting works on digit strings.

export class MoneyError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'MoneyError';
    this.code = code;
  }
}

const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const GROUP_SEPARATORS = /[,٬،\u00a0\u202f\u2009'\s]/g;

/** Map Persian/Arabic-Indic digits to ASCII digits. */
export function normalizeDigits(input) {
  let out = '';
  for (const ch of String(input)) {
    const p = PERSIAN_DIGITS.indexOf(ch);
    if (p >= 0) {
      out += String(p);
      continue;
    }
    const a = ARABIC_DIGITS.indexOf(ch);
    out += a >= 0 ? String(a) : ch;
  }
  return out;
}

export function assertScale(scale) {
  if (!Number.isInteger(scale) || scale < 0 || scale > 4) {
    throw new MoneyError('INVALID_SCALE', `currency scale must be an integer 0..4, received ${scale}`);
  }
  return scale;
}

/**
 * Parse a human-entered amount into integer minor units.
 *
 * Accepted: ASCII or Persian/Arabic-Indic digits, thousands separators ("," "٬" "،" spaces),
 * a leading "+"/"-" (also U+2212), and a fractional part with "." or "٫".
 * Rounding rule (documented, deterministic): when the input has more fractional digits than the
 * currency scale, round HALF AWAY FROM ZERO on the first dropped digit. Example at scale 2:
 * "1234.565" -> 123457, "-0.005" -> -1, "0.004" -> 0.
 * Invalid input throws MoneyError with code INVALID_AMOUNT rather than being coerced to 0.
 */
export function parseMoneyToMinor(input, scale) {
  assertScale(scale);
  if (typeof input !== 'string' && typeof input !== 'number') {
    throw new MoneyError('INVALID_AMOUNT', 'amount must be a string or number');
  }
  if (typeof input === 'number' && !Number.isFinite(input)) {
    throw new MoneyError('INVALID_AMOUNT', 'amount must be finite');
  }

  const raw = normalizeDigits(input).trim();
  if (raw === '') throw new MoneyError('INVALID_AMOUNT', 'amount is empty');

  const cleaned = raw.replace(GROUP_SEPARATORS, '').replace(/\u2212/g, '-');
  const m = /^([+-]?)(\d*)(?:[.٫](\d*))?$/.exec(cleaned);
  if (!m) throw new MoneyError('INVALID_AMOUNT', `amount is not numeric: ${raw}`);
  if ((m[2] ?? '') === '' && (m[3] ?? '') === '') {
    throw new MoneyError('INVALID_AMOUNT', `amount has no digits: ${raw}`);
  }

  const negative = m[1] === '-';
  const whole = m[2] ?? '';
  const frac = m[3] ?? '';

  let fracPadded = frac.slice(0, scale).padEnd(scale, '0');
  const dropped = frac.slice(scale);
  let roundUp = false;
  if (dropped.length > 0 && Number(dropped[0]) >= 5) roundUp = true;

  const wholeMinor = BigInt(whole === '' ? '0' : whole) * 10n ** BigInt(scale);
  const fracMinor = BigInt(fracPadded === '' ? '0' : fracPadded);
  let minor = wholeMinor + fracMinor + (roundUp ? 1n : 0n);
  if (negative) minor = -minor;

  if (minor > BigInt(Number.MAX_SAFE_INTEGER) || minor < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new MoneyError('AMOUNT_OUT_OF_RANGE', 'amount exceeds safe integer range');
  }
  return Number(minor);
}

/** True when the string can be parsed at this scale. */
export function isValidMoney(input, scale) {
  try {
    parseMoneyToMinor(input, scale);
    return true;
  } catch {
    return false;
  }
}

function groupDigits(digits, separator) {
  let out = '';
  for (let i = 0; i < digits.length; i += 1) {
    if (i > 0 && (digits.length - i) % 3 === 0) out += separator;
    out += digits[i];
  }
  return out;
}

/**
 * Format integer minor units for display. Integer-only: splits digits, never divides floats.
 * options: { scale, group='٬', decimal='٫', digits='persian'|'latin' }
 */
export function formatMinor(minor, { scale, group, decimal, digits = 'persian' } = {}) {
  assertScale(scale);
  // Separators follow the digit style unless explicitly overridden.
  const groupSep = group ?? (digits === 'latin' ? ',' : '٬');
  const decimalSep = decimal ?? (digits === 'latin' ? '.' : '٫');
  if (!Number.isInteger(minor)) {
    throw new MoneyError('INVALID_AMOUNT', `minor units must be an integer, received ${minor}`);
  }
  const negative = minor < 0;
  const abs = Math.abs(minor);
  const s = String(abs);
  const whole = scale === 0 ? s : s.slice(0, s.length - scale).padStart(1, '0');
  const frac = scale === 0 ? '' : s.slice(s.length - scale).padStart(scale, '0');
  let text = groupDigits(whole, groupSep) + (scale === 0 ? '' : decimalSep + frac);
  if (digits === 'persian') text = text.replace(/[0-9]/g, (d) => PERSIAN_DIGITS[Number(d)]);
  return negative ? `\u2212${text}` : text;
}

/** Format with the currency code appended, e.g. "۱٬۲۳۴٬۵۶۷ IRT". */
export function formatWithCurrency(minor, { code, scale, ...opts } = {}) {
  if (typeof code !== 'string' || code.trim() === '') {
    throw new MoneyError('INVALID_CURRENCY', 'currency code is required to format money');
  }
  return `${formatMinor(minor, { scale, ...opts })} ${code}`;
}

/** Sum minor units defensively (integer check per element, no coercion). */
export function sumMinor(values) {
  let total = 0;
  for (const v of values) {
    if (!Number.isInteger(v)) throw new MoneyError('INVALID_AMOUNT', `non-integer minor units: ${v}`);
    total += v;
    if (!Number.isSafeInteger(total)) throw new MoneyError('AMOUNT_OUT_OF_RANGE', 'sum exceeds safe range');
  }
  return total;
}
