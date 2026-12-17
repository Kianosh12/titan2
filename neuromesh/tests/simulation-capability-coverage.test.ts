/**
 * Stage 5 P3 — capability coverage across two vocabularies.
 *
 * Mission evidence names a capability `cap.<family>`; the authored catalog writes
 * `cap_<family>`. The executor resolves one onto the other, and nothing else: an
 * id the catalog cannot resolve must be reported unmeasurable with the ids named,
 * never scored 0 (two fabricated zeroes would read as a tie) and never matched to
 * a different family. These cases drive the real executor over a replayed mission
 * in both arms — the shape a run actually produces.
 */
import { describe, expect, it } from 'vitest';
import type { MissionTaskRecord } from '../src/evolution/observations.js';
import {
  NeuromeshScenarioExecutor,
  missionScenario,
  type MetricObservation,
  type OrganizationArm,
  type TrialOutcome,
} from '../src/simulation/index.js';

const AT = '2026-12-10T20:00:00.000Z';
const DOMAIN = 'backend-distributed-systems';

/**
 * A document carrying the backend team, whose authored specialties declare
 * `cap_design` — the catalog counterpart of the evidence id `cap.design`.
 */
function organization(): Record<string, unknown> {
  return {
    units: [
      {
        unit_id: 'unt_engineering',
        teams: [{ domain: DOMAIN, enabled: true, route: 'freepi:particle', analysis_level: null }],
      },
    ],
  };
}

function arm(name: 'baseline' | 'candidate'): OrganizationArm {
  return { arm: name, organization_version: `org_${name}`, digest: `${name}-digest`, payload: organization() };
}

function record(overrides: Partial<MissionTaskRecord> = {}): MissionTaskRecord {
  return {
    mission_id: 'msn_capability',
    task_id: 'tsk_1',
    plan_version: 1,
    agent_id: 'backend.api',
    team: DOMAIN,
    specialty: 'backend.api-design',
    capability: 'cap.design',
    status: 'completed',
    attempts: 1,
    duration_ms: 100,
    evidence: [
      { kind: 'mission_evidence', id: 'ev_1', mission_id: 'msn_capability', task_id: 'tsk_1', level: 'verified', quarantined: false, recorded_at: AT },
    ],
    specialty_known: true,
    capability_known: true,
    help_requests: 0,
    failed_handoffs: 0,
    root_id: 'root_1',
    recorded_at: AT,
    ...overrides,
  };
}

async function executeBothArms(rows: readonly MissionTaskRecord[]): Promise<{ baseline: TrialOutcome; candidate: TrialOutcome }> {
  const scenario = missionScenario('msn_capability', rows, { split: 'evaluation' });
  const executor = new NeuromeshScenarioExecutor();
  const baseline = arm('baseline');
  const candidate = arm('candidate');
  return {
    baseline: await executor.execute({ scenario, arm: 'baseline', self: baseline, reference: candidate, seed: 7, rows }),
    candidate: await executor.execute({ scenario, arm: 'candidate', self: candidate, reference: baseline, seed: 7, rows }),
  };
}

function metric(outcome: TrialOutcome, name: MetricObservation['metric']): MetricObservation {
  const found = outcome.metrics.find((entry) => entry.metric === name);
  if (!found) throw new Error(`no ${name} metric`);
  return found;
}

describe('replayed capability coverage', () => {
  it('reconciles an evidence id with its authored counterpart in both arms', async () => {
    const { baseline, candidate } = await executeBothArms([record()]);

    for (const outcome of [baseline, candidate]) {
      const coverage = metric(outcome, 'capability_coverage');
      expect(coverage.measurable).toBe(true);
      expect(coverage.value).toBe(1);
      expect(coverage.reason).toBeNull();
    }
    expect(baseline.execution_kind).toBe('replayed');
    expect(candidate.execution_kind).toBe('projected');

    // The same reconciliation lets fan-out be measured rather than asserted as 0.
    expect(metric(baseline, 'route_fanout').measurable).toBe(true);
  });

  it('reports coverage unmeasurable, naming the id, when no authored capability matches', async () => {
    const { baseline, candidate } = await executeBothArms([record({ capability: 'cap.teleportation' })]);

    for (const outcome of [baseline, candidate]) {
      const coverage = metric(outcome, 'capability_coverage');
      expect(coverage.measurable).toBe(false);
      expect(coverage.value).toBeNull();
      expect(coverage.reason).toContain('cap.teleportation');
    }

    // Fan-out cannot be computed over an id the catalog cannot resolve either.
    for (const outcome of [baseline, candidate]) {
      const fanout = metric(outcome, 'route_fanout');
      expect(fanout.measurable).toBe(false);
      expect(fanout.value).toBeNull();
    }
  });

  it('names only the unresolved ids when a scenario mixes both vocabularies', async () => {
    const rows = [record({ task_id: 'tsk_1' }), record({ task_id: 'tsk_2', capability: 'cap.teleportation', root_id: 'root_2' })];
    const { baseline, candidate } = await executeBothArms(rows);

    for (const outcome of [baseline, candidate]) {
      const coverage = metric(outcome, 'capability_coverage');
      expect(coverage.measurable).toBe(false);
      expect(coverage.reason).toContain('cap.teleportation');
      expect(coverage.reason).not.toContain('cap.design');
    }
  });

  it('does not reconcile a longer id that merely starts with a catalog family', async () => {
    const { baseline, candidate } = await executeBothArms([record({ capability: 'cap.design.audit' })]);

    for (const outcome of [baseline, candidate]) {
      const coverage = metric(outcome, 'capability_coverage');
      expect(coverage.measurable).toBe(false);
      expect(coverage.reason).toContain('cap.design.audit');
    }
  });
});
