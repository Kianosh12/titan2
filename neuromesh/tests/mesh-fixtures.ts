import type { BrainContractV2 } from '../src/contracts/local-brain.js';
import { LOCAL_BRAIN_MARKER } from '../src/contracts/local-brain.js';
import type { BrainOwnership, DomainScope } from '../src/contracts/ownership.js';
import type { FiniteScope } from '../src/contracts/scope-relations.js';
import { DECISION_RIGHTS } from '../src/contracts/brain.js';
import type { MeshCapability, MeshMessage } from '../src/mesh/contracts.js';
import { MeshMembership } from '../src/mesh/membership.js';
import { authorMeshMessage } from '../src/mesh/messages.js';
import { brain } from './fixtures.js';

export { NOW } from './fixtures.js';

export const MISSION = 'msn_mesh1';

export function domainScope(domain: string): DomainScope {
  return { scope_id: `scp_${domain}`, domain, exclusive: true };
}

export function meshBrain(input: {
  brain_id: string;
  type: 'central' | 'team' | 'local';
  parent: string | null;
  domains: readonly string[];
  rights?: readonly string[];
  team?: string;
}): BrainContractV2 {
  const rights = input.rights ?? ['mission.plan', 'mission.approve'];
  const base = brain({
    brain_id: input.brain_id as never,
    type: input.type as never,
    name: `${input.type} ${input.brain_id}`,
    domain: input.domains[0] ?? 'core',
    charter: 'Bounded mesh participant for tests.',
    decision_rights: (input.type === 'central' ? [...DECISION_RIGHTS] : [...rights]) as never,
    governance: {
      parent_brain_id: (input.parent ?? undefined) as never,
      child_brain_ids: [],
      arbitration: input.type === 'central' ? 'central_decides' : 'escalate',
      policy_inheritance: 'inherit_then_override',
    },
    scope: {
      domains: [...input.domains],
      mission_ids: [],
      unit_ids: [],
      team_ids: input.team ? [input.team] : [],
    },
    delegation: { grants: [], max_depth: input.type === 'local' ? 1 : 2, revocable: true },
    extensions: input.type === 'local' ? { capabilities: [LOCAL_BRAIN_MARKER] } : undefined,
  } as never) as unknown as BrainContractV2;
  if (input.type !== 'local') return base;
  return base;
}

export function meshOwnership(input: {
  brain_id: string;
  parent: string | null;
  domains: readonly string[];
  team?: string | undefined;
}): BrainOwnership {
  return {
    ownership_id: `own_${input.brain_id.replace(/^brn_/, '')}`,
    brain_id: input.brain_id as never,
    parent_brain_id: (input.parent ?? null) as never,
    domain_scopes: input.domains.map(domainScope),
    department_scopes: [],
    unit_scopes: [],
    team_ownerships: input.team
      ? [{ team_id: input.team as never, managing_team_brain_id: (input.parent ?? input.brain_id) as never, member_agent_ids: [] }]
      : [],
    provenance: { origin: 'authored', sources: [] },
  } as BrainOwnership;
}

export function capability(domain: string, capabilityId = 'analysis'): MeshCapability {
  return { capability_id: capabilityId, domain, actions: ['analyze', 'summarize'] };
}

export interface MeshWorld {
  membership: MeshMembership;
  brains: BrainContractV2[];
  central: BrainContractV2;
  team: BrainContractV2;
  local: BrainContractV2;
  ops: BrainContractV2;
  outsider: BrainContractV2;
  ownerships: Map<string, BrainOwnership>;
}

