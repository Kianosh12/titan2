/**
 * Versioned model capability registry (M2.5 §3).
 *
 * Profiles are immutable once published. An update is a new profile version,
 * and the registry refuses a change that would make a measured value stronger
 * without citing evaluation evidence — the controlled-update rule that keeps a
 * declaration from silently overwriting a measurement.
 *
 * Availability is runtime state, not a capability claim, so it is tracked
 * separately and never rewritten into a profile version.
 */

import { DuplicateRegistrationError, NotFoundError, ValidationError } from '../errors.js';
import { compareVersions } from '../version.js';
import type { IssueList } from '../validation.js';
import { check, expectArray, expectEnum, expectRecord, expectString } from '../validation.js';
import { INTELLIGENCE_CONTRACT_VERSION } from './contracts.js';
import type {
  CapabilityMeasurement,
  ModelAvailability,
  ModelCapabilityProfile,
  ProfileUpdateRequest,
} from './contracts.js';
import { QUALITY_DIMENSIONS, validateCapabilityProfile } from './contracts.js';

export interface AvailabilityRecord {
  model_id: string;
  state: ModelAvailability;
  observed_at: string;
  reason: string;
  previous: ModelAvailability | null;
}

export interface RegistryChange {
  model_id: string;
  from_version: string | null;
  to_version: string;
  source: ProfileUpdateRequest['source'];
  reason: string;
  evidence_ids: string[];
  changed_capabilities: string[];
  changed_characteristics: string[];
}

export class ModelCapabilityRegistry {
  readonly #profiles = new Map<string, ModelCapabilityProfile>();
  readonly #order: string[] = [];
  readonly #availability = new Map<string, AvailabilityRecord>();
  readonly #changes: RegistryChange[] = [];

