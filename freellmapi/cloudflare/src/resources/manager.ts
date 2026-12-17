/**
 * Resource Manager (Phase 1A) — validated registration, discovery and state
 * tracking for user-authorized resources, persisted on the existing D1
 * database (table `resources` in d1/schema.sql). No parallel store.
 *
 * Contract:
 *  - A descriptor carries a `credential_ref` — the NAME of a secret-store
 *    entry — never a raw secret. Anything that looks like a key is rejected.
 *  - States are honest: `registered` (stored, never exercised), `connected`,
 *    `healthy`, `unhealthy`, `unreachable`, `error`. Nothing reports
 *    `connected`/`healthy` unless a real probe set it.
 *  - `executable` is derived, not stored: a resource is executable only when
 *    its category maps to a real engine that is wired in this deployment.
 *    SSH, Docker, Termux and other not-yet-implemented categories are
 *    prepared-only: they register and discover, but never execute.
 *  - HTTP/web resource hosts feed the SSRF destination allowlist.
 */

export const RESOURCE_CATEGORIES = [
  'http', 'web', 'database', 'kv', 'ssh', 'docker', 'termux', 'api', 'storage', 'custom',
] as const;
export type ResourceCategory = (typeof RESOURCE_CATEGORIES)[number];

/** Categories with a real wired engine today (Phase 1). */
const EXECUTABLE_CATEGORIES: ReadonlySet<ResourceCategory> = new Set(['http', 'web']);

/** Registerable-but-not-executable categories stay explicitly "prepared". */
export function isExecutableCategory(category: ResourceCategory): boolean {
  return EXECUTABLE_CATEGORIES.has(category);
}

export interface ResourceDescriptor {
  id: string;
  category: ResourceCategory;
  name: string;
  endpoint: string;
  credential_ref: string;
  scopes: string[];
  state: 'registered' | 'connected' | 'healthy' | 'unhealthy' | 'unreachable' | 'error';
  executable: boolean;
  prepared_only: boolean;
  created_at?: string;
  updated_at?: string;
}

export class ResourceError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export function rowToDescriptor(row: Record<string, unknown>): ResourceDescriptor {
  const category = row.category as ResourceCategory;
  let scopes: string[] = [];
  try {
    const parsed = JSON.parse(String(row.scopes ?? '[]'));
    if (Array.isArray(parsed)) scopes = parsed.map(String);
  } catch { /* keep empty */ }
  return {
    id: String(row.id),
    category,
    name: String(row.name),
    endpoint: String(row.endpoint ?? ''),
    credential_ref: String(row.credential_ref ?? ''),
    scopes,
    state: row.state as ResourceDescriptor['state'],
    executable: isExecutableCategory(category),
    prepared_only: !isExecutableCategory(category),
    created_at: row.created_at === undefined ? undefined : String(row.created_at),
    updated_at: row.updated_at === undefined ? undefined : String(row.updated_at),
  };
}

/** Endpoints that stay refused even when a user registers the resource. */
function isLinkLocalOrMetadata(host: string): boolean {
  return host === '100.100.100.200' || host === 'metadata.google.internal' || /^169\.254\./.test(host) || /^fe80:/i.test(host) || host === 'fd00:ec2::254';
}

function validateDescriptor(category: ResourceCategory, name: string, endpoint: string, credentialRef: string, scopes: string[]) {
  if (!RESOURCE_CATEGORIES.includes(category)) {
    throw new ResourceError('invalid_resource', `unknown category '${category}'`);
  }
  if (typeof name !== 'string' || name.trim().length === 0 || name.length > 200) {
    throw new ResourceError('invalid_resource', "'name' is required (1-200 characters)");
  }
  if (typeof endpoint !== 'string' || endpoint.length > 2000) {
    throw new ResourceError('invalid_resource', "'endpoint' must be a string of at most 2000 characters");
  }
  if (category === 'http' || category === 'web') {
    if (!/^https?:\/\//i.test(endpoint)) {
      throw new ResourceError('invalid_resource', `category '${category}' requires an http(s) endpoint URL`);
    }
    // Registering a resource IS the user's explicit authorization for that
    // host: a project service on loopback or an RFC1918 address must be
    // registerable — its hostname then feeds the gateway/browser allowlist.
    // Link-local and cloud-metadata endpoints stay blocked even when
    // registered, and ambiguous numeric hosts remain unparseable-and-blocked.
    const reason = destinationTextualReason(endpoint, []);
    if (reason) {
      const host = new URL(endpoint).hostname.toLowerCase().replace(/^\[|\]$/g, '');
      const privateResource = /^blocked (private\/reserved address|internal hostname)/.test(reason);
      if (!privateResource || isLinkLocalOrMetadata(host)) throw new ResourceError('blocked_destination', reason);
    }
  }
  if (SECRET_LOOKALIKE.test(credentialRef)) {
    throw new ResourceError('invalid_resource', "'credential_ref' must name a secret-store entry, not contain a secret value");
  }
  if (!Array.isArray(scopes) || scopes.some((s) => typeof s !== 'string' || s.length > 100)) {
    throw new ResourceError('invalid_resource', "'scopes' must be an array of short strings");
  }
}

