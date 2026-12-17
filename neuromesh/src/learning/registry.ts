/**
 * Open learning-extension registry (M2.6 §3, §12).
 *
 * Registration is open: any component that declares its identity, contract
 * version, capabilities, schemas, resource envelope and effects can register
 * and be discovered without a central allowlist or a change to this file.
 *
 * What is *not* open is the governance boundary: an extension that declares it
 * can grant authority, rewrite policy, change permissions or disable security
 * is rejected at registration, and destructive memory deletion stays behind an
 * explicit governance grant.
 */
import type { IssueList } from '../validation.js';
import { expectArray, expectEnum, expectNonNegativeNumber, expectRecord, expectString, finish } from '../validation.js';
import { DuplicateRegistrationError, NotFoundError, ValidationError } from '../errors.js';
import { assertCompatibleContract, compareVersions, isVersion } from '../version.js';
import type { LearningEffectDeclaration, LearningResourceEnvelope, LearningSchemaBundle } from './contracts.js';
import {
  LEARNING_CONTRACT_VERSION,
  LEARNING_ID_PATTERNS,
  validateLearningEffect,
  validateResourceEnvelope,
  validateSchemaBundle,
} from './contracts.js';

/** The replaceable interfaces of the cognitive architecture. Algorithms are never listed here. */
export const LEARNING_EXTENSION_KINDS = [
  'memory_engine',
  'memory_store',
  'index_strategy',
  'retrieval_strategy',
  'learning_algorithm',
  'reward_function',
  'outcome_evaluator',
  'adaptation_strategy',
  'experiment_design',
  'consolidation_policy',
  'validation_strategy',
] as const;
export type LearningExtensionKind = (typeof LEARNING_EXTENSION_KINDS)[number];

/**
 * Effects an extension may declare. The first five are ordinary cognitive
 * work. The protected five are refused at registration.
 */
export const DECLARABLE_EFFECTS = [
  'read_memory',
  'write_memory',
  'propose_memory',
  'propose_adaptation',
  'evaluate',
  'authority',
  'policy',
  'security',
  'permission',
  'delete_memory',
] as const;
export type DeclarableEffect = (typeof DECLARABLE_EFFECTS)[number];

export const PROTECTED_EFFECTS: readonly string[] = ['authority', 'policy', 'security', 'permission'];

export const EXTENSION_LIFECYCLES = ['registered', 'active', 'disabled'] as const;
export type ExtensionLifecycle = (typeof EXTENSION_LIFECYCLES)[number];

export const HEALTH_STATES = ['healthy', 'degraded', 'unhealthy', 'unknown'] as const;
export type HealthState = (typeof HEALTH_STATES)[number];

export interface ExtensionHealth {
  status: HealthState;
  checked_at: string;
  detail: string;
}

export interface ExtensionManifest {
  extension_id: string;
  contract_version: string;
  kind: LearningExtensionKind;
  display_name: string;
  capabilities: string[];
  schemas: LearningSchemaBundle;
  resources: LearningResourceEnvelope;
  dependencies: string[];
  /** Minimum independent evidence the extension's outputs must carry. */
  provenance_requirements: { min_evidence_level: string; require_independent: boolean };
  compatibility: { core_range: string };
  effects: LearningEffectDeclaration[];
  deterministic: boolean;
  lifecycle: ExtensionLifecycle;
  health: ExtensionHealth;
}

export interface ExtensionEntry<T> {
  manifest: ExtensionManifest;
  implementation: T;
}

