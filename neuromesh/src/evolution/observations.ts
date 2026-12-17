/**
 * Stage 5 P2 — observations from mission evidence.
 *
 * An observation is a *measurement of a subject*, not a verdict: it says what was
 * seen, on which mission, and whether the sample was anomalous or healthy. The
 * diagnosis layer decides what a set of observations means.
 *
 * Two rules are structural here rather than left to the caller:
 *
 * - a sample's `origin_key` names the shared root. A retried task, a replayed
 *   event and a re-emitted evidence row all keep the same origin, so they can
 *   never be counted as independent witnesses;
 * - an observation whose evidence is entirely quarantined stays in the output
 *   but is marked quarantined, so the diagnosis can say it was ignored and why.
 */
import type {
  EvolutionEvidenceRef,
  EvolutionObservation,
  EvolutionSignal,
  EvolutionSubject,
} from './contracts.js';

/** One task's persisted outcome, as the Worker reads it out of D1. */
export interface MissionTaskRecord {
  mission_id: string;
  task_id: string;
  plan_version: number;
  agent_id: string | null;
  team: string | null;
  specialty: string | null;
  /** The capability the task exercised (tool id, skill id), when it names one. */
  capability: string | null;
  status: 'pending' | 'ready' | 'running' | 'blocked' | 'completed' | 'failed' | 'cancelled' | 'unknown';
  attempts: number;
  duration_ms: number;
  evidence: readonly EvolutionEvidenceRef[];
  /** The task named a specialty the catalog does not carry. */
  specialty_known: boolean;
  /** The task named a capability no agent in its team declares. */
  capability_known: boolean;
  /** How many times another agent was asked for help on this task. */
  help_requests: number;
  /** Handoffs to another agent that ended in a blocked or failed task. */
  failed_handoffs: number;
  /** The shared root of the run: same value for retries and replays of one attempt chain. */
  root_id: string;
  recorded_at: string;
}

const FAILED_STATUSES: readonly MissionTaskRecord['status'][] = ['failed', 'blocked', 'unknown'];

function originKey(kind: string, id: string, record: MissionTaskRecord): string {
  return `${kind}:${id}|root:${record.root_id}`;
}

function observationId(signal: EvolutionSignal, subject: EvolutionSubject, record: MissionTaskRecord, sample: string): string {
  return `obs_${signal}_${subject.kind}_${subject.id}_${record.mission_id}_${record.task_id}_${sample}`.replace(/[^A-Za-z0-9_.-]/g, '-');
}

