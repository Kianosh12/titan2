/**
 * Mission contracts (Phase B) — Brief → Specification → Plan for the
 * Spec-Driven Supervisor.
 *
 * Plain data plus pure validators: no engine, no store access, no planner
 * changes. A mission plan is the existing `ExecutionPlan`; `PlannedTask` gained
 * only optional link fields, so plans without a specification keep working.
 */

import type {
  CriterionId,
  ExecutionPlan,
  RequirementId,
} from './contracts';
import { isCriterionId, isRequirementId } from './contracts';

export type MissionStatus =
  | 'draft'
  | 'briefed'
  | 'specified'
  | 'planned'
  | 'running'
  | 'blocked'
  | 'completed'
  | 'failed'
  | 'cancelled';

export const MISSION_STATUSES: readonly MissionStatus[] = [
  'draft',
  'briefed',
  'specified',
  'planned',
  'running',
  'blocked',
  'completed',
  'failed',
  'cancelled',
];

/** Document kinds stored per mission; each kind has its own version line. */
export type MissionDocumentKind = 'brief' | 'specification' | 'plan';

export interface MissionDocumentRef {
  kind: MissionDocumentKind;
  version: number;
}

/** The mission record itself: identity, lifecycle and current document versions. */
export interface Mission {
  mission_id: string;
  objective: string;
  status: MissionStatus;
  /** Monotonic revision of the whole mission; replanning bumps it. */
  revision: number;
  current_brief: number;
  current_specification: number;
  current_plan: number;
  created_at: string;
  updated_at: string;
}

export interface MissionBrief {
  mission_id: string;
  version: number;
  /** The user's actual goal, restated — never a new objective. */
  goal: string;
  constraints: string[];
  non_goals: string[];
  success_signals: string[];
  created_at: string;
  /**
   * Phase C additions, optional so a Phase B brief keeps validating:
   * observable outcomes, separated assumptions and the open questions that
   * would change design or execution.
   */
  expected_outcomes?: string[];
  assumptions?: string[];
  open_questions?: string[];
}

/** Requirement priority, using the fixed must/should/could scale. */
export type RequirementPriority = 'must' | 'should' | 'could';

export const REQUIREMENT_PRIORITIES: readonly RequirementPriority[] = ['must', 'should', 'could'];

/**
 * `goal_ref` vocabulary: `goal` is the brief's primary goal, `outcome:<n>` is
 * the n-th (1-based) expected outcome. Every requirement names one of them so a
 * specification can be checked for goal coverage.
 */
export const PRIMARY_GOAL_REF = 'goal';

export function outcomeGoalRef(index1Based: number): string {
  return `outcome:${index1Based}`;
}

export type CriterionVerification = 'test' | 'manual' | 'artifact';

export interface Criterion {
  /** `<RequirementId>.AC-<n>` — stable across plan revisions. */
  id: CriterionId;
  text: string;
  verification: CriterionVerification;
}

export interface Requirement {
  id: RequirementId;
  statement: string;
  acceptance_criteria: Criterion[];
  /** Where the requirement came from (request text, brief section, decision id). */
  source_refs: string[];
  /** Phase C additions; optional for Phase B compatibility. */
  priority?: RequirementPriority;
  /** Brief goal or expected outcome this requirement serves. */
  goal_ref?: string;
  /** Other requirements that must be satisfied first. */
  depends_on?: RequirementId[];
  /** Brief constraints this requirement is bound by. */
  constraints?: string[];
}

export interface Specification {
  mission_id: string;
  version: number;
  requirements: Requirement[];
  created_at: string;
}

const VERIFICATIONS: readonly CriterionVerification[] = ['test', 'manual', 'artifact'];

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

export function validateBrief(input: unknown): { ok: true; brief: MissionBrief } | { ok: false; error: string } {
  if (!input || typeof input !== 'object') return { ok: false, error: 'Brief must be an object' };
  const b = input as Record<string, unknown>;
  if (!nonEmptyString(b.mission_id)) return { ok: false, error: 'Brief mission_id is required' };
  if (typeof b.version !== 'number' || !Number.isInteger(b.version) || b.version < 1) {
    return { ok: false, error: 'Brief version must be a positive integer' };
  }
  if (!nonEmptyString(b.goal)) return { ok: false, error: 'Brief goal is required' };
  for (const key of ['constraints', 'non_goals', 'success_signals'] as const) {
    if (!stringArray(b[key])) return { ok: false, error: `Brief ${key} must be an array of strings` };
  }
  for (const key of ['expected_outcomes', 'assumptions', 'open_questions'] as const) {
    if (b[key] !== undefined && !stringArray(b[key])) {
      return { ok: false, error: `Brief ${key} must be an array of strings when present` };
    }
  }
  if (!nonEmptyString(b.created_at)) return { ok: false, error: 'Brief created_at is required' };
  return { ok: true, brief: b as unknown as MissionBrief };
}

