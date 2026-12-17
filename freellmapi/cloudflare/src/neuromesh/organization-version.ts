/**
 * Active organization resolution on the mission path (Stage 5 P1).
 *
 * The Library owns identity and validation (`neuromesh/src/organization/version.ts`);
 * this file owns storage and the run-time projection:
 *
 *   neuromesh_organization_active    one pointer row, the only authority for
 *                                    which version is active
 *   neuromesh_organization_versions  the pinned snapshots, one row per version
 *
 * Activation never reads-then-writes. The pointer swap is a single conditional
 * `UPDATE ... WHERE id = 1 AND revision = ? RETURNING version_id`, so two
 * competing activations off the same revision cannot both win: the statement is
 * atomic and the loser sees no returned row. The version row is inserted with
 * `ON CONFLICT (version_id) DO NOTHING`, so a retry of the same document at the
 * same revision reuses one row instead of minting a duplicate.
 *
 * A mission resolves once, before it plans, and the resolved version is used for
 * the whole run: the Brain projection it hands to cognition carries the same
 * object that is written to the mission's `organization.resolved` event.
 */
import {
  ORGANIZATION_VERSION_SCHEMA,
  OrganizationVersionError,
  isCanonicalShape,
  missionOrganizationEvidence,
  organizationDigest,
  organizationShapeOf,
  organizationVersionId,
  resolveOrganizationVersion,
  type MissionOrganizationEvidence,
  type OrganizationVersion,
  type OrganizationVersionResolution,
  type StoredOrganizationVersion,
} from '../../../../neuromesh/src/organization/version.js';
import {
  cognitiveOrganization,
  type CognitiveOrganization,
} from './cognitive/brains.js';

/** The Brain projection cognition runs with, stamped with the version it came from. */
export interface OrganizationProjection extends CognitiveOrganization {
  /** The exact object written to the mission's `organization.resolved` event. */
  organization_version: OrganizationVersion;
  organization_evidence: MissionOrganizationEvidence;
}

/** What the mission path got, including the honest "this D1 has no 0012 yet" case. */
export type MissionOrganizationState =
  | { status: 'resolved'; resolution: OrganizationVersionResolution; evidence: MissionOrganizationEvidence; projection: OrganizationProjection }
  | { status: 'unavailable'; code: 'migration_not_applied' | 'resolution_failed'; message: string };

interface VersionRow {
  version_id: string;
  revision: number;
  source: string;
  schema_version: number;
  digest: string;
  teams: string;
  specialty_count: number;
  payload: string;
  activated_at: string;
}

interface PointerRow {
  version_id: string;
  revision: number;
}

export interface ActivateOrganizationVersionInput {
  /** The revision the caller believes is active; 0 means the canonical organization. */
  expected_revision: number;
  /** The organization document to pin (the stored organization's shape). */
  payload: unknown;
}

export interface ActivatedOrganizationVersion {
  resolution: OrganizationVersionResolution;
  version_id: string;
  revision: number;
}