export interface RegistrationOptions {
  /** Destructive memory operations need an explicit governance grant (M2.6 §12). */
  governance_grant?: { granted_by: string; scope: 'memory_deletion' };
}

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export function validateExtensionManifest(value: unknown): ExtensionManifest {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<ExtensionManifest>;
  expectString(issues, record.extension_id, '$.extension_id');
  if (typeof record.extension_id === 'string' && !LEARNING_ID_PATTERNS.extension.test(record.extension_id)) {
    issues.push({ path: '$.extension_id', message: `must match ${LEARNING_ID_PATTERNS.extension}` });
  }
  expectString(issues, record.contract_version, '$.contract_version');
  if (typeof record.contract_version === 'string' && !isVersion(record.contract_version)) {
    issues.push({ path: '$.contract_version', message: 'must be a semver string' });
  }
  expectEnum(issues, record.kind, '$.kind', LEARNING_EXTENSION_KINDS);
  expectString(issues, record.display_name, '$.display_name');
  if (expectArray(issues, record.capabilities, '$.capabilities', { minLength: 1 })) {
    const seen = new Set<string>();
    record.capabilities!.forEach((capability, index) => {
      expectString(issues, capability, `$.capabilities[${index}]`);
      if (typeof capability === 'string') {
        if (seen.has(capability)) issues.push({ path: `$.capabilities[${index}]`, message: 'duplicate capability' });
        seen.add(capability);
      }
    });
  }
  try {
    validateSchemaBundle(record.schemas);
  } catch (error) {
    issues.push({ path: '$.schemas', message: (error as Error).message });
  }
  try {
    validateResourceEnvelope(record.resources);
  } catch (error) {
    issues.push({ path: '$.resources', message: (error as Error).message });
  }
  if (expectArray(issues, record.dependencies, '$.dependencies')) {
    record.dependencies!.forEach((dependency, index) => expectString(issues, dependency, `$.dependencies[${index}]`));
  }
  if (expectRecord(issues, record.provenance_requirements, '$.provenance_requirements')) {
    expectString(issues, record.provenance_requirements.min_evidence_level, '$.provenance_requirements.min_evidence_level');
    if (typeof record.provenance_requirements.require_independent !== 'boolean') {
      issues.push({ path: '$.provenance_requirements.require_independent', message: 'must be a boolean' });
    }
  }
  if (expectRecord(issues, record.compatibility, '$.compatibility')) {
    expectString(issues, record.compatibility.core_range, '$.compatibility.core_range');
    if (typeof record.compatibility.core_range === 'string' && record.compatibility.core_range !== '*' &&
        !record.compatibility.core_range.startsWith('^') && !record.compatibility.core_range.startsWith('~') &&
        !SEMVER.test(record.compatibility.core_range)) {
      issues.push({ path: '$.compatibility.core_range', message: 'must be a semver range (*, ^x.y.z, ~x.y.z or exact)' });
    }
  }
  if (expectArray(issues, record.effects, '$.effects', { minLength: 1 })) {
    record.effects!.forEach((effect, index) => {
      try {
        validateLearningEffect(effect);
      } catch (error) {
        issues.push({ path: `$.effects[${index}]`, message: (error as Error).message });
        return;
      }
      const declaration = effect as LearningEffectDeclaration;
      if (PROTECTED_EFFECTS.includes(declaration.effect)) {
        issues.push({
          path: `$.effects[${index}].effect`,
          message: `"${declaration.effect}" is a protected effect; learning extensions cannot declare it`,
        });
      }
      if (!(DECLARABLE_EFFECTS as readonly string[]).includes(declaration.effect)) {
        issues.push({ path: `$.effects[${index}].effect`, message: `must be one of: ${DECLARABLE_EFFECTS.join(', ')}` });
      }
      const isProtected = ['delete_memory'].includes(declaration.effect);
      if (declaration.effect === 'delete_memory' && declaration.protected !== true) {
        issues.push({ path: `$.effects[${index}].protected`, message: 'destructive memory deletion must be declared protected' });
      }
      if (declaration.effect !== 'delete_memory' && declaration.protected !== isProtected) {
        issues.push({ path: `$.effects[${index}].protected`, message: 'ordinary effects cannot be declared protected' });
      }
    });
  }
  if (typeof record.deterministic !== 'boolean') issues.push({ path: '$.deterministic', message: 'must be a boolean' });
  expectEnum(issues, record.lifecycle, '$.lifecycle', EXTENSION_LIFECYCLES);
  if (expectRecord(issues, record.health, '$.health')) {
    expectEnum(issues, record.health.status, '$.health.status', HEALTH_STATES);
    expectString(issues, record.health.checked_at, '$.health.checked_at');
    expectString(issues, record.health.detail, '$.health.detail');
    if (typeof record.health.checked_at === 'string' && Number.isNaN(Date.parse(record.health.checked_at))) {
      issues.push({ path: '$.health.checked_at', message: 'must be an ISO-8601 timestamp' });
    }
  }
  finish('ExtensionManifest', issues);
  return record as ExtensionManifest;
}