/** A fixed five-brain world: central, team, local (core), ops (ops), outsider (finance). */
export function meshWorld(): MeshWorld {
  const central = meshBrain({ brain_id: 'brn_core', type: 'central', parent: null, domains: ['core', 'ops'] });
  const team = meshBrain({ brain_id: 'brn_team', type: 'team', parent: 'brn_core', domains: ['core'] });
  const local = meshBrain({ brain_id: 'brn_local', type: 'local', parent: 'brn_team', domains: ['core'], team: 'tm_alpha' });
  const ops = meshBrain({ brain_id: 'brn_ops', type: 'team', parent: 'brn_core', domains: ['ops'] });
  const outsider = meshBrain({ brain_id: 'brn_fin', type: 'central', parent: null, domains: ['finance'] });
  const membership = new MeshMembership();
  const ownerships = new Map<string, BrainOwnership>();
  membership.register({
    brain: central,
    ownership: meshOwnership({ brain_id: 'brn_core', parent: null, domains: ['core', 'ops'] }),
    capabilities: [capability('core'), capability('ops')],
    now: '2026-12-05T00:00:00.000Z',
  });
  membership.register({
    brain: team,
    ownership: meshOwnership({ brain_id: 'brn_team', parent: 'brn_core', domains: ['core'] }),
    capabilities: [capability('core', 'critique')],
    now: '2026-12-05T00:00:00.000Z',
  });
  membership.register({
    brain: local,
    ownership: meshOwnership({ brain_id: 'brn_local', parent: 'brn_team', domains: ['core'], team: 'tm_alpha' }),
    capabilities: [capability('core')],
    now: '2026-12-05T00:00:00.000Z',
  });
  membership.register({
    brain: ops,
    ownership: meshOwnership({ brain_id: 'brn_ops', parent: 'brn_core', domains: ['ops'] }),
    capabilities: [capability('ops')],
    now: '2026-12-05T00:00:00.000Z',
  });
  membership.register({
    brain: outsider,
    ownership: meshOwnership({ brain_id: 'brn_fin', parent: null, domains: ['finance'] }),
    capabilities: [capability('finance')],
    now: '2026-12-05T00:00:00.000Z',
    state: 'active',
  });
  for (const brainContract of [central, team, local, ops, outsider]) {
    ownerships.set(
      brainContract.brain_id,
      meshOwnership({
        brain_id: brainContract.brain_id,
        parent: brainContract.governance.parent_brain_id ?? null,
        domains: brainContract.scope.domains,
        team: brainContract.type === 'local' ? 'tm_alpha' : undefined,
      }),
    );
  }
  return { membership, brains: [central, team, local, ops, outsider], central, team, local, ops, outsider, ownerships };
}

export function scopeOf(domain: string): FiniteScope {
  return { domains: [domain], mission_ids: [], unit_ids: [], team_ids: [] };
}

export interface MeshMessageOverrides extends Partial<MeshMessage> {}

export async function meshMessage(
  world: MeshWorld,
  overrides: MeshMessageOverrides & { sender: string; recipient?: string; type: MeshMessage['type']; key: string; sequence?: number },
): Promise<MeshMessage> {
  const sender = world.membership.require(overrides.sender);
  return authorMeshMessage({
    type: overrides.type,
    mission_id: overrides.mission_id ?? MISSION,
    sender,
    route: overrides.route ?? { kind: 'direct', brain_id: overrides.recipient ?? 'brn_core' },
    correlation_id: overrides.correlation_id ?? 'corr-mesh-0001',
    causation_id: overrides.causation_id ?? null,
    depth: overrides.depth ?? 0,
    sequence: overrides.sequence ?? 1,
    scope: overrides.scope ?? scopeOf('core'),
    capability: overrides.capability ?? null,
    unit_id: overrides.unit_id ?? null,
    payload: { kind: 'inline', ref: `unit/${overrides.key}` },
    evidence_refs: overrides.evidence_refs ?? [],
    claims: overrides.claims ?? [],
    created_at: overrides.created_at ?? '2026-12-05T00:00:00.000Z',
    expires_at: overrides.expires_at ?? null,
    idempotency_key: overrides.idempotency_key ?? `idem-${overrides.key}`,
  });
}
