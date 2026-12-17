/**
 * Stage 5 P4 — rollout-aware version routing.
 *
 * P1 resolves one active version per mission and pins it. This wrapper adds one
 * thing for a controlled rollout: while a route is open, a *new* mission is
 * bucketed into the route's cohort and pinned to the version its cohort names.
 * The pin is then recorded and never re-read, so a mission keeps its version
 * across a stage advance or a rollback.
 *
 * With no open route, or without migration 0015, it delegates to the accepted
 * P1 resolution unchanged. It never falls back to a partial snapshot.
 */
import {
  resolveOrganizationVersion,
  type MissionOrganizationEvidence,
  type OrganizationVersionResolution,
  type StoredOrganizationVersion,
} from '../../../../neuromesh/src/organization/version.js';
import {
  organizationFromVersion,
  resolveMissionOrganization,
  type MissionOrganizationState,
} from './organization-version.js';
import { cohortFor } from '../../../../neuromesh/src/activation/index.js';
import { ActivationStore, type D1DatabaseLike } from './activation-store.js';

export interface RolloutPinning {
  activation_id: string;
  cohort: 'baseline' | 'candidate';
  stage_index: number;
  pinned_version_id: string;
  pinned_revision: number;
}

export interface RoutedOrganizationState {
  state: MissionOrganizationState;
  routing: RolloutPinning | null;
  /** Set when a route existed but could not be used; the reason is auditable. */
  routing_error: string | null;
}

function storedFromRow(row: {
  version_id: string;
  revision: number | null;
  source: string;
  schema_version: number;
  digest: string;
  payload: string;
  activated_at: string;
}): StoredOrganizationVersion {
  let payload: unknown = null;
  try {
    payload = JSON.parse(row.payload) as unknown;
  } catch {
    payload = null;
  }
  return {
    version_id: row.version_id,
    revision: Number(row.revision ?? 0),
    source: row.source === 'persisted' ? 'persisted' : 'canonical',
    schema_version: Number(row.schema_version),
    digest: row.digest,
    payload,
    activated_at: row.activated_at,
  };
}

function resolved(state: MissionOrganizationState, routing: RolloutPinning | null, routingError: string | null): RoutedOrganizationState {
  return { state, routing, routing_error: routingError };
}

/**
 * Resolve and pin the organization for one mission, honouring an open rollout.
 * Read-only apart from the cohort assignment it records (once per mission).
 */
export async function resolveMissionOrganizationForCohort(
  db: D1Database,
  missionId: string,
  options: { store?: ActivationStore; now?: string } = {},
): Promise<RoutedOrganizationState> {
  const store = options.store ?? new ActivationStore(db as unknown as D1DatabaseLike);
  const base = async (routingError: string | null): Promise<RoutedOrganizationState> =>
    resolved(await resolveMissionOrganization(db), null, routingError);

  if (!(await store.available())) return base(null);
  const route = await store.openRoute();
  if (!route) return base(null);

  // A mission that already has an assignment keeps it; this is what makes the
  // pin durable across stage advances and rollbacks.
  const assignments = await store.assignmentsForMission(missionId);
  const existing = assignments.find((assignment) => assignment.activation_id === route.activation_id) ?? null;
  let pinning: RolloutPinning;
  if (existing) {
    pinning = {
      activation_id: existing.activation_id,
      cohort: existing.cohort,
      stage_index: existing.stage_index,
      pinned_version_id: existing.pinned_version_id,
      pinned_revision: existing.pinned_revision,
    };
  } else {
    const stage = await store.currentStage(route.activation_id);
    if (!stage) return base(`activation ${route.activation_id} has no open stage`);
    const cohort = cohortFor(missionId, {
      index: stage.stage_index,
      name: stage.name,
      cohort_percent: stage.cohort_percent,
      min_observations: 1,
      min_window_ms: 0,
      thresholds: {
        min_success_rate: 0,
        min_verification_rate: 0,
        max_regression_rate: 1,
        max_critical_regressions: Number.MAX_SAFE_INTEGER,
        max_latency_multiplier: Number.MAX_VALUE,
        max_retry_rate: 1,
        require_evidence_integrity: false,
      },
    });
    const pinnedVersionId = cohort === 'candidate' ? route.candidate_version_id : route.parent_version_id;
    const record = await store.getRecord(route.activation_id);
    if (!record) return base(`activation ${route.activation_id} has no record`);
    const pinnedRevision = cohort === 'candidate' ? record.candidate_revision : record.parent_revision;
    const stored = await store.assignMission({
      assignment_id: `asg_${route.activation_id}_${missionId}`,
      activation_id: route.activation_id,
      mission_id: missionId,
      cohort,
      stage_index: stage.stage_index,
      pinned_version_id: pinnedVersionId,
      pinned_revision: pinnedRevision,
      assigned_at: options.now ?? new Date().toISOString(),
    });
    if (stored.status === 'ok') {
      pinning = {
        activation_id: stored.value.activation_id,
        cohort: stored.value.cohort,
        stage_index: stored.value.stage_index,
        pinned_version_id: stored.value.pinned_version_id,
        pinned_revision: stored.value.pinned_revision,
      };
    } else if (stored.status === 'duplicate') {
      return base('the assignment changed while it was being recorded');
    } else {
      return base('the cohort assignment could not be recorded');
    }
  }

  const row = await store.versionRow(pinning.pinned_version_id);
  if (!row) return base(`the pinned version ${pinning.pinned_version_id} has no stored row`);
  try {
    const resolution: OrganizationVersionResolution = await resolveOrganizationVersion({
      pointer: { version_id: pinning.pinned_version_id, revision: pinning.pinned_revision },
      stored: storedFromRow(row),
    });
    const evidence: MissionOrganizationEvidence = {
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
    return resolved(
      {
        status: 'resolved',
        resolution,
        evidence,
        projection: organizationFromVersion(resolution, evidence),
      },
      pinning,
      null,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return base(`the pinned version could not be resolved: ${message.split('\n')[0]}`);
  }
}
