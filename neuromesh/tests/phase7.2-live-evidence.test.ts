import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Contract test over the Phase 7.2 live evidence artifact.
 *
 * The artefact records four real missions run against the local bridge on
 * 2026-12-07. This suite is what stops the file from drifting into a better
 * story than the invocations support: a role may be `confirmed` only when an
 * attributed invocation names the required model.
 */

interface Invocation {
  kind: string;
  route: string;
  channel: string | null;
  model_id: string | null;
  status: string;
  source: string;
  at: string;
}

interface Assignment {
  role: string;
  required_model: string;
  requested_model: string;
  critical: boolean;
  on_mismatch: string;
  invocations: number;
  attributed: number;
  assignment_status: string;
  reason: string;
}

interface Mission {
  scenario: string;
  mission_id: string;
  mission_status: string;
  assignment: Assignment;
  invocations: Invocation[];
  summary: { producer_calls: number; probe_calls: number };
  tasks: unknown[];
}

interface Evidence {
  missions: Mission[];
  machine_side_evidence: { execute_lines: number; done_lines: number };
}

const evidence = JSON.parse(
  readFileSync(new URL('../research/phase7.2-live-invocations.json', import.meta.url), 'utf8'),
) as Evidence;
const byScenario = (name: string): Mission => {
  const mission = evidence.missions.find((entry) => entry.scenario === name);
  if (!mission) throw new Error(`missing scenario '${name}' in the live evidence`);
  return mission;
};
const attributed = (mission: Mission): Invocation[] => mission.invocations.filter((entry) => entry.status === 'attributed');

describe('Phase 7.2 live evidence contract', () => {
  it('records the four independent missions and the four statuses observed live', () => {
    expect(evidence.missions.map((mission) => mission.scenario)).toEqual([
      'brain-deepseek',
      'engineering-glm',
      'qa-particle',
      'brain-deepseek-report',
    ]);
    const statuses = evidence.missions.map((mission) => mission.assignment.assignment_status);
    expect(statuses).toEqual(['mismatch', 'mismatch', 'confirmed', 'unattributed']);
    expect(evidence.missions.map((mission) => mission.mission_status)).toEqual(['failed', 'completed', 'completed', 'completed']);
  });

  it('confirms a role only when an attributed invocation names the required model', () => {
    for (const mission of evidence.missions) {
      const { assignment } = mission;
      if (assignment.assignment_status !== 'confirmed') continue;
      expect(
        attributed(mission).some((entry) => entry.model_id === assignment.required_model),
        `${mission.scenario} is confirmed without an invocation naming ${assignment.required_model}`,
      ).toBe(true);
    }
    expect(byScenario('qa-particle').assignment.assignment_status).toBe('confirmed');
  });

  it('reports a mismatch, never a confirmation, when the role call proves another model', () => {
    // Invocation rows are mission-wide: they carry the call kind, not the role.
    // The role-to-kind mapping below is the scoping rule this artifact supports.
    const kindOfRole: Record<string, string> = {
      central_brain: 'probe',
      specialist: 'producer',
      verifier: 'verifier',
    };
    for (const mission of evidence.missions) {
      const { assignment } = mission;
      const kind = kindOfRole[assignment.role];
      const roleCalls = attributed(mission).filter((entry) => entry.kind === kind);
      const contradicted = roleCalls.filter((entry) => entry.model_id !== assignment.required_model);
      if (contradicted.length === 0) continue;
      expect(assignment.assignment_status, `${mission.scenario} proves ${contradicted[0]?.model_id} for ${assignment.required_model}`).toBe('mismatch');
      expect(contradicted.every((entry) => entry.model_id === 'particle')).toBe(true);
    }
    const engineering = byScenario('engineering-glm');
    expect(engineering.assignment.role).toBe('specialist');
    expect(engineering.assignment.required_model).toBe('glm-5.3-flash');
    expect(
      attributed(engineering)
        .filter((entry) => entry.kind === 'producer')
        .map((entry) => entry.model_id),
    ).toEqual(['particle', 'particle', 'particle', 'particle']);
  });

  it('stopped the critical brain requirement before any task ran', () => {
    const brain = byScenario('brain-deepseek');
    expect(brain.assignment.role).toBe('central_brain');
    expect(brain.assignment.critical).toBe(true);
    expect(brain.assignment.on_mismatch).toBe('refuse');
    expect(brain.mission_status).toBe('failed');
    expect(attributed(brain).map((entry) => entry.model_id)).toEqual(['particle']);
    expect(brain.tasks).toHaveLength(0);
    expect(brain.summary.producer_calls).toBe(0);
  });

  it('marks a cached brain measurement unattributed rather than inventing an identity', () => {
    const cached = byScenario('brain-deepseek-report');
    expect(cached.assignment.role).toBe('central_brain');
    // No probe row exists at all: the cached measurement never called a provider,
    // while the mission's producers and verifiers ran on the default particle route.
    expect(cached.invocations.some((entry) => entry.kind === 'probe')).toBe(false);
    expect(cached.invocations.every((entry) => entry.kind !== 'probe')).toBe(true);
    expect(cached.assignment.invocations).toBe(1);
    expect(cached.assignment.attributed).toBe(0);
    expect(cached.assignment.assignment_status).toBe('unattributed');
    expect(cached.summary.probe_calls).toBe(0);
    expect(cached.mission_status).toBe('completed');
  });

  it('keeps machine-side bridge round trips alongside the mission records', () => {
    expect(evidence.machine_side_evidence.done_lines).toBeGreaterThan(0);
    expect(evidence.machine_side_evidence.execute_lines).toBeGreaterThanOrEqual(
      evidence.machine_side_evidence.done_lines,
    );
    expect(evidence.missions.every((mission) => mission.mission_id.startsWith('msn_'))).toBe(true);
  });
});