export interface DiscoveryQuery {
  kind?: LearningExtensionKind;
  capabilities?: string[];
  /** `true` (default) returns active extensions only. */
  include_disabled?: boolean;
}

/**
 * One registry per interface kind is not required: a single registry indexes by
 * kind and extension id, and keeps every version side by side so two
 * implementations of the same interface coexist.
 */
export class LearningExtensionRegistry<T> {
  readonly #entries = new Map<string, Map<string, ExtensionEntry<T>>>();

  register(manifest: ExtensionManifest, implementation: T, options: RegistrationOptions = {}): ExtensionEntry<T> {
    const validated = validateExtensionManifest(manifest);
    assertCompatibleContract(`extension ${validated.extension_id}`, validated.contract_version, LEARNING_CONTRACT_VERSION);

    const protectedDeclared = validated.effects.some((effect) => effect.protected && effect.effect === 'delete_memory');
    if (protectedDeclared && options.governance_grant?.scope !== 'memory_deletion') {
      throw new ValidationError(`extension ${validated.extension_id}`, [
        {
          path: '$.effects',
          message: 'declares destructive memory deletion without a memory_deletion governance grant',
        },
      ]);
    }

    const versions = this.#entries.get(validated.extension_id) ?? new Map<string, ExtensionEntry<T>>();
    if (versions.has(validated.contract_version)) {
      throw new DuplicateRegistrationError('learning extensions', validated.extension_id, validated.contract_version);
    }
    versions.set(validated.contract_version, { manifest: validated, implementation });
    this.#entries.set(validated.extension_id, versions);
    return { manifest: validated, implementation };
  }

  /** Replace an implementation with a newer version of the same interface and id. */
  replace(manifest: ExtensionManifest, implementation: T, options: RegistrationOptions = {}): ExtensionEntry<T> {
    const existing = this.latest(manifest.extension_id);
    if (!existing) throw new NotFoundError('learning extensions', manifest.extension_id);
    if (compareVersions(manifest.contract_version, existing.manifest.contract_version) <= 0) {
      throw new ValidationError(`extension ${manifest.extension_id}`, [
        { path: '$.contract_version', message: 'a replacement must carry a higher contract version' },
      ]);
    }
    return this.register(manifest, implementation, options);
  }

  latest(extensionId: string): ExtensionEntry<T> | null {
    const versions = this.#entries.get(extensionId);
    if (!versions) return null;
    let best: ExtensionEntry<T> | null = null;
    for (const entry of versions.values()) {
      if (!best || compareVersions(entry.manifest.contract_version, best.manifest.contract_version) > 0) best = entry;
    }
    return best;
  }

  get(extensionId: string, version?: string): ExtensionEntry<T> {
    if (version) {
      const entry = this.#entries.get(extensionId)?.get(version);
      if (!entry) throw new NotFoundError('learning extensions', `${extensionId}@${version}`);
      return entry;
    }
    const entry = this.latest(extensionId);
    if (!entry) throw new NotFoundError('learning extensions', extensionId);
    return entry;
  }

