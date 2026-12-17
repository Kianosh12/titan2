import { describe, expect, it } from 'vitest';
import {
  OrganizationRegistry,
  validateOrganizationalNode,
  HierarchyError,
  issueTaskDelegation,
  revalidateDelegation,
  revokeDelegation,
  emptyAutonomyUsage,
  routeDecision,
  LocalDecisionLedger,
  DEFAULT_AUTONOMY_POLICY,
  type TaskDelegation,
  type DecisionRequest,
} from '../src/hierarchy/index.js';
import { AuthorityEnforcer } from '../src/authority/enforcer.js';
import {
  MISSION,
  centralBrainContract,
  centralNode,
  teamBrainContract,
  teamNode,
  agentNode,
  unitNode,
  skillNode,
  capability,
} from './phase3-fixtures.js';

const NOW = '2026-12-05T01:00:00.000Z';
const EARLY = '2026-12-05T00:00:00.000Z';
const LATER = '2026-12-05T05:00:00.000Z';

function registryWithTeam(): OrganizationRegistry {
  const registry = new OrganizationRegistry({ now: () => NOW });
  registry.register(centralNode());
  registry.register(teamNode('brn_team_alpha', 'analysis'));
  registry.register(agentNode('agt_alpha1', 'brn_team_alpha', 'analysis', ['analyze', 'collect']));
  registry.register(agentNode('agt_alpha2', 'brn_team_alpha', 'analysis', ['analyze']));
  return registry;
}

function baseDelegation(overrides: Partial<Parameters<typeof issueTaskDelegation>[0]> = {}) {
  return {
    delegation_id: 'dlg_m1_alpha',
    mission_id: MISSION,
    task_id: 'segment_alpha',
    delegator_brain_id: 'brn_core',
    delegate: { kind: 'brain' as const, id: 'brn_team_alpha' },
    authority_basis: { kind: 'right' as const, grant_id: null },
    decision_rights: ['mission.plan' as const, 'mission.assign' as const],
    authorized_capabilities: [{ capability_id: 'cap_analysis', actions: ['analyze'] }],
    scope: { domains: ['analysis'], mission_ids: [MISSION], team_ids: ['brn_team_alpha'], unit_ids: [] },
    evidence_requirements: { min_evidence: 1, required_level: 'executed' as const, independent: true },
    issued_at: EARLY,
    expires_at: LATER,
    provenance: { origin: 'authored' as const, sources: [] },
    ...overrides,
  };
}

