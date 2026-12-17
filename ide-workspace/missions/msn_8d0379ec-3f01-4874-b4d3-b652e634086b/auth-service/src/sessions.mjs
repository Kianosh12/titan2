/**
 * Server-side sessions.
 *
 * The cookie carries an opaque 256-bit random token; nothing about the user is
 * encoded in it, so it cannot be read client-side even if the HttpOnly flag were
 * lost. Sessions live in the server store, which is what makes logout and
 * rotation actually revoke access (a stateless token could not).
 *
 * Rotation: issuing a session after authentication always deletes the token the
 * browser presented, so a pre-login (fixated) token can never become an
 * authenticated session.
 */
import { randomBytes } from 'node:crypto';

export const SESSION_DEFAULTS = Object.freeze({
  cookieName: 'sid',
  idleMs: 30 * 60 * 1000,
  absoluteMs: 8 * 60 * 60 * 1000,
});

export class SessionStore {
  #sessions = new Map();
  #opts;

  constructor(opts = {}) {
    this.#opts = { ...SESSION_DEFAULTS, ...opts };
  }

  get options() {
    return { ...this.#opts };
  }

  issue(email, now = Date.now()) {
    const token = randomBytes(32).toString('base64url');
    this.#sessions.set(token, { email, createdAt: now, lastSeen: now });
    return token;
  }

  /** Delete whatever token was presented, then mint a fresh one. */
  rotate(presentedToken, email, now = Date.now()) {
    if (presentedToken) this.#sessions.delete(presentedToken);
    return this.issue(email, now);
  }

  get(token, now = Date.now()) {
    if (typeof token !== 'string' || token.length === 0) return null;
    const session = this.#sessions.get(token);
    if (!session) return null;
    if (now - session.lastSeen > this.#opts.idleMs || now - session.createdAt > this.#opts.absoluteMs) {
      this.#sessions.delete(token);
      return null;
    }
    session.lastSeen = now;
    return session;
  }

  revoke(token) {
    if (typeof token === 'string' && token.length > 0) this.#sessions.delete(token);
  }

  get size() {
    return this.#sessions.size;
  }
}

/** Parse one cookie value out of a Cookie header. */
export function readCookie(cookieHeader, name) {
  if (typeof cookieHeader !== 'string' || cookieHeader.length === 0) return null;
  for (const part of cookieHeader.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    if (key !== name) continue;
    const value = part.slice(index + 1).trim();
    return value.length === 0 ? null : value;
  }
  return null;
}

/** Serialize the session cookie. Secure is added only when the request arrived over TLS. */
export function serializeSessionCookie({ name, token, maxAgeSeconds, secure }) {
  const parts = [
    `${name}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function serializeClearedCookie({ name, secure }) {
  const parts = [`${name}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}