/**
 * Rejects a specification that could not be traced to evidence: duplicate
 * requirement ids, criteria whose id does not belong to their requirement, or a
 * requirement with no acceptance criterion at all.
 */
export function validateSpecification(
  input: unknown,
): { ok: true; specification: Specification } | { ok: false; error: string } {
  if (!input || typeof input !== 'object') return { ok: false, error: 'Specification must be an object' };
  const s = input as Record<string, unknown>;
  if (!nonEmptyString(s.mission_id)) return { ok: false, error: 'Specification mission_id is required' };
  if (typeof s.version !== 'number' || !Number.isInteger(s.version) || s.version < 1) {
    return { ok: false, error: 'Specification version must be a positive integer' };
  }
  if (!nonEmptyString(s.created_at)) return { ok: false, error: 'Specification created_at is required' };
  if (!Array.isArray(s.requirements) || s.requirements.length === 0) {
    return { ok: false, error: 'Specification must contain at least one requirement' };
  }
  const requirementIds = new Set<string>();
  const criterionIds = new Set<string>();
  for (const raw of s.requirements) {
    if (!raw || typeof raw !== 'object') return { ok: false, error: 'Each requirement must be an object' };
    const r = raw as Record<string, unknown>;
    if (!isRequirementId(r.id)) return { ok: false, error: `Invalid requirement id '${String(r.id)}' (expected REQ-<slug>)` };
    if (requirementIds.has(r.id)) return { ok: false, error: `Duplicate requirement id '${r.id}'` };
    requirementIds.add(r.id);
    if (!nonEmptyString(r.statement)) return { ok: false, error: `Requirement '${r.id}' has no statement` };
    if (!stringArray(r.source_refs)) return { ok: false, error: `Requirement '${r.id}' source_refs must be an array of strings` };
    if (r.priority !== undefined && !REQUIREMENT_PRIORITIES.includes(r.priority as RequirementPriority)) {
      return { ok: false, error: `Requirement '${r.id}' has an invalid priority '${String(r.priority)}'` };
    }
    if (r.goal_ref !== undefined && !nonEmptyString(r.goal_ref)) {
      return { ok: false, error: `Requirement '${r.id}' goal_ref must be a non-empty string when present` };
    }
    if (r.depends_on !== undefined) {
      if (!Array.isArray(r.depends_on) || r.depends_on.some((d) => !isRequirementId(d))) {
        return { ok: false, error: `Requirement '${r.id}' has an invalid depends_on array` };
      }
      if (r.depends_on.includes(r.id)) {
        return { ok: false, error: `Requirement '${r.id}' depends on itself` };
      }
    }
    if (r.constraints !== undefined && !stringArray(r.constraints)) {
      return { ok: false, error: `Requirement '${r.id}' constraints must be an array of strings when present` };
    }
    if (!Array.isArray(r.acceptance_criteria) || r.acceptance_criteria.length === 0) {
      return { ok: false, error: `Requirement '${r.id}' has no acceptance criterion` };
    }
    for (const rawCriterion of r.acceptance_criteria) {
      if (!rawCriterion || typeof rawCriterion !== 'object') {
        return { ok: false, error: `Requirement '${r.id}' has a criterion that is not an object` };
      }
      const c = rawCriterion as Record<string, unknown>;
      if (!isCriterionId(c.id)) {
        return { ok: false, error: `Invalid criterion id '${String(c.id)}' (expected <RequirementId>.AC-<n>)` };
      }
      if (!String(c.id).startsWith(`${r.id}.AC-`)) {
        return { ok: false, error: `Criterion '${c.id}' does not belong to requirement '${r.id}'` };
      }
      if (criterionIds.has(c.id)) return { ok: false, error: `Duplicate criterion id '${c.id}'` };
      criterionIds.add(c.id);
      if (!nonEmptyString(c.text)) return { ok: false, error: `Criterion '${c.id}' has no text` };
      if (!isMeasurableCriterion(c.text)) {
        return { ok: false, error: `Criterion '${c.id}' is not measurable: '${c.text}' states no observable outcome` };
      }
      if (!VERIFICATIONS.includes(c.verification as CriterionVerification)) {
        return { ok: false, error: `Criterion '${c.id}' has an invalid verification '${String(c.verification)}'` };
      }
    }
  }
  // Dependencies are checked after every id is known, so forward references work.
  for (const raw of s.requirements) {
    const r = raw as Requirement;
    for (const dep of r.depends_on ?? []) {
      if (!requirementIds.has(dep)) {
        return { ok: false, error: `Requirement '${r.id}' depends on unknown requirement '${dep}'` };
      }
    }
  }
  return { ok: true, specification: s as unknown as Specification };
}