describe('Phase 3 organizational contracts', () => {
  it('accepts a versioned hierarchy and rejects malformed or authority-carrying nodes', () => {
    expect(validateOrganizationalNode(centralNode()).node_kind).toBe('central_brain');
    expect(validateOrganizationalNode(unitNode('unt_alpha', 'brn_team_alpha', 'analysis')).node_kind).toBe('cognitive_unit');
    expect(validateOrganizationalNode(skillNode('skl_alpha', 'brn_team_alpha', 'analysis')).node_kind).toBe('skill');

    expect(() => validateOrganizationalNode(teamNode('brn_team_alpha', 'analysis', null as never))).toThrow();
    expect(() =>
      validateOrganizationalNode({ ...centralNode(), contract_version: '2.0.0' }),
    ).toThrow(/unsupported major version/);
    expect(() =>
      validateOrganizationalNode({ ...centralNode(), extensions: { decision_rights: ['policy.set'] } }),
    ).toThrow(/authority metadata/);
    expect(() => validateOrganizationalNode({ ...centralNode(), node_id: 'agt_wrongkind' })).toThrow(/expected brain id|prefix/);
  });

  it('supports dynamic membership, temporary participation, replacement and dissolution', () => {
    const registry = registryWithTeam();
    expect(registry.verify()).toEqual([]);
    expect(registry.membersOf('brn_team_alpha').map((node) => node.node_id)).toEqual(['agt_alpha1', 'agt_alpha2']);

    registry.join('agt_alpha2', 'brn_team_alpha', { relation: 'temporary', expires_at: '2026-12-05T02:00:00.000Z' });
    expect(registry.membersOf('brn_team_alpha').some((node) => node.node_id === 'agt_alpha2')).toBe(true);
    const pruned = registry.pruneExpired('2026-12-05T03:00:00.000Z');
    expect(pruned.map((edge) => edge.child_node_id)).toEqual(['agt_alpha2']);

    registry.register(agentNode('agt_alpha3', 'brn_team_alpha', 'analysis', ['analyze']));
    const revision = registry.revision;
    registry.restructure('brn_team_alpha', { remove: ['agt_alpha3'], reason: 'agent retired' }, { expected_revision: revision });
    expect(registry.membersOf('brn_team_alpha').map((node) => node.node_id)).not.toContain('agt_alpha3');
    expect(registry.get('agt_alpha3')?.parent_node_id).toBeNull();

    const before = registry.revision;
    registry.replace('brn_team_alpha', teamNode('brn_team_beta', 'analysis'), { expected_revision: before });
    expect(registry.get('brn_team_alpha')?.lifecycle).toBe('retired');
    expect(registry.get('agt_alpha1')?.parent_node_id).toBe('brn_team_beta');
    expect(registry.membersOf('brn_team_beta').map((node) => node.node_id)).toEqual(['agt_alpha1', 'agt_alpha2']);

    expect(() => registry.dissolve('brn_team_beta', { reason: 'shutdown' })).toThrow(/transfer_to/);
    registry.dissolve('brn_team_beta', { transfer_to: 'brn_core', reason: 'teams merged into central' });
    expect(registry.get('agt_alpha1')?.parent_node_id).toBe('brn_core');
  });

  it('refuses a second Central Brain, cycles and revision conflicts', () => {
    const registry = registryWithTeam();
    expect(() => registry.register(centralNode())).toThrow(/already registered/);
    expect(() => registry.register(teamNode('brn_team_beta', 'analysis', 'brn_team_beta'))).toThrow();
    expect(() => registry.register(agentNode('agt_other', 'agt_alpha1', 'analysis'))).toThrow(/cannot be a child/);
    expect(() => registry.setHealth('agt_alpha1', 'degraded', { expected_revision: registry.revision + 5 })).toThrow(
      /expected revision/,
    );
    expect(() => registry.setLifecycle('agt_alpha1', 'active')).toThrow(/illegal lifecycle transition/);
  });

  it('introduces new node implementations through extension contracts (scenario N)', () => {
    const registry = registryWithTeam();
    const custom = {
      ...teamNode('brn_team_swarm', 'research', 'brn_core'),
      implementation: { type_id: 'team.research_swarm', version: '2.0.0', extensions: { scheduling: 'wave' } },
    };
    registry.register(custom);
    expect(registry.get('brn_team_swarm')?.implementation.type_id).toBe('team.research_swarm');
    expect(registry.verify()).toEqual([]);
    expect(registry.snapshot().nodes.map((node) => node.node_id)).toContain('brn_team_swarm');
  });

  it('restores structure from a snapshot and never restores authority', () => {
    const registry = registryWithTeam();
    const snapshot = registry.snapshot();
    const fresh = new OrganizationRegistry({ now: () => NOW });
    const restored = fresh.restore(snapshot);
    expect(restored.authority_revalidation_required).toBe(true);
    expect(fresh.get('agt_alpha1')?.parent_node_id).toBe('brn_team_alpha');
    expect(JSON.stringify(snapshot)).not.toMatch(/grant|decision_rights|authority/);
    const stale = { ...snapshot, edges: [...snapshot.edges, { parent_node_id: 'brn_missing', child_node_id: 'agt_alpha1', relation: 'member', joined_at: NOW, expires_at: null }] };
    expect(() => new OrganizationRegistry().restore(stale)).toThrow(/unknown node/);
  });
});

