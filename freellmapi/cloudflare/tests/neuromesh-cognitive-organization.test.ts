/**
 * Test A — the cognitive registry the Worker runs missions with.
 *
 * Pins the reference organization at the seam that matters for Stage 1: one
 * central brain, exactly eleven team brains mapped onto the eleven authored
 * teams (the Agent Connector team joined as its own team), the 119 specialties
 * preserved with no duplicated registry.
 */
import { describe, expect, it } from 'vitest';
import { SPECIALTIES, EXPECTED_SPECIALTY_COUNT, specialtiesOfTeam } from '../../../neuromesh/src/engineering-org/specialties/index.js';
import { TEAMS } from '../../../neuromesh/src/engineering-org/teams.js';
import {
  CENTRAL_BRAIN_ID,
  ORGANIZATION_SHAPE,
  brainForTeam,
  cognitiveOrganization,
  teamBrainId,
} from '../src/neuromesh/cognitive/brains.js';

describe('cognitive organization', () => {
  it('has exactly one central brain and eleven team brains', () => {
    const org = cognitiveOrganization();
    const central = org.brains.filter((brain) => brain.type === 'central');
    const teams = org.brains.filter((brain) => brain.type === 'team');
    expect(central).toHaveLength(1);
    expect(central[0]?.brain_id).toBe(CENTRAL_BRAIN_ID);
    expect(teams).toHaveLength(11);
    expect(org.brains).toHaveLength(12);
    expect(ORGANIZATION_SHAPE.team_brains).toBe(11);
  });

  it('maps every team brain onto exactly one authored team, both ways', () => {
    const org = cognitiveOrganization();
    expect(Object.keys(org.teamBrains)).toHaveLength(TEAMS.length);
    for (const team of TEAMS) {
      const brain = brainForTeam(org, team.key);
      expect(brain.brain_id).toBe(teamBrainId(team.key));
      expect(brain.domain).toBe(team.domain);
      expect(brain.governance.parent_brain_id).toBe(CENTRAL_BRAIN_ID);
      expect(brain.scope.domains).toEqual([team.domain]);
    }
    const ids = org.teams.map((brain) => brain.brain_id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('keeps the 119 specialties, split across the eleven teams without duplicates', () => {
    const org = cognitiveOrganization();
    expect(SPECIALTIES).toHaveLength(EXPECTED_SPECIALTY_COUNT);
    const union = Object.values(org.teamSpecialties).flat();
    expect(union).toHaveLength(EXPECTED_SPECIALTY_COUNT);
    expect(new Set(union).size).toBe(EXPECTED_SPECIALTY_COUNT);
    for (const team of TEAMS) {
      expect(org.teamSpecialties[team.key]).toEqual(specialtiesOfTeam(team.key).map((entry) => entry.id));
    }
  });

  it('registers ownership per brain and refuses a duplicate brain', () => {
    const org = cognitiveOrganization();
    expect(org.ownerships).toHaveLength(12);
    expect(org.organization.brains()).toHaveLength(12);
    expect(() => org.organization.addBrain(org.central)).toThrow();
    expect(org.organization.descendants(CENTRAL_BRAIN_ID)).toHaveLength(11);
  });
});