/** Whole-text vague statements that name no observable outcome. */
const VAGUE_ONLY_RE =
  /^(?:(?:it|this|that|the\s+\w+)\s+)?(?:works?|functions?|behaves?)(?:\s+(?:correctly|properly|as\s+expected|fine|well))?$/;

const VAGUE_ONLY_PERSIAN_RE = /^(?:به\s*درستی|درست)\s+(?:کار|عمل)\s*(?:می\s*کند|کند|بکند)$/;

const VAGUE_TOKENS = new Set(['ok', 'okay', 'good', 'fine', 'correct', 'success', 'successful', 'done', 'works', 'working']);

/**
 * A criterion must name an observable result. A bare "it works correctly"
 * (or its Persian equivalent) is rejected; the same phrase with a concrete
 * condition attached ("works correctly under 100 concurrent users") passes.
 */
export function isMeasurableCriterion(text: unknown): boolean {
  if (!nonEmptyString(text)) return false;
  const normalized = text
    .toLowerCase()
    .replace(/[.!؟?،,;:]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (normalized.length < 8) return false;
  if (VAGUE_ONLY_RE.test(normalized)) return false;
  if (VAGUE_ONLY_PERSIAN_RE.test(normalized.replace(/\u200c/g, ' '))) return false;
  const tokens = normalized.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (tokens.length === 0) return false;
  return !tokens.every((t) => VAGUE_TOKENS.has(t));
}

const NEGATION_RE = /\b(?:not|never|no|none|mustn't|cannot|can't|won't|forbidden|prohibited)\b/gi;
const MODAL_RE = /\b(?:must|should|shall|will|may|can|needs?\s+to|has\s+to)\b/gi;
const ARTICLES = new Set(['a', 'an', 'the']);

function predicateTokens(statement: string): string[] {
  return statement
    .toLowerCase()
    .replace(NEGATION_RE, ' ')
    .replace(MODAL_RE, ' ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 0 && !ARTICLES.has(t))
    .sort();
}

function isNegated(statement: string): boolean {
  return new RegExp(NEGATION_RE.source, 'i').test(statement);
}

/**
 * Pairs of requirements that state the same predicate with opposite polarity
 * ("must not cache" vs "must cache"). Deterministic token comparison; it
 * reports candidates a human should confirm rather than semantic entailment.
 */
export function contradictoryRequirementPairs(
  specification: Specification,
): { a: RequirementId; b: RequirementId; statement: string }[] {
  const found: { a: RequirementId; b: RequirementId; statement: string }[] = [];
  for (let i = 0; i < specification.requirements.length; i += 1) {
    for (let j = i + 1; j < specification.requirements.length; j += 1) {
      const first = specification.requirements[i]!;
      const second = specification.requirements[j]!;
      if (isNegated(first.statement) === isNegated(second.statement)) continue;
      const a = predicateTokens(first.statement).join(' ');
      const b = predicateTokens(second.statement).join(' ');
      if (a.length > 0 && a === b) {
        found.push({ a: first.id, b: second.id, statement: `'${first.statement}' vs '${second.statement}'` });
      }
    }
  }
  return found;
}

/** Brief goal references no requirement serves (`goal`, `outcome:<n>`). */
export function uncoveredGoals(brief: MissionBrief, specification: Specification): string[] {
  const refs = new Set(specification.requirements.map((r) => r.goal_ref).filter((r): r is string => typeof r === 'string'));
  const uncovered: string[] = [];
  if (!refs.has(PRIMARY_GOAL_REF)) uncovered.push(PRIMARY_GOAL_REF);
  (brief.expected_outcomes ?? []).forEach((_, index) => {
    const ref = outcomeGoalRef(index + 1);
    if (!refs.has(ref)) uncovered.push(ref);
  });
  return uncovered;
}

function stems(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 4)
      .map((w) => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w)),
  );
}

