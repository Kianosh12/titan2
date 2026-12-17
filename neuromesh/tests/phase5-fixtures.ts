import { M25_NOW, buildModel, policyWith } from './m2.5-fixtures.js';
import type { ModelCapabilityProfile } from '../src/intelligence/contracts.js';
import type { ModelEvaluationRecord } from '../src/intelligence/evidence.js';
import { buildMissionBrief, type MissionBrief, type MissionBriefInput } from '../src/planning/understanding.js';

export const NOW = M25_NOW;
export const MISSION = 'msn_p5';
export const SCOPE = { domains: ['engineering'], mission_ids: [MISSION] };

/**
 * Synthetic model profiles. Values are test evidence produced by fixtures, not
 * benchmarks of any real model.
 */
export function models(): { profiles: ModelCapabilityProfile[]; evaluations: ModelEvaluationRecord[] } {
  const built = [
    buildModel({
      id: 'mdl_balanced',
      capabilities: {
        reasoning: { value: 0.8, confidence: 0.95 },
        coding: { value: 0.78, confidence: 0.92 },
        research: { value: 0.7, confidence: 0.9 },
      },
      context_tokens: { value: 128000, confidence: 0.95 },
      cost_usd: { value: 3, confidence: 0.9 },
      latency_ms: { value: 1200, confidence: 0.85 },
    }),
    buildModel({
      id: 'mdl_deep',
      capabilities: {
        reasoning: { value: 0.92, confidence: 0.93 },
        coding: { value: 0.9, confidence: 0.9 },
        research: { value: 0.85, confidence: 0.88 },
      },
      context_tokens: { value: 200000, confidence: 0.9 },
      cost_usd: { value: 9, confidence: 0.85 },
      latency_ms: { value: 2400, confidence: 0.8 },
    }),
    buildModel({
      id: 'mdl_claimed',
      capabilities: {
        reasoning: { value: 0.99, kind: 'declared', confidence: 0.9 },
        coding: { value: 0.99, kind: 'declared', confidence: 0.9 },
      },
    }),
  ];
  return { profiles: built.map((entry) => entry.profile), evaluations: built.flatMap((entry) => entry.records) };
}

export type BriefOverrides = Omit<Partial<MissionBriefInput>, 'explicit'> & { explicit?: Partial<MissionBriefInput['explicit']> };

export function brief(overrides: BriefOverrides = {}): MissionBrief {
  const base: MissionBriefInput = {
    brief_id: 'brf_p5',
    mission_id: MISSION,
    objective: overrides.objective ?? 'harden the payment pipeline',
    scope: overrides.scope ?? SCOPE,
    explicit: {
      outcomes: ['identify failure modes', 'produce a hardening plan'],
      constraints: [],
      acceptance_criteria: ['failure modes are evidence-backed'],
      capabilities: ['reasoning'],
      deliverables: ['hardening report'],
      ...(overrides.explicit ?? {}),
    },
    ...(overrides.assumptions ? { assumptions: overrides.assumptions } : {}),
    ...(overrides.uncertainties ? { uncertainties: overrides.uncertainties } : {}),
    ...(overrides.resource_limits ? { resource_limits: overrides.resource_limits } : {}),
    ...(overrides.evidence_ids ? { evidence_ids: overrides.evidence_ids } : {}),
    ...(overrides.risk ? { risk: overrides.risk } : {}),
  };
  return buildMissionBrief(base);
}

export { policyWith };
