/**
 * Canonical serialization and digests.
 *
 * An idempotency decision is only meaningful when "the same payload" is decided
 * by bytes, not by property order, whitespace or a caller-provided hash. Every
 * digest in the durable layer is produced here.
 */

/** JSON with lexicographically sorted object keys, no whitespace and no undefined. */
export function canonicalJson(value: unknown): string {
  return writeCanonical(value, new Set<object>());
}

function writeCanonical(value: unknown, seen: Set<object>): string {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'number') {
    if (!Number.isFinite(value as number)) throw new Error('canonicalJson: non-finite number');
    return JSON.stringify(value);
  }
  if (type === 'boolean' || type === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new Error('canonicalJson: cyclic structure');
    seen.add(value);
    const body = value.map((entry) => (entry === undefined ? 'null' : writeCanonical(entry, seen))).join(',');
    seen.delete(value);
    return `[${body}]`;
  }
  if (type === 'object') {
    const record = value as Record<string, unknown>;
    if (seen.has(record)) throw new Error('canonicalJson: cyclic structure');
    seen.add(record);
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    const body = keys.map((key) => `${JSON.stringify(key)}:${writeCanonical(record[key], seen)}`).join(',');
    seen.delete(record);
    return `{${body}}`;
  }
  throw new Error(`canonicalJson: unsupported value of type ${type}`);
}

const encoder = new TextEncoder();

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function digestOf(value: unknown): Promise<string> {
  return sha256Hex(canonicalJson(value));
}

/**
 * The M1/M2.0 logical operation key: SHA-256 over the four stable coordinates.
 * It never includes an invocation token, a commit token or a worker identity,
 * so a retry or a recovery lands on the same key.
 */
export async function logicalOperationKey(input: {
  mission_id: string;
  plan_version: number;
  unit_index: number;
  stage_id: string;
}): Promise<string> {
  return digestOf([input.mission_id, input.plan_version, input.unit_index, input.stage_id]);
}
