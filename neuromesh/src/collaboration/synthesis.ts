/**
 * Multi-Brain synthesis and contribution attribution (Phase 4 §8, §11).
 *
 * Synthesis never treats agreement as proof. It separates independent agreement
 * from correlated agreement (same producer, same method, or a shared evidence
 * set), keeps contradictions and minority findings, and can conclude that the
 * evidence is insufficient.
 *
 * Contribution scoring counts unique, verified evidence units — never messages
 * or activity. Duplicated evidence is counted once and the duplicating brains are
 * flagged; colluding groups earn no shared units.
 */
import type { IssueList } from '../validation.js';
import { check, expectArray, expectEnum, expectIsoTimestamp, expectNonNegativeNumber, expectRecord, expectString, finish } from '../validation.js';
import { isVersion } from '../version.js';
import type { Outcome, RewardDimensionObservation, RewardObservation } from '../learning/contracts.js';
import { HierarchyError } from '../hierarchy/errors.js';

export const SYNTHESIS_POLICY_VERSION = '1.0.0';
export const AGREEMENT_KINDS = ['independent', 'correlated'] as const;
export type AgreementKind = (typeof AGREEMENT_KINDS)[number];
export const TOPIC_STATUSES = ['supported', 'correlated_only', 'contradictory', 'insufficient_evidence'] as const;
export type TopicStatus = (typeof TOPIC_STATUSES)[number];

export interface SynthesisFinding {
  finding_id: string;
  brain_id: string;
  topic: string;
  value: string;
  /** Only when a producer actually reported one; verifier acceptance is not a probability. */
  confidence: number | null;
  /** Only when a producer actually reported one; absence means "not measured", not zero. */
  uncertainty: number | null;
  /** What the evidence behind this finding establishes; independent of any score. */
  verification_status?: 'claimed' | 'executed' | 'verified';
  method: string;
  evidence_ids: string[];
  produced_at: string;
  supersedes: string | null;
}

export interface SynthesisEvidence {
  evidence_id: string;
  producer_brain_id: string;
  independent: boolean;
  level: 'claimed' | 'executed' | 'verified' | 'failed';
  observed_outcome: Outcome | null;
  digest_valid: boolean;
}

export interface SynthesisPolicy {
  policy_id: string;
  version: string;
  min_confidence: number;
  max_uncertainty: number;
  min_independent_support: number;
  max_findings: number;
}

export const DEFAULT_SYNTHESIS_POLICY: SynthesisPolicy = {
  policy_id: 'pol_default_synthesis',
  version: SYNTHESIS_POLICY_VERSION,
  min_confidence: 0.5,
  max_uncertainty: 0.5,
  min_independent_support: 1,
  max_findings: 64,
};

export interface ValueSupport {
  value: string;
  independent_support: number;
  correlated_support: number;
  supporting_brain_ids: string[];
  evidence_ids: string[];
}

export interface TopicSynthesis {
  topic: string;
  status: TopicStatus;
  agreement: AgreementKind | null;
  consensus_value: string | null;
  values: ValueSupport[];
  minority_findings: string[];
  contradictions: { topic: string; value_a: string; value_b: string }[];
  unsupported_finding_ids: string[];
  uncertain_finding_ids: string[];
  outdated_finding_ids: string[];
  insufficient_reasons: string[];
  requires_central: boolean;
}

export interface SynthesisResult {
  mission_id: string;
  overall_status: Exclude<TopicStatus, 'correlated_only'>;
  topics: TopicSynthesis[];
  minority_findings: string[];
  contradictions: { topic: string; value_a: string; value_b: string }[];
  evidence_refs: string[];
  decision_basis: 'evidence' | 'insufficient_evidence';
  policy_id: string;
  policy_version: string;
}

export function validateSynthesisPolicy(value: unknown): SynthesisPolicy {
  const issues: IssueList = [];
  const policy = (expectRecord(issues, value, '$') ? value : {}) as Partial<SynthesisPolicy>;
  try {
    expectString(issues, policy.policy_id, '$.policy_id');
    expectString(issues, policy.version, '$.version');
    if (typeof policy.version === 'string' && !isVersion(policy.version)) issues.push({ path: '$.version', message: 'must be semver' });
    for (const key of ['min_confidence', 'max_uncertainty'] as const) {
      const number = policy[key];
      if (typeof number !== 'number' || number < 0 || number > 1) issues.push({ path: `$.${key}`, message: 'must be in [0,1]' });
    }
    if (typeof policy.min_independent_support !== 'number' || !Number.isInteger(policy.min_independent_support) || policy.min_independent_support < 1) {
      issues.push({ path: '$.min_independent_support', message: 'must be a positive integer' });
    }
    if (typeof policy.max_findings !== 'number' || !Number.isInteger(policy.max_findings) || policy.max_findings < 2 || policy.max_findings > 256) {
      issues.push({ path: '$.max_findings', message: 'must be an integer in [2,256]' });
    }
  } finally {
    finish('SynthesisPolicy', issues);
  }
  return policy as SynthesisPolicy;
}

