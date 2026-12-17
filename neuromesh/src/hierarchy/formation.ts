/**
 * Dynamic team formation and organizational change (Phase 3 §7, §12).
 *
 * Formation is evidence-based and deterministic: an agent's score comes from
 * independently verified performance, never from a self-declared strength. The
 * planner produces a proposal, never a mutation; applying it is a separate,
 * revision-checked step with a snapshot for rollback. Organizational learning
 * goes through M2.6 plasticity as an `AdaptationProposal` — there is no second
 * learning engine.
 */
import type { IssueList } from '../validation.js';
import {
  check,
  expectArray,
  expectEnum,
  expectIsoTimestamp,
  expectNonNegativeNumber,
  expectRecord,
  expectString,
  finish,
} from '../validation.js';
import { isVersion } from '../version.js';
import type { ProposeAdaptationInput } from '../learning/plasticity.js';
import { NeuroplasticityController } from '../learning/plasticity.js';
import type { AdaptationRecord, AdaptationRiskLevel } from '../learning/contracts.js';
import type { OrganizationalNode } from './contracts.js';
import { nodeHasAction } from './contracts.js';
import { OrganizationRegistry, type OrganizationalSnapshot } from './registry.js';
import { HierarchyError } from './errors.js';
import { capabilityOverlap, type MatchConfidence } from '../engineering-org/matching.js';

export const FORMATION_CONTRACT_VERSION = '1.0.0' as const;
export const ORGANIZATIONAL_CHANGE_KINDS = [
  'create_team',
  'assign_agent',
  'replace_agent',
  'merge_teams',
  'split_team',
  'temporary_collaboration',
  'dissolve_team',
] as const;
export type OrganizationalChangeKind = (typeof ORGANIZATIONAL_CHANGE_KINDS)[number];

export interface CapabilityRequirement {
  capability_id: string;
  domain: string;
  actions: string[];
  min_agents: number;
  min_reliability: number;
}

export interface AgentPerformanceEvidence {
  agent_id: string;
  domain: string;
  capabilities: { capability_id: string; actions: string[] }[];
  verified_successes: number;
  verified_failures: number;
  /** Reliability derived from independently verified outcomes, in [0,1]. */
  reliability: number;
  uncertainty: number;
  evidence_ids: string[];
  collaboration_teams: string[];
}

export interface ExistingTeam {
  team_id: string;
  domain: string;
  available: boolean;
  current_members: string[];
}

export interface FormationPolicy {
  policy_id: string;
  version: string;
  max_teams: number;
  max_agents: number;
  min_reliability: number;
  max_uncertainty: number;
  prefer_existing_teams: boolean;
  require_full_capability: boolean;
}

export const DEFAULT_FORMATION_POLICY: FormationPolicy = {
  policy_id: 'pol_default_formation',
  version: '1.0.0',
  max_teams: 8,
  max_agents: 48,
  min_reliability: 0.5,
  max_uncertainty: 0.4,
  prefer_existing_teams: true,
  require_full_capability: true,
};

export interface FormedMemberEvidence {
  agent_id: string;
  capability_id: string;
  selection_reason: string;
  matched_actions: string[];
  confidence: MatchConfidence;
  confidence_value: number;
  score: number;
}

export interface FormationRejection {
  requirement: string;
  agent_id: string;
  capability_id: string;
  reason:
    | 'already_assigned'
    | 'below_reliability_floor'
    | 'missing_capability'
    | 'missing_required_action'
    | 'domain_mismatch';
}

export interface FormedTeam {
  domain: string;
  capability_ids: string[];
  member_agent_ids: string[];
  reused_team_id: string | null;
  score: number;
  rationale: string;
  evidence_ids: string[];
  /** Per-member capability evidence; ids alone are not enough to audit a pick. */
  members: FormedMemberEvidence[];
}

export interface TeamFormationProposal {
  proposal_id: string;
  contract_version: string;
  mission_id: string;
  teams: FormedTeam[];
  unassigned_agent_ids: string[];
  unmet_requirements: string[];
  /** Why candidates did not make a team, so a weak roster is explainable. */
  rejected_candidates: FormationRejection[];
  risk: AdaptationRiskLevel;
  rationale: string;
  evidence_ids: string[];
  rollback: { strategy: 'snapshot_restore'; snapshot_revision: number };
  created_at: string;
  policy_id: string;
  policy_version: string;
}