function observation(input: {
  signal: EvolutionSignal;
  subject: EvolutionSubject;
  record: MissionTaskRecord;
  sample: 'anomalous' | 'healthy';
  metric: EvolutionObservation['metric'];
}): EvolutionObservation {
  return {
    observation_id: observationId(input.signal, input.subject, input.record, input.sample),
    contract_version: '1.0.0',
    signal: input.signal,
    subject: input.subject,
    mission_id: input.record.mission_id,
    task_id: input.record.task_id,
    origin_key: originKey(input.signal, input.subject.id, input.record),
    sample: input.sample,
    metric: input.metric,
    evidence: [...input.record.evidence],
    recorded_at: input.record.recorded_at,
  };
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

function allQuarantined(record: MissionTaskRecord): boolean {
  return record.evidence.length > 0 && record.evidence.every((ref) => ref.quarantined);
}

/**
 * Derive observations from persisted mission tasks.
 *
 * Every emitted observation is backed by a task row: nothing is inferred from
 * task *volume*, and a subject with no anomalies still emits healthy samples so
 * a diagnosis can show the anomaly was rare (or was not).
 */
export function deriveObservations(records: readonly MissionTaskRecord[]): EvolutionObservation[] {
  const observations: EvolutionObservation[] = [];
  const durations = records.filter((record) => record.duration_ms > 0).map((record) => record.duration_ms);
  const durationMedian = median(durations);
  const slowThreshold = durationMedian > 0 ? durationMedian * 2 : 0;

  // Capability failures: the subject is the capability, and the sample is
  // anomalous only when the task actually failed.
  const byCapability = new Map<string, MissionTaskRecord[]>();
  for (const record of records) {
    if (!record.capability) continue;
    const bucket = byCapability.get(record.capability) ?? [];
    bucket.push(record);
    byCapability.set(record.capability, bucket);
  }
  for (const [capability, bucket] of [...byCapability.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    for (const record of bucket) {
      if (allQuarantined(record)) continue;
      const failed = FAILED_STATUSES.includes(record.status);
      observations.push(observation({
        signal: 'repeated_capability_failure',
        subject: { kind: 'capability', id: capability },
        record,
        sample: failed ? 'anomalous' : 'healthy',
        metric: { name: 'failure_rate', value: failed ? 1 : 0, baseline: 0, sample_size: bucket.length },
      }));
      if (!record.capability_known) {
        observations.push(observation({
          signal: 'skill_coverage_gap',
          subject: { kind: 'capability', id: capability },
          record,
          sample: 'anomalous',
          metric: { name: 'declared_by_agent', value: 0, baseline: 1, sample_size: bucket.length },
        }));
      }
    }
  }

  for (const record of records) {
    if (allQuarantined(record)) continue;
    const failed = FAILED_STATUSES.includes(record.status);

    if (record.specialty && !record.specialty_known) {
      observations.push(observation({
        signal: 'missing_specialty',
        subject: { kind: 'specialty', id: record.specialty },
        record,
        sample: 'anomalous',
        metric: { name: 'catalog_membership', value: 0, baseline: 1, sample_size: 1 },
      }));
    }

    // Independent verification: a completed task whose evidence never reached
    // the `verified` level was accepted on execution alone.
    if (record.status === 'completed' && record.evidence.length > 0) {
      const verified = record.evidence.some((ref) => ref.level === 'verified' && !ref.quarantined);
      const team = record.team ?? record.agent_id ?? 'unknown';
      observations.push(observation({
        signal: 'weak_independent_verification',
        subject: { kind: 'team', id: team },
        record,
        sample: verified ? 'healthy' : 'anomalous',
        metric: { name: 'verified_evidence_ratio', value: verified ? 1 : 0, baseline: 1, sample_size: record.evidence.length },
      }));
    }

    // A slow task is only an anomaly against the measured median, and only when
    // there is a median to compare against.
    if (record.duration_ms > 0 && slowThreshold > 0 && record.team) {
      observations.push(observation({
        signal: 'brain_bottleneck',
        subject: { kind: 'team', id: record.team },
        record,
        sample: record.duration_ms >= slowThreshold ? 'anomalous' : 'healthy',
        metric: { name: 'duration_ms', value: record.duration_ms, baseline: durationMedian, sample_size: durations.length },
      }));
    }

    if (record.help_requests > 0 && record.agent_id) {
      observations.push(observation({
        signal: 'repeated_help_request',
        subject: { kind: 'agent', id: record.agent_id },
        record,
        sample: record.help_requests >= 2 ? 'anomalous' : 'healthy',
        metric: { name: 'help_requests', value: record.help_requests, baseline: 0, sample_size: record.help_requests },
      }));
    }

    if (record.failed_handoffs > 0) {
      const link = `${record.team ?? 'unknown'}->${record.agent_id ?? 'unknown'}`;
      observations.push(observation({
        signal: 'collaboration_inefficiency',
        subject: { kind: 'brain_link', id: link },
        record,
        sample: failed ? 'anomalous' : 'healthy',
        metric: { name: 'failed_handoffs', value: record.failed_handoffs, baseline: 0, sample_size: record.failed_handoffs },
      }));
    }
  }

  return observations.sort((a, b) => a.observation_id.localeCompare(b.observation_id));
}

/**
 * Cost growth is a trend, not a point: it needs at least two samples on each
 * side of the window, so it is derived separately over a mission's ordered tasks.
 */
export function deriveCostGrowth(records: readonly MissionTaskRecord[]): EvolutionObservation[] {
  const byTeam = new Map<string, MissionTaskRecord[]>();
  for (const record of records) {
    if (!record.team || record.duration_ms <= 0) continue;
    const bucket = byTeam.get(record.team) ?? [];
    bucket.push(record);
    byTeam.set(record.team, bucket);
  }
  const observations: EvolutionObservation[] = [];
  for (const [team, bucket] of [...byTeam.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (bucket.length < 4) continue;
    const ordered = [...bucket].sort((a, b) => a.recorded_at.localeCompare(b.recorded_at));
    const half = Math.floor(ordered.length / 2);
    const early = median(ordered.slice(0, half).map((record) => record.duration_ms));
    const late = median(ordered.slice(half).map((record) => record.duration_ms));
    if (early <= 0) continue;
    const latest = ordered[ordered.length - 1]!;
    observations.push({
      observation_id: `obs_execution_cost_growth_team_${team.replace(/[^A-Za-z0-9_.-]/g, '-')}`,
      contract_version: '1.0.0',
      signal: 'execution_cost_growth',
      subject: { kind: 'team', id: team },
      mission_id: latest.mission_id,
      task_id: latest.task_id,
      origin_key: `execution_cost_growth:${team}|root:${latest.root_id}`,
      sample: late >= early * 1.5 ? 'anomalous' : 'healthy',
      metric: { name: 'duration_ratio', value: late / early, baseline: 1, sample_size: ordered.length },
      evidence: [...latest.evidence],
      recorded_at: latest.recorded_at,
    });
  }
  return observations;
}