export function validateFinding(value: unknown): SynthesisFinding {
  const issues: IssueList = [];
  const finding = (expectRecord(issues, value, '$') ? value : {}) as Partial<SynthesisFinding>;
  try {
    for (const key of ['finding_id', 'brain_id', 'topic', 'value', 'method'] as const) expectString(issues, finding[key], `$.${key}`);
    for (const key of ['confidence', 'uncertainty'] as const) {
      const number = finding[key];
      if (number === null || number === undefined) continue;
      if (typeof number !== 'number' || number < 0 || number > 1) issues.push({ path: `$.${key}`, message: 'must be in [0,1] or null' });
    }
    if (finding.verification_status !== undefined && !['claimed', 'executed', 'verified'].includes(finding.verification_status)) {
      issues.push({ path: '$.verification_status', message: 'must be claimed, executed or verified' });
    }
    expectArray(issues, finding.evidence_ids, '$.evidence_ids');
    expectIsoTimestamp(issues, finding.produced_at, '$.produced_at');
    if (finding.supersedes !== null && finding.supersedes !== undefined) expectString(issues, finding.supersedes, '$.supersedes');
  } finally {
    finish('SynthesisResult.finding', issues);
  }
  return finding as SynthesisFinding;
}

function evidenceValid(finding: SynthesisFinding, evidence: ReadonlyMap<string, SynthesisEvidence>): { valid: boolean; independent: boolean } {
  const records = finding.evidence_ids.map((id) => evidence.get(id)).filter((entry): entry is SynthesisEvidence => entry !== undefined);
  const valid = records.some(
    (entry) =>
      entry.digest_valid &&
      entry.level !== 'claimed' &&
      entry.level !== 'failed' &&
      (entry.observed_outcome === null || entry.observed_outcome === 'success' || entry.observed_outcome === 'partial'),
  );
  const independent = records.some(
    (entry) => entry.independent && entry.producer_brain_id !== finding.brain_id && entry.digest_valid && entry.level === 'verified',
  );
  return { valid, independent };
}

/**
 * Deterministic, evidence-first synthesis. Majority count never decides: one
 * independently verified finding outweighs any number of correlated repetitions.
 */
