/**
 * Resource-aware planning (M2.5 §10).
 *
 * An estimate is an estimate. Every number carries its provenance and
 * uncertainty, and the budget check compares the *upper* bound of an estimate
 * against the limit. A limit with no estimate is reported as unbounded rather
 * than assumed satisfied, so no plan silently exceeds a budget it never
 * measured.
 */

import type { IssueList } from '../validation.js';
import {
  check,
  expectArray,
  expectEnum,
  expectNonNegativeNumber,
  expectPositiveInteger,
  expectRecord,
  expectString,
  finish,
} from '../validation.js';
import { isVersion } from '../version.js';
import { INTELLIGENCE_CONTRACT_VERSION } from './contracts.js';

export const RESOURCE_CONTRACT_VERSION = '1.0.0' as const;

export const RESOURCE_NAMES = [
  'tokens',
  'context_tokens',
  'cost_usd',
  'latency_ms',
  'retries',
  'replans',
  'model_switches',
  'parallel',
] as const;
export type ResourceName = (typeof RESOURCE_NAMES)[number];

export const RESOURCE_SOURCES = ['estimated', 'measured'] as const;
export type ResourceSource = (typeof RESOURCE_SOURCES)[number];

export interface ResourceLimits {
  max_tokens?: number;
  max_context_tokens?: number;
  max_cost_usd?: number;
  max_latency_ms?: number;
  max_retries?: number;
  max_replans?: number;
  max_model_switches?: number;
  max_parallel?: number;
  /** Plan revisions are a budget too: they bound replanning loops at plan level. */
  max_plan_revisions?: number;
}

export interface ResourceEstimate {
  contract_version: string;
  name: ResourceName;
  /** Point estimate. Never a measurement unless `source` is `measured`. */
  value: number;
  /** Relative uncertainty, 0..1. Must be 0 for measured values. */
  uncertainty: number;
  source: ResourceSource;
  provenance: string;
}

export interface ResourcePlan {
  contract_version: string;
  plan_id: string;
  mission_id: string;
  version: string;
  estimates: ResourceEstimate[];
  limits: ResourceLimits;
}

export type BudgetVerdict = 'within' | 'constrained' | 'blocked' | 'unbounded';

export interface BudgetFinding {
  name: ResourceName;
  limit: number | null;
  estimate: number | null;
  upper_bound: number | null;
  source: ResourceSource | null;
  verdict: BudgetVerdict;
  detail: string;
}

export interface BudgetEvaluation {
  contract_version: string;
  plan_id: string;
  status: 'within' | 'constrained' | 'blocked';
  findings: BudgetFinding[];
  exceeded: ResourceName[];
  unbounded: ResourceName[];
  /** Remaining budget per limited resource, measured from the upper bound. */
  remaining: { name: ResourceName; value: number }[];
  usage_applied: boolean;
}

/** Runtime consumption, which is always measured, never estimated. */
export type ResourceUsage = Partial<Record<ResourceName, number>>;

const LIMIT_KEYS: Record<ResourceName, keyof ResourceLimits> = {
  tokens: 'max_tokens',
  context_tokens: 'max_context_tokens',
  cost_usd: 'max_cost_usd',
  latency_ms: 'max_latency_ms',
  retries: 'max_retries',
  replans: 'max_replans',
  model_switches: 'max_model_switches',
  parallel: 'max_parallel',
};

const COUNT_RESOURCES: ReadonlySet<ResourceName> = new Set(['retries', 'replans', 'model_switches', 'parallel']);

export function validateResourceEstimate(value: unknown): ResourceEstimate {
  const issues: IssueList = [];
  if (!expectRecord(issues, value, '$')) {
    finish('ResourceEstimate', issues);
    return value as unknown as ResourceEstimate;
  }
  check(issues, value['contract_version'] === RESOURCE_CONTRACT_VERSION, '$.contract_version', `must be ${RESOURCE_CONTRACT_VERSION}`);
  expectEnum(issues, value['name'], '$.name', RESOURCE_NAMES);
  expectNonNegativeNumber(issues, value['value'], '$.value');
  expectNonNegativeNumber(issues, value['uncertainty'], '$.uncertainty');
  check(issues, typeof value['uncertainty'] === 'number' && (value['uncertainty'] as number) <= 1, '$.uncertainty', 'must be within 0..1');
  expectEnum(issues, value['source'], '$.source', RESOURCE_SOURCES);
  expectString(issues, value['provenance'], '$.provenance');
  if (value['source'] === 'measured') {
    check(issues, value['uncertainty'] === 0, '$.uncertainty', 'a measured value has no estimate uncertainty');
  }
  finish('ResourceEstimate', issues);
  return value as unknown as ResourceEstimate;
}