export interface FormationInput {
  proposal_id: string;
  mission_id: string;
  requirements: CapabilityRequirement[];
  agents: AgentPerformanceEvidence[];
  existing_teams?: ExistingTeam[];
  policy?: FormationPolicy;
  snapshot_revision: number;
  created_at: string;
}

export interface OrganizationalChangeProposal {
  proposal_id: string;
  contract_version: string;
  mission_id: string;
  kind: OrganizationalChangeKind;
  team_ids: string[];
  agent_ids: string[];
  rationale: string;
  evidence_ids: string[];
  risk: AdaptationRiskLevel;
  expected_benefit: string;
  expected_risks: string[];
  reversible: boolean;
  rollback: { strategy: 'snapshot_restore'; snapshot_revision: number };
  created_at: string;
}

function validatePolicy(value: unknown): FormationPolicy {
  const issues: IssueList = [];
  const policy = (expectRecord(issues, value, '$') ? value : {}) as Partial<FormationPolicy>;
  try {
    expectString(issues, policy.policy_id, '$.policy_id');
    expectString(issues, policy.version, '$.version');
    if (typeof policy.version === 'string' && !isVersion(policy.version)) {
      issues.push({ path: '$.version', message: 'must be a semver string' });
    }
    for (const key of ['max_teams', 'max_agents'] as const) {
      const number = policy[key];
      if (typeof number !== 'number' || !Number.isInteger(number) || number < 1 || number > 128) {
        issues.push({ path: `$.${key}`, message: 'must be an integer in [1,128]' });
      }
    }
    for (const key of ['min_reliability', 'max_uncertainty'] as const) {
      const number = policy[key];
      if (typeof number !== 'number' || number < 0 || number > 1) {
        issues.push({ path: `$.${key}`, message: 'must be a number in [0,1]' });
      }
    }
    for (const key of ['prefer_existing_teams', 'require_full_capability'] as const) {
      check(issues, typeof policy[key] === 'boolean', `$.${key}`, 'must be a boolean');
    }
  } finally {
    finish('FormationPolicy', issues);
  }
  return policy as FormationPolicy;
}

function validateAgent(issues: IssueList, value: unknown, index: number): void {
  const path = `$.agents[${index}]`;
  if (!expectRecord(issues, value, path)) return;
  const agent = value as Partial<AgentPerformanceEvidence>;
  expectString(issues, agent.agent_id, `${path}.agent_id`);
  expectString(issues, agent.domain, `${path}.domain`);
  expectArray(issues, agent.capabilities, `${path}.capabilities`, { minLength: 1 });
  expectNonNegativeNumber(issues, agent.verified_successes, `${path}.verified_successes`);
  expectNonNegativeNumber(issues, agent.verified_failures, `${path}.verified_failures`);
  if (typeof agent.reliability !== 'number' || agent.reliability < 0 || agent.reliability > 1) {
    issues.push({ path: `${path}.reliability`, message: 'must be a number in [0,1]' });
  }
  if (typeof agent.uncertainty !== 'number' || agent.uncertainty < 0 || agent.uncertainty > 1) {
    issues.push({ path: `${path}.uncertainty`, message: 'must be a number in [0,1]' });
  }
  expectArray(issues, agent.evidence_ids, `${path}.evidence_ids`);
  expectArray(issues, agent.collaboration_teams, `${path}.collaboration_teams`);
}

function agentCovers(agent: AgentPerformanceEvidence, requirement: CapabilityRequirement): boolean {
  return requirement.actions.every((action) =>
    agent.capabilities.some((capability) => capability.capability_id === requirement.capability_id && capability.actions.includes(action)),
  );
}

function agentScore(agent: AgentPerformanceEvidence): number {
  const volume = agent.verified_successes + agent.verified_failures;
  const experience = volume === 0 ? 0 : Math.min(1, volume / 10);
  const raw = agent.reliability * (1 - agent.uncertainty) * (0.7 + 0.3 * experience);
  return Number(raw.toFixed(6));
}

/**
 * Deterministic planner. Every chosen member is justified by capability match
 * and verified reliability; agents below the policy floor are never selected.
 */