export function synthesizeFindings(
  input: { mission_id: string; findings: readonly SynthesisFinding[]; evidence: readonly SynthesisEvidence[] },
  policyInput: unknown = DEFAULT_SYNTHESIS_POLICY,
): SynthesisResult {
  const policy = validateSynthesisPolicy(policyInput);
  if (input.findings.length > policy.max_findings) {
    throw new HierarchyError('limit_exceeded', `synthesis accepts at most ${policy.max_findings} findings`);
  }
  const findings = input.findings.map(validateFinding);
  const evidence = new Map(input.evidence.map((entry) => [entry.evidence_id, entry]));
  const superseded = new Set(findings.map((finding) => finding.supersedes).filter((id): id is string => id !== null));
  const topics = [...new Set(findings.map((finding) => finding.topic))].sort();
  const results: TopicSynthesis[] = [];
  const allEvidence = new Set<string>();

  for (const topic of topics) {
    const scoped = findings.filter((finding) => finding.topic === topic);
    const outdated = scoped.filter((finding) => superseded.has(finding.finding_id)).map((finding) => finding.finding_id);
    const active = scoped.filter((finding) => !superseded.has(finding.finding_id));
    const unsupported: string[] = [];
    const uncertain: string[] = [];
    const values = new Map<string, ValueSupport>();
    const contradictions: TopicSynthesis['contradictions'] = [];

    for (const finding of active) {
      finding.evidence_ids.forEach((id) => allEvidence.add(id));
      const checkResult = evidenceValid(finding, evidence);
      if (!checkResult.valid) {
        unsupported.push(finding.finding_id);
        continue;
      }
      const lowConfidence = finding.confidence !== null && finding.confidence !== undefined && finding.confidence < policy.min_confidence;
      const tooUncertain = finding.uncertainty !== null && finding.uncertainty !== undefined && finding.uncertainty > policy.max_uncertainty;
      if (lowConfidence || tooUncertain) {
        uncertain.push(finding.finding_id);
        continue;
      }
      const support = values.get(finding.value) ?? {
        value: finding.value,
        independent_support: 0,
        correlated_support: 0,
        supporting_brain_ids: [],
        evidence_ids: [],
      };
      if (!support.supporting_brain_ids.includes(finding.brain_id)) support.supporting_brain_ids.push(finding.brain_id);
      if (checkResult.independent) support.independent_support += 1;
      else support.correlated_support += 1;
      finding.evidence_ids.forEach((id) => {
        if (!support.evidence_ids.includes(id)) support.evidence_ids.push(id);
      });
      values.set(finding.value, support);
    }

    const supportList = [...values.values()].sort((left, right) => right.independent_support - left.independent_support || right.correlated_support - left.correlated_support || left.value.localeCompare(right.value));
    for (let index = 0; index < supportList.length; index += 1) {
      for (let other = index + 1; other < supportList.length; other += 1) {
        contradictions.push({ topic, value_a: supportList[index]!.value, value_b: supportList[other]!.value });
      }
    }

    const supported = supportList.filter((entry) => entry.independent_support >= policy.min_independent_support);
    const insufficientReasons: string[] = [];
    let status: TopicStatus;
    let consensus: string | null = null;
    let agreement: AgreementKind | null = null;
    if (supported.length > 1) {
      status = 'contradictory';
      insufficientReasons.push(`${supported.length} independently supported values disagree`);
    } else if (supported.length === 1) {
      status = 'supported';
      consensus = supported[0]!.value;
      agreement = 'independent';
    } else if (supportList.some((entry) => entry.correlated_support > 0)) {
      status = 'correlated_only';
      agreement = 'correlated';
      insufficientReasons.push('agreement exists only among correlated findings');
    } else {
      status = 'contradictory';
      if (contradictions.length > 0) insufficientReasons.push('conflicting values without independent support');
    }
    if (supportList.length === 0) {
      status = 'insufficient_evidence';
      insufficientReasons.push('no finding survived evidence, confidence and uncertainty checks');
    }
    const minority = active
      .filter((finding) => consensus === null || finding.value !== consensus)
      .map((finding) => finding.finding_id);

    results.push({
      topic,
      status,
      agreement,
      consensus_value: consensus,
      values: supportList,
      minority_findings: minority.sort(),
      contradictions,
      unsupported_finding_ids: unsupported.sort(),
      uncertain_finding_ids: uncertain.sort(),
      outdated_finding_ids: outdated.sort(),
      insufficient_reasons: insufficientReasons,
      requires_central: status === 'contradictory',
    });
  }

  const contradictory = results.some((entry) => entry.status === 'contradictory');
  const unsupportedOnly = results.some((entry) => entry.status === 'correlated_only' || entry.status === 'insufficient_evidence');
  // No findings at all cannot be "supported": there is no evidence to support.
  const overall: Exclude<TopicStatus, 'correlated_only'> =
    results.length === 0 ? 'insufficient_evidence' : contradictory ? 'contradictory' : unsupportedOnly ? 'insufficient_evidence' : 'supported';
  return {
    mission_id: input.mission_id,
    overall_status: overall,
    topics: results,
    minority_findings: [...new Set(results.flatMap((entry) => entry.minority_findings))].sort(),
    contradictions: results.flatMap((entry) => entry.contradictions),
    evidence_refs: [...allEvidence].sort(),
    decision_basis: overall === 'supported' ? 'evidence' : 'insufficient_evidence',
    policy_id: policy.policy_id,
    policy_version: policy.version,
  };
}

export interface ContributionClaim {
  brain_id: string;
  role: 'research' | 'analysis' | 'verification' | 'synthesis' | 'recovery' | 'knowledge';
  evidence_ids: string[];
  findings_confirmed: number;
  recoveries: number;
  knowledge_validated: number;
}

export interface ContributionAttribution {
  brain_id: string;
  role: ContributionClaim['role'];
  score: number;
  unique_evidence_units: number;
  flags: string[];
}

export interface ContributionAttributionResult {
  attributions: ContributionAttribution[];
  flags: string[];
  total_unique_evidence: number;
  activity_ignored: true;
}

/**
 * Contribution is the count of unique, verified evidence units plus a bounded
 * credit for confirmed findings, recoveries and validated knowledge. Identical
 * evidence submitted by several brains counts once; a colluding group receives
 * no shared units.
 */
