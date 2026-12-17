/**
 * Runtime projection of the engineering organization.
 *
 * The catalog (`buildOrganization`) is contract-shaped: it describes agents,
 * sub-agents, brains, skills and tools, but nothing in it is assignable. This
 * module is the single bridge between that catalog and the cognitive engine:
 * it labels which definitions are discoverable, selectable and executable, and
 * it answers the two runtime questions the Planner and the team brains ask —
 * which team owns a domain, and which specialist fits a task.
 *
 * No agent, skill or tool is defined here. Every id, capability and tool id
 * comes from `buildOrganization()`, so there is exactly one catalog.
 */
import type { AgentDefinition } from '../contracts/agent.js';
import { TEAMS } from './teams.js';
import { buildOrganization, CENTRAL_BRAIN_ID, UNIT_ID, teamBrainId, teamId } from './compose.js';
import type { SkillFamily, TeamKey } from './types.js';
import {
  confidenceFrom,
  fieldStems,
  matchFields,
  matchingStems,
  type MatchConfidence,
  type MatchField,
} from './matching.js';

export type CoreRoleKey = 'lead' | 'builder' | 'verifier';

/** Access levels a caller can rely on, from declaration to dispatch. */
export const ACCESS_LEVELS = ['defined', 'discoverable', 'selectable', 'executable'] as const;

/** Presentation order of the authoritative organization (1..11). */
export const AUTHORITATIVE_TEAM_ORDER = [
  'network',
  'os',
  'ai',
  'backend',
  'frontend',
  'security',
  'quality',
  'test',
  'architecture',
  'deployment',
  'connector',
] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];

export interface RuntimeSpecialist {
  /** Catalog agent id of the specialty's lead agent; the id a task is assigned to. */
  readonly agent_id: string;
  readonly name: string;
  readonly family_role: CoreRoleKey;
  readonly specialty_id: string;
  readonly specialty: string;
  readonly team_key: TeamKey;
  readonly domain: string;
  readonly mission: string;
  readonly capabilities: readonly string[];
  readonly expertise: readonly string[];
  readonly responsibilities: readonly string[];
  readonly skill_ids: readonly string[];
  readonly tool_ids: readonly string[];
  /** Declared tools that have a real backend in this repository. */
  readonly available_tools: readonly string[];
  /** Declared tools catalogued as PROPOSED; callable never, blocking by design. */
  readonly proposed_tools: readonly string[];
  readonly subagent_ids: readonly string[];
  readonly sibling_agent_ids: readonly string[];
  /** Two tasks of this team may run concurrently; the scheduler owns the limit. */
  readonly parallel: boolean;
  readonly access: AccessLevel;
}

export interface RuntimeTeamBrain {
  readonly brain_id: string;
  readonly name: string;
  readonly team_id: string;
  readonly domain: string;
  readonly charter: string;
  readonly decision_rights: readonly string[];
  readonly owned_agent_ids: readonly string[];
}

export interface RuntimeTeam {
  readonly team_key: TeamKey;
  readonly team_id: string;
  readonly domain: string;
  readonly name: string;
  readonly mission: string;
  readonly brain: RuntimeTeamBrain;
  readonly specialists: readonly RuntimeSpecialist[];
  readonly subagent_count: number;
  readonly skill_ids: readonly string[];
  readonly tool_ids: readonly string[];
  readonly cross_team: readonly string[];
}

export interface EngineeringRuntimeCounts {
  readonly teams: number;
  readonly team_brains: number;
  readonly specialties: number;
  readonly definitions: number;
  readonly discoverable: number;
  readonly selectable: number;
  readonly executable: number;
  readonly subagents: number;
  readonly skills: number;
  readonly tools: number;
  readonly available_tools: number;
  readonly proposed_tools: number;
}

export interface EngineeringRuntime {
  readonly version: string;
  readonly unit_id: string;
  readonly central_brain_id: string;
  readonly teams: readonly RuntimeTeam[];
  readonly counts: EngineeringRuntimeCounts;
}

export interface SpecialistQuery {
  /** Task text: objective, title and deliverable names are all matched. */
  readonly text?: string;
  /** Restrict to one team key or team id. */
  readonly team?: string;
  /** Every listed tool must be declared by the specialist. */
  readonly required_tools?: readonly string[];
  /** Specialty families the task needs (`cap_<family>` on the agent). */
  readonly required_capabilities?: readonly string[];
  readonly limit?: number;
}

/**
 * Lowercase word stems used for capability matching; 3+ chars, no stopwords.
 * Unicode-aware: Persian and Arabic-script words are stemmed and mapped to
 * catalog concepts by `matchingStems`, so a Persian request can match English
 * capability metadata without a second catalog.
 */
export function capabilityStems(text: string): string[] {
  return matchingStems(text);
}