export interface ResourceManagerDeps {
  db: D1Database;
}

export async function registerResource(
  { db }: ResourceManagerDeps,
  input: { id?: string; category: string; name: string; endpoint?: string; credential_ref?: string; scopes?: string[] },
): Promise<ResourceDescriptor> {
  const category = input.category as ResourceCategory;
  const name = input.name ?? '';
  const endpoint = input.endpoint ?? '';
  const credentialRef = input.credential_ref ?? '';
  const scopes = input.scopes ?? [];
  validateDescriptor(category, name, endpoint, credentialRef, scopes);
  const id = input.id && input.id.length > 0 ? input.id : `res-${crypto.randomUUID().slice(0, 8)}`;
  if (!ID_RE.test(id)) throw new ResourceError('invalid_resource', `'id' must match ${ID_RE}`);
  await db
    .prepare(
      `INSERT INTO resources (id, category, name, endpoint, credential_ref, scopes, state)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'registered')`,
    )
    .bind(id, category, name, endpoint, credentialRef, JSON.stringify(scopes))
    .run();
  return getRegisteredResource({ db }, id) as Promise<ResourceDescriptor>;
}

export async function getRegisteredResource({ db }: ResourceManagerDeps, id: string): Promise<ResourceDescriptor | null> {
  const row = await db.prepare('SELECT * FROM resources WHERE id = ?1').bind(id).first();
  return row ? rowToDescriptor(row as Record<string, unknown>) : null;
}

export async function listResources({ db }: ResourceManagerDeps, filter?: { category?: string }): Promise<ResourceDescriptor[]> {
  const stmt = filter?.category
    ? db.prepare('SELECT * FROM resources WHERE category = ?1 ORDER BY id LIMIT 500').bind(filter.category)
    : db.prepare('SELECT * FROM resources ORDER BY id LIMIT 500');
  const { results } = await stmt.all();
  return (results ?? []).map((r) => rowToDescriptor(r as Record<string, unknown>));
}

export async function removeResource({ db }: ResourceManagerDeps, id: string): Promise<boolean> {
  const res = await db.prepare('DELETE FROM resources WHERE id = ?1').bind(id).run();
  return (res.meta?.changes ?? 0) > 0;
}

/** Set a liveness state — only a real probe (engine op) may call this. */
export async function markResourceState(
  { db }: ResourceManagerDeps,
  id: string,
  state: ResourceDescriptor['state'],
): Promise<ResourceDescriptor | null> {
  if (!['registered', 'connected', 'healthy', 'unhealthy', 'unreachable', 'error'].includes(state)) {
    throw new ResourceError('invalid_resource', `invalid state '${state}'`);
  }
  await db.prepare("UPDATE resources SET state = ?2, updated_at = datetime('now') WHERE id = ?1").bind(id, state).run();
  return getRegisteredResource({ db }, id);
}

/** Hostnames of registered in-scope http/web resources — feeds the SSRF allowlist. */
export async function allowedResourceHosts({ db }: ResourceManagerDeps): Promise<string[]> {
  const { results } = await db
    .prepare("SELECT endpoint FROM resources WHERE category IN ('http', 'web') LIMIT 500")
    .all<{ endpoint: string }>();
  const hosts: string[] = [];
  for (const r of results ?? []) {
    try {
      hosts.push(new URL(r.endpoint).hostname.toLowerCase());
    } catch { /* skip malformed endpoints */ }
  }
  return hosts;
}

import { destinationTextualReason, DestinationError } from '../tools/destination-policy.mjs';
export { destinationTextualReason, DestinationError };
import { SECRET_LOOKALIKE } from '../connect/vault';