  register(value: unknown): ModelCapabilityProfile {
    const profile = validateCapabilityProfile(value);
    assertSupportedVersion(profile.contract_version);
    const latest = this.latest(profile.model_id);
    if (latest !== undefined && compareVersions(profile.version, latest.version) <= 0) {
      throw new ValidationError(`profile:${profile.model_id}@${profile.version}`, [
        {
          path: '$.version',
          message: `must sort above the published version ${latest.version}; profiles are append-only`,
        },
      ]);
    }
    const key = keyOf(profile.model_id, profile.version);
    if (this.#profiles.has(key)) {
      throw new DuplicateRegistrationError('model-capability-profile', profile.model_id, profile.version);
    }
    this.#profiles.set(key, profile);
    this.#order.push(key);
    this.#changes.push({
      model_id: profile.model_id,
      from_version: latest?.version ?? null,
      to_version: profile.version,
      source: 'evaluation',
      reason: 'initial publication',
      evidence_ids: collectEvidenceIds(profile),
      changed_capabilities: Object.keys(profile.capabilities).sort(),
      changed_characteristics: Object.keys(profile.characteristics).sort(),
    });
    return profile;
  }

  update(request: ProfileUpdateRequest): ModelCapabilityProfile {
    validateUpdateRequest(request);
    const current = this.latest(request.model_id);
    if (current === undefined) throw new NotFoundError('model-capability-profile', request.model_id);
    if (compareVersions(request.version, current.version) <= 0) {
      throw new ValidationError(`profile-update:${request.model_id}`, [
        { path: '$.version', message: `must sort above the published version ${current.version}` },
      ]);
    }

    const capabilities: Partial<Record<(typeof QUALITY_DIMENSIONS)[number], CapabilityMeasurement>> = {
      ...current.capabilities,
      ...(request.changes.capabilities ?? {}),
    };
    const characteristics = { ...current.characteristics, ...(request.changes.characteristics ?? {}) };
    const next: ModelCapabilityProfile = {
      contract_version: current.contract_version,
      model_id: current.model_id,
      version: request.version,
      family: current.family,
      capabilities,
      characteristics,
      known_constraints: request.changes.known_constraints ?? current.known_constraints,
      ...(current.metadata === undefined ? {} : { metadata: current.metadata }),
    };
    const profile = validateCapabilityProfile(next);

    const cited = new Set(request.evidence_ids);
    const changed: string[] = [];
    for (const [dimension, measurement] of Object.entries(request.changes.capabilities ?? {})) {
      if (measurement === undefined) continue;
      if (measurement.provenance.kind === 'measured') {
        const missing = measurement.provenance.evidence_ids.filter((id) => !cited.has(id));
        if (request.source !== 'evaluation' || missing.length > 0 || measurement.provenance.evidence_ids.length === 0) {
          throw new ValidationError(`profile-update:${request.model_id}`, [
            {
              path: `$.changes.capabilities.${dimension}`,
              message:
                'a measured capability may only change through source "evaluation" and must cite the evaluation ids in this update',
            },
          ]);
        }
      } else if (request.source === 'evaluation') {
        throw new ValidationError(`profile-update:${request.model_id}`, [
          {
            path: `$.changes.capabilities.${dimension}`,
            message: 'an "evaluation" update must supply measured evidence, not a declaration',
          },
        ]);
      }
      changed.push(dimension);
    }
    const changedCharacteristics = Object.keys(request.changes.characteristics ?? {}).sort();
    for (const name of changedCharacteristics) {
      const entry = (request.changes.characteristics as Record<string, CapabilityMeasurement | number | undefined>)[name];
      if (typeof entry === 'object' && entry !== undefined && entry.provenance.kind === 'measured' && request.source !== 'evaluation') {
        throw new ValidationError(`profile-update:${request.model_id}`, [
          {
            path: `$.changes.characteristics.${name}`,
            message: 'a measured characteristic may only change through source "evaluation"',
          },
        ]);
      }
    }
    if (changed.length === 0 && changedCharacteristics.length === 0 && request.changes.known_constraints === undefined) {
      throw new ValidationError(`profile-update:${request.model_id}`, [
        { path: '$.changes', message: 'update changes nothing' },
      ]);
    }

    const key = keyOf(profile.model_id, profile.version);
    if (this.#profiles.has(key)) {
      throw new DuplicateRegistrationError('model-capability-profile', profile.model_id, profile.version);
    }
    this.#profiles.set(key, profile);
    this.#order.push(key);
    this.#changes.push({
      model_id: profile.model_id,
      from_version: current.version,
      to_version: profile.version,
      source: request.source,
      reason: request.reason,
      evidence_ids: [...request.evidence_ids],
      changed_capabilities: [...new Set(changed)].sort(),
      changed_characteristics: changedCharacteristics,
    });
    return profile;
  }

  get(modelId: string, version?: string): ModelCapabilityProfile {
    if (version !== undefined) {
      const exact = this.#profiles.get(keyOf(modelId, version));
      if (exact === undefined) throw new NotFoundError('model-capability-profile', `${modelId}@${version}`);
      return exact;
    }
    const latest = this.latest(modelId);
    if (latest === undefined) throw new NotFoundError('model-capability-profile', modelId);
    return latest;
  }

  latest(modelId: string): ModelCapabilityProfile | undefined {
    let best: ModelCapabilityProfile | undefined;
    for (const key of this.#order) {
      if (!key.startsWith(`${modelId}@`)) continue;
      const profile = this.#profiles.get(key)!;
      if (best === undefined || compareVersions(profile.version, best.version) > 0) best = profile;
    }
    return best;
  }

  history(modelId: string): ModelCapabilityProfile[] {
    return this.#order
      .filter((key) => key.startsWith(`${modelId}@`))
      .map((key) => this.#profiles.get(key)!)
      .sort((a, b) => compareVersions(a.version, b.version));
  }

  changes(): RegistryChange[] {
    return this.#changes.map((change) => ({ ...change, evidence_ids: [...change.evidence_ids] }));
  }

  /** Latest profile per model id, in deterministic model-id order. */
  list(): ModelCapabilityProfile[] {
    const latest = new Map<string, ModelCapabilityProfile>();
    for (const key of this.#order) {
      const profile = this.#profiles.get(key)!;
      const current = latest.get(profile.model_id);
      if (current === undefined || compareVersions(profile.version, current.version) > 0) {
        latest.set(profile.model_id, profile);
      }
    }
    return [...latest.values()].sort((a, b) => (a.model_id < b.model_id ? -1 : a.model_id > b.model_id ? 1 : 0));
  }

  size(): number {
    return this.#profiles.size;
  }

  setAvailability(modelId: string, state: ModelAvailability, options: { observed_at: string; reason: string }): AvailabilityRecord {
    if (!this.#availability.has(modelId) && this.latest(modelId) === undefined) {
      throw new NotFoundError('model-capability-profile', modelId);
    }
    const previous = this.#availability.get(modelId)?.state ?? null;
    const record: AvailabilityRecord = {
      model_id: modelId,
      state,
      observed_at: options.observed_at,
      reason: options.reason,
      previous,
    };
    this.#availability.set(modelId, record);
    return record;
  }

  availabilityOf(modelId: string): AvailabilityRecord | null {
    return this.#availability.get(modelId) ?? null;
  }

  /** `available` is the conservative default for a published model with no runtime report. */
  effectiveAvailability(modelId: string): ModelAvailability {
    return this.#availability.get(modelId)?.state ?? 'available';
  }
}

