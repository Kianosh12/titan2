/**
 * Stage 5 P3 — what a simulation can actually compute from an organization.
 *
 * These are pure reads of a pinned organization document plus the authored
 * catalog: no clock, no store. Everything here is a real measurement of real
 * bytes, which is what lets the coverage, regression and collaboration
 * dimensions be trustworthy even when a mission itself cannot be re-executed.
 */
import { SPECIALTIES } from '../engineering-org/specialties/index.js';
import { TEAMS } from '../engineering-org/teams.js';
import type { TeamKey } from '../engineering-org/types.js';
import { SimulationError } from './contracts.js';

export interface TeamView {
  domain: string;
  team: TeamKey;
  enabled: boolean;
  route: string;
  analysis_level: string | null;
}

export interface OrganizationView {
  teams: TeamView[];
  enabled_teams: TeamKey[];
  specialties_by_team: Map<TeamKey, string[]>;
  capabilities: Set<string>;
}

const DOMAIN_TO_TEAM = new Map<string, TeamKey>(TEAMS.map((team) => [team.domain, team.key]));
const TEAM_SPECIALTIES = new Map<TeamKey, string[]>();
const SPECIALTY_CAPABILITIES = new Map<string, string[]>();

for (const profile of SPECIALTIES) {
  TEAM_SPECIALTIES.set(profile.team, [...(TEAM_SPECIALTIES.get(profile.team) ?? []), profile.id]);
  SPECIALTY_CAPABILITIES.set(profile.id, profile.families.map((family) => `cap_${family}`));
}

/** Every capability id the authored catalog declares (`cap_*`). */
export const CATALOG_CAPABILITIES: ReadonlySet<string> = new Set([...SPECIALTY_CAPABILITIES.values()].flat());

/** Capability id (`cap_*`) to the specialties that declare it. */
export const CAPABILITY_SPECIALTIES: ReadonlyMap<string, readonly string[]> = (() => {
  const index = new Map<string, string[]>();
  for (const profile of SPECIALTIES) {
    for (const family of profile.families) {
      const id = `cap_${family}`;
      index.set(id, [...(index.get(id) ?? []), profile.id]);
    }
  }
  return index;
})();

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/**
 * The teams a pinned document enables, the specialties it therefore carries and
 * the capabilities those specialties declare. A document that does not describe
 * an organization is refused rather than scored as empty.
 */
export function readOrganization(payload: unknown, label: string): OrganizationView {
  const document = asRecord(payload);
  if (!document || !Array.isArray(document.units)) {
    throw new SimulationError('invalid_request', `${label} is not an organization document (no units array)`);
  }
  const teams: TeamView[] = [];
  for (const unit of document.units) {
    const record = asRecord(unit);
    if (!record || !Array.isArray(record.teams)) {
      throw new SimulationError('invalid_request', `${label} has a unit without a teams array`);
    }
    for (const team of record.teams) {
      const entry = asRecord(team);
      if (!entry || typeof entry.domain !== 'string') {
        throw new SimulationError('invalid_request', `${label} has a team without a domain`);
      }
      const key = DOMAIN_TO_TEAM.get(entry.domain);
      if (!key) throw new SimulationError('invalid_request', `${label} names unknown team domain "${entry.domain}"`);
      teams.push({
        domain: entry.domain,
        team: key,
        enabled: entry.enabled !== false,
        route: typeof entry.route === 'string' ? entry.route : '',
        analysis_level: typeof entry.analysis_level === 'string' ? entry.analysis_level : null,
      });
    }
  }
  const enabled = teams.filter((team) => team.enabled);
  const specialties_by_team = new Map<TeamKey, string[]>();
  const capabilities = new Set<string>();
  for (const team of enabled) {
    const ids = [...(TEAM_SPECIALTIES.get(team.team) ?? [])].sort();
    specialties_by_team.set(team.team, ids);
    for (const id of ids) for (const capability of SPECIALTY_CAPABILITIES.get(id) ?? []) capabilities.add(capability);
  }
  return {
    teams,
    enabled_teams: enabled.map((team) => team.team).sort(),
    specialties_by_team,
    capabilities,
  };
}