export function proposeTeamFormation(input: FormationInput): TeamFormationProposal {
  const policy = validatePolicy(input.policy ?? DEFAULT_FORMATION_POLICY);
  const existingTeams = input.existing_teams ?? [];
  const issues: IssueList = [];
  expectArray(issues, input.requirements, '$.requirements', { minLength: 1 });
  expectArray(issues, input.agents, '$.agents');
  expectArray(issues, existingTeams, '$.existing_teams');
  expectString(issues, input.mission_id, '$.mission_id');
  expectIsoTimestamp(issues, input.created_at, '$.created_at');
  if (input.agents.length > 256) issues.push({ path: '$.agents', message: 'too many candidate agents' });
  input.agents.forEach((agent, index) => validateAgent(issues, agent, index));
  finish('FormationInput', issues);
  if (input.requirements.length > policy.max_teams) {
    throw new HierarchyError('limit_exceeded', `at most ${policy.max_teams} teams may be formed from one proposal`);
  }

  const eligible = [...input.agents]
    .filter((agent) => agent.reliability >= policy.min_reliability && agent.uncertainty <= policy.max_uncertainty)
    .sort((left, right) => agentScore(right) - agentScore(left) || left.agent_id.localeCompare(right.agent_id));
  const assigned = new Set<string>();
  const teams: FormedTeam[] = [];
  const unmet: string[] = [];
  const rejections: FormationRejection[] = [];
  const evidenceIds = new Set<string>();

  for (const requirement of [...input.requirements].sort((left, right) => left.domain.localeCompare(right.domain))) {
    const requirementRef = `${requirement.domain}:${requirement.capability_id}`;
    const candidates = eligible
      .filter((agent) => !assigned.has(agent.agent_id))
      .map((agent) => {
        const declared =
          agent.capabilities.find((capability) => capability.capability_id === requirement.capability_id) ??
          agent.capabilities.find((capability) =>
            capability.actions.some((action) => requirement.actions.includes(action)),
          );
        const overlap = capabilityOverlap(
          { capability_id: requirement.capability_id, domain: requirement.domain, actions: requirement.actions },
          {
            capability_id: declared?.capability_id ?? '',
            domain: agent.domain,
            actions: declared?.actions ?? [],
          },
        );
        const covers = agentCovers(agent, requirement);
        const reachable = agent.domain === requirement.domain || overlap.capability_id_match;
        return { agent, declared, overlap, covers, reachable };
      });
    const matching = candidates
      .filter(({ agent, overlap, covers, reachable }) => {
        if (!reachable) return false;
        return policy.require_full_capability ? covers : overlap.matched;
      })
      .sort(
        (left, right) =>
          right.overlap.score - left.overlap.score ||
          agentScore(right.agent) - agentScore(left.agent) ||
          left.agent.agent_id.localeCompare(right.agent.agent_id),
      );
    if (matching.length < requirement.min_agents) {
      unmet.push(`${requirement.domain}:${requirement.capability_id} needs ${requirement.min_agents} agent(s), ${matching.length} available`);
      for (const { agent, declared, overlap, covers, reachable } of candidates) {
        if (matching.some((entry) => entry.agent.agent_id === agent.agent_id)) continue;
        rejections.push({
          requirement: requirementRef,
          agent_id: agent.agent_id,
          capability_id: declared?.capability_id ?? requirement.capability_id,
          reason: !reachable
            ? 'domain_mismatch'
            : !covers
              ? overlap.matched_actions.length > 0
                ? 'missing_required_action'
                : 'missing_capability'
              : 'missing_capability',
        });
      }
      continue;
    }
    const members = matching.slice(0, Math.max(requirement.min_agents, Math.min(3, matching.length)));
    for (const member of members) {
      assigned.add(member.agent.agent_id);
      member.agent.evidence_ids.forEach((id) => evidenceIds.add(id));
    }
    const reused = existingTeams.find(
      (team) => policy.prefer_existing_teams && team.available && team.domain === requirement.domain,
    );
    const score = Number(
      (members.reduce((total, member) => total + agentScore(member.agent), 0) / members.length).toFixed(6),
    );
    const memberEvidence: FormedMemberEvidence[] = members.map(({ agent, declared, overlap }) => ({
      agent_id: agent.agent_id,
      capability_id: declared?.capability_id ?? requirement.capability_id,
      selection_reason: overlap.capability_id_match
        ? `declares ${requirement.capability_id} and ${overlap.matched_actions.length}/${requirement.actions.length} required action(s)`
        : `covers ${overlap.matched_actions.length}/${requirement.actions.length} required action(s) via ${declared?.capability_id ?? 'domain evidence'}`,
      matched_actions: overlap.matched_actions,
      confidence: overlap.confidence.level,
      confidence_value: overlap.confidence.value,
      score: agentScore(agent),
    }));
    teams.push({
      domain: requirement.domain,
      capability_ids: [requirement.capability_id],
      member_agent_ids: members.map((member) => member.agent.agent_id),
      reused_team_id: reused?.team_id ?? null,
      score,
      rationale: reused
        ? `reuses available team ${reused.team_id} with ${members.length} verified member(s)`
        : `forms a new team from ${members.length} verified member(s)`,
      evidence_ids: [...new Set(members.flatMap((member) => member.agent.evidence_ids))].sort(),
      members: memberEvidence,
    });
  }

  if (teams.length > policy.max_teams) {
    throw new HierarchyError('limit_exceeded', `formed ${teams.length} teams, policy allows ${policy.max_teams}`);
  }
  const risk: AdaptationRiskLevel =
    unmet.length > 0 ? 'high' : teams.some((team) => team.score < 0.6) ? 'medium' : 'low';
  return {
    proposal_id: input.proposal_id,
    contract_version: FORMATION_CONTRACT_VERSION,
    mission_id: input.mission_id,
    teams,
    unassigned_agent_ids: input.agents.map((agent) => agent.agent_id).filter((id) => !assigned.has(id)).sort(),
    unmet_requirements: unmet,
    rejected_candidates: rejections
      .sort(
        (left, right) =>
          left.requirement.localeCompare(right.requirement) || left.agent_id.localeCompare(right.agent_id),
      )
      .slice(0, 256),
    risk,
    rationale:
      unmet.length > 0
        ? `${teams.length} team(s) formed; ${unmet.length} requirement(s) could not be staffed with verified agents`
        : `${teams.length} team(s) formed from independently verified performance evidence`,
    evidence_ids: [...evidenceIds].sort(),
    rollback: { strategy: 'snapshot_restore', snapshot_revision: input.snapshot_revision },
    created_at: input.created_at,
    policy_id: policy.policy_id,
    policy_version: policy.version,
  };
}

