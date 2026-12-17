/**
 * Stage 5 P2 — diagnosis from observations.
 *
 * The diagnosis layer is where "the mission failed twice" becomes "this
 * capability is missing", or refuses to. The rules it enforces:
 *
 * - samples that share an origin are one witness, so a retried task cannot
 *   confirm a gap on its own;
 * - healthy samples of the same subject count against the gap, and when they
 *   dominate the diagnosis is rejected rather than confirmed;
 * - quarantined evidence never confirms anything;
 * - claimed-only evidence is not enough;
 * - no evidence produces `insufficient_data`, never a confirmed gap;
 * - task volume is not a signal: only measured anomalies are, so an empty or
 *   large mission with no anomalies yields nothing.
 */
import { digestOf, canonicalJson } from '../durable/canonical.js';
import {
  EVOLUTION_POLICY_V1,
  type DiagnosisConfidence,
  type DiagnosisKind,
  type DiagnosisReason,
  type DiagnosisStatus,
  type EvolutionDiagnosis,
  type EvolutionObservation,
  type EvolutionPolicy,
  type EvolutionSignal,
  type EvolutionSubject,
} from './contracts.js';

const SIGNAL_TO_KIND: Readonly<Record<EvolutionSignal, DiagnosisKind>> = Object.freeze({
  repeated_capability_failure: 'capability_gap',
  missing_specialty: 'specialty_gap',
  brain_bottleneck: 'collaboration_bottleneck',
  execution_cost_growth: 'cost_regression',
  weak_independent_verification: 'verification_gap',
  skill_coverage_gap: 'coverage_gap',
  repeated_help_request: 'team_capability_gap',
  collaboration_inefficiency: 'collaboration_bottleneck',
});

function usable(observation: EvolutionObservation): boolean {
  return observation.evidence.some((ref) => !ref.quarantined);
}

function verifiedCount(observations: readonly EvolutionObservation[]): number {
  return observations.reduce(
    (total, observation) => total + observation.evidence.filter((ref) => ref.level === 'verified' && !ref.quarantined).length,
    0,
  );
}

function claimedOnly(observations: readonly EvolutionObservation[]): boolean {
  const levels = observations.flatMap((observation) => observation.evidence.filter((ref) => !ref.quarantined).map((ref) => ref.level));
  return levels.length > 0 && levels.every((level) => level === 'claimed');
}

function confidenceScore(input: {
  origins: number;
  missions: number;
  anomalous: number;
  healthy: number;
  verified: number;
}): number {
  const originPart = Math.min(input.origins, 4) / 4 * 0.4;
  const missionPart = Math.min(input.missions, 4) / 4 * 0.2;
  const samplePart = Math.min(input.anomalous, 6) / 6 * 0.2;
  const verificationPart = Math.min(input.verified, 3) / 3 * 0.1;
  const penalty = input.healthy > 0 ? Math.min(input.healthy, input.anomalous) / Math.max(input.anomalous, 1) * 0.1 : 0;
  const score = originPart + missionPart + samplePart + verificationPart - penalty;
  return Math.round(Math.max(0, Math.min(1, score)) * 1000) / 1000;
}

function summarize(signal: EvolutionSignal, subject: EvolutionSubject, status: DiagnosisStatus, origins: number): string {
  const label = `${subject.kind} "${subject.id}"`;
  if (status === 'confirmed') return `${signal} on ${label}, supported by ${origins} independent origins`;
  if (status === 'insufficient_data') return `${signal} on ${label} cannot be confirmed: not enough independent evidence`;
  return `${signal} on ${label} is contradicted by healthy samples`;
}

/**
 * Turn observations into diagnoses, one per (signal, subject).
 *
 * `diagnosed_at` is a caller-supplied clock so a test can pin it.
 */
