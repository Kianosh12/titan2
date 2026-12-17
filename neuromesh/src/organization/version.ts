/**
 * Organization versions: identity, validation and resolution.
 *
 * Stage 5 evolves the organization, so a mission must name *which* organization
 * it ran with. A version is a pin, not a second catalog: it carries the identity
 * of the canonical 11-team / 119-specialty structure (`TEAMS`, `SPECIALTIES`)
 * plus the digest of the document that was activated. This module is pure —
 * canonical JSON plus SHA-256 over Web Crypto — so the Worker resolves and a
 * test run resolves with the same code.
 *
 * Nothing here reads storage. The Worker's D1 store
 * (`src/neuromesh/organization-version.ts`) passes the active pointer and the
 * stored row; a snapshot that is unreadable, from another schema, shaped
 * differently from the canonical organization or whose bytes no longer hash to
 * the recorded digest never resolves. It degrades to the canonical version and
 * the reason travels with it, so a mission records *why* it ran canonical.
 */
import { digestOf } from '../durable/canonical.js';
import { TEAMS, teamSpec } from '../engineering-org/teams.js';
import { EXPECTED_SPECIALTY_COUNT, SPECIALTIES } from '../engineering-org/specialties/index.js';
import type { TeamKey } from '../engineering-org/types.js';

/** Bump when the pinned document's shape changes; older snapshots then degrade. */
export const ORGANIZATION_VERSION_SCHEMA = 1;

/** The canonical organization is revision 0: nothing was activated over it. */
export const CANONICAL_ORGANIZATION_REVISION = 0;

export type OrganizationVersionSource = 'canonical' | 'persisted';

/**
 * Why a resolution fell back to the canonical organization. Every reason is a
 * refusal, never a repair: the rejected bytes are not used.
 */
export type OrganizationFallbackReason =
  | 'no_active_version'
  | 'snapshot_missing'
  | 'snapshot_unreadable'
  | 'schema_incompatible'
  | 'shape_mismatch'
  | 'digest_mismatch'
  | 'identity_mismatch';

export interface OrganizationShape {
  /** Canonical team keys, sorted. */
  teams: TeamKey[];
  specialty_count: number;
  /** Specialty ids, sorted, so a swap inside one team is caught too. */
  specialty_ids: string[];
}

export interface OrganizationVersion {
  version_id: string;
  revision: number;
  source: OrganizationVersionSource;
  schema_version: number;
  digest: string;
  shape: OrganizationShape;
  activated_at: string | null;
}

/** The active-version pointer row (`neuromesh_organization_active`). */
export interface ActiveOrganizationPointer {
  version_id: string;
  revision: number;
}

/** A stored version row, already read out of D1. `payload` is parsed JSON. */
export interface StoredOrganizationVersion {
  version_id: string;
  revision: number;
  source: OrganizationVersionSource;
  schema_version: number;
  digest: string;
  payload: unknown;
  activated_at: string;
}

export interface OrganizationFallback {
  reason: OrganizationFallbackReason;
  detail: string;
  rejected_version_id: string | null;
}

export interface OrganizationVersionResolution {
  version: OrganizationVersion;
  /** `null` only when the resolved snapshot (or the canonical baseline) is active. */
  fallback: OrganizationFallback | null;
}

export class OrganizationVersionError extends Error {
  constructor(
    readonly code: 'invalid_request' | 'shape_mismatch' | 'revision_conflict',
    message: string,
  ) {
    super(message);
    this.name = 'OrganizationVersionError';
  }
}

const DOMAIN_TO_KEY = new Map(TEAMS.map((team) => [team.domain, team.key]));

/**
 * The canonical shape, read from the authored structure rather than copied:
 * a change in `TEAMS`/`SPECIALTIES` changes the shape and therefore every
 * version id derived from it.
 */
export function canonicalOrganizationShape(): OrganizationShape {
  const teams = [...new Set(SPECIALTIES.map((profile) => profile.team))].sort() as TeamKey[];
  return {
    teams,
    specialty_count: SPECIALTIES.length,
    specialty_ids: SPECIALTIES.map((profile) => profile.id).sort(),
  };
}

