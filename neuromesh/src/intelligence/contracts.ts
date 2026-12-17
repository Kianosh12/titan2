/**
 * M2.5 model capability contracts.
 *
 * These contracts describe what an execution model can do and what a task
 * needs. They never describe a provider: a profile carries a free-text label
 * and no vendor-specific field, URL or credential. Capability values are
 * evidence plus provenance, never a bare number, so a marketing claim and a
 * measured result stay distinguishable in every downstream decision.
 */

import type { IssueList } from '../validation.js';
import {
  check,
  expectArray,
  expectEnum,
  expectNonNegativeNumber,
  expectIsoTimestamp,
  expectRecord,
  expectString,
  finish,
} from '../validation.js';
import { isVersion } from '../version.js';
import { assertIdOf } from '../ids.js';
import type { Plan, PlanStep } from '../cognitive/contracts.js';

export const INTELLIGENCE_CONTRACT_VERSION = '1.0.0' as const;

/** Dimensions whose value is a 0..1 quality ratio and where higher is better. */
export const QUALITY_DIMENSIONS = [
  'reasoning',
  'coding',
  'mathematics',
  'research',
  'tool_use',
  'structured_output',
  'multimodal',
] as const;

export type QualityDimension = (typeof QUALITY_DIMENSIONS)[number];

/** How a capability value came to be known. `unknown` carries no value at all. */
export const EVIDENCE_KINDS = ['measured', 'inferred', 'declared', 'unknown'] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export const MODEL_AVAILABILITY = ['available', 'degraded', 'unavailable'] as const;
export type ModelAvailability = (typeof MODEL_AVAILABILITY)[number];

export interface CapabilityProvenance {
  kind: EvidenceKind;
  /** Who or what produced the value (suite name, fixture name, doc reference). */
  source: string;
  observed_at: string | null;
  evidence_ids: string[];
  limitations: string[];
  /** True when a deterministic fixture produced the value. Never real inference. */
  synthetic: boolean;
}

export interface CapabilityMeasurement {
  /** Null is only legal for `kind: 'unknown'`. */
  value: number | null;
  /** Confidence in the value itself, 0..1. Ignored (must be 0) for unknown. */
  confidence: number;
  provenance: CapabilityProvenance;
}

/**
 * Non-quality characteristics. Each is a measurement in its own unit:
 * context capacity in tokens, latency in milliseconds, cost in USD per
 * million input-equivalent tokens.
 */
export interface ModelCharacteristics {
  context_tokens?: CapabilityMeasurement;
  max_output_tokens?: number;
  typical_latency_ms?: CapabilityMeasurement;
  cost_per_mtok_usd?: CapabilityMeasurement;
}

export interface ModelCapabilityProfile {
  contract_version: string;
  model_id: string;
  version: string;
  /** Opaque, human-facing family label. No routing or provider semantics. */
  family: string;
  capabilities: Partial<Record<QualityDimension, CapabilityMeasurement>>;
  characteristics: ModelCharacteristics;
  known_constraints: string[];
  metadata?: Record<string, unknown>;
}

export const PROFILE_UPDATE_SOURCES = ['evaluation', 'declaration', 'correction'] as const;
export type ProfileUpdateSource = (typeof PROFILE_UPDATE_SOURCES)[number];

export interface ProfileUpdateRequest {
  contract_version: string;
  model_id: string;
  /** New profile version; must sort strictly above the current profile version. */
  version: string;
  source: ProfileUpdateSource;
  reason: string;
  evidence_ids: string[];
  changes: {
    capabilities?: Partial<Record<QualityDimension, CapabilityMeasurement>>;
    characteristics?: ModelCharacteristics;
    known_constraints?: string[];
  };
}

/* ------------------------------------------------------------------ */
/* Task requirements                                                   */
/* ------------------------------------------------------------------ */

export interface CapabilityRequirement {
  capability: QualityDimension;
  /** Minimum 0..1 value. A hard requirement is only satisfiable by measured evidence. */
  minimum: number;
  /** Minimum confidence on that measured evidence, 0..1. */
  minimum_confidence: number;
}

/**
 * Hard constraints are eligibility gates. A candidate that fails any of them is
 * excluded regardless of its aggregate score (M2.5 §4).
 */
export interface HardConstraints {
  capabilities: CapabilityRequirement[];
  min_context_tokens?: number;
  max_latency_ms?: number;
  max_cost_per_mtok_usd?: number;
  /** Model-level availability floor. `degraded` accepts degraded and available. */
  min_availability?: 'available' | 'degraded';
  /** Reject when the evidence-weighted uncertainty exceeds this value. */
  max_uncertainty?: number;
}

