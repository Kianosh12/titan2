/**
 * Bounded adaptive replanning (M2.5 §7–§8).
 *
 * Revisions are minimal and explicit: unchanged steps are carried over
 * byte-for-byte, only declared changes are applied, completed work is preserved,
 * and a revision that would widen authority is refused. Revision count, model
 * switches and repeated identical revisions are capped, so a replanning loop
 * terminates instead of regenerating plans forever.
 *
 * Durability is delegated to M2.3: the ledger uses the same revision increment
 * rule and the same structured error vocabulary, and a revised plan is designed
 * to be committed through `ExecutionCoordinator` (see the durable recovery test).
 */

import type { Plan, PlanStep } from '../cognitive/contracts.js';
import type { DurableResult } from '../durable/errors.js';
import { fail, ok } from '../durable/errors.js';
import { nextRevision } from '../durable/revision.js';
import type { IssueList } from '../validation.js';
import { check, expectArray, expectEnum } from '../validation.js';
import type { AuthorityViolation } from './plan-authority.js';
import { planAuthorityViolations } from './plan-authority.js';
import type { ResourceEstimate } from './resources.js';
import { validateResourceEstimate } from './resources.js';

export const REPLAN_CONTRACT_VERSION = '1.0.0' as const;

export const REPLAN_TRIGGERS = [
  'model_unavailable',
  'capability_failure',
  'dependency_failure',
  'evidence_invalidated',
  'budget_exceeded',
  'collaboration_conflict',
  'quality_below_threshold',
] as const;
export type ReplanTrigger = (typeof REPLAN_TRIGGERS)[number];

export const RISK_LEVELS = ['low', 'medium', 'high'] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export interface PlanChanges {
  changed_steps?: PlanStep[];
  removed_step_ids?: string[];
  added_steps?: PlanStep[];
}

export interface RevisionEvidence {
  trigger: ReplanTrigger;
  reason: string;
  evidence_ids: string[];
  observed_at: string;
}

export interface RiskAssessment {
  level: RiskLevel;
  notes: string[];
}

export interface ModelSwitch {
  from_model_id: string;
  to_model_id: string;
}

export interface PlanRevisionRecord {
  contract_version: string;
  revision_id: string;
  mission_id: string;
  plan_id: string;
  parent_version: number;
  version: number;
  trigger: ReplanTrigger;
  reason: string;
  evidence_ids: string[];
  changed_tasks: string[];
  added_tasks: string[];
  removed_tasks: string[];
  preserved_completed: string[];
  model_switch: ModelSwitch | null;
  resource_impact: ResourceEstimate[];
  risk: RiskAssessment;
  validation: { status: 'valid'; issues: string[]; authority: AuthorityViolation[] };
  created_at: string;
}

export interface RevisionPolicy {
  max_revisions: number;
  max_identical_revisions: number;
  max_model_switches: number;
}

export const DEFAULT_REVISION_POLICY: Readonly<RevisionPolicy> = Object.freeze({
  max_revisions: 5,
  max_identical_revisions: 2,
  max_model_switches: 2,
});

export interface ReplanRequest {
  parent: Plan;
  changes: PlanChanges;
  completed_step_ids: string[];
  context: RevisionEvidence;
  model_switch?: ModelSwitch | null;
  resource_impact?: ResourceEstimate[];
  risk: RiskAssessment;
}

export const REPLAN_REJECTION_CODES = [
  'revision_limit',
  'switch_limit',
  'replan_loop',
  'invalid_evidence',
  'invalid_step',
  'no_change',
  'undeclared_change',
  'completed_task_modified',
  'authority_expansion',
] as const;
export type ReplanRejectionCode = (typeof REPLAN_REJECTION_CODES)[number];

export interface ReplanRejection {
  status: 'rejected';
  code: ReplanRejectionCode;
  issues: string[];
  authority: AuthorityViolation[];
}

export interface ReplanAccepted {
  status: 'accepted';
  plan: Plan;
  record: PlanRevisionRecord;
}

export type ReplanOutcome = ReplanAccepted | ReplanRejection;

export class AdaptivePlanner {
  readonly #policy: RevisionPolicy;
  readonly #records = new Map<string, PlanRevisionRecord[]>();

  constructor(policy: RevisionPolicy = DEFAULT_REVISION_POLICY) {
    this.#policy = { ...policy };
  }

