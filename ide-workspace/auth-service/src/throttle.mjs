/**
 * Failed-attempt throttling.
 *
 * Two independent dimensions are counted for every failed login, with different
 * budgets on purpose:
 *
 *   id:<normalized email>   5 failures / 15 min  - stops a targeted attack on one account
 *   ip:<client address>    25 failures / 15 min  - stops a spray across many accounts
 *                                               without locking out a shared NAT
 *
 * Keys are built from the *normalized* identifier, so changing letter case or
 * adding surrounding whitespace does not reset the counter. The client address is
 * taken from the socket only - X-Forwarded-For is never trusted here, because a
 * client-controlled header would make the per-client limit trivially bypassable.
 */

export const THROTTLE_DEFAULTS = Object.freeze({
  identifierLimit: 5,
  clientLimit: 25,
  windowMs: 15 * 60 * 1000,
  retryAfterMinSeconds: 1,
});

/** Backwards-compatible alias: the per-account threshold an operator documents. */
export const IDENTIFIER_LIMIT = THROTTLE_DEFAULTS.identifierLimit;

export const identifierKey = (normalizedEmail) => `id:${normalizedEmail}`;
export const clientKey = (clientIp) => `ip:${clientIp}`;

export class Throttle {
  #entries = new Map();
  #opts;

  constructor(opts = {}) {
    this.#opts = { ...THROTTLE_DEFAULTS, ...opts };
  }

  get options() {
    return { ...this.#opts };
  }

  /** Buckets for one login attempt: one per identifier, one per client. */
  buckets(normalizedEmail, clientIp) {
    return [
      { key: identifierKey(normalizedEmail), limit: this.#opts.identifierLimit, scope: 'identifier' },
      { key: clientKey(clientIp), limit: this.#opts.clientLimit, scope: 'client' },
    ];
  }

  #live(key, now) {
    const entry = this.#entries.get(key);
    if (!entry) return null;
    if (now - entry.firstAt >= this.#opts.windowMs) {
      this.#entries.delete(key);
      return null;
    }
    return entry;
  }

  /** @returns {{blocked: boolean, retryAfter: number, key: string|null, scope: string|null}} */
  status(buckets, now = Date.now()) {
    for (const bucket of buckets) {
      const entry = this.#live(bucket.key, now);
      if (entry && entry.count >= bucket.limit) {
        const remainingMs = entry.firstAt + this.#opts.windowMs - now;
        const retryAfter = Math.max(this.#opts.retryAfterMinSeconds, Math.ceil(remainingMs / 1000));
        return { blocked: true, retryAfter, key: bucket.key, scope: bucket.scope ?? null };
      }
    }
    return { blocked: false, retryAfter: 0, key: null, scope: null };
  }

  recordFailure(buckets, now = Date.now()) {
    for (const bucket of buckets) {
      const entry = this.#live(bucket.key, now);
      if (entry) {
        entry.count += 1;
        entry.lastAt = now;
      } else {
        this.#entries.set(bucket.key, { count: 1, firstAt: now, lastAt: now });
      }
    }
  }

  reset(keys) {
    for (const key of keys) this.#entries.delete(key);
  }

  attempts(key, now = Date.now()) {
    const entry = this.#live(key, now);
    return entry ? entry.count : 0;
  }

  clear() {
    this.#entries.clear();
  }
}
