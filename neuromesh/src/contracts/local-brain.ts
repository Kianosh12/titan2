import type { IssueList } from '../validation.js';
import { expectRecord, finish } from '../validation.js';
import type { ValidationIssue } from '../errors.js';
import { ValidationError } from '../errors.js';
import type { BrainId } from '../ids.js';
import type { BrainContract, BrainType, DecisionRight } from './brain.js';
import { validateBrainContract } from './brain.js';
import type { Extensions } from './common.js';

/**
 * Phase 2 brain vocabulary. The Phase 1 constant `BRAIN_TYPES` is deliberately
 * left untouched: a Phase 1 validator must keep rejecting `local` (fail-closed)
 * instead of admitting a brain it cannot govern. See AD-15.
 */
export const BRAIN_TYPES_V2 = ['central', 'team', 'local'] as const;
export type BrainTypeV2 = (typeof BRAIN_TYPES_V2)[number];

export const LOCAL_BRAIN_MARKER = 'local_brain' as const;
export const MAX_BRAIN_HIERARCHY_DEPTH = 4;

export type BrainContractV2 = Omit<BrainContract, 'type'> & { type: BrainTypeV2 };

/** Rights a local brain may never hold or receive, whatever its metadata says. */
export const LOCAL_FORBIDDEN_RIGHTS: readonly DecisionRight[] = [
  'policy.set',
  'agent.define',
  'skill.register',
  'mission.cancel',
  'resource.allocate',
] as const;

export interface BrainValidationContext {
  /** Brains already known to the caller; used for parent existence checks. */
  known_brain_ids?: readonly string[];
}

export function readCapabilities(brain: { extensions?: Extensions }): string[] {
  const raw = brain.extensions?.capabilities;
  return Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === 'string') : [];
}

export function hasLocalBrainMarker(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  return readCapabilities(value as { extensions?: Extensions }).includes(LOCAL_BRAIN_MARKER);
}

export function isLocalBrain(value: unknown): value is BrainContractV2 {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  return (value as { type?: unknown }).type === 'local' && hasLocalBrainMarker(value);
}

function validateLocalExtension(issues: IssueList, brain: Partial<BrainContractV2>): void {
  if (!hasLocalBrainMarker(brain)) {
    issues.push({
      path: '$.extensions.capabilities',
      message: `a local brain must declare the "${LOCAL_BRAIN_MARKER}" capability marker`,
    });
  }
  const rights = Array.isArray(brain.decision_rights) ? brain.decision_rights : [];
  for (const right of rights) {
    if ((LOCAL_FORBIDDEN_RIGHTS as readonly string[]).includes(String(right))) {
      issues.push({ path: '$.decision_rights', message: `a local brain may not hold "${String(right)}"` });
    }
  }
  if (brain.governance && typeof brain.governance === 'object') {
    const governance = brain.governance as Partial<BrainContract['governance']>;
    if (!governance.parent_brain_id) {
      issues.push({ path: '$.governance.parent_brain_id', message: 'a local brain must name its parent brain' });
    }
    if (governance.arbitration === 'peer_negotiation') {
      issues.push({
        path: '$.governance.arbitration',
        message: 'a local brain arbitrates through its parent (central_decides or escalate)',
      });
    }
  }
  if (brain.scope && typeof brain.scope === 'object') {
    const domains = (brain.scope as Partial<BrainContract['scope']>).domains;
    if (!Array.isArray(domains) || domains.length === 0) {
      issues.push({ path: '$.scope.domains', message: 'a local brain must own at least one domain' });
    }
  }
  if (brain.delegation && typeof brain.delegation === 'object') {
    const maxDepth = (brain.delegation as Partial<BrainContract['delegation']>).max_depth;
    if (maxDepth !== undefined && (typeof maxDepth !== 'number' || maxDepth < 0 || maxDepth > 1)) {
      issues.push({ path: '$.delegation.max_depth', message: 'a local brain may delegate at most one level (0 or 1)' });
    }
  }
}

/**
 * Version-aware brain validator: `central`/`team` are delegated to the Phase 1
 * validator unchanged; `local` requires the extension marker and a parent.
 * A marker on a non-local brain is rejected so a type cannot be relabelled.
 */
