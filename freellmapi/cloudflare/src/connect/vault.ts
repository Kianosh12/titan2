/**
 * Storm Connect — Credential Vault (Phase 1).
 *
 * Credentials are sealed server-side with the Worker's existing AES-256-GCM
 * scheme (`src/crypto.ts`, key material from the `ENCRYPTION_KEY` secret) and
 * only decrypted in memory right before a connector call. Nothing in this
 * module ever writes a plaintext secret: the D1 row holds ciphertext, an IV,
 * a GCM tag and the NAMES of the credential fields.
 *
 * `key_version` on the connection records which master key sealed it, so
 * rotation re-seals one connection at a time without losing data
 * (see `ConnectionStore.rotateVaultKey`).
 */

import { sealKey, unsealKey, type SealedKey } from '../crypto';
import { ConnectError } from './contracts';

/**
 * A prefixed credential only starts at a token boundary: a real token is never
 * glued to a preceding identifier character. Without the boundary,
 * `task-live-connect` matched its own `sk-live-connect` substring and every
 * task id carrying that shape was redacted out of the audit detail.
 */
const TOKEN_START = String.raw`(?<![A-Za-z0-9_-])`;

/** Values that must never appear in stored config, audit details or responses. */
const SECRET_SHAPES = [
  String.raw`BEGIN [A-Z ]*PRIVATE KEY`,
  `${TOKEN_START}sk-[A-Za-z0-9_-]{8,}`,
  `${TOKEN_START}ghp_[A-Za-z0-9]{8,}`,
  `${TOKEN_START}github_pat_[A-Za-z0-9_]{8,}`,
  `${TOKEN_START}xox[baprs]-[A-Za-z0-9-]{8,}`,
  String.raw`\bBearer\s+[A-Za-z0-9._-]{8,}`,
  `${TOKEN_START}AIza[0-9A-Za-z_-]{20,}`,
].join('|');

export const SECRET_LOOKALIKE = new RegExp(SECRET_SHAPES);
/** Same shapes, for replacing every occurrence in one string. */
const SECRET_SHAPES_ALL = new RegExp(SECRET_SHAPES, 'g');

export function looksLikeSecret(value: string): boolean {
  return SECRET_LOOKALIKE.test(value);
}

export interface SealedCredentials {
  /** Credential field names only — safe to store and to show. */
  keys: string[];
  sealed: SealedKey;
}

const MAX_FIELD_NAME = 64;
const MAX_FIELD_VALUE = 8192;

/** Validates a credential map and seals it. Throws rather than storing junk. */
export async function sealCredentials(
  fields: Record<string, string>,
  encryptionKey: string | undefined,
): Promise<SealedCredentials> {
  if (!encryptionKey) {
    throw new ConnectError('vault_unavailable', 'ENCRYPTION_KEY secret is not configured on this Worker', 503);
  }
  const entries = Object.entries(fields);
  if (entries.length === 0) throw new ConnectError('invalid_request', "'credentials' must not be empty", 400);
  if (entries.length > 32) throw new ConnectError('invalid_request', 'at most 32 credential fields are allowed', 400);
  for (const [key, value] of entries) {
    if (!/^[a-z0-9_]{1,64}$/i.test(key) || key.length > MAX_FIELD_NAME) {
      throw new ConnectError('invalid_request', `credential field '${key}' must match [a-z0-9_] (1-64 characters)`, 400);
    }
    if (typeof value !== 'string' || value.length === 0 || value.length > MAX_FIELD_VALUE) {
      throw new ConnectError('invalid_request', `credential field '${key}' must be a non-empty string (max ${MAX_FIELD_VALUE})`, 400);
    }
  }
  const plaintext = JSON.stringify(Object.fromEntries(entries));
  const sealed = await sealKey(plaintext, encryptionKey);
  return { keys: entries.map(([key]) => key).sort(), sealed };
}

export interface SealedCredentialRow {
  credential_encrypted_key: string | null;
  credential_iv: string | null;
  credential_auth_tag: string | null;
}

/** Decrypts one connection's credentials. Never logs or returns the ciphertext. */
export async function openCredentials(
  row: SealedCredentialRow,
  encryptionKey: string | undefined,
): Promise<Record<string, string>> {
  if (!encryptionKey) {
    throw new ConnectError('vault_unavailable', 'ENCRYPTION_KEY secret is not configured on this Worker', 503);
  }
  if (!row.credential_encrypted_key || !row.credential_iv || !row.credential_auth_tag) {
    return {};
  }
  let plaintext: string;
  try {
    plaintext = await unsealKey(
      {
        encrypted_key: row.credential_encrypted_key,
        iv: row.credential_iv,
        auth_tag: row.credential_auth_tag,
      },
      encryptionKey,
    );
  } catch {
    // A wrong/rotated key is a deployment fact, not a client error: fail closed.
    throw new ConnectError('vault_decrypt_failed', 'stored credentials could not be decrypted with the current key', 503);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext);
  } catch {
    throw new ConnectError('vault_decrypt_failed', 'stored credentials are not readable', 503);
  }
  const out: Record<string, string> = {};
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string') out[key] = value;
    }
  }
  return out;
}

/** Rejects a connection config that carries what looks like a secret value. */
const CREDENTIAL_HEADER = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|x-auth-token|x-access-token|x-csrf-token|x-amz-security-token)$/i;

export function assertNoSecretsInConfig(config: Record<string, unknown>, path = 'config'): void {
  for (const [key, value] of Object.entries(config)) {
    if (CREDENTIAL_HEADER.test(key)) {
      throw new ConnectError('invalid_request', `'${path}.${key}' is a credential header; put secrets in 'credentials'`, 400);
    }
    if (typeof value === 'string') {
      if (looksLikeSecret(value)) {
        throw new ConnectError('invalid_request', `'${path}.${key}' looks like a secret; put secrets in 'credentials'`, 400);
      }
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      assertNoSecretsInConfig(value as Record<string, unknown>, `${path}.${key}`);
    }
  }
}

const REDACTED = '[redacted]';

/**
 * Removes secrets from any value that leaves the worker (API response, audit
 * detail, tool result). Two layers: exact known secrets and secret-looking
 * shapes (a connector error that echoes a token).
 */
export function scrubSecrets<T>(value: T, knownSecrets: readonly string[] = []): T {
  return scrub(value, knownSecrets.filter((s) => s.length >= 4)) as T;
}

function scrub(value: unknown, knownSecrets: readonly string[]): unknown {
  if (typeof value === 'string') {
    let out = value;
    for (const secret of knownSecrets) out = out.split(secret).join(REDACTED);
    return out.replace(SECRET_SHAPES_ALL, REDACTED);
  }
  if (Array.isArray(value)) return value.map((item) => scrub(item, knownSecrets));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (/^(access_token|refresh_token|token|secret|password|api_key|apikey|credential|private_key)$/i.test(key)) {
        out[key] = REDACTED;
        continue;
      }
      out[key] = scrub(item, knownSecrets);
    }
    return out;
  }
  return value;
}