function familyRoleOf(agent: AgentDefinition): CoreRoleKey {
  const role = agent.extensions?.['role'];
  return role === 'builder' || role === 'verifier' ? role : 'lead';
}

function specialistFrom(agent: AgentDefinition, orgTools: Map<string, boolean>): RuntimeSpecialist | null {
  const specialtyId = String(agent.extensions?.['specialty_id'] ?? '');
  const teamKey = agent.extensions?.['team'] as TeamKey | undefined;
  if (!specialtyId || !teamKey) return null;
  if (familyRoleOf(agent) !== 'lead') return null;
  const toolIds = [...agent.tool_ids];
  const available = toolIds.filter((id) => orgTools.get(id) === true);
  const proposed = toolIds.filter((id) => orgTools.get(id) !== true);
  return {
    agent_id: agent.agent_id,
    name: agent.name,
    family_role: 'lead',
    specialty_id: specialtyId,
    specialty: agent.specialty,
    team_key: teamKey,
    domain: agent.domain,
    mission: agent.mission,
    capabilities: [...agent.capability_ids],
    expertise: [agent.specialty],
    responsibilities: [...agent.responsibilities],
    skill_ids: [...agent.skill_ids],
    tool_ids: toolIds,
    available_tools: available,
    proposed_tools: proposed,
    subagent_ids: [...agent.subagent_ids],
    sibling_agent_ids: [],
    parallel: true,
    access: 'executable',
  };
}

let cached: EngineeringRuntime | null = null;

export function buildEngineeringRuntime(): EngineeringRuntime {
  if (cached) return cached;
  const org = buildOrganization();
  const availableByTool = new Map(org.tools.map((tool) => [tool.tool_id as string, tool.availability === 'available']));

  const agentsById = new Map(org.agents.map((agent) => [agent.agent_id, agent]));
  const subagentCountByTeam = new Map<string, number>();
  for (const subagent of org.subagents) {
    const parentId = String(subagent.parent.id);
    const team = agentsById.get(parentId as AgentDefinition['agent_id'])?.extensions?.['team'];
    if (typeof team === 'string') subagentCountByTeam.set(team, (subagentCountByTeam.get(team) ?? 0) + 1);
  }

  const teams: RuntimeTeam[] = [...TEAMS]
    .sort(
      (a, b) =>
        AUTHORITATIVE_TEAM_ORDER.indexOf(a.key as (typeof AUTHORITATIVE_TEAM_ORDER)[number]) -
        AUTHORITATIVE_TEAM_ORDER.indexOf(b.key as (typeof AUTHORITATIVE_TEAM_ORDER)[number]),
    )
    .map((spec) => {
    const members = org.agents.filter((agent) => agent.extensions?.['team'] === spec.key);
    const leads = members
      .filter((agent) => familyRoleOf(agent) === 'lead')
      .map((agent) => specialistFrom(agent, availableByTool))
      .filter((entry): entry is RuntimeSpecialist => entry !== null);
    const brain = org.brains.find((entry) => entry.brain_id === teamBrainId(spec.key));
    if (!brain) throw new Error(`team brain ${teamBrainId(spec.key)} missing from the catalog`);
    const leadIds = new Set(leads.map((lead) => lead.agent_id));
    const specialists = leads.map((lead) => {
      const siblings = members
        .filter((agent) => agent.agent_id !== lead.agent_id && agent.extensions?.['specialty_id'] === lead.specialty_id)
        .map((agent) => agent.agent_id);
      return { ...lead, sibling_agent_ids: [...siblings, ...lead.subagent_ids].filter((id) => !leadIds.has(id)) };
    });
    const teamContract = org.teams.find((entry) => entry.team_id === teamId(spec.key));
    return {
      team_key: spec.key,
      team_id: teamId(spec.key),
      domain: spec.domain,
      name: spec.name,
      mission: spec.mission,
      brain: {
        brain_id: brain.brain_id,
        name: brain.name,
        team_id: teamId(spec.key),
        domain: brain.domain,
        charter: brain.charter,
        decision_rights: [...brain.decision_rights],
        owned_agent_ids: [...brain.owned_agent_ids],
      },
      specialists,
      subagent_count: subagentCountByTeam.get(spec.key) ?? 0,
      skill_ids: [...(teamContract?.shared_skill_ids ?? [])],
      tool_ids: [...(teamContract?.shared_tool_ids ?? [])],
      cross_team: [...spec.cross_team],
    };
  });

  const specialists = teams.flatMap((team) => team.specialists);
  const availableTools = org.tools.filter((tool) => tool.availability === 'available').length;
  const counts: EngineeringRuntimeCounts = {
    teams: teams.length,
    team_brains: org.brains.filter((brain) => brain.type === 'team').length,
    specialties: org.specialties.length,
    definitions: org.agents.length + org.subagents.length,
    discoverable: org.agents.filter((agent) => agent.extensions?.['role'] === 'lead').length,
    selectable: specialists.length,
    executable: specialists.length,
    subagents: org.subagents.length,
    skills: org.skills.length,
    tools: org.tools.length,
    available_tools: availableTools,
    proposed_tools: org.tools.length - availableTools,
  };

  cached = {
    version: org.version,
    unit_id: UNIT_ID,
    central_brain_id: CENTRAL_BRAIN_ID,
    teams,
    counts,
  };
  return cached;
}