export class OrganizationVersionStore {
  constructor(
    private readonly db: D1Database,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  /**
   * Activate a snapshot. The revision is the expectable one plus one; the swap is
   * one guarded statement, so a competing activation surfaces as
   * `revision_conflict` instead of overwriting the winner.
   */
  async activate(input: ActivateOrganizationVersionInput): Promise<ActivatedOrganizationVersion> {
    const expected = Number(input.expected_revision);
    if (!Number.isInteger(expected) || expected < 0) {
      throw new OrganizationVersionError('invalid_request', 'expected_revision must be a non-negative integer');
    }
    const shape = organizationShapeOf(input.payload);
    if (!isCanonicalShape(shape)) {
      throw new OrganizationVersionError(
        'shape_mismatch',
        'an activated organization must stay the canonical 11-team / 119-specialty shape',
      );
    }
    const revision = expected + 1;
    const digest = await organizationDigest(input.payload);
    const version_id = await organizationVersionId({ revision, source: 'persisted', digest });
    const activated_at = this.now();

    await this.bootstrap();
    await this.db
      .prepare(
        `INSERT INTO neuromesh_organization_versions
           (version_id, revision, source, schema_version, digest, teams, specialty_count, payload, activated_at)
         VALUES (?, ?, 'persisted', ?, ?, ?, ?, ?, ?)
         ON CONFLICT (version_id) DO NOTHING`,
      )
      .bind(
        version_id,
        revision,
        ORGANIZATION_VERSION_SCHEMA,
        digest,
        JSON.stringify(shape.teams),
        shape.specialty_count,
        JSON.stringify(input.payload),
        activated_at,
      )
      .run();

    const swapped = await this.db
      .prepare(
        `UPDATE neuromesh_organization_active
            SET version_id = ?, revision = ?, updated_at = ?
          WHERE id = 1 AND revision = ?
        RETURNING version_id, revision`,
      )
      .bind(version_id, revision, activated_at, expected)
      .first<PointerRow>();
    if (!swapped) {
      const pointer = await this.pointer();
      throw new OrganizationVersionError(
        'revision_conflict',
        `revision ${expected} is no longer active (it is ${pointer?.revision ?? 0}); re-read and retry`,
      );
    }

    return {
      resolution: {
        version: {
          version_id,
          revision,
          source: 'persisted',
          schema_version: ORGANIZATION_VERSION_SCHEMA,
          digest,
          shape,
          activated_at,
        },
        fallback: null,
      },
      version_id,
      revision,
    };
  }

  /**
   * The active organization: the pinned snapshot when it still validates, the
   * canonical organization with a recorded reason otherwise.
   */
  async resolve(): Promise<OrganizationVersionResolution> {
    const pointer = await this.pointer();
    if (!pointer || pointer.revision <= 0) {
      return resolveOrganizationVersion({ pointer: null, stored: null });
    }
    const row = await this.db
      .prepare(
        'SELECT version_id, revision, source, schema_version, digest, teams, specialty_count, payload, activated_at FROM neuromesh_organization_versions WHERE version_id = ?',
      )
      .bind(pointer.version_id)
      .first<VersionRow>();
    return resolveOrganizationVersion({ pointer, stored: row ? storedFrom(row) : null });
  }

  /** The pointer row, seeding the canonical baseline (revision 0) on first use. */
  private async pointer(): Promise<PointerRow | null> {
    await this.bootstrap();
    const row = await this.db
      .prepare('SELECT version_id, revision FROM neuromesh_organization_active WHERE id = 1')
      .first<PointerRow>();
    return row ?? null;
  }

  private async bootstrap(): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO neuromesh_organization_active (id, version_id, revision, updated_at)
         VALUES (1, '', 0, ?)
         ON CONFLICT (id) DO NOTHING`,
      )
      .bind(this.now())
      .run();
  }
}

function storedFrom(row: VersionRow): StoredOrganizationVersion {
  return {
    version_id: row.version_id,
    revision: Number(row.revision),
    source: row.source === 'persisted' ? 'persisted' : 'canonical',
    schema_version: Number(row.schema_version),
    digest: row.digest,
    payload: parsePayload(row.payload),
    activated_at: row.activated_at,
  };
}

function parsePayload(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // An unreadable payload is a refused snapshot, never a repaired one.
    return null;
  }
}

/**
 * Project a resolved version onto the Brain organization cognition runs with.
 *
 * The projection is derived from the version: its pinned team set must cover
 * every canonical team brain, and the Object that carries the version stamp is the
 * same one the mission records. Coverage is checked here as well as in
 * `resolveOrganizationVersion`, so a version cannot reach cognition by a path that
 * skipped resolution. An activated organization is always the canonical
 * 11-team / 119-specialty shape, so a valid version yields the canonical brains
 * unchanged — the pin is identity and provenance, not a second catalog.
 */
export function organizationFromVersion(
  resolution: OrganizationVersionResolution,
  evidence: MissionOrganizationEvidence = missionOrganizationEvidence(resolution),
): OrganizationProjection {
  const canonical = cognitiveOrganization();
  const pinned = new Set<string>(resolution.version.shape.teams);
  const missing = canonical.teams
    .map((brain) => brain.brain_id.replace(/^brn_team_/, ''))
    .filter((key) => !pinned.has(key));
  if (missing.length > 0) {
    throw new OrganizationVersionError(
      'shape_mismatch',
      `the resolved organization is missing team brains for ${missing.join(', ')}`,
    );
  }
  return {
    ...canonical,
    organization_version: resolution.version,
    organization_evidence: evidence,
  };
}

/**
 * Resolve the active organization for one mission.
 *
 * Fail-open by design: a D1 without migration 0012, or a resolution error, is
 * reported as `unavailable` and the mission runs the canonical organization as it
 * did before Stage 5. It never falls back to a partially applied snapshot.
 */
export async function resolveMissionOrganization(db: D1Database): Promise<MissionOrganizationState> {
  try {
    const resolution = await new OrganizationVersionStore(db).resolve();
    // One evidence object: what the mission records and what the projection
    // carries are the same value, so the two cannot disagree.
    const evidence = missionOrganizationEvidence(resolution);
    return {
      status: 'resolved',
      resolution,
      evidence,
      projection: organizationFromVersion(resolution, evidence),
    };
  } catch (error) {
    const message = firstLine(error);
    const code = /no such table|no such column/i.test(message) ? 'migration_not_applied' : 'resolution_failed';
    return { status: 'unavailable', code, message };
  }
}

function firstLine(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.split('\n')[0]!.slice(0, 300);
}