  history(missionId: string): PlanRevisionRecord[] {
    return (this.#records.get(missionId) ?? []).map(cloneRecord);
  }

  revisionCount(missionId: string): number {
    return (this.#records.get(missionId) ?? []).length;
  }

  revise(request: ReplanRequest): ReplanOutcome {
    const issues = validateReplanRequest(request);
    if (issues.length > 0) {
      return { status: 'rejected', code: 'invalid_evidence', issues: issues.map((issue) => `${issue.path}: ${issue.message}`), authority: [] };
    }
    const history = this.#records.get(request.parent.mission_id) ?? [];
    if (history.length >= this.#policy.max_revisions) {
      return {
        status: 'rejected',
        code: 'revision_limit',
        issues: [`mission already holds ${history.length} revisions; limit is ${this.#policy.max_revisions}`],
        authority: [],
      };
    }

    const plannedSwitch = request.model_switch ?? null;
    const switches = history.filter((record) => record.model_switch !== null).length;
    if (plannedSwitch !== null && switches >= this.#policy.max_model_switches) {
      return {
        status: 'rejected',
        code: 'switch_limit',
        issues: [`mission already switched models ${switches} times; limit is ${this.#policy.max_model_switches}`],
        authority: [],
      };
    }

    const signature = revisionSignature(request);
    const identical = history.filter((record) => recordSignature(record) === signature).length;
    if (identical >= this.#policy.max_identical_revisions) {
      return {
        status: 'rejected',
        code: 'replan_loop',
        issues: [`the same revision (${signature}) was already applied ${identical} time(s); limit is ${this.#policy.max_identical_revisions}`],
        authority: [],
      };
    }

    const built = applyChanges(request);
    if (built.status === 'rejected') return built;

    const child: Plan = {
      plan_id: request.parent.plan_id,
      version: nextRevision(request.parent.version),
      mission_id: request.parent.mission_id,
      brain_id: request.parent.brain_id,
      origin: 'revision',
      steps: built.steps,
      created_at: request.context.observed_at,
      provenance: request.parent.provenance,
    };

    const completed = [...new Set(request.completed_step_ids)].sort();
    const parentById = new Map(request.parent.steps.map((step) => [step.step_id, step]));
    for (const stepId of completed) {
      const before = parentById.get(stepId);
      const after = built.steps.find((step) => step.step_id === stepId);
      if (before === undefined) {
        return reject('completed_task_modified', [`completed step ${stepId} does not exist in the parent plan`]);
      }
      if (after === undefined || stableStep(after) !== stableStep(before)) {
        return reject('completed_task_modified', [`completed step ${stepId} was removed or changed by the revision`]);
      }
    }

    const authority = planAuthorityViolations(request.parent, child);
    if (authority.length > 0) {
      return {
        status: 'rejected',
        code: 'authority_expansion',
        issues: authority.map((violation) => violation.detail),
        authority,
      };
    }

    const record: PlanRevisionRecord = {
      contract_version: REPLAN_CONTRACT_VERSION,
      revision_id: `rev_${request.parent.plan_id}_${child.version}`,
      mission_id: request.parent.mission_id,
      plan_id: request.parent.plan_id,
      parent_version: request.parent.version,
      version: child.version,
      trigger: request.context.trigger,
      reason: request.context.reason,
      evidence_ids: [...new Set(request.context.evidence_ids)].sort(),
      changed_tasks: built.changed,
      added_tasks: built.added,
      removed_tasks: built.removed,
      preserved_completed: completed,
      model_switch: plannedSwitch,
      resource_impact: (request.resource_impact ?? []).map((estimate) => ({ ...estimate })),
      risk: { level: request.risk.level, notes: [...request.risk.notes] },
      validation: { status: 'valid', issues: [], authority: [] },
      created_at: request.context.observed_at,
    };
    this.#records.set(request.parent.mission_id, [...history, record]);
    return { status: 'accepted', plan: child, record };
  }
}

/* ------------------------------------------------------------------ */
/* Plan construction                                                   */
/* ------------------------------------------------------------------ */

interface BuiltPlan {
  status: 'built';
  steps: PlanStep[];
  changed: string[];
  added: string[];
  removed: string[];
}

function applyChanges(request: ReplanRequest): BuiltPlan | ReplanRejection {
  const parentIds = new Map(request.parent.steps.map((step) => [step.step_id, step]));
  const changed = request.changes.changed_steps ?? [];
  const added = request.changes.added_steps ?? [];
  const removed = [...new Set(request.changes.removed_step_ids ?? [])];
  const changedById = new Map<string, PlanStep>();
  const issues: string[] = [];

  for (const step of changed) {
    if (!parentIds.has(step.step_id)) issues.push(`changed step ${step.step_id} does not exist in the parent plan`);
    if (changedById.has(step.step_id)) issues.push(`step ${step.step_id} is declared as changed twice`);
    changedById.set(step.step_id, step);
  }
  for (const stepId of removed) {
    if (!parentIds.has(stepId)) issues.push(`removed step ${stepId} does not exist in the parent plan`);
    if (changedById.has(stepId)) issues.push(`step ${stepId} is both changed and removed`);
  }
  const addedIds = new Set<string>();
  for (const step of added) {
    if (parentIds.has(step.step_id) || removed.includes(step.step_id) || addedIds.has(step.step_id)) {
      issues.push(`added step ${step.step_id} collides with an existing, removed or duplicate step id`);
    }
    addedIds.add(step.step_id);
    if (step.step_id.trim() === '' || step.action.trim() === '') issues.push('added steps need a non-empty id and action');
  }
  if (issues.length > 0) return reject('invalid_step', issues);

  const steps: PlanStep[] = [];
  const changedTasks: string[] = [];
  for (const step of request.parent.steps) {
    if (removed.includes(step.step_id)) continue;
    const replacement = changedById.get(step.step_id);
    if (replacement === undefined) {
      steps.push(step);
      continue;
    }
    if (stableStep(replacement) === stableStep(step)) {
      return reject('no_change', [`step ${step.step_id} is declared as changed but is identical to the parent step`]);
    }
    steps.push(replacement);
    changedTasks.push(step.step_id);
  }
  steps.push(...added);

  if (changedTasks.length === 0 && added.length === 0 && removed.length === 0) {
    return reject('no_change', ['the revision changes no step']);
  }
  // A dependency may not point at a step the revision removed.
  for (const step of steps) {
    for (const dependency of step.depends_on) {
      if (removed.includes(dependency) && !steps.some((candidate) => candidate.step_id === dependency)) {
        return reject('invalid_step', [`step ${step.step_id} still depends on removed step ${dependency}`]);
      }
    }
  }

  return {
    status: 'built',
    steps,
    changed: changedTasks,
    added: added.map((step) => step.step_id).sort(),
    removed: [...removed].sort(),
  };
}

function reject(code: ReplanRejectionCode, issues: string[], authority: AuthorityViolation[] = []): ReplanRejection {
  return { status: 'rejected', code, issues, authority };
}

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

function validateReplanRequest(request: ReplanRequest): IssueList {
  const issues: IssueList = [];
  if (!request || typeof request !== 'object') return [{ path: '$', message: 'must be an object' }];
  const parent = request.parent;
  if (typeof parent !== 'object' || parent === null) {
    issues.push({ path: '$.parent', message: 'must be a plan' });
    return issues;
  }
  for (const key of ['plan_id', 'mission_id', 'brain_id'] as const) {
    if (typeof parent[key] !== 'string' || parent[key] === '') issues.push({ path: `$.parent.${key}`, message: 'must be a non-empty string' });
  }
  check(issues, Number.isInteger(parent.version) && parent.version >= 0, '$.parent.version', 'must be a non-negative integer');
  if (!Array.isArray(parent.steps)) issues.push({ path: '$.parent.steps', message: 'must be an array' });
  const context = request.context;
  if (typeof context !== 'object' || context === null) {
    issues.push({ path: '$.context', message: 'must be revision evidence' });
    return issues;
  }
  expectEnum(issues, context.trigger, '$.context.trigger', REPLAN_TRIGGERS);
  if (typeof context.reason !== 'string' || context.reason.trim() === '') {
    issues.push({ path: '$.context.reason', message: 'a revision needs a reason' });
  }
  if (expectArray(issues, context.evidence_ids, '$.context.evidence_ids', { minLength: 1 })) {
    for (const [index, id] of (context.evidence_ids as unknown[]).entries()) {
      if (typeof id !== 'string' || id === '') issues.push({ path: `$.context.evidence_ids[${index}]`, message: 'must be a non-empty string' });
    }
  }
  if (typeof context.observed_at !== 'string' || Number.isNaN(Date.parse(context.observed_at))) {
    issues.push({ path: '$.context.observed_at', message: 'must be an ISO-8601 timestamp' });
  }
  if (typeof request.risk !== 'object' || request.risk === null) {
    issues.push({ path: '$.risk', message: 'must be a risk assessment' });
  } else {
    expectEnum(issues, request.risk.level, '$.risk.level', RISK_LEVELS);
    if (expectArray(issues, request.risk.notes, '$.risk.notes')) {
      for (const [index, note] of (request.risk.notes as unknown[]).entries()) {
        if (typeof note !== 'string') issues.push({ path: `$.risk.notes[${index}]`, message: 'must be a string' });
      }
    }
  }
  if (expectArray(issues, request.completed_step_ids, '$.completed_step_ids')) {
    for (const [index, id] of (request.completed_step_ids as unknown[]).entries()) {
      if (typeof id !== 'string' || id === '') issues.push({ path: `$.completed_step_ids[${index}]`, message: 'must be a non-empty string' });
    }
  }
  for (const [index, estimate] of (request.resource_impact ?? []).entries()) {
    try {
      validateResourceEstimate(estimate);
    } catch (error) {
      for (const issue of (error as { issues?: IssueList }).issues ?? []) {
        issues.push({ path: `$.resource_impact[${index}]${issue.path.slice(1)}`, message: issue.message });
      }
    }
  }
  if (request.model_switch !== undefined && request.model_switch !== null) {
    if (typeof request.model_switch !== 'object') issues.push({ path: '$.model_switch', message: 'must be null or a switch record' });
  }
  return issues;
}

/* ------------------------------------------------------------------ */
/* Durable revision ledger                                             */
/* ------------------------------------------------------------------ */

export interface LedgerEntry {
  revision: number;
  plan: Plan;
  records: PlanRevisionRecord[];
}

export interface CommitRevisionInput {
  mission_id: string;
  expected_revision: number;
  plan: Plan;
  record: PlanRevisionRecord;
}

/**
 * CAS ledger for plan revisions. The revision number follows the M2.3 rule
 * (`nextRevision`) and a stale expected revision is refused with the same
 * `stale_revision` error code the durable coordinator uses.
 */
export class PlanRevisionLedger {
  readonly #entries = new Map<string, LedgerEntry>();

  open(plan: Plan): DurableResult<LedgerEntry> {
    if (this.#entries.has(plan.mission_id)) {
      return fail('idempotency_conflict', `mission ${plan.mission_id} already has an open ledger entry`);
    }
    const entry: LedgerEntry = { revision: 0, plan, records: [] };
    this.#entries.set(plan.mission_id, entry);
    return ok(cloneEntry(entry));
  }

  current(missionId: string): LedgerEntry | null {
    const entry = this.#entries.get(missionId);
    return entry === undefined ? null : cloneEntry(entry);
  }

  commit(input: CommitRevisionInput): DurableResult<LedgerEntry> {
    const current = this.#entries.get(input.mission_id);
    if (current === undefined) return fail('not_found', `no ledger entry for mission ${input.mission_id}`);
    if (current.revision !== input.expected_revision) {
      return fail('stale_revision', `expected revision ${input.expected_revision}, current is ${current.revision}`, {
        expected: input.expected_revision,
        current: current.revision,
      });
    }
    if (input.plan.mission_id !== input.mission_id) {
      return fail('invalid_input', 'plan mission does not match the ledger mission');
    }
    if (input.record.version !== input.plan.version || input.record.parent_version !== current.plan.version) {
      return fail('invalid_input', 'revision record does not match the plan versions it describes');
    }
    const revision = nextRevision(current.revision);
    const entry: LedgerEntry = {
      revision,
      plan: input.plan,
      records: [...current.records, input.record],
    };
    this.#entries.set(input.mission_id, entry);
    return ok(cloneEntry(entry));
  }

  history(missionId: string): PlanRevisionRecord[] {
    const entry = this.#entries.get(missionId);
    return entry === undefined ? [] : entry.records.map(cloneRecord);
  }
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function revisionSignature(request: ReplanRequest): string {
  const changed = [...(request.changes.changed_steps ?? []).map((step) => step.step_id), ...(request.changes.removed_step_ids ?? []), ...(request.changes.added_steps ?? []).map((step) => step.step_id)].sort();
  return `${request.context.trigger}|${[...request.context.evidence_ids].sort().join(',')}|${changed.join(',')}`;
}

function recordSignature(record: PlanRevisionRecord): string {
  const changed = [...record.changed_tasks, ...record.removed_tasks, ...record.added_tasks].sort();
  return `${record.trigger}|${record.evidence_ids.join(',')}|${changed.join(',')}`;
}

function stableStep(step: PlanStep): string {
  return JSON.stringify({
    step_id: step.step_id,
    action: step.action,
    depends_on: [...step.depends_on],
    expected_outcome: step.expected_outcome,
    constraints: [...step.constraints],
    verification: step.verification,
    scope: {
      domains: [...step.scope.domains].sort(),
      mission_ids: [...step.scope.mission_ids].sort(),
      unit_ids: [...step.scope.unit_ids].sort(),
      team_ids: [...step.scope.team_ids].sort(),
    },
  });
}

function cloneRecord(record: PlanRevisionRecord): PlanRevisionRecord {
  return {
    ...record,
    evidence_ids: [...record.evidence_ids],
    changed_tasks: [...record.changed_tasks],
    added_tasks: [...record.added_tasks],
    removed_tasks: [...record.removed_tasks],
    preserved_completed: [...record.preserved_completed],
    resource_impact: record.resource_impact.map((estimate) => ({ ...estimate })),
    risk: { level: record.risk.level, notes: [...record.risk.notes] },
    validation: { ...record.validation, issues: [...record.validation.issues], authority: [...record.validation.authority] },
  };
}

function cloneEntry(entry: LedgerEntry): LedgerEntry {
  return { revision: entry.revision, plan: entry.plan, records: entry.records.map(cloneRecord) };
}