export async function diagnose(
  observations: readonly EvolutionObservation[],
  input?: { policy?: EvolutionPolicy; diagnosed_at?: string },
): Promise<EvolutionDiagnosis[]> {
  const policy = input?.policy ?? EVOLUTION_POLICY_V1;
  const diagnosedAt = input?.diagnosed_at ?? new Date().toISOString();
  const groups = new Map<string, EvolutionObservation[]>();
  for (const observation of observations) {
    const key = `${observation.signal}|${observation.subject.kind}|${observation.subject.id}`;
    const bucket = groups.get(key) ?? [];
    bucket.push(observation);
    groups.set(key, bucket);
  }

  const diagnoses: EvolutionDiagnosis[] = [];
  for (const [, bucket] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const signal = bucket[0]!.signal;
    const subject = bucket[0]!.subject;
    const valid = bucket.filter(usable);
    const anomalous = valid.filter((observation) => observation.sample === 'anomalous');
    if (anomalous.length === 0) continue;

    const origins = new Set(anomalous.map((observation) => observation.origin_key));
    const missions = new Set(anomalous.map((observation) => observation.mission_id));
    const healthyOrigins = new Set(
      valid.filter((observation) => observation.sample === 'healthy').map((observation) => observation.origin_key),
    );
    const verified = verifiedCount(anomalous);
    const rules: string[] = [
      'task_volume_is_not_evidence',
      'shared_origin_counts_once',
      'quarantined_evidence_excluded',
    ];

    let status: DiagnosisStatus = 'confirmed';
    let reason: DiagnosisReason | null = null;
    if (claimedOnly(anomalous)) {
      status = 'insufficient_data';
      reason = 'claimed_evidence_only';
      rules.push('claimed_evidence_only');
    } else if (origins.size < policy.min_independent_origins) {
      status = 'insufficient_data';
      reason = 'single_origin';
      rules.push(`min_independent_origins:${policy.min_independent_origins}`);
    } else if (missions.size < policy.min_missions) {
      status = 'insufficient_data';
      reason = 'too_few_missions';
      rules.push(`min_missions:${policy.min_missions}`);
    } else if (healthyOrigins.size >= origins.size) {
      status = 'rejected';
      reason = 'contradicted_by_healthy_samples';
      rules.push('healthy_samples_dominate');
    } else {
      rules.push('independent_origins_met', 'healthy_samples_minority');
    }
    if (verified > 0) rules.push('verified_evidence_present');

    const confidence: DiagnosisConfidence = {
      score: confidenceScore({
        origins: origins.size,
        missions: missions.size,
        anomalous: anomalous.length,
        healthy: healthyOrigins.size,
        verified,
      }),
      independent_origins: origins.size,
      missions: missions.size,
      anomalous_samples: anomalous.length,
      healthy_samples: healthyOrigins.size,
      verified_evidence: verified,
      insufficient_data: status === 'insufficient_data',
      rules,
    };

    const evidence = [...new Map(
      anomalous.flatMap((observation) => observation.evidence)
        .filter((ref) => !ref.quarantined)
        .map((ref) => [`${ref.kind}:${ref.id}`, ref] as const),
    ).values()].sort((a, b) => a.id.localeCompare(b.id));

    const diagnosisId = await digestOf(canonicalJson({
      namespace: 'neuromesh.evolution.diagnosis',
      signal,
      subject,
      origins: [...origins].sort(),
      status,
    }));

    diagnoses.push({
      diagnosis_id: `dx_${diagnosisId.slice(0, 32)}`,
      contract_version: '1.0.0',
      kind: SIGNAL_TO_KIND[signal],
      subject,
      summary: summarize(signal, subject, status, origins.size),
      status,
      reason,
      confidence,
      observation_ids: anomalous.map((observation) => observation.observation_id).sort(),
      evidence,
      diagnosed_at: diagnosedAt,
    });
  }
  return diagnoses;
}

/** Only a confirmed diagnosis may produce proposals. */
export function confirmedOnly(diagnoses: readonly EvolutionDiagnosis[]): EvolutionDiagnosis[] {
  return diagnoses.filter((diagnosis) => diagnosis.status === 'confirmed');
}
