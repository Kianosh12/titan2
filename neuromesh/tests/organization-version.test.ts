/**
 * Stage 5 P1 — organization version identity and resolution.
 *
 * The canonical organization, a stored snapshot that
 * pins it, and every way a pin can be refused. Each refusal must fall back to
 * the canonical version with its reason, never to the rejected bytes.
 */
import { describe, expect, it } from 'vitest';
import { TEAMS } from '../src/engineering-org/teams.js';
import { EXPECTED_SPECIALTY_COUNT, SPECIALTIES } from '../src/engineering-org/specialties/index.js';
import {
  CANONICAL_ORGANIZATION_REVISION,
  ORGANIZATION_VERSION_SCHEMA,
  OrganizationVersionError,
  canonicalOrganizationShape,
  canonicalOrganizationVersion,
  isCanonicalShape,
  missionOrganizationEvidence,
  organizationDigest,
  organizationShapeOf,
  organizationVersionId,
  resolveOrganizationVersion,
  type StoredOrganizationVersion,
} from '../src/organization/version.js';

function canonicalDocument(): Record<string, unknown> {
  return {
    revision: 3,
    default_route: null,
    units: [
      {
        unit_id: 'neuromesh-core',
        title: 'NeuroMesh Core',
        enabled: true,
        teams: TEAMS.map((team) => ({
          domain: team.domain,
          title: team.name,
          enabled: true,
          route: null,
          analysis_level: null,
        })),
      },
    ],
  };
}

async function storedRow(overrides: Partial<StoredOrganizationVersion> = {}): Promise<StoredOrganizationVersion> {
  const payload = overrides.payload ?? canonicalDocument();
  const revision = overrides.revision ?? 1;
  const source = overrides.source ?? 'persisted';
  const digest = overrides.digest ?? (await organizationDigest(payload));
  const version_id = overrides.version_id ?? (await organizationVersionId({ revision, source, digest }));
  return {
    version_id,
    revision,
    source,
    schema_version: ORGANIZATION_VERSION_SCHEMA,
    digest,
    payload,
    activated_at: '2026-12-10T00:00:00.000Z',
    ...overrides,
  };
}

describe('canonical organization shape', () => {
  it('is exactly the authored team and specialty counts', () => {
    const shape = canonicalOrganizationShape();
    expect(shape.teams.length).toBe(TEAMS.length);
    expect(shape.teams).toEqual(TEAMS.map((team) => team.key).sort());
    expect(shape.specialty_count).toBe(EXPECTED_SPECIALTY_COUNT);
    expect(shape.specialty_ids).toEqual(SPECIALTIES.map((profile) => profile.id).sort());
    expect(isCanonicalShape(shape)).toBe(true);
  });

  it('derives the same canonical version id on every call', async () => {
    const first = await canonicalOrganizationVersion();
    const second = await canonicalOrganizationVersion();
    expect(first.version_id).toBe(second.version_id);
    expect(first.revision).toBe(CANONICAL_ORGANIZATION_REVISION);
    expect(first.source).toBe('canonical');
    expect(first.activated_at).toBeNull();
  });

  it('rejects a document with an unknown team domain', () => {
    const document = canonicalDocument();
    const units = document.units as { teams: { domain: string }[] }[];
    units[0]!.teams[0]!.domain = 'unknown-engineering';
    expect(() => organizationShapeOf(document)).toThrow(OrganizationVersionError);
  });
});