export function validateOrganizationalChange(value: unknown): OrganizationalChangeProposal {
  const issues: IssueList = [];
  const change = (expectRecord(issues, value, '$') ? value : {}) as Partial<OrganizationalChangeProposal>;
  try {
    expectString(issues, change.proposal_id, '$.proposal_id');
    expectString(issues, change.contract_version, '$.contract_version');
    expectString(issues, change.mission_id, '$.mission_id');
    expectEnum(issues, change.kind, '$.kind', ORGANIZATIONAL_CHANGE_KINDS);
    expectArray(issues, change.team_ids, '$.team_ids');
    expectArray(issues, change.agent_ids, '$.agent_ids');
    expectString(issues, change.rationale, '$.rationale', { minLength: 8 });
    check(issues, (change.evidence_ids ?? []).length > 0, '$.evidence_ids', 'an organizational change needs evidence');
    expectEnum(issues, change.risk, '$.risk', ['low', 'medium', 'high'] as const);
    expectString(issues, change.expected_benefit, '$.expected_benefit');
    expectArray(issues, change.expected_risks, '$.expected_risks');
    check(issues, change.reversible === true, '$.reversible', 'organizational changes must be reversible');
    if (expectRecord(issues, change.rollback, '$.rollback')) {
      const rollback = change.rollback as OrganizationalChangeProposal['rollback'];
      check(issues, rollback.strategy === 'snapshot_restore', '$.rollback.strategy', 'only snapshot restore is supported');
      if (typeof rollback.snapshot_revision !== 'number' || !Number.isInteger(rollback.snapshot_revision) || rollback.snapshot_revision < 0) {
        issues.push({ path: '$.rollback.snapshot_revision', message: 'must be a non-negative integer' });
      }
    } else {
      issues.push({ path: '$.rollback', message: 'rollback information is required' });
    }
    expectIsoTimestamp(issues, change.created_at, '$.created_at');
  } finally {
    finish('OrganizationalChangeProposal', issues);
  }
  return change as OrganizationalChangeProposal;
}

export function formationToChange(
  proposal: TeamFormationProposal,
  input: { created_at: string },
): OrganizationalChangeProposal {
  return validateOrganizationalChange({
    proposal_id: proposal.proposal_id,
    contract_version: FORMATION_CONTRACT_VERSION,
    mission_id: proposal.mission_id,
    kind: 'create_team',
    team_ids: proposal.teams.map((team) => team.domain),
    agent_ids: proposal.teams.flatMap((team) => team.member_agent_ids),
    rationale: proposal.rationale,
    evidence_ids: proposal.evidence_ids,
    risk: proposal.risk,
    expected_benefit: 'increase verified parallel throughput inside the mission domain',
    expected_risks: proposal.unmet_requirements.length > 0 ? proposal.unmet_requirements : ['new teams need a stabilization window'],
    reversible: true,
    rollback: proposal.rollback,
    created_at: input.created_at,
  });
}

