/**
 * Plan authority preservation (M2.5 §8).
 *
 * A revision may narrow scope, never widen it. The check is a set comparison
 * over the decision scope carried by every step plus the plan-level identity
 * fields, so a replanned task cannot introduce a domain, mission, unit or team
 * that the parent plan did not already cover.
 */

import type { DecisionScope } from '../contracts/decision.js';
import type { Plan } from '../cognitive/contracts.js';

export interface AuthorityViolation {
  kind:
    | 'mission_identity'
    | 'brain_identity'
    | 'plan_identity'
    | 'duplicate_step'
    | 'step_scope'
    | 'envelope_scope';
  path: string;
  detail: string;
}

const SCOPE_KEYS = ['domains', 'mission_ids', 'unit_ids', 'team_ids'] as const;

export function scopeSubset(child: DecisionScope, parent: DecisionScope): string[] {
  const missing: string[] = [];
  for (const key of SCOPE_KEYS) {
    const parentValues = parent[key] as readonly string[];
    for (const value of child[key] as readonly string[]) {
      if (!parentValues.includes(value)) missing.push(`${key}:${value}`);
    }
  }
  return missing;
}

export function planEnvelope(plan: Plan): DecisionScope {
  const envelope: DecisionScope = { domains: [], mission_ids: [], unit_ids: [], team_ids: [] };
  for (const step of plan.steps) {
    for (const key of SCOPE_KEYS) {
      const target = envelope[key] as string[];
      for (const value of step.scope[key] as readonly string[]) {
        if (!target.includes(value)) target.push(value);
      }
    }
  }
  for (const key of SCOPE_KEYS) {
    (envelope[key] as string[]).sort();
  }
  return envelope;
}

/**
 * Compares a revised plan against its parent. Returns every violation; an empty
 * array means the child is within the parent's authority envelope.
 */
export function planAuthorityViolations(parent: Plan, child: Plan): AuthorityViolation[] {
  const violations: AuthorityViolation[] = [];
  if (child.mission_id !== parent.mission_id) {
    violations.push({
      kind: 'mission_identity',
      path: '$.mission_id',
      detail: `revision targets mission ${child.mission_id}, parent targets ${parent.mission_id}`,
    });
  }
  if (child.brain_id !== parent.brain_id) {
    violations.push({
      kind: 'brain_identity',
      path: '$.brain_id',
      detail: `revision runs under brain ${child.brain_id}, parent under ${parent.brain_id}`,
    });
  }
  if (child.plan_id !== parent.plan_id) {
    violations.push({
      kind: 'plan_identity',
      path: '$.plan_id',
      detail: `revision changed plan identity ${parent.plan_id} -> ${child.plan_id}`,
    });
  }
  const seen = new Set<string>();
  for (const [index, step] of child.steps.entries()) {
    if (seen.has(step.step_id)) {
      violations.push({
        kind: 'duplicate_step',
        path: `$.steps[${index}].step_id`,
        detail: `duplicate step ${step.step_id} in revision`,
      });
    }
    seen.add(step.step_id);
  }
  const envelope = planEnvelope(parent);
  for (const [index, step] of child.steps.entries()) {
    const parentStep = parent.steps.find((candidate) => candidate.step_id === step.step_id);
    const reference = parentStep === undefined ? envelope : parentStep.scope;
    const missing = scopeSubset(step.scope, reference);
    if (missing.length > 0) {
      violations.push({
        kind: parentStep === undefined ? 'envelope_scope' : 'step_scope',
        path: `$.steps[${index}].scope`,
        detail:
          parentStep === undefined
            ? `new step ${step.step_id} requests scope outside the parent envelope: ${missing.join(', ')}`
            : `step ${step.step_id} widens its scope beyond the parent step: ${missing.join(', ')}`,
      });
    }
  }
  return violations;
}

export function assertPlanAuthorityPreserved(parent: Plan, child: Plan): void {
  const violations = planAuthorityViolations(parent, child);
  if (violations.length === 0) return;
  throw new Error(`plan revision would expand authority: ${violations.map((violation) => violation.detail).join('; ')}`);
}