/**
 * The shape a pinned organization document describes, or a typed refusal.
 *
 * The document is the stored organization (`OrganizationDocument` in the
 * Worker): units carrying teams that name a canonical domain. Only the shape is
 * derived here — enabled flags, routes and analysis levels stay in the payload
 * and in its digest.
 */
export function organizationShapeOf(payload: unknown): OrganizationShape {
  const document = asRecord(payload);
  if (!document || !Array.isArray(document.units)) {
    throw new OrganizationVersionError('invalid_request', 'the pinned organization must be an object with a units array');
  }
  const keys: TeamKey[] = [];
  for (const unit of document.units) {
    const record = asRecord(unit);
    if (!record || !Array.isArray(record.teams)) {
      throw new OrganizationVersionError('invalid_request', 'every pinned unit must carry a teams array');
    }
    for (const team of record.teams) {
      const entry = asRecord(team);
      if (!entry || typeof entry.domain !== 'string') {
        throw new OrganizationVersionError('invalid_request', 'every pinned team must carry a domain');
      }
      const key = DOMAIN_TO_KEY.get(entry.domain);
      if (!key) throw new OrganizationVersionError('invalid_request', `unknown team domain "${entry.domain}"`);
      keys.push(key);
    }
  }
  const teams = [...new Set(keys)].sort() as TeamKey[];
  return {
    teams,
    specialty_count: SPECIALTIES.length,
    specialty_ids: SPECIALTIES.map((profile) => profile.id).sort(),
  };
}

/** The canonical organization as a version: revision 0, source `canonical`. */
export async function canonicalOrganizationVersion(): Promise<OrganizationVersion> {
  const shape = canonicalOrganizationShape();
  const digest = await digestOf(canonicalPayload(shape));
  return {
    version_id: await organizationVersionId({ revision: CANONICAL_ORGANIZATION_REVISION, source: 'canonical', digest }),
    revision: CANONICAL_ORGANIZATION_REVISION,
    source: 'canonical',
    schema_version: ORGANIZATION_VERSION_SCHEMA,
    digest,
    shape,
    activated_at: null,
  };
}

/** `sha256` over the canonical JSON of the pinned bytes: the version's content. */
export function organizationDigest(payload: unknown): Promise<string> {
  return digestOf(payload);
}

/**
 * Deterministic version id: the same document at the same revision yields the
 * same id, so a retried activation inserts once instead of minting a duplicate.
 */
export async function organizationVersionId(input: {
  revision: number;
  source: OrganizationVersionSource;
  digest: string;
}): Promise<string> {
  const digest = await digestOf({
    namespace: 'neuromesh.organization.version',
    schema_version: ORGANIZATION_VERSION_SCHEMA,
    revision: input.revision,
    source: input.source,
    digest: input.digest,
  });
  return `orgv_${digest.slice(0, 32)}`;
}

/** True when the shape is exactly the canonical 11-team / 119-specialty one. */
export function isCanonicalShape(shape: OrganizationShape): boolean {
  const canonical = canonicalOrganizationShape();
  return shape.specialty_count === EXPECTED_SPECIALTY_COUNT
    && shape.teams.length === canonical.teams.length
    && shape.teams.every((team, index) => team === canonical.teams[index])
    && shape.specialty_ids.length === canonical.specialty_ids.length
    && shape.specialty_ids.every((id, index) => id === canonical.specialty_ids[index]);
}

/**
 * Resolve the active organization.
 *
 * Every refusal resolves to the canonical version with a reason attached; the
 * caller records the reason instead of guessing why the snapshot did not apply.
 */