/** The authoritative team that owns a mission domain, or null. */
export function teamForDomain(domain: string): RuntimeTeam | null {
  const key = domain.trim().toLowerCase();
  if (!key) return null;
  const runtime = buildEngineeringRuntime();
  return (
    runtime.teams.find(
      (team) =>
        team.domain === key ||
        team.domain.startsWith(`${key}-`) ||
        team.team_key === key ||
        team.team_id === key ||
        // A plan and the UI name a team the way the catalog composes it:
        // `brn_team-<key>` is the team brain it runs on.
        team.brain.brain_id === key,
    ) ?? null
  );
}

export function teamByKey(key: string): RuntimeTeam | null {
  const wanted = key.trim().toLowerCase();
  return buildEngineeringRuntime().teams.find((team) => team.team_key === wanted || team.team_id === wanted) ?? null;
}

export function specialistsForTeam(key: string): RuntimeSpecialist[] {
  return [...(teamByKey(key)?.specialists ?? [])];
}

function specialistFields(specialist: RuntimeSpecialist): MatchField[] {
  return [
    { name: 'specialty', weight: 4, text: specialist.specialty },
    { name: 'capabilities', weight: 3, text: specialist.capabilities.join(' ') },
    { name: 'domain', weight: 2, text: specialist.domain },
    { name: 'mission', weight: 1, text: specialist.mission },
    { name: 'responsibilities', weight: 1, text: specialist.responsibilities.join(' ') },
  ];
}

function matchedCapability(specialist: RuntimeSpecialist, terms: readonly string[]): string {
  const wanted = new Set(terms);
  const capability = specialist.capabilities.find((id) =>
    [...fieldStems(id)].some((stem) => wanted.has(stem)),
  );
  return capability ?? specialist.specialty_id;
}

export interface SpecialistSelectionEvidence {
  readonly agent_id: string;
  readonly name: string;
  readonly specialty_id: string;
  readonly specialty: string;
  readonly team_key: TeamKey;
  /** Matched `cap_*` id, or the specialty id when the match was on other fields. */
  readonly capability_id: string;
  readonly selection_reason: string;
  readonly matched_terms: readonly string[];
  readonly matched_fields: readonly string[];
  readonly matched: number;
  readonly score: number;
  /** 0..1; low values mean the match is weak, not that it is absent. */
  readonly confidence: number;
  readonly confidence_level: MatchConfidence;
}

export interface SpecialistRejection extends SpecialistSelectionEvidence {
  readonly rejection_reason: string;
}

export interface SpecialistSelection {
  readonly query_text: string | null;
  readonly considered: number;
  readonly selected: readonly SpecialistSelectionEvidence[];
  readonly rejected: readonly SpecialistRejection[];
  readonly confidence_level: MatchConfidence;
  readonly needs_clarification: boolean;
  readonly reason: string;
}

interface RankedSpecialist {
  readonly specialist: RuntimeSpecialist;
  readonly evidence: SpecialistSelectionEvidence;
}

interface RankedSelection {
  readonly stems: readonly string[];
  readonly ranked: readonly RankedSpecialist[];
}

/**
 * Ranked, capability-based specialist selection over the real catalog.
 *
 * Filters are hard (team, declared tools, declared capabilities). Ranking uses
 * capability evidence only: a specialist with no shared capability term is
 * never promoted because its agent id sorts first.
 */