export function attributeContributions(input: {
  claims: readonly ContributionClaim[];
  evidence: readonly SynthesisEvidence[];
}): ContributionAttributionResult {
  const evidence = new Map(input.evidence.map((entry) => [entry.evidence_id, entry]));
  const owners = new Map<string, string[]>();
  for (const claim of input.claims) {
    for (const id of claim.evidence_ids) {
      const list = owners.get(id) ?? [];
      list.push(claim.brain_id);
      owners.set(id, list);
    }
  }
  const colluding = new Set<string>();
  for (const [id, brains] of owners.entries()) {
    if (new Set(brains).size > 1) {
      const record = evidence.get(id);
      if (record && !record.independent) for (const brain of brains) colluding.add(brain);
    }
  }
  const counted = new Set<string>();
  const flags = new Set<string>();
  if (colluding.size > 0) flags.add('collusion');
  const attributions: ContributionAttribution[] = [];
  for (const claim of [...input.claims].sort((left, right) => left.brain_id.localeCompare(right.brain_id) || left.role.localeCompare(right.role))) {
    const localFlags = new Set<string>();
    let units = 0;
    for (const id of [...new Set(claim.evidence_ids)].sort()) {
      const record = evidence.get(id);
      if (!record) {
        localFlags.add('unknown_evidence');
        continue;
      }
      if (!record.digest_valid || record.level !== 'verified' || (record.observed_outcome !== null && record.observed_outcome !== 'success')) {
        localFlags.add('unverified_evidence');
        continue;
      }
      if (!record.independent || record.producer_brain_id === claim.brain_id) {
        localFlags.add('self_validation');
        continue;
      }
      if (colluding.has(claim.brain_id)) {
        localFlags.add('collusion');
        continue;
      }
      if (counted.has(id)) {
        localFlags.add('duplicate_evidence');
        continue;
      }
      counted.add(id);
      units += 1;
    }
    const score = Math.min(1, units * 0.25 + Math.min(claim.findings_confirmed, 3) * 0.1 + Math.min(claim.recoveries, 2) * 0.1 + Math.min(claim.knowledge_validated, 2) * 0.1);
    for (const flag of localFlags) flags.add(flag);
    attributions.push({
      brain_id: claim.brain_id,
      role: claim.role,
      score: Number(score.toFixed(6)),
      unique_evidence_units: units,
      flags: [...localFlags].sort(),
    });
  }
  return { attributions, flags: [...flags].sort(), total_unique_evidence: counted.size, activity_ignored: true };
}

export function buildCollaborativeRewardObservation(
  attribution: ContributionAttribution,
  input: { reward_id: string; mission_id: string; domain: string; observed_at: string; evaluator_brain_id: string },
): RewardObservation {
  const evidenceBacked = attribution.unique_evidence_units > 0 && attribution.flags.length === 0;
  const dimensions: RewardDimensionObservation[] = [
    {
      dimension: 'collaboration_contribution',
      value: attribution.score,
      confidence: 1,
      evidence_ids: [],
      evaluator_id: input.evaluator_brain_id,
      evaluator_group: `fabric:${input.evaluator_brain_id}`,
      producer_kind: 'evaluator',
      independent: evidenceBacked,
      supported_value: evidenceBacked ? attribution.score : 0,
      observed_at: input.observed_at,
    },
  ];
  return {
    reward_id: input.reward_id,
    contract_version: '1.0.0',
    mission_id: input.mission_id,
    brain_id: attribution.brain_id,
    subject_id: attribution.brain_id,
    domain: input.domain,
    outcome: evidenceBacked ? 'success' : 'partial',
    dimensions,
    policy_id: 'neuroreward.default',
    policy_version: '1.0.0',
    observed_at: input.observed_at,
    delayed: false,
    baseline_dimensions: null,
  };
}

export function synthesisRequiresCentral(result: SynthesisResult): boolean {
  return result.overall_status === 'contradictory' || result.topics.some((topic) => topic.requires_central);
}

export function assertSynthesisEvidenceIntegrity(evidence: readonly SynthesisEvidence[]): void {
  const issues: IssueList = [];
  for (const [index, record] of evidence.entries()) {
    if (!record.digest_valid && record.level !== 'failed') {
      issues.push({ path: `$.evidence[${index}]`, message: 'a non-failed evidence record must pass digest verification' });
    }
    expectEnum(issues, record.level, `$.evidence[${index}].level`, ['claimed', 'executed', 'verified', 'failed'] as const);
    pushCheck(issues, record.independent, `$.evidence[${index}].independent`);
  }
  finish('SynthesisEvidence', issues);
}

function pushCheck(issues: IssueList, condition: boolean, path: string): void {
  if (!condition) issues.push({ path, message: 'must be true' });
}