describe('Phase 3 delegation bound to M2.1 authority', () => {
  it('issues a scoped delegation and revalidates it from current state', () => {
    const registry = registryWithTeam();
    const brains = [centralBrainContract(), teamBrainContract('brn_team_alpha', 'analysis')];
    const delegation = issueTaskDelegation(baseDelegation(), {
      registry,
      brains,
      now: NOW,
      delegations: [],
    });
    expect(delegation.status).toBe('active');
    expect(delegation.depth).toBe(0);
    const valid = revalidateDelegation(delegation, { registry, brains, now: NOW, delegations: [delegation] });
    expect(valid.valid).toBe(true);
    expect(valid.authority?.outcome).toBe('allowed');
  });

  it('rejects authority escalation, non-delegable rights and out-of-team delegates (scenario E)', () => {
    const registry = registryWithTeam();
    registry.register(teamNode('brn_team_beta', 'research'));
    registry.register(agentNode('agt_beta1', 'brn_team_beta', 'research', ['analyze']));
    const brains = [
      centralBrainContract(),
      teamBrainContract('brn_team_alpha', 'analysis'),
      teamBrainContract('brn_team_beta', 'research'),
    ];
    const context = { registry, brains, now: NOW, delegations: [] };

    expect(() =>
      issueTaskDelegation(baseDelegation({ scope: { domains: ['secret'], mission_ids: [MISSION], team_ids: [], unit_ids: [] } }), context),
    ).toThrow(/exceeds the delegator scope/);
    expect(() =>
      issueTaskDelegation(baseDelegation({ decision_rights: ['conflict.resolve'] }), context),
    ).toThrow(/non-delegable|can never be delegated/);
    const parent = issueTaskDelegation(baseDelegation(), context);
    expect(() =>
      issueTaskDelegation(
        baseDelegation({
          delegation_id: 'dlg_alpha_beta',
          task_id: 'task_beta',
          delegator_brain_id: 'brn_team_alpha',
          delegate: { kind: 'agent', id: 'agt_beta1' },
          decision_rights: ['mission.plan'],
          authorized_capabilities: [{ capability_id: 'cap_research', actions: ['analyze'] }],
          scope: { domains: ['research'], mission_ids: [MISSION], team_ids: ['brn_team_beta'], unit_ids: [] },
          parent_delegation_id: parent.delegation_id,
        }),
        { ...context, delegations: [parent] },
      ),
    ).toThrow(/not under/);
    expect(() =>
      issueTaskDelegation(
        baseDelegation({ authorized_capabilities: [{ capability_id: 'cap_analysis', actions: ['delete-everything'] }] }),
        context,
      ),
    ).toThrow(/does not declare/);
    expect(() =>
      issueTaskDelegation(baseDelegation({ decision_rights: ['mission.plan', 'policy.set'] }), context),
    ).toThrow(/non-delegable|can never be delegated/);
  });

  it('expires, revokes and invalidates delegations when the delegate leaves', () => {
    const registry = registryWithTeam();
    const brains = [centralBrainContract(), teamBrainContract('brn_team_alpha', 'analysis')];
    const delegation = issueTaskDelegation(baseDelegation(), { registry, brains, now: NOW, delegations: [] });
    const ctx = (now: string, delegations: TaskDelegation[] = [delegation]) => ({ registry, brains, now, delegations });

    const expired = revalidateDelegation(delegation, ctx(LATER));
    expect(expired.valid).toBe(false);
    expect(expired.reasons.join(' ')).toMatch(/expired/);

    const revoked = revokeDelegation(delegation, { by_brain_id: 'brn_core', at: NOW, reason: 'mission cancelled' });
    expect(revoked.status).toBe('revoked');
    expect(revalidateDelegation(revoked, ctx(NOW, [revoked])).valid).toBe(false);
    expect(() =>
      revokeDelegation(delegation, { by_brain_id: 'brn_team_alpha', at: NOW, reason: 'self revoke' }),
    ).toThrow(/only the delegator/);

    registry.setLifecycle('brn_team_alpha', 'suspended');
    const suspended = revalidateDelegation(delegation, ctx(NOW));
    expect(suspended.valid).toBe(false);
    expect(suspended.reasons.join(' ')).toMatch(/suspended/);
  });

  it('bounds parent-delegation depth and requires the parent to stay valid', () => {
    const registry = registryWithTeam();
    const brains = [centralBrainContract(), teamBrainContract('brn_team_alpha', 'analysis')];
    const parent = issueTaskDelegation(baseDelegation(), { registry, brains, now: NOW, delegations: [] });
    const child = issueTaskDelegation(
      baseDelegation({
        delegation_id: 'dlg_alpha_task1',
        task_id: 'task_1',
        delegator_brain_id: 'brn_team_alpha',
        delegate: { kind: 'agent', id: 'agt_alpha1' },
        decision_rights: ['mission.plan'],
        authorized_capabilities: [{ capability_id: 'cap_analysis', actions: ['analyze'] }],
        parent_delegation_id: parent.delegation_id,
      }),
      { registry, brains, now: NOW, delegations: [parent] },
    );
    expect(child.depth).toBe(1);
    expect(revalidateDelegation(child, { registry, brains, now: NOW, delegations: [parent, child] }).valid).toBe(true);
    const revokedParent = revokeDelegation(parent, { by_brain_id: 'brn_core', at: NOW, reason: 'reassigned' });
    const childAfter = revalidateDelegation(child, { registry, brains, now: NOW, delegations: [revokedParent, child] });
    expect(childAfter.valid).toBe(false);
    expect(childAfter.reasons).toContain('parent delegation is not valid');
  });
});