/**
 * Two vocabularies name the same authored capability: the catalog writes
 * `cap_<family>`, mission evidence writes `cap.<family>`. One is resolved onto
 * the other and nothing else is: an id that names no authored capability stays
 * unresolved, so a caller reports it unmeasurable instead of scoring it zero.
 */
export function resolveCapabilityId(id: string): string | null {
  if (CATALOG_CAPABILITIES.has(id)) return id;
  if (id.startsWith('cap.')) {
    const authored = `cap_${id.slice(4)}`;
    if (CATALOG_CAPABILITIES.has(authored)) return authored;
  }
  return null;
}

/** Required capability ids that name no authored capability, in input order. */
export function unresolvedCapabilityIds(required: readonly string[]): string[] {
  return required.filter((id) => resolveCapabilityId(id) === null);
}

/** Required specialty ids that the authored catalog does not contain. */
export function unresolvedSpecialtyIds(required: readonly string[]): string[] {
  return required.filter((id) => !SPECIALTY_CAPABILITIES.has(id));
}

/** Share of the scenario's required capabilities the organization actually carries. */
export function capabilityCoverage(view: OrganizationView, required: readonly string[]): number {
  if (required.length === 0) return 1;
  const covered = required.filter((capability) => {
    const resolved = resolveCapabilityId(capability);
    return resolved !== null && view.capabilities.has(resolved);
  }).length;
  return covered / required.length;
}

/** Share of the scenario's required specialties the organization actually carries. */
export function specialtyCoverage(view: OrganizationView, required: readonly string[]): number {
  if (required.length === 0) return 1;
  const carried = new Set<string>();
  for (const ids of view.specialties_by_team.values()) for (const id of ids) carried.add(id);
  return required.filter((id) => carried.has(id)).length / required.length;
}

/**
 * Capabilities the baseline carries and the candidate does not. This is the
 * regression signal: it is counted, not averaged away.
 */
export function lostCapabilities(baseline: OrganizationView, candidate: OrganizationView): string[] {
  const lost: string[] = [];
  for (const capability of baseline.capabilities) if (!candidate.capabilities.has(capability)) lost.push(capability);
  return lost.sort();
}

/** Enabled teams the candidate drops. A dropped team loses every route it owned. */
export function droppedTeams(baseline: OrganizationView, candidate: OrganizationView): TeamKey[] {
  const kept = new Set(candidate.enabled_teams);
  return baseline.enabled_teams.filter((team) => !kept.has(team));
}

/**
 * How many distinct agent routes one organization fans a required capability
 * set across. This is a property of the organization itself, never of the arm
 * label a caller attaches to it: a trial measures its own arm with this.
 */
export function routeReach(view: OrganizationView, required: readonly string[]): number {
  const wanted = new Set<string>();
  for (const id of required) {
    const resolved = resolveCapabilityId(id);
    if (resolved !== null) wanted.add(resolved);
  }
  const routes = new Set<string>();
  for (const team of view.teams) {
    if (!team.enabled) continue;
    if (wanted.size > 0) {
      const carries = (TEAM_SPECIALTIES.get(team.team) ?? []).some((id) =>
        (SPECIALTY_CAPABILITIES.get(id) ?? []).some((capability) => wanted.has(capability)),
      );
      if (!carries) continue;
    }
    routes.add(team.route || `team:${team.team}`);
  }
  return routes.size;
}

/**
 * A deterministic proxy for collaboration overhead: how many distinct agent
 * routes a mission must reach across. Wider fan-out is more handoffs, so lower
 * is better. Keys are roles, not arms: `baseline` is the argument named
 * `baseline`, so a caller comparing two organizations must not index this by
 * its own arm label.
 */
export function collaborationOverhead(baseline: OrganizationView, candidate: OrganizationView, required: readonly string[]): {
  baseline: number;
  candidate: number;
} {
  return { baseline: routeReach(baseline, required), candidate: routeReach(candidate, required) };
}