/** Brief constraints no requirement records or mentions. */
export function unaddressedConstraints(brief: MissionBrief, specification: Specification): string[] {
  const texts = specification.requirements.flatMap((r) => [r.statement, ...(r.constraints ?? [])]);
  return brief.constraints.filter((constraint) => {
    const required = stems(constraint);
    if (required.size === 0) return false;
    return !texts.some((text) => {
      const have = stems(text);
      for (const stem of required) if (have.has(stem)) return true;
      return false;
    });
  });
}

export type MissionDocumentValidation =
  | { ok: true; brief: MissionBrief; specification: Specification; warnings: string[] }
  | { ok: false; reasons: string[] };

/**
 * Phase C gate before a specification reaches the planner: structural checks
 * (Phase B validators), identity consistency, goal coverage, contradiction
 * detection and constraint coverage. Every failure reason is traceable.
 */
export function validateMissionDocuments(briefInput: unknown, specificationInput: unknown): MissionDocumentValidation {
  const briefResult = validateBrief(briefInput);
  if (!briefResult.ok) return { ok: false, reasons: [`brief: ${briefResult.error}`] };
  const specResult = validateSpecification(specificationInput);
  if (!specResult.ok) return { ok: false, reasons: [`specification: ${specResult.error}`] };
  const brief = briefResult.brief;
  const specification = specResult.specification;
  const reasons: string[] = [];
  const warnings: string[] = [];

  if (brief.mission_id !== specification.mission_id) {
    reasons.push(`mission id mismatch: brief '${brief.mission_id}' vs specification '${specification.mission_id}'`);
  }

  const outcomeCount = (brief.expected_outcomes ?? []).length;
  const knownRefs = new Set([PRIMARY_GOAL_REF, ...Array.from({ length: outcomeCount }, (_, i) => outcomeGoalRef(i + 1))]);
  for (const requirement of specification.requirements) {
    if (requirement.goal_ref === undefined) {
      reasons.push(`requirement '${requirement.id}' names no brief goal (goal_ref)`);
    } else if (!knownRefs.has(requirement.goal_ref)) {
      reasons.push(`requirement '${requirement.id}' references unknown goal '${requirement.goal_ref}'`);
    }
  }

  for (const goal of uncoveredGoals(brief, specification)) {
    reasons.push(`goal '${goal}' is not covered by any requirement`);
  }
  for (const pair of contradictoryRequirementPairs(specification)) {
    reasons.push(`requirements '${pair.a}' and '${pair.b}' contradict each other: ${pair.statement}`);
  }
  for (const constraint of unaddressedConstraints(brief, specification)) {
    reasons.push(`brief constraint is not recorded by any requirement: '${constraint}'`);
  }
  if ((brief.open_questions ?? []).length > 0) {
    warnings.push(`brief carries ${brief.open_questions!.length} open question(s) that the planner input cannot resolve`);
  }
  if (reasons.length > 0) return { ok: false, reasons };
  return { ok: true, brief, specification, warnings };
}

/**
 * Requirements a plan does not address yet. An empty array means every
 * requirement is claimed by at least one task through `requirement_ids`.
 * Legacy tasks without links leave their requirements uncovered — reported, not
 * silently assumed covered.
 */
export function uncoveredRequirements(plan: ExecutionPlan, specification: Specification): RequirementId[] {
  const claimed = new Set<string>();
  for (const task of plan.tasks) for (const id of task.requirement_ids ?? []) claimed.add(id);
  return specification.requirements.map((r) => r.id).filter((id) => !claimed.has(id));
}

export interface RequirementCoverage {
  /** Requirement ids at least one task claims. */
  covered: RequirementId[];
  /** Executable requirements no task claims. */
  uncovered: RequirementId[];
  /** Ids a task claims that the specification does not define (a traceability error). */
  unknown: string[];
}

/** Traceability between a plan and the specification it was planned from. */
export function requirementCoverage(plan: ExecutionPlan, specification: Specification): RequirementCoverage {
  const known = new Set<string>(specification.requirements.map((r) => r.id));
  const claimed = new Set<string>();
  for (const task of plan.tasks) for (const id of task.requirement_ids ?? []) claimed.add(id);
  const covered = specification.requirements.map((r) => r.id).filter((id) => claimed.has(id));
  const unknown = [...claimed].filter((id) => !known.has(id));
  return { covered, uncovered: uncoveredRequirements(plan, specification), unknown };
}
