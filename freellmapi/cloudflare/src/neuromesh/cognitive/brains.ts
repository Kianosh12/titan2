/**
 * The cognitive organization the Worker runs missions with.
 *
 * One central brain and one brain per reference team (ten teams, 115
 * specialties), built from the Library's authored structure
 * (`neuromesh/src/engineering-org`) instead of a Worker-side copy. Every brain
 * is a real `BrainContractV2` and every team brain has its own ownership, so
 * the Library's authority gate decides what each one may plan and execute.
 *
 * This module only describes the organization. Behaviour lives in
 * `engines.ts` (mechanics) and `mission-cognition.ts` (mission wiring).
 */
import type { BrainContractV2 } from '../../../../../neuromesh/src/contracts/local-brain.js';
/* Path note: this module sits one directory deeper than the other Worker
 * bridges, so every Library import needs five levels up. */
import { validateBrainContractV2 } from '../../../../../neuromesh/src/contracts/local-brain.js';
import type { BrainOwnership } from '../../../../../neuromesh/src/contracts/ownership.js';
import type { BrainContract, DecisionRight } from '../../../../../neuromesh/src/contracts/brain.js';
import { CONTRACT_VERSION } from '../../../../../neuromesh/src/version.js';
import { TEAMS } from '../../../../../neuromesh/src/engineering-org/teams.js';
import {
  EXPECTED_SPECIALTY_COUNT,
  SPECIALTIES,
  specialtiesOfTeam,
} from '../../../../../neuromesh/src/engineering-org/specialties/index.js';
import type { TeamKey } from '../../../../../neuromesh/src/engineering-org/types.js';
import { BrainOrganization } from '../../../../../neuromesh/src/organization/brain-organization.js';

export const CENTRAL_BRAIN_ID = 'brn_central';
export const CENTRAL_BRAIN_DOMAIN = 'mission-governance';

/** Every right the central brain may hold: it governs the whole mission. */
const CENTRAL_RIGHTS: DecisionRight[] = ['mission.plan', 'mission.assign', 'mission.cancel', 'policy.set'];
/** A team brain plans and assigns inside its own team only. */
const TEAM_RIGHTS: DecisionRight[] = ['mission.plan', 'mission.assign'];

export function teamBrainId(team: TeamKey | string): string {
  return `brn_team_${team}`;
}

function baseBrain(overrides: Partial<BrainContract>): BrainContractV2 {
  return validateBrainContractV2({
    contract_version: CONTRACT_VERSION,
    version: '1.0.0',
    owned_agent_ids: [],
    skill_ids: [],
    tool_ids: [],
    resource_ids: [],
    prompt_layer_refs: ['global_constitution'],
    provenance: { origin: 'authored', sources: [] },
    ...overrides,
  } as unknown);
}

export function centralBrainContract(): BrainContractV2 {
  const teams = TEAMS.map((team) => teamBrainId(team.key));
  return baseBrain({
    brain_id: CENTRAL_BRAIN_ID as never,
    type: 'central',
    name: 'NeuroMesh Central Brain',
    domain: CENTRAL_BRAIN_DOMAIN,
    charter:
      'Owns mission-level perception, strategy and coordination: reads the mission, decides which team brains act, and evaluates their reported outcomes.',
    decision_rights: CENTRAL_RIGHTS,
    autonomy: {
      level: 'bounded',
      decisions_within_budget: true,
      escalation_rules: ['escalate when no team brain owns the required domain'],
    },
    governance: {
      parent_brain_id: null,
      child_brain_ids: teams as never[],
      arbitration: 'central_decides',
      policy_inheritance: 'inherit_then_override',
    },
    scope: {
      domains: [CENTRAL_BRAIN_DOMAIN, ...TEAMS.map((team) => team.domain)],
      mission_ids: [],
      unit_ids: [],
      team_ids: TEAMS.map((team) => `tm_${team.key}`) as never[],
    },
    delegation: { grants: [], max_depth: 2, revocable: true },
  });
}

