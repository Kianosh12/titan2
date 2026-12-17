/**
 * Password hashing: memory-hard KDF with a unique 128-bit salt per user.
 *
 * Why scrypt and not Argon2id: Argon2id requires a native addon, and this
 * service is deliberately dependency-light (an empty devDependency tree means
 * no supply-chain surface and nothing to compile in the sandbox). scrypt is an
 * OWASP-recommended memory-hard KDF; the parameters below are chosen so that a
 * single verification costs ~32 MiB and tens of milliseconds, which is the same
 * order of work Argon2id (m=32MiB, t=3) is tuned for.
 *
 * Stored format (self-describing, so parameters can be raised later and old
 * hashes still verify):
 *   scrypt$<N>$<r>$<p>$<base64 salt>$<base64 derived key>
 */
import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);

export const KDF_ID = 'scrypt';

export const SCRYPT_PARAMS = Object.freeze({
  N: 32768,          // 2^15 CPU/memory cost
  r: 8,              // block size
  p: 1,              // parallelism
  keylen: 64,        // 512-bit derived key
  saltBytes: 16,     // 128-bit per-user salt
  maxmem: 134217728, // 128 MiB ceiling; 128*N*r = 32 MiB actual usage
});

function assertPassword(password) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new TypeError('password must be a non-empty string');
  }
}

/** Hash a password into the self-describing encoded form. */
export async function hashPassword(password, params = SCRYPT_PARAMS) {
  assertPassword(password);
  const salt = randomBytes(params.saltBytes);
  const derived = await scrypt(password.normalize('NFKC'), salt, params.keylen, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: params.maxmem,
  });
  return [
    KDF_ID,
    params.N,
    params.r,
    params.p,
    salt.toString('base64'),
    derived.toString('base64'),
  ].join('$');
}

/** Parse an encoded hash back into its parameters. Returns null when malformed. */
export function parseHash(encoded) {
  if (typeof encoded !== 'string') return null;
  const parts = encoded.split('$');
  if (parts.length !== 6 || parts[0] !== KDF_ID) return null;
  const [, N, r, p, saltB64, hashB64] = parts;
  const Nn = Number.parseInt(N, 10);
  const rn = Number.parseInt(r, 10);
  const pn = Number.parseInt(p, 10);
  if (!Number.isInteger(Nn) || !Number.isInteger(rn) || !Number.isInteger(pn)) return null;
  const salt = Buffer.from(saltB64, 'base64');
  const hash = Buffer.from(hashB64, 'base64');
  if (salt.length === 0 || hash.length === 0) return null;
  return { N: Nn, r: rn, p: pn, salt, hash };
}

/** Constant-time verification of a candidate password against an encoded hash. */
export async function verifyPassword(password, encoded) {
  const parsed = parseHash(encoded);
  if (!parsed) return false;
  if (typeof password !== 'string' || password.length === 0) return false;
  const derived = await scrypt(password.normalize('NFKC'), parsed.salt, parsed.hash.length, {
    N: parsed.N,
    r: parsed.r,
    p: parsed.p,
    maxmem: SCRYPT_PARAMS.maxmem,
  });
  if (derived.length !== parsed.hash.length) return false;
  return timingSafeEqual(derived, parsed.hash);
}

let dummyHash = null;

/** Counters exposed so tests can prove the unknown-identifier path still does KDF work. */
export const kdfStats = {
  dummyVerifications: 0,
  verifications: 0,
};

/** Build (once) a throwaway hash so "no such user" costs the same as "wrong password". */
export async function initDummyHash() {
  if (dummyHash === null) {
    dummyHash = await hashPassword(randomBytes(24).toString('hex'));
  }
  return dummyHash;
}

export function resetKdfStats() {
  kdfStats.dummyVerifications = 0;
  kdfStats.verifications = 0;
}

/**
 * Perform a real KDF verification for a subject that does not exist.
 * The result is always false; the point is the executed work and the counter.
 */
export async function verifyDummy(password) {
  const subject = typeof password === 'string' && password.length > 0 ? password : randomBytes(8).toString('hex');
  const encoded = await initDummyHash();
  kdfStats.dummyVerifications += 1;
  return verifyPassword(subject, encoded);
}
