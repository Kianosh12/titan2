import type { Provenance } from '../src/contracts/common.js';
import type { FiniteScope } from '../src/contracts/scope-relations.js';
import { createCognitiveEvent, type CognitiveEvent, type Participant } from '../src/collaboration/index.js';

export const NOW = '2026-12-06T00:00:00.000Z';
export const LATER = '2026-12-06T02:00:00.000Z';
export const MISSION_ID = 'msn_p4';
export const CENTRAL = 'brn_core';
export const TEAM_ALPHA = 'brn_team_alpha';
export const TEAM_BETA = 'brn_team_beta';
export const AGENT_A = 'brn_agent_a';
export const AGENT_B = 'brn_agent_b';

export const provenance: Provenance = { origin: 'authored', sources: [] };

export const missionScope: FiniteScope = {
  domains: ['research', 'analysis'],
  mission_ids: [MISSION_ID],
};

export function participant(
  brainId: string,
  brainType: Participant['brain_type'],
  overrides: Partial<Participant> = {},
): Participant {
  return {
    brain_id: brainId,
    brain_type: brainType,
    capabilities: [],
    scope: missionScope,
    decision_rights: [],
    workload: { active_units: 0, max_units: 4 },
    reliability: { verified_successes: 0, verified_failures: 0, uncertainty: 0.1, evidence_ids: [] },
    collaboration: { successful: 0, failed: 0, teams: [] },
    available: true,
    ...overrides,
  };
}

type EventInput = Parameters<typeof createCognitiveEvent>[0];

export function makeEvent(overrides: Partial<EventInput> & { event_id: string }): CognitiveEvent {
  return createCognitiveEvent({
    kind: 'finding_published',
    producer: { brain_id: TEAM_ALPHA, brain_type: 'team' },
    mission_id: MISSION_ID,
    task_id: 'tsk_1',
    scope: missionScope,
    correlation_id: 'cor_p4',
    causation_id: null,
    sequence: 1,
    payload: { topic: 'mesh/finding/research', summary: 'finding', refs: [], data: {} },
    evidence_refs: [],
    claims: [],
    created_at: NOW,
    idempotency_key: `idem_${overrides.event_id}`,
    digest: 'a'.repeat(64),
    provenance,
    ...overrides,
  });
}

export function evidenceRecord(input: {
  evidence_id: string;
  producer_brain_id: string;
  producer_context_id?: string;
  independent: boolean;
  level?: 'claimed' | 'executed' | 'verified' | 'failed';
  observed_outcome?: 'success' | 'failure' | 'partial' | 'unknown' | null;
  digest_valid?: boolean;
}) {
  return {
    evidence_id: input.evidence_id,
    producer_brain_id: input.producer_brain_id,
    producer_context_id: input.producer_context_id ?? `ctx_${input.producer_brain_id}`,
    independent: input.independent,
    level: input.level ?? 'verified',
    observed_outcome: input.observed_outcome ?? ('success' as const),
    digest_valid: input.digest_valid ?? true,
  };
}
