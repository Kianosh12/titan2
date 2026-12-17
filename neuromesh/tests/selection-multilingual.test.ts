/**
 * Stage A — multilingual capability matching and unified selection.
 *
 * The catalog is English; requests arrive in Persian, English or both. These
 * tests pin that a Persian request reaches capability evidence instead of an
 * alphabetical fallback, and that both selection entry points agree.
 */
import { describe, expect, it } from 'vitest';
import {
  buildEngineeringRuntime,
  capabilityStems,
  evaluateSpecialists,
  normalizeForMatching,
  selectSpecialist,
  selectSpecialists,
} from '../src/engineering-org/index.js';
import { proposeTeamFormation, type AgentPerformanceEvidence } from '../src/hierarchy/index.js';

const runtime = buildEngineeringRuntime();
const frontend = runtime.teams.find((team) => team.team_key === 'frontend');
if (!frontend) throw new Error('the frontend team is missing from the catalog');

function specialistById(agentId: string) {
  const specialist = runtime.teams.flatMap((team) => team.specialists).find((entry) => entry.agent_id === agentId);
  if (!specialist) throw new Error(`unknown specialist ${agentId}`);
  return specialist;
}

function threeDimensionalLeads(): string[] {
  return runtime.teams
    .flatMap((team) => team.specialists)
    .filter((specialist) => specialist.specialty_id.includes('3d') || specialist.specialty_id === 'fe.3d-immersive-web')
    .map((specialist) => specialist.agent_id);
}

describe('Stage A: Persian and mixed-script matching', () => {
  it('folds Persian/Arabic character variants and ZWNJ for matching, not for storage', () => {
    expect(normalizeForMatching('كتاب')).toBe(normalizeForMatching('کتاب'));
    expect(normalizeForMatching('يادگيري')).toBe(normalizeForMatching('یادگیری'));
    expect(capabilityStems('می\u200Cخواهم فرم ورود')).toEqual(capabilityStems('میخواهم فرم ورود'));
    expect(capabilityStems('آزمایش')).toEqual(capabilityStems('ازمايش'));
  });

  it('keeps the existing English stem contract unchanged', () => {
    expect(capabilityStems('Postgres indexes and the migration')).toEqual(['postgre', 'indexe', 'migration']);
    expect(capabilityStems('a b ab')).toEqual([]);
  });

  it('selects a frontend specialist for a Persian pink login-form request, never the 3D lead', () => {
    const selection = evaluateSpecialists({ text: 'یک فرم ورود صورتی برای صفحه وب می\u200Cخواهم', team: 'frontend' });
    expect(selection.considered).toBeGreaterThan(0);
    expect(selection.selected.length).toBeGreaterThan(0);
    const chosen = selection.selected[0]!;
    expect(chosen.team_key).toBe('frontend');
    expect(threeDimensionalLeads()).not.toContain(chosen.agent_id);
    expect(chosen.matched).toBeGreaterThan(0);
    expect(chosen.selection_reason).toContain('capability term');
    expect(chosen.confidence_level).not.toBe('none');
  });

  it('does not reach for a 3D specialist for a Persian cooking-website request', () => {
    const text = 'یک سایت غذای خانگی با صفحات مقاله می\u200Cخواهم';
    expect(capabilityStems(text)).toEqual(expect.arrayContaining(['article', 'page', 'web']));
    const selection = evaluateSpecialists({ text });
    expect(selection.selected.length).toBeGreaterThan(0);
    const chosen = selection.selected[0]!;
    expect(threeDimensionalLeads()).not.toContain(chosen.agent_id);
    expect(chosen.matched_terms).toContain('web');
  });

  it('mixes Persian and English technical terms in one request', () => {
    const selection = evaluateSpecialists({ text: 'صفحه React با فرم ورود و keyboard accessibility', team: 'frontend' });
    const chosen = selection.selected[0]!;
    expect(chosen.team_key).toBe('frontend');
    const matched = new Set(selection.selected.flatMap((entry) => entry.matched_terms));
    // English terms and Persian-derived concepts both contribute evidence.
    expect([...matched]).toEqual(expect.arrayContaining(['keyboard', 'accessibility', 'interaction', 'interface']));
  });
});