  /** Deterministic discovery: capability match first, then id order. */
  discover(query: DiscoveryQuery = {}): ExtensionEntry<T>[] {
    const required = query.capabilities ?? [];
    const found: ExtensionEntry<T>[] = [];
    for (const versions of this.#entries.values()) {
      const candidate = [...versions.values()].sort((a, b) =>
        compareVersions(b.manifest.contract_version, a.manifest.contract_version),
      )[0];
      if (!candidate) continue;
      if (query.kind && candidate.manifest.kind !== query.kind) continue;
      if (!query.include_disabled && candidate.manifest.lifecycle !== 'active') continue;
      if (!required.every((capability) => candidate.manifest.capabilities.includes(capability))) continue;
      found.push(candidate);
    }
    return found.sort((a, b) => a.manifest.extension_id.localeCompare(b.manifest.extension_id));
  }

  /** Resolve exactly one compatible extension, or explain every rejection. */
  resolve(kind: LearningExtensionKind, required: string[]): { entry: ExtensionEntry<T> } | { reason: string } {
    const candidates = this.discover({ kind, capabilities: required });
    if (candidates.length === 1) return { entry: candidates[0]! };
    if (candidates.length > 1) {
      return { reason: `ambiguous: ${candidates.map((entry) => entry.manifest.extension_id).join(', ')} all match` };
    }
    const all = this.discover({ kind, capabilities: [], include_disabled: true });
    if (all.length === 0) return { reason: `no ${kind} extension is registered` };
    const missing = all.map((entry) => {
      const lacking = required.filter((capability) => !entry.manifest.capabilities.includes(capability));
      if (lacking.length) return `${entry.manifest.extension_id} lacks ${lacking.join(', ')}`;
      return `${entry.manifest.extension_id} is ${entry.manifest.lifecycle}`;
    });
    return { reason: missing.join('; ') };
  }

  setLifecycle(extensionId: string, lifecycle: ExtensionLifecycle): ExtensionManifest {
    const entry = this.get(extensionId);
    entry.manifest.lifecycle = lifecycle;
    return entry.manifest;
  }

  reportHealth(extensionId: string, health: ExtensionHealth): ExtensionManifest {
    if (!(HEALTH_STATES as readonly string[]).includes(health.status)) {
      throw new ValidationError(`extension ${extensionId}`, [{ path: '$.health.status', message: 'invalid health state' }]);
    }
    if (Number.isNaN(Date.parse(health.checked_at))) {
      throw new ValidationError(`extension ${extensionId}`, [{ path: '$.health.checked_at', message: 'must be an ISO-8601 timestamp' }]);
    }
    const entry = this.get(extensionId);
    entry.manifest.health = { ...health };
    return entry.manifest;
  }

  manifests(): ExtensionManifest[] {
    return this.discover({ include_disabled: true }).map((entry) => entry.manifest);
  }

  size(): number {
    let count = 0;
    for (const versions of this.#entries.values()) count += versions.size;
    return count;
  }
}

/** Resolve dependencies in registration order; a missing dependency is an explicit refusal. */
export function resolveDependencies(
  registry: LearningExtensionRegistry<unknown>,
  manifest: ExtensionManifest,
): { ok: true; order: string[] } | { ok: false; missing: string[] } {
  const missing = manifest.dependencies.filter((dependency) => registry.latest(dependency) === null);
  if (missing.length > 0) return { ok: false, missing };
  return { ok: true, order: [...manifest.dependencies, manifest.extension_id] };
}

/** Health is data, not a side effect: an unhealthy extension is skipped by discovery consumers. */
export function extensionIsUsable(entry: ExtensionEntry<unknown>, now_ms: number, max_age_ms = 5 * 60_000): boolean {
  if (entry.manifest.lifecycle !== 'active') return false;
  if (entry.manifest.health.status === 'unhealthy') return false;
  const checked = Date.parse(entry.manifest.health.checked_at);
  if (Number.isNaN(checked)) return false;
  if (now_ms - checked > max_age_ms) return false;
  return true;
}

/** Not used for scheduling; kept so a resource envelope can be read without string parsing. */
export function envelopeFits(envelope: LearningResourceEnvelope, used: { records: number; ms: number; bytes: number }): boolean {
  return used.records <= envelope.max_records && used.ms <= envelope.max_ms && used.bytes <= envelope.max_bytes;
}
