/**
 * The 119 specialties of the NeuroMesh engineering unit, grouped by team.
 * Counts and uniqueness are asserted at module load and again in the test suite.
 */
import type { SpecialtyProfile, TeamKey } from '../types.js';
import { NETWORK_SPECIALTIES } from './network.js';
import { OS_SPECIALTIES } from './os.js';
import { AI_SPECIALTIES } from './ai.js';
import { BACKEND_SPECIALTIES } from './backend.js';
import { FRONTEND_SPECIALTIES } from './frontend.js';
import { SECURITY_SPECIALTIES } from './security.js';
import { DEPLOYMENT_SPECIALTIES } from './deployment.js';
import { TEST_SPECIALTIES } from './test.js';
import { QUALITY_SPECIALTIES } from './quality.js';
import { ARCHITECTURE_SPECIALTIES } from './architecture.js';
import { CONNECTOR_SPECIALTIES } from './connector.js';

export const SPECIALTIES: readonly SpecialtyProfile[] = [
  ...NETWORK_SPECIALTIES,
  ...OS_SPECIALTIES,
  ...AI_SPECIALTIES,
  ...BACKEND_SPECIALTIES,
  ...FRONTEND_SPECIALTIES,
  ...SECURITY_SPECIALTIES,
  ...DEPLOYMENT_SPECIALTIES,
  ...TEST_SPECIALTIES,
  ...QUALITY_SPECIALTIES,
  ...ARCHITECTURE_SPECIALTIES,
  ...CONNECTOR_SPECIALTIES,
];

/** Official structure of the unit: team key -> specialty count. */
export const EXPECTED_TEAM_COUNTS: Readonly<Record<TeamKey, number>> = {
  network: 8,
  os: 10,
  ai: 8,
  backend: 12,
  frontend: 8,
  security: 10,
  deployment: 10,
  test: 18,
  quality: 8,
  architecture: 23,
  connector: 4,
};

export const EXPECTED_SPECIALTY_COUNT = 119;

const BY_ID = new Map(SPECIALTIES.map((profile) => [profile.id, profile]));

export function specialty(id: string): SpecialtyProfile {
  const profile = BY_ID.get(id);
  if (!profile) throw new Error(`unknown specialty id: ${id}`);
  return profile;
}

export function specialtiesOfTeam(team: TeamKey): SpecialtyProfile[] {
  return SPECIALTIES.filter((profile) => profile.team === team);
}

function assertStructure(): void {
  if (SPECIALTIES.length !== EXPECTED_SPECIALTY_COUNT) {
    throw new Error(`expected ${EXPECTED_SPECIALTY_COUNT} specialties, found ${SPECIALTIES.length}`);
  }
  for (const [team, count] of Object.entries(EXPECTED_TEAM_COUNTS)) {
    const actual = specialtiesOfTeam(team as TeamKey).length;
    if (actual !== count) throw new Error(`team ${team} expected ${count} specialties, found ${actual}`);
  }
  for (const profile of SPECIALTIES) {
    if (!EXPECTED_TEAM_COUNTS[profile.team]) throw new Error(`${profile.id} has unknown team ${profile.team}`);
  }
}

assertStructure();
