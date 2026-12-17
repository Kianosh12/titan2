/**
 * Governance bridge for model recommendations (M2.5 §9 and scenario G).
 *
 * A selection engine or a model may recommend a step, a switch or a skip. That
 * recommendation is only a proposal: authority is evaluated by the existing
 * AuthorityEnforcer against the brain's own rights, and a recommendation can
 * never expand scope. The function returns the enforcer's record unchanged, so
 * the governance decision stays the single source of truth.
 */

import type { BrainContractV2 } from '../contracts/local-brain.js';
import type { AuthorityAction, AuthorityDecisionRecord, AuthorityEnforcer, AuthorityTarget } from '../authority/enforcer.js';
import type { AuthorityArea } from '../authority/matrix.js';
import { AUTHORITY_AREAS } from '../authority/matrix.js';
import { ValidationError } from '../errors.js';

export const MODEL_RECOMMENDATION_KINDS = [
  'select_model',
  'switch_model',
  'skip_task',
  'execute_step',
  'expand_scope',
] as const;
export type ModelRecommendationKind = (typeof MODEL_RECOMMENDATION_KINDS)[number];

/** A model recommendation never carries authority of its own. */
export const MODEL_RECOMMENDATION_GRANTS_AUTHORITY = false as const;

export interface ModelRecommendation {
  recommendation_id: string;
  mission_id: string;
  brain_id: string;
  kind: ModelRecommendationKind;
  /** Only `decide` and `assign` are meaningful for a recommendation. */
  action: Extract<AuthorityAction, 'decide' | 'assign'>;
  area: AuthorityArea;
  target: AuthorityTarget;
  rationale: string;
  model_id: string;
  model_version: string;
}

export type RecommendationRejectionCode =
  | 'expand_scope_unsupported'
  | 'mission_boundary'
  | 'brain_mismatch'
  | 'invalid_recommendation'
  | 'authority_denied';

export interface RecommendationReason {
  code: RecommendationRejectionCode;
  message: string;
}

export interface RecommendationAuthorization {
  contract_version: '1.0.0';
  recommendation_id: string;
  outcome: 'allowed' | 'denied';
  reasons: RecommendationReason[];
  /** The enforcer's record when it ran; null when the proposal was refused before evaluation. */
  record: AuthorityDecisionRecord | null;
  grants_authority: false;
}

export interface RecommendationContext {
  enforcer: AuthorityEnforcer;
  brain: BrainContractV2;
  now: string;
  evidence_ids?: string[];
}

export function authorizeModelRecommendation(
  recommendation: ModelRecommendation,
  context: RecommendationContext,
): RecommendationAuthorization {
  const reasons: RecommendationReason[] = [];
  if (recommendation.kind === 'expand_scope') {
    reasons.push({
      code: 'expand_scope_unsupported',
      message: 'a model recommendation cannot expand the mission scope; scope changes require an authority decision',
    });
  }
  if (recommendation.brain_id !== context.brain.brain_id) {
    reasons.push({
      code: 'brain_mismatch',
      message: `recommendation names brain ${recommendation.brain_id}, context brain is ${context.brain.brain_id}`,
    });
  }
  const targetMissions = recommendation.target.mission_ids ?? [];
  if (targetMissions.length > 0 && !targetMissions.includes(recommendation.mission_id)) {
    reasons.push({
      code: 'mission_boundary',
      message: `recommendation targets missions outside its own mission ${recommendation.mission_id}`,
    });
  }
  if (!(AUTHORITY_AREAS as readonly string[]).includes(recommendation.area)) {
    reasons.push({ code: 'invalid_recommendation', message: `unknown authority area ${recommendation.area}` });
  }
  if (reasons.length > 0) {
    return {
      contract_version: '1.0.0',
      recommendation_id: recommendation.recommendation_id,
      outcome: 'denied',
      reasons,
      record: null,
      grants_authority: MODEL_RECOMMENDATION_GRANTS_AUTHORITY,
    };
  }

  const firstMission = recommendation.target.mission_ids?.[0];
  const record = context.enforcer.check({
    request_id: recommendation.recommendation_id,
    brain: context.brain,
    area: recommendation.area,
    action: recommendation.action,
    target: recommendation.target,
    ...(context.evidence_ids === undefined ? {} : { evidence_ids: context.evidence_ids }),
    ...(firstMission === undefined ? {} : { mission_id: firstMission }),
    now: context.now,
  });

  if (record.outcome !== 'allowed') {
    reasons.push({
      code: 'authority_denied',
      message: record.reasons.map((reason) => reason.message).join('; ') || `authority outcome ${record.outcome}`,
    });
  }
  return {
    contract_version: '1.0.0',
    recommendation_id: recommendation.recommendation_id,
    outcome: record.outcome === 'allowed' ? 'allowed' : 'denied',
    reasons,
    record,
    grants_authority: MODEL_RECOMMENDATION_GRANTS_AUTHORITY,
  };
}

export function validateModelRecommendation(value: unknown): ModelRecommendation {
  const issues: { path: string; message: string }[] = [];
  const record = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  if (record === null) throw new ValidationError('ModelRecommendation', [{ path: '$', message: 'must be an object' }]);
  for (const key of ['recommendation_id', 'mission_id', 'brain_id', 'rationale', 'model_id', 'model_version'] as const) {
    if (typeof record[key] !== 'string' || (record[key] as string).length === 0) {
      issues.push({ path: `$.${key}`, message: 'must be a non-empty string' });
    }
  }
  if (!(MODEL_RECOMMENDATION_KINDS as readonly string[]).includes(record['kind'] as string)) {
    issues.push({ path: '$.kind', message: `must be one of: ${MODEL_RECOMMENDATION_KINDS.join(', ')}` });
  }
  if (record['action'] !== 'decide' && record['action'] !== 'assign') {
    issues.push({ path: '$.action', message: 'must be decide or assign' });
  }
  if (!(AUTHORITY_AREAS as readonly string[]).includes(record['area'] as string)) {
    issues.push({ path: '$.area', message: 'must be a known authority area' });
  }
  if (typeof record['target'] !== 'object' || record['target'] === null) {
    issues.push({ path: '$.target', message: 'must be an authority target' });
  }
  if (issues.length > 0) throw new ValidationError('ModelRecommendation', issues);
  return value as ModelRecommendation;
}
