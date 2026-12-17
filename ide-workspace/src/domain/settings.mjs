// src/domain/settings.mjs — configurable currency settings (D2).
// The currency code and minor-unit scale are data, never literals in presentation code.
import { MoneyError } from './money.mjs';

export const CURRENCY_KEY = 'currency';
export const DEFAULT_CURRENCY = { code: 'IRT', scale: 0 };

function nowIso() {
  return new Date().toISOString();
}

export function getSetting(db, key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (!row) return null;
  try {
    return JSON.parse(row.value);
  } catch {
    return null;
  }
}

export function putSetting(db, key, value) {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, JSON.stringify(value), nowIso());
  return value;
}

/** Validated currency settings; falls back to the documented default when unset. */
export function getCurrency(db) {
  const stored = getSetting(db, CURRENCY_KEY);
  if (!stored) return { ...DEFAULT_CURRENCY };
  const code = String(stored.code ?? '').toUpperCase();
  const scale = Number(stored.scale);
  if (!/^[A-Z]{3,5}$/.test(code)) {
    throw new MoneyError('INVALID_CURRENCY', `currency code must be 3-5 letters, received ${stored.code}`);
  }
  if (!Number.isInteger(scale) || scale < 0 || scale > 4) {
    throw new MoneyError('INVALID_SCALE', `currency scale must be 0..4, received ${stored.scale}`);
  }
  return { code, scale };
}

/** Persist a new currency. Stored minor-unit values are untouched by design. */
export function setCurrency(db, { code, scale }) {
  const normalized = { code: String(code ?? '').toUpperCase(), scale: Number(scale) };
  if (!/^[A-Z]{3,5}$/.test(normalized.code)) {
    throw new MoneyError('INVALID_CURRENCY', 'currency code must be 3-5 letters');
  }
  if (!Number.isInteger(normalized.scale) || normalized.scale < 0 || normalized.scale > 4) {
    throw new MoneyError('INVALID_SCALE', 'currency scale must be an integer 0..4');
  }
  return putSetting(db, CURRENCY_KEY, normalized);
}
