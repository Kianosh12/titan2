import { describe, expect, it } from 'vitest';
import { buildOrganization } from '../src/engineering-org/compose.js';
import { validateOrganization } from '../src/engineering-org/validate.js';
import { SPECIALTIES, EXPECTED_SPECIALTY_COUNT, EXPECTED_TEAM_COUNTS } from '../src/engineering-org/specialties/index.js';
import { TEAMS } from '../src/engineering-org/teams.js';
import type { SpecialtyProfile } from '../src/engineering-org/types.js';

const org = buildOrganization();
const canonical = validateOrganization(org);

const byId = new Map(SPECIALTIES.map((profile) => [profile.id, profile]));

/** A copy of the catalog with one profile replaced, so a rule can be proven without a second catalog. */
function withProfile(id: string, patch: (profile: SpecialtyProfile) => SpecialtyProfile): SpecialtyProfile[] {
  return SPECIALTIES.map((profile) => (profile.id === id ? patch(profile) : profile));
}

/** Lower-cased word set, ignoring words of three letters or fewer. */
function tokens(text: string): Set<string> {
  return new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 3));
}

function jaccard(left: string, right: string): number {
  const a = tokens(left);
  const b = tokens(right);
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared / new Set([...a, ...b]).size;
}

function prose(profile: SpecialtyProfile): string {
  return [
    profile.mission,
    ...profile.knowledge,
    ...profile.standards,
    ...profile.failure_modes,
    ...profile.metrics,
    ...profile.deliverables.map((deliverable) => `${deliverable.name} ${deliverable.description}`),
  ].join(' ');
}

describe('specialty reference integrity', () => {
  it('rejects a specialty that lists itself as a secondary specialty', () => {
    const bad = withProfile('sec.application-security', (profile) => ({ ...profile, secondary: [...profile.secondary, profile.id] }));
    const report = validateOrganization(org, bad);
    expect(report.issues).toContain('sec.application-security lists itself as a secondary specialty');
    expect(report.passed).toBe(false);
  });

  it('still rejects an unknown secondary specialty id', () => {
    const bad = withProfile('sec.application-security', (profile) => ({ ...profile, secondary: [...profile.secondary, 'sec.no-such-specialty'] }));
    const report = validateOrganization(org, bad);
    expect(report.issues).toContain('sec.application-security references unknown specialty sec.no-such-specialty');
  });

  it('reports no issue for the canonical catalog and no specialty lists itself', () => {
    expect(canonical.issues).toEqual([]);
    expect(canonical.passed).toBe(true);
    const selfReferencing = SPECIALTIES.filter((profile) => profile.secondary.includes(profile.id)).map((profile) => profile.id);
    expect(selfReferencing).toEqual([]);
  });

  it('exports sec.supply-chain-security with only real adjacent specialties', () => {
    const profile = byId.get('sec.supply-chain-security');
    expect(profile?.secondary).toEqual(['dep.cicd-release', 'sec.vulnerability-research']);
  });
});

describe('adversarial security testing and security test engineering are distinct', () => {
  const adversarial = byId.get('sec.security-testing');
  const engineering = byId.get('test.security');

  it('keeps both ids, their teams and the separate security, test, quality and deployment teams', () => {
    expect(adversarial?.team).toBe('security');
    expect(engineering?.team).toBe('test');
    expect(EXPECTED_TEAM_COUNTS.security).toBe(10);
    expect(EXPECTED_TEAM_COUNTS.test).toBeGreaterThan(0);
    expect(EXPECTED_TEAM_COUNTS.quality).toBeGreaterThan(0);
    expect(EXPECTED_TEAM_COUNTS.deployment).toBeGreaterThan(0);
    expect(SPECIALTIES).toHaveLength(EXPECTED_SPECIALTY_COUNT);
    expect(new Set(org.teams.map((team) => team.team_id)).size).toBe(TEAMS.length);
  });

  it('names them differently and states a different responsibility', () => {
    expect(adversarial?.name).toBe('Adversarial Security Testing');
    expect(engineering?.name).toBe('Security Test Engineering');
    expect(adversarial?.mission).toMatch(/exploitable/i);
    expect(engineering?.mission).toMatch(/regression/i);
    expect(adversarial?.deliverables.map((deliverable) => deliverable.name)).not.toEqual(
      engineering?.deliverables.map((deliverable) => deliverable.name),
    );
  });

  it('shares little prose: measured 0.121, held below 0.20 (the most similar pair in the catalog is 0.437)', () => {
    if (!adversarial || !engineering) throw new Error('specialty records missing');
    const overlap = jaccard(prose(adversarial), prose(engineering));
    expect(overlap).toBeLessThan(0.2);
  });
});
