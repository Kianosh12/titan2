/**
 * Watchdog helpers: bounded waits, error text and secret redaction.
 *
 * Every log line and every status detail goes through createRedactor() first:
 * the watchdog knows values it must never print (bridge token, API keys), and
 * it also strips the usual token shapes even when they came from a child
 * process error message.
 */

export const DEFAULT_TIMEOUT_MS = 8_000;

export function withTimeout(promise, ms, label = 'operation') {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function errorText(err) {
  if (err == null) return 'unknown error';
  if (typeof err === 'string') return err;
  const message = typeof err.message === 'string' ? err.message : String(err);
  const code = err.code ? ` (${err.code})` : '';
  return `${message}${code}`.trim();
}

const SECRET_PATTERNS = [
  /(bearer\s+)[^\s"',;]+/gi,
  /(token["'\s:=]+)[^\s"',;&]+/gi,
  /(api[_-]?key["'\s:=]+)[^\s"',;&]+/gi,
  /(password["'\s:=]+)[^\s"',;&]+/gi,
  /\b[A-Za-z0-9_-]{32,}\b/g,
];

/**
 * @param {Array<string|undefined|null>} secrets exact values to erase
 * @returns {(text: string) => string}
 */
export function createRedactor(secrets = []) {
  const known = secrets.filter((value) => typeof value === 'string' && value.length >= 6);
  return (text) => {
    let out = String(text ?? '');
    for (const secret of known) out = out.split(secret).join('[redacted]');
    for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, (match, prefix) => `${prefix ?? ''}[redacted]`);
    return out;
  };
}

/** Small ring buffer used for the status snapshot. */
export function createRing(limit) {
  const items = [];
  return {
    push(item) {
      items.push(item);
      while (items.length > limit) items.shift();
      return item;
    },
    toArray() {
      return items.slice();
    },
    get size() {
      return items.length;
    },
  };
}