describe('resolution', () => {
  it('falls back to canonical when no version is active', async () => {
    const resolved = await resolveOrganizationVersion({ pointer: null, stored: null });
    expect(resolved.version.source).toBe('canonical');
    expect(resolved.version.revision).toBe(0);
    expect(resolved.fallback?.reason).toBe('no_active_version');
  });

  it('resolves a valid persisted snapshot', async () => {
    const stored = await storedRow();
    const resolved = await resolveOrganizationVersion({
      pointer: { version_id: stored.version_id, revision: stored.revision },
      stored,
    });
    expect(resolved.fallback).toBeNull();
    expect(resolved.version.version_id).toBe(stored.version_id);
    expect(resolved.version.source).toBe('persisted');
    expect(resolved.version.revision).toBe(1);
    expect(resolved.version.digest).toBe(stored.digest);
    expect(resolved.version.shape.teams.length).toBe(TEAMS.length);
  });

  it('falls back when the pointer names a version with no stored row', async () => {
    const resolved = await resolveOrganizationVersion({
      pointer: { version_id: 'orgv_missing', revision: 2 },
      stored: null,
    });
    expect(resolved.fallback?.reason).toBe('snapshot_missing');
    expect(resolved.fallback?.rejected_version_id).toBe('orgv_missing');
    expect(resolved.version.source).toBe('canonical');
  });

  it('falls back when the schema is from another version', async () => {
    const stored = await storedRow({ schema_version: ORGANIZATION_VERSION_SCHEMA + 1 });
    const resolved = await resolveOrganizationVersion({
      pointer: { version_id: stored.version_id, revision: stored.revision },
      stored,
    });
    expect(resolved.fallback?.reason).toBe('schema_incompatible');
  });

  it('falls back when the row revision disagrees with the pointer', async () => {
    const stored = await storedRow({ revision: 4 });
    const resolved = await resolveOrganizationVersion({
      pointer: { version_id: stored.version_id, revision: 5 },
      stored,
    });
    expect(resolved.fallback?.reason).toBe('snapshot_unreadable');
  });

  it('falls back when the pinned document drops a team', async () => {
    const document = canonicalDocument();
    const units = document.units as { teams: unknown[] }[];
    units[0]!.teams = units[0]!.teams.slice(1);
    const stored = await storedRow({ payload: document });
    const resolved = await resolveOrganizationVersion({
      pointer: { version_id: stored.version_id, revision: stored.revision },
      stored,
    });
    expect(resolved.fallback?.reason).toBe('shape_mismatch');
    expect(resolved.version.shape.teams.length).toBe(TEAMS.length);
  });

  it('falls back when the pinned document is not an organization at all', async () => {
    const stored = await storedRow({ payload: { units: 'none' } });
    const resolved = await resolveOrganizationVersion({
      pointer: { version_id: stored.version_id, revision: stored.revision },
      stored,
    });
    expect(resolved.fallback?.reason).toBe('shape_mismatch');
  });

  it('falls back when the pinned bytes no longer hash to the recorded digest', async () => {
    const stored = await storedRow();
    const tampered = canonicalDocument();
    (tampered.units as { enabled: boolean }[])[0]!.enabled = false;
    const resolved = await resolveOrganizationVersion({
      pointer: { version_id: stored.version_id, revision: stored.revision },
      stored: { ...stored, payload: tampered },
    });
    expect(resolved.fallback?.reason).toBe('digest_mismatch');
  });

  it('falls back when the version id does not derive from the pinned bytes', async () => {
    const stored = await storedRow({ version_id: 'orgv_00000000000000000000000000000000' });
    const resolved = await resolveOrganizationVersion({
      pointer: { version_id: stored.version_id, revision: stored.revision },
      stored,
    });
    expect(resolved.fallback?.reason).toBe('identity_mismatch');
  });

  it('never resolves a stored row whose source is canonical', async () => {
    const stored = await storedRow({ source: 'canonical' });
    const resolved = await resolveOrganizationVersion({
      pointer: { version_id: stored.version_id, revision: stored.revision },
      stored,
    });
    expect(resolved.fallback?.reason).toBe('snapshot_unreadable');
  });
});

describe('mission evidence', () => {
  it('carries the resolved identity and nothing the version does not have', async () => {
    const stored = await storedRow();
    const resolved = await resolveOrganizationVersion({
      pointer: { version_id: stored.version_id, revision: stored.revision },
      stored,
    });
    expect(missionOrganizationEvidence(resolved)).toEqual({
      version_id: stored.version_id,
      revision: stored.revision,
      source: 'persisted',
      digest: stored.digest,
      schema_version: ORGANIZATION_VERSION_SCHEMA,
      teams: canonicalOrganizationShape().teams,
      specialty_count: EXPECTED_SPECIALTY_COUNT,
      fallback_reason: null,
      fallback_detail: null,
      rejected_version_id: null,
    });
  });

  it('records the fallback reason when the pin was refused', async () => {
    const stored = await storedRow({ schema_version: 99 });
    const resolved = await resolveOrganizationVersion({
      pointer: { version_id: stored.version_id, revision: stored.revision },
      stored,
    });
    const evidence = missionOrganizationEvidence(resolved);
    expect(evidence.source).toBe('canonical');
    expect(evidence.revision).toBe(0);
    expect(evidence.fallback_reason).toBe('schema_incompatible');
    expect(evidence.rejected_version_id).toBe(stored.version_id);
  });
});