function keyOf(modelId: string, version: string): string {
  return `${modelId}@${version}`;
}

function assertSupportedVersion(version: string): void {
  if (version !== INTELLIGENCE_CONTRACT_VERSION) {
    throw new ValidationError('ModelCapabilityProfile', [
      { path: '$.contract_version', message: `${version} is incompatible with ${INTELLIGENCE_CONTRACT_VERSION}` },
    ]);
  }
}

function collectEvidenceIds(profile: ModelCapabilityProfile): string[] {
  const ids = new Set<string>();
  for (const measurement of Object.values(profile.capabilities)) {
    if (measurement === undefined) continue;
    for (const id of measurement.provenance.evidence_ids) ids.add(id);
  }
  for (const entry of Object.values(profile.characteristics)) {
    if (entry !== null && typeof entry === 'object' && 'provenance' in entry) {
      for (const id of (entry as CapabilityMeasurement).provenance.evidence_ids) ids.add(id);
    }
  }
  return [...ids].sort();
}

function validateUpdateRequest(value: unknown): void {
  const issues: IssueList = [];
  if (!expectRecord(issues, value, '$')) return void check(issues, false, '$', 'must be an object');
  check(issues, value['contract_version'] === INTELLIGENCE_CONTRACT_VERSION, '$.contract_version', `must be ${INTELLIGENCE_CONTRACT_VERSION}`);
  expectString(issues, value['model_id'], '$.model_id');
  expectString(issues, value['version'], '$.version');
  expectEnum(issues, value['source'], '$.source', ['evaluation', 'declaration', 'correction'] as const);
  expectString(issues, value['reason'], '$.reason');
  if (expectArray(issues, value['evidence_ids'], '$.evidence_ids')) {
    for (const [index, id] of (value['evidence_ids'] as unknown[]).entries()) {
      expectString(issues, id, `$.evidence_ids[${index}]`);
    }
  }
  if (!expectRecord(issues, value['changes'], '$.changes')) return;
  const changes = value['changes'] as Record<string, unknown>;
  if (changes['capabilities'] !== undefined) expectRecord(issues, changes['capabilities'], '$.changes.capabilities');
  if (changes['characteristics'] !== undefined) expectRecord(issues, changes['characteristics'], '$.changes.characteristics');
  if (changes['known_constraints'] !== undefined) {
    if (expectArray(issues, changes['known_constraints'], '$.changes.known_constraints')) {
      for (const [index, entry] of (changes['known_constraints'] as unknown[]).entries()) {
        expectString(issues, entry, `$.changes.known_constraints[${index}]`);
      }
    }
  }
  if (issues.length > 0) throw new ValidationError('ProfileUpdateRequest', issues);
}