export function validateBrainContractV2(value: unknown): BrainContractV2 {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ValidationError('brain', [{ path: '$', message: 'must be an object' }]);
  }
  const candidate = value as Partial<BrainContractV2> & Record<string, unknown>;
  if (candidate.type === 'local') {
    const issues: IssueList = [];
    const brain = (expectRecord(issues, value, '$') ? value : {}) as Partial<BrainContractV2>;
    validateLocalExtension(issues, brain);
    // Shape checks reuse the Phase 1 validator by presenting the local document
    // as a team brain; only the discriminator and the hierarchy roles differ.
    const phase1Shape = { ...(value as Record<string, unknown>), type: 'team' as BrainType };
    try {
      validateBrainContract(phase1Shape);
    } catch (error) {
      for (const issue of (error as { issues?: ValidationIssue[] }).issues ?? []) issues.push(issue);
    }
    finish('brain', issues);
    return { ...(value as BrainContractV2) };
  }
  const validated = validateBrainContract(value);
  if (hasLocalBrainMarker(validated)) {
    throw new ValidationError('brain', [
      {
        path: '$.extensions.capabilities',
        message: `the "${LOCAL_BRAIN_MARKER}" marker is only valid on a local brain`,
      },
    ]);
  }
  return { ...validated, type: validated.type as BrainTypeV2 };
}

function parentOf(brain: BrainContractV2): string | null {
  const parent = brain.governance?.parent_brain_id;
  return typeof parent === 'string' && parent.length > 0 ? parent : null;
}

function rightsSubset(child: readonly string[], parent: readonly string[]): string[] {
  return child.filter((right) => !parent.includes(right));
}

/**
 * V2 hierarchy rules, applied to every non-central brain including `local`.
 * Phase 1's walker only follows `team` parents and therefore never inspected a
 * local brain; this walker is the one the organization layer uses.
 */
export function validateBrainHierarchyV2(brains: readonly BrainContractV2[]): void {
  const issues: IssueList = [];
  const byId = new Map<string, BrainContractV2>();
  for (const brain of brains) {
    if (byId.has(brain.brain_id)) {
      issues.push({ path: `$.brains[${brain.brain_id}]`, message: 'duplicate brain id' });
    }
    byId.set(brain.brain_id, brain);
  }
  const centrals = brains.filter((brain) => brain.type === 'central');
  if (centrals.length !== 1) {
    issues.push({ path: '$.brains', message: `expected exactly one central brain, found ${centrals.length}` });
  }
  for (const brain of brains) {
    const parentId = parentOf(brain);
    if (brain.type === 'central') {
      if (parentId !== null) {
        issues.push({ path: `$.brains[${brain.brain_id}].governance.parent_brain_id`, message: 'a central brain has no parent' });
      }
      continue;
    }
    if (parentId === null) {
      issues.push({ path: `$.brains[${brain.brain_id}].governance.parent_brain_id`, message: 'a non-central brain must name a parent' });
      continue;
    }
    const parent = byId.get(parentId);
    if (!parent) {
      issues.push({
        path: `$.brains[${brain.brain_id}].governance.parent_brain_id`,
        message: `unknown parent brain "${parentId}"`,
      });
      continue;
    }
    if (parent.type === 'local') {
      issues.push({
        path: `$.brains[${brain.brain_id}].governance.parent_brain_id`,
        message: 'a local brain cannot parent another brain in M2.1',
      });
    }
    const exceeded = rightsSubset(brain.decision_rights, parent.decision_rights);
    if (exceeded.length > 0) {
      issues.push({
        path: `$.brains[${brain.brain_id}].decision_rights`,
        message: `rights not held by parent "${parentId}": ${exceeded.join(', ')}`,
      });
    }
    if (parent.type === 'team') {
      const units = brain.scope.unit_ids.filter((unit) => !parent.scope.unit_ids.includes(unit));
      const teams = brain.scope.team_ids.filter((team) => !parent.scope.team_ids.includes(team));
      if (units.length > 0 || teams.length > 0) {
        issues.push({
          path: `$.brains[${brain.brain_id}].scope`,
          message: `units/teams outside the parent scope "${parentId}"`,
        });
      }
      const domains = brain.scope.domains.filter((domain) => !parent.scope.domains.includes(domain));
      if (domains.length > 0) {
        issues.push({
          path: `$.brains[${brain.brain_id}].scope.domains`,
          message: `domains outside the parent scope "${parentId}": ${domains.join(', ')}`,
        });
      }
    }
  }
  // Bounded ancestor walk detects cycles and over-deep hierarchies.
  for (const brain of brains) {
    let current: BrainContractV2 | undefined = brain;
    const seen = new Set<string>();
    let depth = 0;
    while (current) {
      if (seen.has(current.brain_id)) {
        issues.push({ path: `$.brains[${brain.brain_id}]`, message: 'brain hierarchy contains a cycle' });
        break;
      }
      seen.add(current.brain_id);
      const parentId = parentOf(current);
      current = parentId ? byId.get(parentId) : undefined;
      depth += 1;
      if (depth > MAX_BRAIN_HIERARCHY_DEPTH) {
        issues.push({
          path: `$.brains[${brain.brain_id}]`,
          message: `brain hierarchy exceeds ${MAX_BRAIN_HIERARCHY_DEPTH} levels`,
        });
        break;
      }
    }
  }
  finish('brain hierarchy', issues);
}

