// format.js — display formatting. Money arrives as integer minor units and is never
// converted to a float for arithmetic: the integer part and the fraction part are
// produced separately from the integer, so no rounding drift can enter the UI.

let currency = { code: '', scale: 0 };

export function setCurrency(next) {
  if (!next || typeof next.code !== 'string') return;
  const scale = Number(next.scale);
  currency = { code: next.code, scale: Number.isInteger(scale) && scale >= 0 ? scale : 0 };
}

export function getCurrency() {
  return { ...currency };
}

export function requireCurrency() {
  if (!currency.code) throw new Error('currency is not loaded yet');
  return { ...currency };
}

const PERSIAN_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];

export function toPersianDigits(input) {
  return String(input).replace(/\d/g, (digit) => PERSIAN_DIGITS[Number(digit)]);
}

function groupThousands(integerDigits) {
  return integerDigits.replace(/\B(?=(\d{3})+(?!\d))/g, '٬');
}

/**
 * Format integer minor units as a localised amount, e.g. 1250000 at scale 0
 * renders "۱٬۲۵۰٬۰۰۰". Returns a string; never a number.
 */
export function formatMinor(minor, { withCode = false, sign = 'auto' } = {}) {
  if (!Number.isInteger(minor)) return '';
  const { scale } = requireCurrency();
  const negative = minor < 0;
  const absolute = Math.abs(minor);
  const divisor = 10 ** scale;
  const whole = Math.floor(absolute / divisor);
  const fraction = absolute % divisor;

  let text = groupThousands(toPersianDigits(String(whole)));
  if (scale > 0) {
    const fractionDigits = String(fraction).padStart(scale, '0');
    text += `٫${toPersianDigits(fractionDigits)}`;
  }

  let prefix = '';
  if (negative && sign !== 'never') prefix = '−';
  else if (!negative && sign === 'always') prefix = '+';

  return withCode ? `${prefix}${text} ${currency.code}` : `${prefix}${text}`;
}

export function formatCount(value) {
  if (!Number.isInteger(value)) return '';
  return toPersianDigits(groupThousands(String(value)));
}

const dateFormatter = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
});

const shortDateFormatter = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
  year: '2-digit',
  month: '2-digit',
  day: '2-digit',
});

const monthFormatter = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
  year: 'numeric',
  month: 'long',
});

function parseDateOnly(iso) {
  if (typeof iso !== 'string' || iso.length < 10) return null;
  const date = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** ISO date (YYYY-MM-DD) → Persian calendar date. Returns '' for missing input. */
export function formatDate(iso) {
  const date = parseDateOnly(iso);
  return date ? dateFormatter.format(date) : '';
}

/** ISO date → compact Persian date used in dense table cells. */
export function formatShortDate(iso) {
  const date = parseDateOnly(iso);
  return date ? shortDateFormatter.format(date) : '';
}

/** 'YYYY-MM' bucket key → Persian month label. */
export function formatMonth(key) {
  if (typeof key !== 'string' || key.length < 7) return key ?? '';
  const date = parseDateOnly(`${key}-01`);
  return date ? monthFormatter.format(date) : key;
}

/** Token/status → Persian label, never invented for unknown values. */
const STATUS_LABELS = {
  unpaid: 'پرداخت‌نشده',
  partially_paid: 'پرداخت جزئی',
  paid: 'پرداخت‌شده',
  void: 'ابطال‌شده',
  posted: 'ثبت‌شده',
  income: 'درآمد',
  expense: 'هزینه',
  transfer: 'انتقال',
  customer: 'مشتری',
  supplier: 'تأمین‌کننده',
};

export function label(value) {
  const key = String(value ?? '');
  return STATUS_LABELS[key] ?? key;
}

export function pluralTransactions(count) {
  return `${formatCount(count)} تراکنش`;
}
