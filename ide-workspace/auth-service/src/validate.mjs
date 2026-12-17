/**
 * Server-side validation and normalization.
 *
 * Every rule here is enforced on the server: the HTML pages are a convenience,
 * never a control. Field errors are returned per field so the UI can render
 * them, and they never reveal whether an account exists (existence is only
 * relevant on login, where the credential failure is deliberately uniform).
 */

export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;
export const EMAIL_MAX = 254;

/* Deliberately conservative: one @, a dotted domain, no whitespace. */
const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/**
 * Canonical form of an identifier: NFKC, trimmed, lower-cased.
 * Uniqueness and throttle counters are keyed on this value, so
 * "User@Example.com " and "user@example.com" are the same account.
 */
export function normalizeEmail(raw) {
  if (typeof raw !== 'string') return null;
  const normalized = raw.normalize('NFKC').trim().toLowerCase();
  return normalized.length === 0 ? null : normalized;
}

export function isEmail(value) {
  return typeof value === 'string' && value.length <= EMAIL_MAX && EMAIL_RE.test(value);
}

function readField(body, name) {
  if (body && typeof body === 'object' && !Array.isArray(body)) return body[name];
  return undefined;
}

function validateEmailField(body, fields) {
  const raw = readField(body, 'email');
  if (raw === undefined || raw === null || raw === '') {
    fields.email = 'email is required';
    return null;
  }
  if (typeof raw !== 'string') {
    fields.email = 'email must be a string';
    return null;
  }
  const normalized = normalizeEmail(raw);
  if (!normalized || !isEmail(normalized)) {
    fields.email = `email must be a valid address of at most ${EMAIL_MAX} characters`;
    return null;
  }
  return normalized;
}

function validatePasswordField(body, fields, { enforcePolicy }) {
  const raw = readField(body, 'password');
  if (raw === undefined || raw === null || raw === '') {
    fields.password = 'password is required';
    return null;
  }
  if (typeof raw !== 'string') {
    fields.password = 'password must be a string';
    return null;
  }
  if (!enforcePolicy) return raw; // login: only presence is required
  if (raw.length < PASSWORD_MIN) {
    fields.password = `password must be at least ${PASSWORD_MIN} characters`;
    return null;
  }
  if (raw.length > PASSWORD_MAX) {
    fields.password = `password must be at most ${PASSWORD_MAX} characters`;
    return null;
  }
  return raw;
}

/**
 * @returns {{ok: boolean, values: {email: string|null, password: string|null}, fields: Record<string,string>}}
 */
export function validateRegistration(body) {
  const fields = {};
  const email = validateEmailField(body, fields);
  const password = validatePasswordField(body, fields, { enforcePolicy: true });
  return { ok: Object.keys(fields).length === 0, values: { email, password }, fields };
}

/** Login uses the same identifier rules but no password *policy* (never leak policy on login). */
export function validateLogin(body) {
  const fields = {};
  const email = validateEmailField(body, fields);
  const password = validatePasswordField(body, fields, { enforcePolicy: false });
  return { ok: Object.keys(fields).length === 0, values: { email, password }, fields };
}