export type RollbackReadiness = 'legacy_readable' | 'v2_only_quarantine' | 'invalid';
export type CompatibilityVerdict = 'legacy_and_v2' | 'v2_only' | 'legacy_only' | 'rejected';

export interface BrainCompatibilityReport {
  brain_id: string | null;
  legacy: { accepted: boolean; issues: readonly ValidationIssue[] };
  v2: { accepted: boolean; issues: readonly ValidationIssue[] };
  verdict: CompatibilityVerdict;
  rollback: RollbackReadiness;
  recommendation: 'accept' | 'quarantine' | 'reject';
}

function collectIssues(value: unknown, validator: (value: unknown) => unknown): { accepted: boolean; issues: ValidationIssue[] } {
  try {
    validator(value);
    return { accepted: true, issues: [] };
  } catch (error) {
    return { accepted: false, issues: (error as { issues?: ValidationIssue[] }).issues ?? [{ path: '$', message: String(error) }] };
  }
}

/**
 * Runs both validators without trusting either alone. A document only the V2
 * layer accepts is quarantined for older readers instead of being upgraded.
 */
export function shadowValidateBrain(value: unknown): BrainCompatibilityReport {
  const legacy = collectIssues(value, validateBrainContract);
  const v2 = collectIssues(value, validateBrainContractV2);
  const brainId = typeof value === 'object' && value !== null && typeof (value as { brain_id?: unknown }).brain_id === 'string'
    ? ((value as { brain_id: string }).brain_id)
    : null;
  let verdict: CompatibilityVerdict;
  if (legacy.accepted && v2.accepted) verdict = 'legacy_and_v2';
  else if (v2.accepted) verdict = 'v2_only';
  else if (legacy.accepted) verdict = 'legacy_only';
  else verdict = 'rejected';
  const rollback: RollbackReadiness =
    verdict === 'legacy_and_v2' ? 'legacy_readable' : verdict === 'v2_only' ? 'v2_only_quarantine' : 'invalid';
  const recommendation =
    verdict === 'legacy_and_v2' || verdict === 'v2_only' ? (verdict === 'v2_only' ? 'quarantine' : 'accept') : 'reject';
  return { brain_id: brainId, legacy, v2, verdict, rollback, recommendation };
}

export function classifyRollbackReadiness(value: unknown): RollbackReadiness {
  return shadowValidateBrain(value).rollback;
}

export interface QuarantineBuckets {
  readable: string[];
  quarantined: string[];
  invalid: string[];
}

/**
 * Provider-neutral rollback scan over already-decoded rows. Callers keep their
 * own query; this function never touches SQL or a transport.
 */
export function quarantineBrainRecords(records: readonly unknown[]): QuarantineBuckets {
  const buckets: QuarantineBuckets = { readable: [], quarantined: [], invalid: [] };
  for (const record of records) {
    const report = shadowValidateBrain(record);
    const key = report.brain_id ?? 'unknown';
    if (report.rollback === 'legacy_readable') buckets.readable.push(key);
    else if (report.rollback === 'v2_only_quarantine') buckets.quarantined.push(key);
    else buckets.invalid.push(key);
  }
  return buckets;
}

export interface LocalBrainCharter {
  mission_scope: string;
  deliverables: string[];
  escalation_contact_brain_id: BrainId;
}

/** Reserved for M2.2 formation; validated shape only, nothing schedules from it. */
export interface LocalBrainExtension {
  kind: typeof LOCAL_BRAIN_MARKER;
  charter: LocalBrainCharter;
  department_id?: string;
}