/**
 * Applies an organizational change to the live registry. The proposal's
 * rollback revision must still be reachable; a stale proposal is refused rather
 * than applied on top of a different structure.
 */
export function applyOrganizationalChange(
  registry: OrganizationRegistry,
  changeInput: unknown,
  options: { expected_revision: number; nodes?: readonly OrganizationalNode[]; parent_of?: (teamId: string, agentId: string) => string | null },
): OrganizationalSnapshot {
  const change = validateOrganizationalChange(changeInput);
  if (registry.revision !== options.expected_revision) {
    throw new HierarchyError('stale_organization', 'the proposal was built against a different organizational revision', {
      proposal_revision: options.expected_revision,
      current_revision: registry.revision,
    });
  }
  switch (change.kind) {
    case 'create_team':
    case 'split_team':
    case 'merge_teams':
    case 'temporary_collaboration':
      for (const node of options.nodes ?? []) registry.register(node, { expected_revision: registry.revision });
      for (const agentId of change.agent_ids) {
        const parent = options.parent_of?.(change.team_ids[0] ?? '', agentId) ?? null;
        if (parent !== null && registry.get(agentId)) registry.join(agentId, parent, { relation: 'member' });
      }
      break;
    case 'assign_agent':
      for (const agentId of change.agent_ids) {
        const parent = options.parent_of?.(change.team_ids[0] ?? '', agentId) ?? null;
        if (parent !== null) registry.join(agentId, parent, { relation: 'member' });
      }
      break;
    case 'replace_agent': {
      const replacement = options.nodes?.[0];
      const current = change.agent_ids[0];
      if (!replacement || !current) throw new HierarchyError('invalid_contract', 'replace_agent needs a replacement node');
      registry.replace(current, replacement, { expected_revision: registry.revision });
      break;
    }
    case 'dissolve_team':
      for (const teamId of change.team_ids) registry.dissolve(teamId, { reason: change.rationale });
      break;
  }
  return registry.snapshot();
}

/** M2.6 bridge: an organizational change is an adaptation proposal, not a new engine. */
export function toAdaptationProposal(
  change: OrganizationalChangeProposal,
  input: { brain_id: string; previous_revision: number; snapshot_digest: string },
): ProposeAdaptationInput {
  return {
    adaptation_id: `adp_${change.proposal_id.replace(/^org_/, '')}`,
    mission_id: change.mission_id,
    brain_id: input.brain_id,
    target_kind: 'collaboration_pattern',
    target_id: change.mission_id,
    risk: change.risk,
    rationale: change.rationale,
    evidence_ids: [...change.evidence_ids],
    previous_config: { config_id: 'organization', value: { revision: input.previous_revision, digest: input.snapshot_digest } },
    proposed_config: {
      config_id: 'organization',
      value: {
        kind: change.kind,
        team_ids: change.team_ids,
        agent_ids: change.agent_ids,
        rollback_strategy: change.rollback.strategy,
        rollback_revision: change.rollback.snapshot_revision,
      },
    },
    expected_benefit: change.expected_benefit,
    expected_risks: [...change.expected_risks],
    evaluation_method: 'bounded organizational experiment with snapshot rollback',
    resource_impact: { teams: change.team_ids.length, agents: change.agent_ids.length },
    requires_approval: change.risk !== 'low',
  };
}

export async function proposeOrganizationalAdaptation(
  controller: NeuroplasticityController,
  change: OrganizationalChangeProposal,
  input: { brain_id: string; previous_revision: number; snapshot_digest: string },
): Promise<AdaptationRecord> {
  return controller.propose(toAdaptationProposal(change, input));
}

export function requiresCentralApproval(change: OrganizationalChangeProposal): boolean {
  return change.risk !== 'low' || change.kind === 'dissolve_team' || change.kind === 'merge_teams' || change.kind === 'split_team';
}

export function capabilityCoverage(node: OrganizationalNode, requirement: CapabilityRequirement): boolean {
  return requirement.actions.every((action) => nodeHasAction(node, requirement.capability_id, action));
}
