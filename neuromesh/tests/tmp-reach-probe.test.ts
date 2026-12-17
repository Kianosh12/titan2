import { describe, expect, it } from 'vitest';
import { TEAMS } from '../src/engineering-org/teams.js';
import { SPECIALTIES } from '../src/engineering-org/specialties/index.js';
import { collaborationOverhead, readOrganization } from '../src/simulation/organization.js';

/**
 * Pins the route-reach measurement the Stage 5 P4 note rests on: on the
 * canonical organization every team sits on its own route, so a candidate that
 * routes the same teams through one agent route reaches one route per required
 * set instead of ten.
 *
 * The comparator does not currently see this (it reports `collaboration_overhead`
 * unchanged through the real simulate/validate path), which is why the P4
 * positive path records its verdict instead of producing one.
 */
const canonical = {
  units: [{ unit_id: 'unit_canonical', teams: TEAMS.map((team) => ({ domain: team.domain })) }],
};

const collapsed = {
  units: [
    {
      unit_id: 'unit_canonical',
      teams: TEAMS.map((team) => ({ domain: team.domain, route: 'freepi:particle' })),
    },
  ],
};

/** The same construction `teamBenchmarks` uses in the Worker. */
function benchmarkRequired(teamKey: string): string[] {
  return SPECIALTIES.filter((profile) => profile.team === teamKey).flatMap((profile) =>
    profile.families.map((family) => `cap_${family}`),
  );
}

describe('route reach on the canonical organization', () => {
  it('reaches one route per parent team and one on the collapsed candidate', () => {
    const base = readOrganization(canonical, 'baseline');
    const cand = readOrganization(collapsed, 'candidate');
    const whole = new Set(SPECIALTIES.flatMap((profile) => profile.families.map((family) => `cap_${family}`)));

    expect(collaborationOverhead(base, cand, [...whole])).toEqual({ baseline: TEAMS.length, candidate: 1 });

    for (const team of TEAMS) {
      expect(collaborationOverhead(base, cand, benchmarkRequired(team.key))).toEqual({ baseline: TEAMS.length, candidate: 1 });
    }
  });
});