export function teamBrainContract(teamKey: TeamKey | string): BrainContractV2 {
  const team = TEAMS.find((entry) => entry.key === teamKey);
  if (!team) throw new Error(`unknown NeuroMesh team "${teamKey}"`);
  const specialties = specialtiesOfTeam(team.key);
  return baseBrain({
    brain_id: teamBrainId(team.key) as never,
    type: 'team',
    name: `${team.name} Brain`,
    domain: team.domain,
    charter: team.mission,
    decision_rights: TEAM_RIGHTS,
    autonomy: {
      level: 'bounded',
      decisions_within_budget: true,
      escalation_rules: ['escalate to the central brain outside the team domain'],
    },
    governance: {
      parent_brain_id: CENTRAL_BRAIN_ID as never,
      child_brain_ids: [],
      arbitration: 'escalate',
      policy_inheritance: 'inherit_then_override',
    },
    scope: {
      domains: [team.domain],
      mission_ids: [],
      unit_ids: [],
      team_ids: [`tm_${team.key}`] as never[],
    },
    delegation: { grants: [], max_depth: 1, revocable: true },
    extensions: {
      capabilities: [
        'cognitive:team_brain',
        `team:${team.key}`,
        `specialties:${specialties.length}`,
        ...specialties.map((entry) => entry.id),
      ],
      parent_brain_domain: CENTRAL_BRAIN_DOMAIN,
    },
  });
}

export interface CognitiveOrganization {
  central: BrainContractV2;
  teams: BrainContractV2[];
  brains: BrainContractV2[];
  ownerships: BrainOwnership[];
  organization: BrainOrganization;
  /** team key -> brain id, the mapping the central brain coordinates over. */
  teamBrains: Record<string, string>;
  /** team key -> specialty ids, straight from the authored structure. */
  teamSpecialties: Record<string, string[]>;
}

function ownershipFor(brain: BrainContractV2): BrainOwnership {
  return {
    ownership_id: `own_${brain.brain_id.replace(/^brn_/, '')}`,
    brain_id: brain.brain_id,
    parent_brain_id: brain.governance.parent_brain_id,
    domain_scopes: brain.scope.domains.map((domain) => ({
      scope_id: `scp_${domain.replace(/[^a-z0-9]/gi, '_')}`,
      domain,
      // The central brain's claim is an umbrella over mission domains; each
      // team brain is the exclusive owner of its own domain.
      exclusive: brain.type !== 'central',
    })),
    department_scopes: [],
    unit_scopes: [],
    team_ownerships: brain.scope.team_ids.map((teamId) => {
      const key = String(teamId).replace(/^tm_/, '');
      return {
        team_id: teamId,
        managing_team_brain_id: teamBrainId(key),
        member_agent_ids: [],
      };
    }),
    provenance: { origin: 'authored', sources: [] },
  } as unknown as BrainOwnership;
}

/** Builds the one cognitive organization the Worker and the tests share. */
export function cognitiveOrganization(): CognitiveOrganization {
  const central = centralBrainContract();
  const teams = TEAMS.map((team) => teamBrainContract(team.key));
  const organization = new BrainOrganization();
  organization.addBrain(central);
  for (const brain of teams) organization.addBrain(brain);
  organization.addOwnership(ownershipFor(central));
  for (const brain of teams) organization.addOwnership(ownershipFor(brain));
  organization.validate();
  const teamBrains: Record<string, string> = {};
  const teamSpecialties: Record<string, string[]> = {};
  for (const team of TEAMS) {
    teamBrains[team.key] = teamBrainId(team.key);
    teamSpecialties[team.key] = specialtiesOfTeam(team.key).map((entry) => entry.id);
  }
  return {
    central,
    teams,
    brains: [central, ...teams],
    ownerships: organization.ownerships(),
    organization,
    teamBrains,
    teamSpecialties,
  };
}

/** Counts the organization is held to; exported so tests pin the same numbers. */
export const ORGANIZATION_SHAPE = {
  central_brains: 1,
  team_brains: TEAMS.length,
  specialties: EXPECTED_SPECIALTY_COUNT,
  authored_specialties: SPECIALTIES.length,
} as const;

export function brainForTeam(org: CognitiveOrganization, teamKey: string): BrainContractV2 {
  const brain = org.teams.find((entry) => entry.brain_id === teamBrainId(teamKey));
  if (!brain) throw new Error(`no brain for team "${teamKey}"`);
  return brain;
}