export async function resolveOrganizationVersion(input: {
  pointer: ActiveOrganizationPointer | null;
  stored: StoredOrganizationVersion | null;
}): Promise<OrganizationVersionResolution> {
  const { pointer, stored } = input;
  if (!pointer || pointer.revision <= CANONICAL_ORGANIZATION_REVISION) {
    return canonicalResolution('no_active_version', 'no organization version is active', null);
  }
  if (!stored) {
    return canonicalResolution(
      'snapshot_missing',
      `the active pointer names ${pointer.version_id}, which has no stored row`,
      pointer.version_id,
    );
  }
  if (stored.schema_version !== ORGANIZATION_VERSION_SCHEMA) {
    return canonicalResolution(
      'schema_incompatible',
      `snapshot schema ${stored.schema_version} is not ${ORGANIZATION_VERSION_SCHEMA}`,
      stored.version_id,
    );
  }
  if (stored.revision !== pointer.revision || stored.revision <= CANONICAL_ORGANIZATION_REVISION) {
    return canonicalResolution(
      'snapshot_unreadable',
      `the row's revision ${stored.revision} disagrees with the pointer's ${pointer.revision}`,
      stored.version_id,
    );
  }
  if (stored.source !== 'persisted') {
    return canonicalResolution('snapshot_unreadable', `a stored version cannot be source "${stored.source}"`, stored.version_id);
  }
  let shape: OrganizationShape;
  try {
    shape = organizationShapeOf(stored.payload);
  } catch {
    return canonicalResolution('shape_mismatch', 'the pinned document does not describe a canonical-shaped organization', stored.version_id);
  }
  if (!isCanonicalShape(shape)) {
    return canonicalResolution('shape_mismatch', 'the pinned organization is not the canonical 11-team / 119-specialty shape', stored.version_id);
  }
  const digest = await organizationDigest(stored.payload).catch(() => null);
  if (digest === null) {
    return canonicalResolution('snapshot_unreadable', 'the pinned payload is not canonically serializable', stored.version_id);
  }
  if (digest !== stored.digest) {
    return canonicalResolution('digest_mismatch', 'the pinned bytes no longer hash to the recorded digest', stored.version_id);
  }
  const version_id = await organizationVersionId({ revision: stored.revision, source: stored.source, digest });
  if (version_id !== stored.version_id) {
    return canonicalResolution('identity_mismatch', 'the version id does not derive from the pinned bytes', stored.version_id);
  }
  return {
    version: {
      version_id: stored.version_id,
      revision: stored.revision,
      source: stored.source,
      schema_version: stored.schema_version,
      digest,
      shape,
      activated_at: stored.activated_at,
    },
    fallback: null,
  };
}

function canonicalPayload(shape: OrganizationShape): unknown {
  return {
    schema_version: ORGANIZATION_VERSION_SCHEMA,
    teams: shape.teams,
    specialty_count: shape.specialty_count,
    specialty_ids: shape.specialty_ids,
  };
}

async function canonicalResolution(
  reason: OrganizationFallbackReason,
  detail: string,
  rejected: string | null,
): Promise<OrganizationVersionResolution> {
  return {
    version: await canonicalOrganizationVersion(),
    fallback: { reason, detail, rejected_version_id: rejected },
  };
}

/**
 * What a mission records about the organization it ran with. The Worker writes
 * this as the mission's `organization.resolved` event and stamps the same
 * object onto the Brain projection, so the two cannot drift.
 */
export interface MissionOrganizationEvidence {
  version_id: string;
  revision: number;
  source: OrganizationVersionSource;
  digest: string;
  schema_version: number;
  teams: TeamKey[];
  specialty_count: number;
  fallback_reason: OrganizationFallbackReason | null;
  fallback_detail: string | null;
  rejected_version_id: string | null;
}

export function missionOrganizationEvidence(resolution: OrganizationVersionResolution): MissionOrganizationEvidence {
  return {
    version_id: resolution.version.version_id,
    revision: resolution.version.revision,
    source: resolution.version.source,
    digest: resolution.version.digest,
    schema_version: resolution.version.schema_version,
    teams: [...resolution.version.shape.teams],
    specialty_count: resolution.version.shape.specialty_count,
    fallback_reason: resolution.fallback?.reason ?? null,
    fallback_detail: resolution.fallback?.detail ?? null,
    rejected_version_id: resolution.fallback?.rejected_version_id ?? null,
  };
}

/** Team domain for a canonical team key, for callers projecting the version. */
export function organizationDomainOf(team: TeamKey): string {
  return teamSpec(team).domain;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}
