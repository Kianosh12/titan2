// src/domain/auth.mjs — dashboard authentication: scrypt password hashes + opaque server sessions.
// Nothing here trusts the client: the cookie carries only a random token, never a user id or role.
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const KEY_LEN = 64;
const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8h

export function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 8) {
    throw new Error('password must be at least 8 characters');
  }
  const salt = randomBytes(16).toString('hex');
  const key = scryptSync(password, salt, KEY_LEN).toString('hex');
  return `scrypt$${salt}$${key}`;
}

export function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  const [scheme, salt, keyHex] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !keyHex) return false;
  const expected = Buffer.from(keyHex, 'hex');
  const actual = scryptSync(password, salt, expected.length);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function ensureBootstrapAdmin(db, { username = 'admin', password = 'admin12345' } = {}) {
  const count = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (count > 0) return { created: false };
  if (password.length < 8) throw new Error('bootstrap password must be at least 8 characters');
  db.prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\'))')
    .run(username, hashPassword(password));
  return { created: true, username };
}

export function authenticate(db, username, password) {
  const row = db.prepare('SELECT id, username, password_hash FROM users WHERE username = ?').get(String(username ?? ''));
  // Always run one hash comparison so a missing user and a wrong password cost the same.
  const stored = row?.password_hash ?? `scrypt$${'0'.repeat(32)}$${'0'.repeat(128)}`;
  const ok = verifyPassword(String(password ?? ''), stored);
  return ok && row ? { id: row.id, username: row.username } : null;
}

export function createSession(db, userId, ttlMs = SESSION_TTL_MS) {
  const token = randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + ttlMs).toISOString();
  db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) '
    + "VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'), ?)").run(token, userId, expires);
  return { token, expiresAt: expires, maxAgeSeconds: Math.floor(ttlMs / 1000) };
}

export function sessionUser(db, token) {
  if (!token) return null;
  const row = db.prepare(`SELECT s.token, s.expires_at, u.id, u.username
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`).get(token);
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  return { id: row.id, username: row.username };
}

export function revokeSession(db, token) {
  if (!token) return;
  db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

export function purgeExpiredSessions(db) {
  db.prepare("DELETE FROM sessions WHERE expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')").run();
}