export function validateResourcePlan(value: unknown): ResourcePlan {
  const issues: IssueList = [];
  if (!expectRecord(issues, value, '$')) {
    finish('ResourcePlan', issues);
    return value as unknown as ResourcePlan;
  }
  check(issues, value['contract_version'] === RESOURCE_CONTRACT_VERSION, '$.contract_version', `must be ${RESOURCE_CONTRACT_VERSION}`);
  for (const key of ['plan_id', 'mission_id'] as const) expectString(issues, value[key], `$.${key}`);
  check(issues, typeof value['version'] === 'string' && isVersion(value['version'] as string), '$.version', 'must be a semver string');
  if (expectArray(issues, value['estimates'], '$.estimates')) {
    const seen = new Set<string>();
    for (const [index, estimate] of (value['estimates'] as unknown[]).entries()) {
      try {
        const parsed = validateResourceEstimate(estimate);
        if (seen.has(parsed.name)) issues.push({ path: `$.estimates[${index}].name`, message: `duplicate estimate for ${parsed.name}` });
        seen.add(parsed.name);
      } catch (error) {
        for (const issue of (error as { issues?: IssueList }).issues ?? []) {
          issues.push({ path: `$.estimates[${index}]${issue.path.slice(1)}`, message: issue.message });
        }
      }
    }
  }
  if (expectRecord(issues, value['limits'], '$.limits')) {
    const limits = value['limits'] as Record<string, unknown>;
    for (const key of Object.keys(limits)) {
      const value = limits[key];
      if (key === 'max_parallel' || key === 'max_retries' || key === 'max_replans' || key === 'max_model_switches' || key === 'max_plan_revisions') {
        if (value !== undefined) expectPositiveInteger(issues, value, `$.limits.${key}`);
      } else if (value !== undefined) {
        expectNonNegativeNumber(issues, value, `$.limits.${key}`);
      }
    }
  }
  finish('ResourcePlan', issues);
  return value as unknown as ResourcePlan;
}

/**
 * Evaluates a plan's estimates and observed usage against its limits.
 *
 * `estimated` upper bound = value * (1 + uncertainty). `measured` usage is used
 * as-is. When usage is supplied for a resource, the greater of usage and the
 * estimate's upper bound is compared, because both are lower bounds on what the
 * plan will really cost.
 */
export function evaluateResourceBudget(plan: ResourcePlan, usage: ResourceUsage = {}): BudgetEvaluation {
  const validated = validateResourcePlan(plan);
  const findings: BudgetFinding[] = [];
  const exceeded: ResourceName[] = [];
  const unbounded: ResourceName[] = [];
  const remaining: { name: ResourceName; value: number }[] = [];
  let usageApplied = false;

  for (const name of RESOURCE_NAMES) {
    const limitKey = LIMIT_KEYS[name];
    const limit = validated.limits[limitKey];
    if (limit === undefined) continue;
    const estimate = validated.estimates.find((entry) => entry.name === name) ?? null;
    const used = usage[name];

    if (estimate === null) {
      unbounded.push(name);
      findings.push({
        name,
        limit,
        estimate: null,
        upper_bound: null,
        source: null,
        verdict: 'unbounded',
        detail: `${name} is limited to ${limit} but the plan carries no estimate; the budget cannot be verified`,
      });
      continue;
    }

    const upper = estimate.source === 'measured' ? estimate.value : estimate.value * (1 + estimate.uncertainty);
    const projected = used === undefined ? upper : Math.max(upper, used);
    if (used !== undefined) usageApplied = true;
    let verdict: BudgetVerdict;
    if (projected > limit) {
      verdict = 'blocked';
      exceeded.push(name);
    } else {
      verdict = 'within';
    }
    // A resource that is within its limit but whose estimate is highly uncertain is constrained.
    if (verdict === 'within' && estimate.source === 'estimated' && estimate.uncertainty > 0.5) verdict = 'constrained';
    if (COUNT_RESOURCES.has(name) && !Number.isInteger(projected)) {
      verdict = 'blocked';
      if (!exceeded.includes(name)) exceeded.push(name);
    }
    const remainingValue = Math.max(0, limit - projected);
    remaining.push({ name, value: round(remainingValue) });
    findings.push({
      name,
      limit,
      estimate: estimate.value,
      upper_bound: round(upper),
      source: estimate.source,
      verdict,
      detail:
        verdict === 'blocked'
          ? `${name}: projected ${round(projected)} exceeds limit ${limit} (${estimate.source}, provenance: ${estimate.provenance})`
          : verdict === 'constrained'
            ? `${name}: projected ${round(projected)} within ${limit} but uncertainty ${estimate.uncertainty} is high`
            : `${name}: projected ${round(projected)} of ${limit} (${estimate.source})`,
    });
  }

  const status = exceeded.length > 0 ? 'blocked' : findings.some((finding) => finding.verdict === 'constrained' || finding.verdict === 'unbounded') ? 'constrained' : 'within';
  return {
    contract_version: RESOURCE_CONTRACT_VERSION,
    plan_id: validated.plan_id,
    status,
    findings,
    exceeded,
    unbounded,
    remaining,
    usage_applied: usageApplied,
  };
}

/** A plan may only run when the budget is `within`. Otherwise it is constrained or blocked. */
export function assertBudgetAllowsExecution(evaluation: BudgetEvaluation): void {
  if (evaluation.status === 'within') return;
  const detail = evaluation.findings
    .filter((finding) => finding.verdict !== 'within')
    .map((finding) => finding.detail)
    .join('; ');
  throw new Error(`resource budget ${evaluation.status}: ${detail}`);
}

export function estimate(
  name: ResourceName,
  value: number,
  options: { uncertainty?: number; source?: ResourceSource; provenance: string },
): ResourceEstimate {
  const source = options.source ?? 'estimated';
  return {
    contract_version: RESOURCE_CONTRACT_VERSION,
    name,
    value,
    uncertainty: source === 'measured' ? 0 : options.uncertainty ?? 0,
    source,
    provenance: options.provenance,
  };
}

export function resourcePlan(
  planId: string,
  missionId: string,
  version: string,
  estimates: ResourceEstimate[],
  limits: ResourceLimits,
): ResourcePlan {
  return {
    contract_version: RESOURCE_CONTRACT_VERSION,
    plan_id: planId,
    mission_id: missionId,
    version,
    estimates,
    limits,
  };
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
