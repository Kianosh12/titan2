import type { IssueList } from '../validation.js';
import { check, expectArray, expectEnum, expectIsoTimestamp, expectRecord, expectString, finish } from '../validation.js';
import type { AdaptationId, EvidenceId } from '../ids.js';
import { assertIdOf } from '../ids.js';
import type { Extensions } from './common.js';

/**
 * Neuroplasticity as a governed proposal, never a silent self-edit. Phase 1
 * defines what a proposal must contain and what a policy must allow; it
 * deliberately implements no application mechanism (see Phase 2 list).
 */
export const ADAPTATION_KINDS = ['prompt', 'skill', 'policy', 'memory', 'structure'] as const;
export type AdaptationKind = (typeof ADAPTATION_KINDS)[number];

export const ADAPTATION_RISKS = ['low', 'medium', 'high'] as const;
export type AdaptationRisk = (typeof ADAPTATION_RISKS)[number];

export const ADAPTATION_APPLY_SUPPORTED = false;

export interface AdaptationProposal {
  adaptation_id: AdaptationId;
  contract_version: string;
  kind: AdaptationKind;
  target_id: string;
  rationale: string;
  evidence_ids: EvidenceId[];
  proposed_change: Record<string, unknown>;
  risk: AdaptationRisk;
  requires_approval: boolean;
  status: 'proposed';
  created_at: string;
  extensions?: Extensions;
}

export interface NeuroplasticityPolicy {
  enabled: boolean;
  allowed_kinds: AdaptationKind[];
  max_risk: AdaptationRisk;
  require_evidence: boolean;
  approval_gate: 'none' | 'brain' | 'human';
  observation_window_ms: number;
  rollback_required: boolean;
}

const RISK_RANK: Record<AdaptationRisk, number> = { low: 0, medium: 1, high: 2 };

export function validateAdaptationProposal(proposal: unknown, policy: NeuroplasticityPolicy): AdaptationProposal {
  const issues: IssueList = [];
  const value = (expectRecord(issues, proposal, '$') ? proposal : {}) as Partial<AdaptationProposal>;
  try {
    expectString(issues, value.adaptation_id, '$.adaptation_id');
    if (typeof value.adaptation_id === 'string') {
      try {
        assertIdOf('adaptation', value.adaptation_id);
      } catch (error) {
        issues.push({ path: '$.adaptation_id', message: (error as Error).message });
      }
    }
    expectString(issues, value.contract_version, '$.contract_version');
    expectEnum(issues, value.kind, '$.kind', ADAPTATION_KINDS);
    expectString(issues, value.target_id, '$.target_id');
    expectString(issues, value.rationale, '$.rationale', { minLength: 16 });
    if (expectArray(issues, value.evidence_ids, '$.evidence_ids')) {
      value.evidence_ids!.forEach((id, index) => expectString(issues, id, `$.evidence_ids[${index}]`));
    }
    expectRecord(issues, value.proposed_change, '$.proposed_change');
    expectEnum(issues, value.risk, '$.risk', ADAPTATION_RISKS);
    check(issues, typeof value.requires_approval === 'boolean', '$.requires_approval', 'must be a boolean');
    if (value.status !== 'proposed') issues.push({ path: '$.status', message: 'must be "proposed" in Phase 1' });
    expectIsoTimestamp(issues, value.created_at, '$.created_at');

    if (!policy.enabled) {
      issues.push({ path: '$', message: 'neuroplasticity policy is disabled' });
    }
    if (value.kind && !policy.allowed_kinds.includes(value.kind)) {
      issues.push({ path: '$.kind', message: `policy does not allow "${value.kind}" adaptations` });
    }
    if (value.risk && RISK_RANK[value.risk] > RISK_RANK[policy.max_risk]) {
      issues.push({ path: '$.risk', message: `risk exceeds policy maximum "${policy.max_risk}"` });
    }
    if (policy.require_evidence && Array.isArray(value.evidence_ids) && value.evidence_ids.length === 0) {
      issues.push({ path: '$.evidence_ids', message: 'policy requires evidence for every proposal' });
    }
    if (policy.approval_gate !== 'none' && value.requires_approval === false) {
      issues.push({ path: '$.requires_approval', message: `policy approval gate "${policy.approval_gate}" cannot be bypassed` });
    }
    if (policy.rollback_required && !('rollback' in (value.proposed_change ?? {}))) {
      issues.push({ path: '$.proposed_change.rollback', message: 'policy requires a rollback plan' });
    }
  } finally {
    finish('AdaptationProposal', issues);
  }
  return value as AdaptationProposal;
}
