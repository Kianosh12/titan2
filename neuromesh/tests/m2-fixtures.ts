import type { BrainContract } from '../src/contracts/brain.js';
import type { BrainContractV2 } from '../src/contracts/local-brain.js';
import { LOCAL_BRAIN_MARKER } from '../src/contracts/local-brain.js';
import type { BrainOwnership, DomainScope } from '../src/contracts/ownership.js';
import type { DelegationGrantContract, DelegationRevocationContract } from '../src/authority/delegation.js';
import type { BrainDecision } from '../src/contracts/decision.js';
import type { BrainDirectoryEntry, BrainMessage } from '../src/contracts/brain-message.js';
import { DECISION_RIGHTS } from '../src/contracts/brain.js';
import { brain, teamBrain, NOW } from './fixtures.js';

export { NOW };

export function centralBrain(overrides: Partial<BrainContract> = {}): BrainContractV2 {
  return brain({ decision_rights: [...DECISION_RIGHTS], ...overrides } as never) as unknown as BrainContractV2;
}

export function localBrain(overrides: Partial<BrainContractV2> = {}): BrainContractV2 {
  return teamBrain({
    brain_id: 'brn_local' as never,
    type: 'local' as never,
    name: 'Local Brain',
    charter: 'Owns one domain inside delegated authority.',
    domain: 'core',
    governance: {
      parent_brain_id: 'brn_team' as never,
      child_brain_ids: [],
      arbitration: 'escalate',
      policy_inheritance: 'inherit_then_override',
    },
    extensions: { capabilities: [LOCAL_BRAIN_MARKER] },
    delegation: { grants: [], max_depth: 1, revocable: true },
    scope: { domains: ['core'], mission_ids: [], unit_ids: [], team_ids: [] },
    ...overrides,
  } as never) as unknown as BrainContractV2;
}

export function domainScope(domain = 'core', exclusive = true): DomainScope {
  return { scope_id: `scp_${domain.replace(/[^a-z0-9]/gi, '_')}`, domain, exclusive };
}

export function ownershipFor(
  brainId: string,
  overrides: Partial<BrainOwnership> = {},
): BrainOwnership {
  return {
    ownership_id: `own_${brainId.replace(/^brn_/, '')}`,
    brain_id: brainId as never,
    parent_brain_id: null,
    domain_scopes: [domainScope('core')],
    department_scopes: [],
    unit_scopes: [],
    team_ownerships: [],
    provenance: { origin: 'authored', sources: [] },
    ...overrides,
  } as BrainOwnership;
}

export function grant(overrides: Partial<DelegationGrantContract> = {}): DelegationGrantContract {
  return {
    grant_id: 'dgr_1',
    grantor_brain_id: 'brn_core' as never,
    grantee_brain_id: 'brn_team' as never,
    decision_rights: ['mission.assign'],
    scope: { domains: ['core'], mission_ids: [], unit_ids: [], team_ids: [], max_depth: 1 },
    constraints: ['no cross-domain work'],
    issued_at: '2026-12-01T00:00:00.000Z',
    expires_at: null,
    status: 'active',
    version: '1.0.0',
    provenance: { origin: 'authored', sources: [] },
    ...overrides,
  } as DelegationGrantContract;
}

export function revocation(overrides: Partial<DelegationRevocationContract> = {}): DelegationRevocationContract {
  return {
    revocation_id: 'dvr_1',
    grant_id: 'dgr_1',
    revoked_by_brain_id: 'brn_core' as never,
    reason: 'authority withdrawn after review',
    revoked_at: '2026-12-04T00:00:00.000Z',
    provenance: { origin: 'authored', sources: [] },
    ...overrides,
  } as DelegationRevocationContract;
}

export function directory(...brains: BrainContractV2[]): Map<string, BrainDirectoryEntry> {
  return new Map(
    brains.map((brain) => [
      brain.brain_id,
      {
        brain_id: brain.brain_id,
        type: brain.type,
        governance: { parent_brain_id: brain.governance.parent_brain_id ?? null },
        decision_rights: brain.decision_rights,
      },
    ]),
  );
}

export function brainDecision(overrides: Partial<BrainDecision> = {}): BrainDecision {
  return {
    decision_id: 'dec_1' as never,
    mission_id: 'msn_test' as never,
    brain_id: 'brn_local' as never,
    decision_type: 'planning',
    authority_context: { right: 'mission.plan', area: 'local_planning' },
    scope: { domains: ['core'], mission_ids: [], unit_ids: [], team_ids: [] },
    input_references: [{ kind: 'mission', id: 'msn_test' }],
    evidence_references: ['evd_1' as never],
    rationale_summary: 'The mission requires a bounded local plan for the core domain.',
    selected_action: 'decompose into three tasks',
    alternatives: ['single task', 'no decomposition'],
    confidence: 0.72,
    created_at: NOW,
    version: '1.0.0',
    provenance: { origin: 'authored', sources: [] },
    ...overrides,
  } as BrainDecision;
}

export function brainMessage(overrides: Partial<BrainMessage> = {}): BrainMessage {
  return {
    message_id: 'msg_1',
    sender_brain_id: 'brn_local' as never,
    recipient_brain_id: 'brn_team' as never,
    mission_id: 'msn_test' as never,
    correlation_id: 'corr-0001',
    message_type: 'local_status',
    payload_reference: { kind: 'artifact', ref: 'art_status_1' },
    created_at: NOW,
    schema_version: '1.0.0',
    provenance: { origin: 'authored', sources: [] },
    ...overrides,
  } as BrainMessage;
}