function rankSpecialists(query: SpecialistQuery): RankedSelection {
  const runtime = buildEngineeringRuntime();
  const scope = query.team
    ? (teamForDomain(query.team) ?? teamByKey(query.team))?.specialists ?? []
    : runtime.teams.flatMap((team) => team.specialists);
  const requiredTools = [...(query.required_tools ?? [])];
  const requiredCapabilities = [...(query.required_capabilities ?? [])];
  const stems = matchingStems(query.text ?? '');
  const eligible = scope.filter(
    (specialist) =>
      requiredTools.every((tool) => specialist.tool_ids.includes(tool)) &&
      requiredCapabilities.every((capability) => specialist.capabilities.includes(capability)),
  );
  const ranked = eligible
    .map((specialist) => {
      const match = matchFields(stems, specialistFields(specialist));
      const confidence = confidenceFrom(match.matched, stems.length);
      const capabilityId = matchedCapability(specialist, match.matched_terms);
      const selectionReason =
        stems.length === 0
          ? 'no query text: team and tool constraints only'
          : match.matched === 0
            ? 'no shared capability term'
            : `${match.matched} capability term(s) matched in ${match.matched_fields.join(', ')}`;
      return {
        specialist,
        evidence: {
          agent_id: specialist.agent_id,
          name: specialist.name,
          specialty_id: specialist.specialty_id,
          specialty: specialist.specialty,
          team_key: specialist.team_key,
          capability_id: capabilityId,
          selection_reason: selectionReason,
          matched_terms: match.matched_terms,
          matched_fields: match.matched_fields,
          matched: match.matched,
          score: match.score,
          confidence: confidence.value,
          confidence_level: confidence.level,
        },
      };
    })
    .sort(
      (a, b) =>
        b.evidence.matched - a.evidence.matched ||
        b.evidence.score - a.evidence.score ||
        a.specialist.agent_id.localeCompare(b.specialist.agent_id),
    );
  return { stems, ranked };
}

/**
 * Full selection decision with evidence: who was selected, why, and why every
 * rejected candidate lost. A request with no shared capability evidence
 * returns an explicit no-match that asks for clarification instead of a
 * specialist chosen by alphabetical order.
 */
export function evaluateSpecialists(query: SpecialistQuery = {}): SpecialistSelection {
  const { stems, ranked } = rankSpecialists(query);
  const toEvidence = (entry: RankedSpecialist): SpecialistSelectionEvidence => entry.evidence;
  if (stems.length === 0) {
    return {
      query_text: query.text ?? null,
      considered: ranked.length,
      selected: ranked.map(toEvidence),
      rejected: [],
      confidence_level: 'none',
      needs_clarification: false,
      reason: 'no query text: selection is constrained by team and tools only',
    };
  }
  const top = ranked[0];
  if (!top || top.evidence.matched === 0) {
    return {
      query_text: query.text ?? null,
      considered: ranked.length,
      selected: [],
      rejected: ranked.map((entry) => ({ ...entry.evidence, rejection_reason: 'no shared capability term' })),
      confidence_level: 'none',
      needs_clarification: true,
      reason:
        ranked.length === 0
          ? 'no specialist matches the hard constraints'
          : 'no specialist shares a capability term with the request; clarify the required capability',
    };
  }
  const selected = ranked.filter((entry) => entry.evidence.matched > 0);
  const rejected = ranked
    .filter((entry) => entry.evidence.matched === 0)
    .map((entry) => ({ ...entry.evidence, rejection_reason: 'no shared capability term' }));
  return {
    query_text: query.text ?? null,
    considered: ranked.length,
    selected: selected.map(toEvidence),
    rejected,
    confidence_level: top.evidence.confidence_level,
    needs_clarification: top.evidence.confidence_level === 'low',
    reason:
      top.evidence.confidence_level === 'low'
        ? 'only one weak capability term matched; confirm the specialty before dispatch'
        : `${selected.length} specialist(s) share capability evidence with the request`,
  };
}

/**
 * Selected specialists in rank order. With query text, a specialist is only
 * returned when it shares at least one capability term with the request; the
 * limit may still pad with zero-match candidates after the matched ones so a
 * caller asking for three options gets three, but never the other way round.
 */
export function selectSpecialists(query: SpecialistQuery = {}): RuntimeSpecialist[] {
  const { stems, ranked } = rankSpecialists(query);
  if (stems.length > 0 && (ranked[0]?.evidence.matched ?? 0) === 0) return [];
  const limit = Math.max(0, query.limit ?? ranked.length);
  return ranked.slice(0, limit).map((entry) => entry.specialist);
}

/** The single best specialist for a task, or null when nothing is eligible. */
export function selectSpecialist(query: SpecialistQuery = {}): RuntimeSpecialist | null {
  return selectSpecialists({ ...query, limit: 1 })[0] ?? null;
}


export function engineeringCounts(): EngineeringRuntimeCounts {
  return buildEngineeringRuntime().counts;
}

/** Skill families a specialization covers, for callers that route by family. */
export function familiesOf(specialist: RuntimeSpecialist): SkillFamily[] {
  const families = new Set<SkillFamily>();
  for (const capability of specialist.capabilities) {
    if (capability.startsWith('cap_')) families.add(capability.slice(4) as SkillFamily);
  }
  return [...families];
}

export function subagentsByParent(): Map<string, string[]> {
  const org = buildOrganization();
  const map = new Map<string, string[]>();
  for (const subagent of org.subagents) {
    const parentId = String(subagent.parent.id);
    const list = map.get(parentId) ?? [];
    list.push(subagent.subagent_id);
    map.set(parentId, list);
  }
  return map;
}