export interface TaskPreferences {
  /** Dimensions the mission author would like emphasised; bounded by policy. */
  preferred_capabilities?: QualityDimension[];
  risk_tolerance?: 'low' | 'normal' | 'high';
}

export interface TaskRequirements {
  contract_version: string;
  requirements_id: string;
  mission_id: string;
  step_id: string;
  hard: HardConstraints;
  preferences: TaskPreferences;
}

export interface PlanRequirementDeclaration {
  step_id: string;
  hard: HardConstraints;
  preferences?: TaskPreferences;
}

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

function isIsoDate(value: unknown): boolean {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function validateMeasurement(
  issues: IssueList,
  value: unknown,
  path: string,
  unit: 'ratio' | 'tokens' | 'ms' | 'usd',
): void {
  if (!expectRecord(issues, value, path)) return;
  const record = value as Record<string, unknown>;
  const kind = record['provenance'];
  if (!expectRecord(issues, kind, `${path}.provenance`)) return;
  const provenance = kind as Record<string, unknown>;
  const evidenceKind = provenance['kind'];
  expectEnum(issues, evidenceKind, `${path}.provenance.kind`, EVIDENCE_KINDS);
  expectString(issues, provenance['source'], `${path}.provenance.source`);
  check(
    issues,
    provenance['observed_at'] === null || isIsoDate(provenance['observed_at']),
    `${path}.provenance.observed_at`,
    'must be null or an ISO-8601 timestamp',
  );
  if (expectArray(issues, provenance['evidence_ids'], `${path}.provenance.evidence_ids`)) {
    for (const [index, id] of provenance['evidence_ids'].entries()) {
      expectString(issues, id, `${path}.provenance.evidence_ids[${index}]`);
      if (typeof id === 'string' && id.length > 0) {
        try {
          assertIdOf('evaluation', id);
        } catch (error) {
          issues.push({ path: `${path}.provenance.evidence_ids[${index}]`, message: (error as Error).message });
        }
      }
    }
  }
  if (expectArray(issues, provenance['limitations'], `${path}.provenance.limitations`)) {
    for (const [index, entry] of provenance['limitations'].entries()) {
      expectString(issues, entry, `${path}.provenance.limitations[${index}]`);
    }
  }
  check(issues, typeof provenance['synthetic'] === 'boolean', `${path}.provenance.synthetic`, 'must be a boolean');

  const measurementValue = record['value'];
  const confidence = record['confidence'];
  if (evidenceKind === 'unknown') {
    check(issues, measurementValue === null, `${path}.value`, 'must be null when evidence kind is unknown');
    check(issues, confidence === 0, `${path}.confidence`, 'must be 0 when evidence kind is unknown');
    if (Array.isArray(provenance['evidence_ids'])) {
      check(
        issues,
        (provenance['evidence_ids'] as unknown[]).length === 0,
        `${path}.provenance.evidence_ids`,
        'unknown evidence must not cite evidence ids',
      );
    }
    return;
  }

  if (typeof measurementValue !== 'number' || !Number.isFinite(measurementValue)) {
    issues.push({ path: `${path}.value`, message: 'must be a finite number for non-unknown evidence' });
  } else if (unit === 'ratio') {
    check(issues, measurementValue >= 0 && measurementValue <= 1, `${path}.value`, 'must be within 0..1');
  } else {
    check(issues, measurementValue >= 0, `${path}.value`, 'must be non-negative');
  }
  check(
    issues,
    typeof confidence === 'number' && Number.isFinite(confidence) && confidence >= 0 && confidence <= 1,
    `${path}.confidence`,
    'must be a number within 0..1',
  );
  if (evidenceKind === 'measured') {
    check(
      issues,
      Array.isArray(provenance['evidence_ids']) && (provenance['evidence_ids'] as unknown[]).length > 0,
      `${path}.provenance.evidence_ids`,
      'measured evidence must cite at least one evaluation id',
    );
    check(
      issues,
      isIsoDate(provenance['observed_at']),
      `${path}.provenance.observed_at`,
      'measured evidence must carry an observation timestamp',
    );
  }
}

export function validateCapabilityProfile(value: unknown): ModelCapabilityProfile {
  const issues: IssueList = [];
  if (!expectRecord(issues, value, '$')) {
    finish('ModelCapabilityProfile', issues);
    return value as unknown as ModelCapabilityProfile;
  }
  const record = value;
  check(
    issues,
    record['contract_version'] === INTELLIGENCE_CONTRACT_VERSION,
    '$.contract_version',
    `must be ${INTELLIGENCE_CONTRACT_VERSION}`,
  );
  if (typeof record['model_id'] === 'string') {
    try {
      assertIdOf('model', record['model_id']);
    } catch (error) {
      issues.push({ path: '$.model_id', message: (error as Error).message });
    }
  } else {
    issues.push({ path: '$.model_id', message: 'must be a string' });
  }
  check(issues, typeof record['version'] === 'string' && isVersion(record['version'] as string), '$.version', 'must be a semver string');
  expectString(issues, record['family'], '$.family');

  if (expectRecord(issues, record['capabilities'], '$.capabilities')) {
    for (const [dimension, measurement] of Object.entries(record['capabilities'] as Record<string, unknown>)) {
      if (!(QUALITY_DIMENSIONS as readonly string[]).includes(dimension)) {
        issues.push({ path: `$.capabilities.${dimension}`, message: `unknown capability dimension: ${dimension}` });
        continue;
      }
      validateMeasurement(issues, measurement, `$.capabilities.${dimension}`, 'ratio');
    }
  }
  if (expectRecord(issues, record['characteristics'], '$.characteristics')) {
    const characteristics = record['characteristics'] as Record<string, unknown>;
    if (characteristics['context_tokens'] !== undefined) {
      validateMeasurement(issues, characteristics['context_tokens'], '$.characteristics.context_tokens', 'tokens');
    }
    if (characteristics['typical_latency_ms'] !== undefined) {
      validateMeasurement(issues, characteristics['typical_latency_ms'], '$.characteristics.typical_latency_ms', 'ms');
    }
    if (characteristics['cost_per_mtok_usd'] !== undefined) {
      validateMeasurement(issues, characteristics['cost_per_mtok_usd'], '$.characteristics.cost_per_mtok_usd', 'usd');
    }
    if (characteristics['max_output_tokens'] !== undefined) {
      const max = characteristics['max_output_tokens'];
      check(
        issues,
        typeof max === 'number' && Number.isInteger(max) && max > 0,
        '$.characteristics.max_output_tokens',
        'must be a positive integer',
      );
    }
  }
  if (expectArray(issues, record['known_constraints'], '$.known_constraints')) {
    for (const [index, entry] of (record['known_constraints'] as unknown[]).entries()) {
      expectString(issues, entry, `$.known_constraints[${index}]`);
    }
  }
  finish('ModelCapabilityProfile', issues);
  return value as unknown as ModelCapabilityProfile;
}

export function validateHardConstraints(value: unknown, path = '$.hard'): void {
  const issues: IssueList = [];
  validateHardConstraintsInto(issues, value, path);
  finish('HardConstraints', issues);
}

function validateHardConstraintsInto(issues: IssueList, value: unknown, path: string): void {
  if (!expectRecord(issues, value, path)) return;
  const record = value as Record<string, unknown>;
  if (expectArray(issues, record['capabilities'], `${path}.capabilities`)) {
    for (const [index, entry] of (record['capabilities'] as unknown[]).entries()) {
      const entryPath = `${path}.capabilities[${index}]`;
      if (!expectRecord(issues, entry, entryPath)) continue;
      expectEnum(issues, entry['capability'], `${entryPath}.capability`, QUALITY_DIMENSIONS);
      const minimum = entry['minimum'];
      check(
        issues,
        typeof minimum === 'number' && Number.isFinite(minimum) && minimum >= 0 && minimum <= 1,
        `${entryPath}.minimum`,
        'must be within 0..1',
      );
      const confidence = entry['minimum_confidence'];
      check(
        issues,
        typeof confidence === 'number' && Number.isFinite(confidence) && confidence >= 0 && confidence <= 1,
        `${entryPath}.minimum_confidence`,
        'must be within 0..1',
      );
    }
  }
  for (const key of ['min_context_tokens'] as const) {
    if (record[key] !== undefined) {
      check(
        issues,
        typeof record[key] === 'number' && Number.isInteger(record[key]) && (record[key] as number) > 0,
        `${path}.${key}`,
        'must be a positive integer',
      );
    }
  }
  for (const key of ['max_latency_ms', 'max_cost_per_mtok_usd', 'max_uncertainty'] as const) {
    if (record[key] !== undefined) expectNonNegativeNumber(issues, record[key], `${path}.${key}`);
  }
  if (record['max_uncertainty'] !== undefined) {
    check(issues, (record['max_uncertainty'] as number) <= 1, `${path}.max_uncertainty`, 'must be within 0..1');
  }
  if (record['min_availability'] !== undefined) {
    expectEnum(issues, record['min_availability'], `${path}.min_availability`, ['available', 'degraded'] as const);
  }
}

export function validateTaskRequirements(value: unknown): TaskRequirements {
  const issues: IssueList = [];
  if (!expectRecord(issues, value, '$')) {
    finish('TaskRequirements', issues);
    return value as unknown as TaskRequirements;
  }
  const record = value;
  check(issues, record['contract_version'] === INTELLIGENCE_CONTRACT_VERSION, '$.contract_version', `must be ${INTELLIGENCE_CONTRACT_VERSION}`);
  for (const key of ['requirements_id', 'mission_id', 'step_id'] as const) {
    expectString(issues, record[key], `$.${key}`);
  }
  validateHardConstraintsInto(issues, record['hard'], '$.hard');
  if (record['preferences'] !== undefined) {
    if (expectRecord(issues, record['preferences'], '$.preferences')) {
      const preferences = record['preferences'] as Record<string, unknown>;
      if (preferences['preferred_capabilities'] !== undefined && expectArray(issues, preferences['preferred_capabilities'], '$.preferences.preferred_capabilities')) {
        for (const [index, entry] of (preferences['preferred_capabilities'] as unknown[]).entries()) {
          expectEnum(issues, entry, `$.preferences.preferred_capabilities[${index}]`, QUALITY_DIMENSIONS);
        }
      }
      if (preferences['risk_tolerance'] !== undefined) {
        expectEnum(issues, preferences['risk_tolerance'], '$.preferences.risk_tolerance', ['low', 'normal', 'high'] as const);
      }
    }
  }
  finish('TaskRequirements', issues);
  return value as unknown as TaskRequirements;
}

/**
 * Derives one requirement set per plan step from explicit declarations.
 *
 * There is no implicit default: a step without a declaration is a planning
 * error, because a silent default would let a task run on a model nobody
 * checked against the task's real needs.
 */
export function deriveTaskRequirements(
  plan: Plan,
  declarations: readonly PlanRequirementDeclaration[],
): TaskRequirements[] {
  const issues: IssueList = [];
  const byStep = new Map<string, PlanRequirementDeclaration>();
  for (const [index, declaration] of declarations.entries()) {
    expectString(issues, declaration.step_id, `$[${index}].step_id`);
    if (byStep.has(declaration.step_id)) {
      issues.push({ path: `$[${index}].step_id`, message: `duplicate declaration for ${declaration.step_id}` });
    }
    byStep.set(declaration.step_id, declaration);
  }
  const stepIds = new Set(plan.steps.map((step) => step.step_id));
  for (const stepId of byStep.keys()) {
    if (!stepIds.has(stepId)) issues.push({ path: '$.step_id', message: `declaration for unknown step ${stepId}` });
  }
  const result: TaskRequirements[] = [];
  for (const step of plan.steps) {
    const declaration = byStep.get(step.step_id);
    if (declaration === undefined) {
      issues.push({ path: '$.steps', message: `step ${step.step_id} has no capability requirement declaration` });
      continue;
    }
    const candidate: TaskRequirements = {
      contract_version: INTELLIGENCE_CONTRACT_VERSION,
      requirements_id: `req_${plan.plan_id}_${step.step_id}`,
      mission_id: plan.mission_id,
      step_id: step.step_id,
      hard: declaration.hard,
      preferences: declaration.preferences ?? {},
    };
    try {
      validateTaskRequirements(candidate);
    } catch (error) {
      for (const issue of (error as { issues?: IssueList }).issues ?? []) {
        issues.push({ path: `${step.step_id}${issue.path.slice(1)}`, message: issue.message });
      }
    }
    result.push(candidate);
  }
  finish('PlanRequirementDeclaration[]', issues);
  return result;
}

export function measurementOf(
  profile: ModelCapabilityProfile,
  dimension: QualityDimension,
): CapabilityMeasurement | null {
  return profile.capabilities[dimension] ?? null;
}

export function planStepById(plan: Plan, stepId: string): PlanStep | null {
  return plan.steps.find((step) => step.step_id === stepId) ?? null;
}