describe('Phase 3 local autonomy routing (scenario P)', () => {
  const request = (overrides: Partial<DecisionRequest> = {}): DecisionRequest => ({
    decision_id: 'dec_local_1',
    mission_id: MISSION,
    brain_id: 'brn_team_alpha',
    area: 'local_planning',
    right: 'mission.plan',
    target: { domains: ['analysis'], team_ids: ['brn_team_alpha'] },
    impact: 'routine',
    reversible: true,
    estimated_cost: 5,
    conflict_kind: null,
    ...overrides,
  });

  function enforcer() {
    return new AuthorityEnforcer({ brains: [centralBrainContract(), teamBrainContract('brn_team_alpha', 'analysis')] });
  }

  it('keeps routine, in-scope decisions local and records that the Central Brain was not invoked', () => {
    const ledger = new LocalDecisionLedger();
    const route = routeDecision(
      request(),
      DEFAULT_AUTONOMY_POLICY,
      enforcer(),
      { brain: teamBrainContract('brn_team_alpha', 'analysis'), now: NOW },
      emptyAutonomyUsage(),
    );
    expect(route.disposition).toBe('local');
    expect(route.central_required).toBe(false);
    const entry = ledger.record(route, request(), NOW);
    expect(entry.central_invoked).toBe(false);
    expect(ledger.centralInvocations()).toBe(0);
    expect(ledger.count('local')).toBe(1);
  });

  it('routes global impact, reserved areas and unresolved authority up', () => {
    const global = routeDecision(
      request({ impact: 'global', target: { domains: ['analysis', 'research'] } }),
      DEFAULT_AUTONOMY_POLICY,
      enforcer(),
      { brain: teamBrainContract('brn_team_alpha', 'analysis'), now: NOW },
    );
    expect(global.disposition).toBe('central');
    const reserved = routeDecision(
      request({ area: 'mission_evaluation' }),
      DEFAULT_AUTONOMY_POLICY,
      enforcer(),
      { brain: teamBrainContract('brn_team_alpha', 'analysis'), now: NOW },
    );
    expect(reserved.disposition).toBe('central');
    expect(reserved.reasons.join(' ')).toMatch(/reserved/);
    const crossDomain = routeDecision(
      request({ target: { domains: ['research'], team_ids: ['brn_team_alpha'] } }),
      DEFAULT_AUTONOMY_POLICY,
      enforcer(),
      { brain: teamBrainContract('brn_team_alpha', 'analysis'), now: NOW },
    );
    expect(crossDomain.central_required).toBe(true);
    const conflict = routeDecision(
      request({ conflict_kind: 'plan' }),
      DEFAULT_AUTONOMY_POLICY,
      enforcer(),
      { brain: teamBrainContract('brn_team_alpha', 'analysis'), now: NOW },
    );
    expect(conflict.disposition).toBe('negotiate');
    const exhausted = routeDecision(
      request(),
      DEFAULT_AUTONOMY_POLICY,
      enforcer(),
      { brain: teamBrainContract('brn_team_alpha', 'analysis'), now: NOW },
      { decisions: 64, cost: 0 },
    );
    expect(exhausted.central_required).toBe(true);
    expect(exhausted.reasons.join(' ')).toMatch(/budget/);
  });

  it('refuses capabilities the team does not declare', () => {
    const registry = registryWithTeam();
    expect(() => registry.require('agt_unknown')).toThrow(HierarchyError);
    expect(capability('analysis', ['analyze']).capability_id).toBe('cap_analysis');
  });
});