describe('Stage A: selection correctness and evidence', () => {
  it('never selects the 3D lead by alphabetical fallback for a frontend login request', () => {
    const chosen = selectSpecialist({ text: 'login form design', team: 'frontend' });
    expect(chosen).not.toBeNull();
    expect(threeDimensionalLeads()).not.toContain(chosen!.agent_id);
    expect(chosen!.team_key).toBe('frontend');
  });

  it('reports an explicit no-match instead of the first agent when no capability term is shared', () => {
    expect(selectSpecialist({ text: 'zzzz qqqq', team: 'frontend' })).toBeNull();
    const selection = evaluateSpecialists({ text: 'zzzz qqqq', team: 'frontend' });
    expect(selection.selected).toEqual([]);
    expect(selection.needs_clarification).toBe(true);
    expect(selection.confidence_level).toBe('none');
    expect(selection.rejected.length).toBe(selection.considered);
    expect(selection.rejected.every((entry) => entry.rejection_reason === 'no shared capability term')).toBe(true);
  });

  it('flags a single weak term as low confidence without pretending it is reliable', () => {
    const selection = evaluateSpecialists({ text: 'web', team: 'frontend' });
    expect(selection.selected.length).toBeGreaterThan(0);
    expect(selection.selected[0]!.confidence_level).toBe('low');
    expect(selection.needs_clarification).toBe(true);
  });

  it('exposes capability_id, reason and matched evidence for selected and rejected candidates', () => {
    const selection = evaluateSpecialists({ text: 'kubernetes rollout and rollback pipeline', team: 'deployment' });
    const chosen = selection.selected[0]!;
    expect(chosen.capability_id.length).toBeGreaterThan(0);
    expect(chosen.selection_reason.length).toBeGreaterThan(0);
    expect(chosen.matched_terms.length).toBeGreaterThan(0);
    expect(chosen.matched_fields.length).toBeGreaterThan(0);
    for (const rejected of selection.rejected) {
      expect(rejected.rejection_reason.length).toBeGreaterThan(0);
      expect(rejected.score).toBe(0);
    }
  });

  it('returns the whole team when no text is given (tool/team constraint only)', () => {
    const deployment = runtime.teams.find((team) => team.team_key === 'deployment');
    if (!deployment) throw new Error('the deployment team is missing from the catalog');
    expect(selectSpecialists({ team: 'deployment' }).length).toBe(deployment.specialists.length);
  });

  it('agrees with formation on the same capability evidence', () => {
    const selection = evaluateSpecialists({ text: 'web interface form design', team: 'frontend' });
    const chosen = selection.selected[0]!;
    const specialist = specialistById(chosen.agent_id);
    const capabilityId = specialist.capabilities.includes(chosen.capability_id)
      ? chosen.capability_id
      : specialist.capabilities[0];
    if (!capabilityId) throw new Error('the selected specialist declares no capability');
    const agents: AgentPerformanceEvidence[] = runtime.teams.flatMap((team) =>
      team.specialists.map((entry) => ({
        agent_id: entry.agent_id,
        domain: entry.domain,
        capabilities: entry.capabilities.map((id) => ({ capability_id: id, actions: [] as string[] })),
        verified_successes: 5,
        verified_failures: 1,
        reliability: 0.9,
        uncertainty: 0.1,
        evidence_ids: [`evd_${entry.specialty_id}`],
        collaboration_teams: [],
      })),
    );
    const proposal = proposeTeamFormation({
      proposal_id: 'org_stage_a_consistency',
      mission_id: 'msn_stage_a_consistency',
      snapshot_revision: 1,
      created_at: '2026-12-09T00:00:00.000Z',
      requirements: [
        { capability_id: capabilityId, domain: specialist.domain, actions: [], min_agents: 1, min_reliability: 0.5 },
      ],
      agents,
    });
    expect(proposal.teams.length).toBe(1);
    const team = proposal.teams[0]!;
    expect(team.member_agent_ids).toContain(chosen.agent_id);
    const member = team.members.find((entry) => entry.agent_id === chosen.agent_id);
    expect(member?.capability_id).toBe(capabilityId);
    expect(member?.selection_reason).toContain(capabilityId);
    expect(member?.confidence).not.toBe('none');
  });
});
