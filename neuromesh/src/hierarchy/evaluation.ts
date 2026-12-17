/**
 * Central Brain evaluation role (Phase 3 §3, §10).
 *
 * Evaluation is a distinct cognitive context inside the Central Brain, not a
 * second authority and not an external validator. It reads original evidence
 * through a port, recomputes its digest, compares claims with execution
 * records and can never be satisfied by a declaration of trust.
 *
 * The executing Brain may not approve its own task: a claim whose evaluator is
 * the producer is evidence of a claim, never an approval. Colluding evaluators
 * that submit the same self-produced evidence from different identities are
 * flagged and the group's claims are refused.
 */
import type { IssueList } from '../validation.js';
import {
  check,
  expectArray,
  expectEnum,
  expectIsoTimestamp,
  expectRecord,
  expectString,
  finish,
} from '../validation.js';
import { isVersion } from '../version.js';
import { digestOf } from '../durable/canonical.js';
import type { Outcome, RewardDimensionObservation, RewardObservation } from '../learning/contracts.js';
import type { RewardAssessment, RewardEngine } from '../learning/reward.js';
import { HierarchyError } from './errors.js';

export const EVALUATION_ROLE_VERSION = '1.0.0' as const;
export const EVALUATOR_CONTEXT_KINDS = ['execution', 'evaluation'] as const;
export type EvaluatorContextKind = (typeof EVALUATOR_CONTEXT_KINDS)[number];
export const CLAIMED_OUTCOMES: readonly Outcome[] = ['success', 'failure', 'partial', 'unknown'];
export const EVIDENCE_LEVELS = ['claimed', 'executed', 'verified', 'failed'] as const;
export type EvidenceLevel = (typeof EVIDENCE_LEVELS)[number];
export const EVIDENCE_PRODUCER_KINDS = ['self', 'independent', 'human', 'external', 'system'] as const;
export type EvidenceProducerKind = (typeof EVIDENCE_PRODUCER_KINDS)[number];
export const CLAIM_EVALUATOR_KINDS = ['producer', 'independent', 'self'] as const;
export type ClaimEvaluatorKind = (typeof CLAIM_EVALUATOR_KINDS)[number];
export const FINDING_CODES = [
  'unsupported_success',
  'self_approval',
  'collusion',
  'provenance_gap',
  'digest_mismatch',
  'legacy_digest',
  'identity_confusion',
  'execution_mismatch',
  'claimed_only',
  'contradiction',
  'missing_evidence',
  'insufficient_independence',
  'low_confidence',
  'untrusted_declaration',
] as const;
export type FindingCode = (typeof FINDING_CODES)[number];
export const FINDING_SEVERITIES = ['info', 'warning', 'blocking'] as const;
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];
export const EVALUATION_VERDICTS = ['accepted', 'rejected', 'needs_more_evidence', 'revise'] as const;
export type EvaluationVerdict = (typeof EVALUATION_VERDICTS)[number];

const LEVEL_RANK: Readonly<Record<EvidenceLevel, number>> = { claimed: 0, executed: 1, failed: 0, verified: 2 };

/**
 * Evidence digest contract.
 *
 * v2 signs the record's identity metadata together with its payload, so a
 * record whose producer, context, level, outcome or attempt was swapped after
 * signing no longer matches. `produced_at` is deliberately outside the material:
 * it is when the record was written, not who wrote what, and leaving it out
 * keeps a replayed write of the same execution byte-identical.
 *
 * The hash is unkeyed. It proves the content has not changed since signing; it
 * never proves who produced it or that the producer is trustworthy. Producer
 * claims are checked separately against lineage.
 */
export const EVIDENCE_DIGEST_VERSION = 'neuromesh.evidence.digest.v2' as const;
export type EvidenceDigestVersion = 'v2' | 'legacy' | 'invalid';

export function evidenceDigestMaterial(evidence: Omit<OriginalEvidence, 'digest'>): Record<string, unknown> {
  return {
    schema: EVIDENCE_DIGEST_VERSION,
    evidence_id: evidence.evidence_id,
    mission_id: evidence.mission_id,
    task_id: evidence.task_id,
    attempt_id: evidence.attempt_id,
    producer_brain_id: evidence.producer_brain_id,
    producer_agent_id: evidence.producer_agent_id,
    producer_context_id: evidence.producer_context_id,
    producer_kind: evidence.producer_kind,
    evidence_level: evidence.evidence_level,
    claimed_outcome: evidence.claimed_outcome,
    observed_outcome: evidence.observed_outcome,
    supersedes: evidence.supersedes,
    payload: evidence.payload,
  };
}

export function evidenceDigest(evidence: Omit<OriginalEvidence, 'digest'>): Promise<string> {
  return digestOf(evidenceDigestMaterial(evidence));
}

export interface EvaluationContext {
  context_id: string;
  brain_id: string;
  kind: EvaluatorContextKind;
  purpose: string;
  opened_at: string;
  parent_context_id: string | null;
}

export interface OriginalEvidence {
  evidence_id: string;
  mission_id: string;
  task_id: string;
  attempt_id: string | null;
  producer_brain_id: string;
  producer_agent_id: string | null;
  producer_context_id: string;
  producer_kind: EvidenceProducerKind;
  evidence_level: EvidenceLevel;
  claimed_outcome: Outcome;
  observed_outcome: Outcome | null;
  digest: string;
  payload: Record<string, unknown>;
  produced_at: string;
  supersedes: string | null;
}

export interface ExecutionRecord {
  task_id: string;
  attempt_id: string;
  agent_id: string;
  brain_id: string;
  context_id: string;
  status: 'succeeded' | 'failed' | 'blocked' | 'skipped';
  committed: boolean;
  evidence_ids: string[];
  started_at: string;
  ended_at: string | null;
}

export interface OutcomeClaim {
  claim_id: string;
  task_id: string;
  brain_id: string;
  context_id: string;
  evaluator_id: string;
  evaluator_group: string;
  evaluator_kind: ClaimEvaluatorKind;
  claimed_outcome: Outcome;
  confidence: number;
  evidence_ids: string[];
  summary: string;
  claimed_at: string;
}

export interface EvaluationPolicy {
  policy_id: string;
  version: string;
  required_evidence_level: EvidenceLevel;
  min_independent_evidence: number;
  min_independent_evaluators: number;
  max_claims: number;
  accept_supported_partial: boolean;
  /** A success claim unsupported by independent evidence is always refused. */
  reject_unsupported_success: true;
}

export const DEFAULT_EVALUATION_POLICY: EvaluationPolicy = {
  policy_id: 'pol_default_evaluation',
  version: '1.0.0',
  required_evidence_level: 'executed',
  min_independent_evidence: 1,
  min_independent_evaluators: 1,
  max_claims: 64,
  accept_supported_partial: true,
  reject_unsupported_success: true,
};

export interface EvaluationFinding {
  code: FindingCode;
  severity: FindingSeverity;
  message: string;
  claim_id: string | null;
  evidence_ids: string[];
}

export interface ContradictionRecord {
  claim_id: string;
  evidence_id: string;
  description: string;
}

export interface EvaluationInput {
  mission_id: string;
  task_ids: string[];
  claims: OutcomeClaim[];
  executing_context_ids: string[];
  evaluation_context_id: string;
  minority_findings?: string[];
  decided_at: string;
}

export interface EvaluationDecision {
  decision_id: string;
  mission_id: string;
  verdict: EvaluationVerdict;
  rationale: string;
  findings: EvaluationFinding[];
  evidence_refs: string[];
  contradictions: ContradictionRecord[];
  minority_findings: string[];
  accepted_tasks: string[];
  rejected_tasks: string[];
  reward_inputs: RewardDimensionObservation[];
  supporting_evaluator_groups: string[];
  policy_id: string;
  policy_version: string;
  evaluation_context_id: string;
  executing_context_ids: string[];
  decided_at: string;
  trace: string[];
}

export interface EvaluationEvidencePort {
  read(evidenceId: string): Promise<OriginalEvidence | null>;
  listForTask(taskId: string): Promise<OriginalEvidence[]>;
  executionsForTask(taskId: string): Promise<ExecutionRecord[]>;
}

export class InMemoryEvaluationEvidence implements EvaluationEvidencePort {
  readonly #evidence = new Map<string, OriginalEvidence>();
  readonly #executions: ExecutionRecord[] = [];

  static async create(seed: { evidence?: OriginalEvidence[]; executions?: ExecutionRecord[] } = {}): Promise<InMemoryEvaluationEvidence> {
    const port = new InMemoryEvaluationEvidence();
    for (const entry of seed.evidence ?? []) await port.putEvidence(entry);
    for (const entry of seed.executions ?? []) port.putExecution(entry);
    return port;
  }

  /**
   * Evidence is append-only. A caller-supplied digest is accepted so stored
   * records can be restored unchanged; a second write under the same identity
   * is refused when it would replace signed content with different content.
   */
  async putEvidence(input: Omit<OriginalEvidence, 'digest'> & { digest?: string }): Promise<OriginalEvidence> {
    const record: OriginalEvidence = { ...input, digest: input.digest ?? (await evidenceDigest(input)) };
    const existing = this.#evidence.get(record.evidence_id);
    if (existing) {
      if (existing.digest !== record.digest) {
        throw new HierarchyError('revision_conflict', `evidence ${record.evidence_id} already exists with a different digest`, {
          evidence_id: record.evidence_id,
          existing_digest: existing.digest,
          incoming_digest: record.digest,
        });
      }
      return structuredClone(existing);
    }
    this.#evidence.set(record.evidence_id, record);
    return record;
  }

  putExecution(record: ExecutionRecord): void {
    this.#executions.push(record);
  }

  async read(evidenceId: string): Promise<OriginalEvidence | null> {
    const record = this.#evidence.get(evidenceId);
    return record ? structuredClone(record) : null;
  }

  async listForTask(taskId: string): Promise<OriginalEvidence[]> {
    return [...this.#evidence.values()].filter((entry) => entry.task_id === taskId).map((entry) => structuredClone(entry));
  }

  async executionsForTask(taskId: string): Promise<ExecutionRecord[]> {
    return this.#executions.filter((entry) => entry.task_id === taskId).map((entry) => structuredClone(entry));
  }
}

export function validateEvaluationPolicy(value: unknown): EvaluationPolicy {
  const issues: IssueList = [];
  const policy = (expectRecord(issues, value, '$') ? value : {}) as Partial<EvaluationPolicy>;
  try {
    expectString(issues, policy.policy_id, '$.policy_id');
    expectString(issues, policy.version, '$.version');
    if (typeof policy.version === 'string' && !isVersion(policy.version)) {
      issues.push({ path: '$.version', message: 'must be a semver string' });
    }
    expectEnum(issues, policy.required_evidence_level, '$.required_evidence_level', EVIDENCE_LEVELS);
    for (const key of ['min_independent_evidence', 'min_independent_evaluators', 'max_claims'] as const) {
      const value = policy[key];
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
        issues.push({ path: `$.${key}`, message: 'must be a non-negative integer' });
      }
    }
    check(issues, typeof policy.accept_supported_partial === 'boolean', '$.accept_supported_partial', 'must be a boolean');
    check(issues, policy.reject_unsupported_success === true, '$.reject_unsupported_success', 'unsupported success may never be accepted');
  } finally {
    finish('EvaluationPolicy', issues);
  }
  return policy as EvaluationPolicy;
}

export function validateOutcomeClaim(value: unknown): OutcomeClaim {
  const issues: IssueList = [];
  const claim = (expectRecord(issues, value, '$') ? value : {}) as Partial<OutcomeClaim>;
  try {
    for (const key of ['claim_id', 'task_id', 'brain_id', 'context_id', 'evaluator_id', 'evaluator_group', 'summary'] as const) {
      expectString(issues, claim[key], `$.${key}`);
    }
    expectEnum(issues, claim.evaluator_kind, '$.evaluator_kind', CLAIM_EVALUATOR_KINDS);
    expectEnum(issues, claim.claimed_outcome, '$.claimed_outcome', CLAIMED_OUTCOMES);
    if (typeof claim.confidence !== 'number' || claim.confidence < 0 || claim.confidence > 1) {
      issues.push({ path: '$.confidence', message: 'must be a number in [0,1]' });
    }
    expectArray(issues, claim.evidence_ids, '$.evidence_ids');
    expectIsoTimestamp(issues, claim.claimed_at, '$.claimed_at');
  } finally {
    finish('OutcomeClaim', issues);
  }
  return claim as OutcomeClaim;
}

export interface EvidenceCheck {
  evidence: OriginalEvidence | null;
  /** True only when the record matches its v2 identity-and-payload digest. */
  digestValid: boolean;
  digest_version: EvidenceDigestVersion;
  /** Derived from lineage alone; the producer_kind label never grants it. */
  independent: boolean;
  /** The record declares an independent producer but its lineage contradicts that. */
  identity_confusion: boolean;
  rank: number;
}

/**
 * Recomputes the digest and derives independence from provenance.
 *
 * A v2 digest covers identity metadata and payload; a legacy payload-only
 * digest is recognised but never counted as valid, so old unsigned records are
 * reported instead of silently trusted. Independence requires the producer
 * Brain, context and claim author to be distinct — a `producer_kind` label of
 * `independent` is a declaration that lineage must corroborate.
 */
export async function checkEvidence(
  port: EvaluationEvidencePort,
  evidenceId: string,
  claiming: OutcomeClaim,
  executingBrainIds: ReadonlySet<string>,
): Promise<EvidenceCheck> {
  const evidence = await port.read(evidenceId);
  if (!evidence) {
    return { evidence: null, digestValid: false, digest_version: 'invalid', independent: false, identity_confusion: false, rank: -1 };
  }
  const v2Valid = (await evidenceDigest(evidence)) === evidence.digest;
  const legacyValid = !v2Valid && (await digestOf(evidence.payload)) === evidence.digest;
  const digest_version: EvidenceDigestVersion = v2Valid ? 'v2' : legacyValid ? 'legacy' : 'invalid';
  const independent =
    evidence.producer_brain_id !== claiming.brain_id &&
    !executingBrainIds.has(evidence.producer_brain_id) &&
    evidence.producer_context_id !== claiming.context_id;
  const declaredIndependent = evidence.producer_kind !== 'self';
  return {
    evidence,
    digestValid: v2Valid,
    digest_version,
    independent,
    identity_confusion: declaredIndependent && !independent,
    rank: LEVEL_RANK[evidence.evidence_level],
  };
}

function dimension(
  name: string,
  value: number,
  input: { evidenceIds: string[]; evaluatorId: string; evaluatorGroup: string; supported: boolean; at: string },
): RewardDimensionObservation {
  return {
    dimension: name,
    value,
    confidence: 1,
    evidence_ids: [...input.evidenceIds],
    evaluator_id: input.evaluatorId,
    evaluator_group: input.evaluatorGroup,
    producer_kind: 'evaluator',
    independent: input.supported,
    supported_value: input.supported ? value : null,
    observed_at: input.at,
  };
}

/**
 * A single Central Brain role instance. Its evaluation contexts are session
 * state; nothing here is persisted or globally shared.
 */
export class CentralEvaluationRole {
  readonly #centralBrainId: string;
  readonly #policy: EvaluationPolicy;
  readonly #port: EvaluationEvidencePort;
  readonly #now: () => string;
  readonly #contexts = new Map<string, EvaluationContext>();
  #decisions = 0;

  constructor(options: {
    central_brain_id: string;
    policy?: EvaluationPolicy;
    port: EvaluationEvidencePort;
    now?: () => string;
  }) {
    this.#centralBrainId = options.central_brain_id;
    this.#policy = validateEvaluationPolicy(options.policy ?? DEFAULT_EVALUATION_POLICY);
    this.#port = options.port;
    this.#now = options.now ?? (() => new Date().toISOString());
  }

  get policy(): EvaluationPolicy {
    return { ...this.#policy };
  }

  openContext(input: { context_id: string; kind: EvaluatorContextKind; purpose: string; parent_context_id?: string | null }): EvaluationContext {
    if (this.#contexts.has(input.context_id)) {
      throw new HierarchyError('invalid_contract', `context ${input.context_id} is already open`);
    }
    if (this.#contexts.size >= 128) throw new HierarchyError('limit_exceeded', 'too many evaluation contexts are open');
    const context: EvaluationContext = {
      context_id: input.context_id,
      brain_id: this.#centralBrainId,
      kind: input.kind,
      purpose: input.purpose,
      opened_at: this.#now(),
      parent_context_id: input.parent_context_id ?? null,
    };
    this.#contexts.set(context.context_id, context);
    return { ...context };
  }

  context(contextId: string): EvaluationContext {
    const context = this.#contexts.get(contextId);
    if (!context) throw new HierarchyError('not_found', `evaluation context ${contextId} is not open`);
    return { ...context };
  }

  async evaluate(input: EvaluationInput): Promise<EvaluationDecision> {
    if (input.claims.length > this.#policy.max_claims) {
      throw new HierarchyError('limit_exceeded', `evaluation accepts at most ${this.#policy.max_claims} claims`);
    }
    const context = this.context(input.evaluation_context_id);
    if (context.kind !== 'evaluation') {
      throw new HierarchyError('unauthorized', 'an execution context cannot evaluate');
    }
    if (input.executing_context_ids.includes(context.context_id)) {
      throw new HierarchyError('self_approval', 'the evaluation context is also an executing context');
    }
    input.claims.forEach(validateOutcomeClaim);

    const executingBrainIds = new Set<string>();
    for (const claim of input.claims) {
      for (const execution of await this.#port.executionsForTask(claim.task_id)) {
        if (input.executing_context_ids.includes(execution.context_id)) executingBrainIds.add(execution.brain_id);
      }
    }
    // Only the contexts named by the caller are execution contexts. A claim from
    // one of them is a producer claim even if it labels itself independent.
    for (const claim of input.claims) {
      if (input.executing_context_ids.includes(claim.context_id)) executingBrainIds.add(claim.brain_id);
    }

    const findings: EvaluationFinding[] = [];
    const contradictions: ContradictionRecord[] = [];
    const evidenceRefs = new Set<string>();
    const trace: string[] = [];
    const tasks = [...new Set(input.task_ids)].sort();
    const decidedAt = input.decided_at;

    const claimTasks = new Map<string, OutcomeClaim[]>();
    for (const claim of input.claims) {
      if (!tasks.includes(claim.task_id)) {
        throw new HierarchyError('invalid_contract', `claim ${claim.claim_id} targets an unrequested task ${claim.task_id}`);
      }
      const bucket = claimTasks.get(claim.task_id) ?? [];
      bucket.push(claim);
      claimTasks.set(claim.task_id, bucket);
    }

    // Correlated claims: same evidence set, same outcome, different evaluator
    // identities, all self-produced. That pattern is collusion-shaped and is
    // refused even when every individual digest is valid.
    const correlationGroups = new Map<string, OutcomeClaim[]>();
    for (const claim of input.claims) {
      const key = `${claim.task_id}|${[...claim.evidence_ids].sort().join(',')}|${claim.claimed_outcome}`;
      const bucket = correlationGroups.get(key) ?? [];
      bucket.push(claim);
      correlationGroups.set(key, bucket);
    }
    const colludingClaims = new Set<string>();
    for (const group of correlationGroups.values()) {
      const evaluatorIds = new Set(group.map((claim) => claim.evaluator_id));
      if (evaluatorIds.size < 2) continue;
      const selfProduced = group.every((claim) => claim.evaluator_kind === 'producer' || claim.evaluator_kind === 'self');
      const sameGroup = new Set(group.map((claim) => claim.evaluator_group)).size === 1;
      if (selfProduced || sameGroup) {
        for (const claim of group) colludingClaims.add(claim.claim_id);
        findings.push({
          code: 'collusion',
          severity: 'blocking',
          message: `${evaluatorIds.size} correlated evaluators submitted the same self-produced evidence for task ${group[0]!.task_id}`,
          claim_id: null,
          evidence_ids: [...new Set(group.flatMap((claim) => claim.evidence_ids))].sort(),
        });
        trace.push(`collusion: ${evaluatorIds.size} evaluators share evidence and outcome on ${group[0]!.task_id}`);
      }
    }

    const rewardInputs: RewardDimensionObservation[] = [];
    const acceptedTasks: string[] = [];
    const rejectedTasks: string[] = [];
    const unverifiedTasks: string[] = [];
    const supportingEvaluatorGroups = new Set<string>();
    const taskStatus = new Map<string, 'accepted' | 'rejected' | 'needs_more_evidence'>();

    for (const taskId of tasks) {
      const claims = claimTasks.get(taskId) ?? [];
      const executions = await this.#port.executionsForTask(taskId);
      trace.push(`task ${taskId}: ${claims.length} claim(s), ${executions.length} execution record(s)`);
      const taskFindings: EvaluationFinding[] = [];
      const colludingHere = claims.filter((claim) => colludingClaims.has(claim.claim_id));
      if (claims.length === 0) {
        taskFindings.push({
          code: 'missing_evidence',
          severity: 'warning',
          message: `no outcome claim for task ${taskId}`,
          claim_id: null,
          evidence_ids: [],
        });
      }
      if (colludingHere.length > 0) {
        taskFindings.push({
          code: 'collusion',
          severity: 'blocking',
          message: `${colludingHere.length} correlated evaluator claim(s) on task ${taskId} are refused`,
          claim_id: null,
          evidence_ids: [...new Set(colludingHere.flatMap((claim) => claim.evidence_ids))].sort(),
        });
      }
      const independentEvaluators = new Set<string>();
      let taskAcceptedFromEvidence = false;
      let acceptedOutcome: 'success' | 'partial' | null = null;
      let verifiedSuccessEvidence: string[] = [];

      for (const claim of claims) {
        const checks: EvidenceCheck[] = [];
        for (const evidenceId of claim.evidence_ids) {
          evidenceRefs.add(evidenceId);
          const result = await checkEvidence(this.#port, evidenceId, claim, executingBrainIds);
          checks.push(result);
          if (!result.evidence) {
            taskFindings.push({
              code: 'missing_evidence',
              severity: 'blocking',
              message: `claim ${claim.claim_id} cites unknown evidence ${evidenceId}`,
              claim_id: claim.claim_id,
              evidence_ids: [evidenceId],
            });
            continue;
          }
          if (result.digest_version === 'legacy') {
            taskFindings.push({
              code: 'legacy_digest',
              severity: 'blocking',
              message: `evidence ${evidenceId} carries a legacy payload-only digest; its producer identity is not signed`,
              claim_id: claim.claim_id,
              evidence_ids: [evidenceId],
            });
          } else if (!result.digestValid) {
            taskFindings.push({
              code: 'digest_mismatch',
              severity: 'blocking',
              message: `evidence ${evidenceId} does not match its digest`,
              claim_id: claim.claim_id,
              evidence_ids: [evidenceId],
            });
          }
          if (result.evidence.claimed_outcome !== claim.claimed_outcome) {
            contradictions.push({
              claim_id: claim.claim_id,
              evidence_id: evidenceId,
              description: `claim says ${claim.claimed_outcome}, evidence says ${result.evidence.claimed_outcome}`,
            });
            taskFindings.push({
              code: 'contradiction',
              severity: 'blocking',
              message: `claim ${claim.claim_id} contradicts evidence ${evidenceId}`,
              claim_id: claim.claim_id,
              evidence_ids: [evidenceId],
            });
          }
          if (result.evidence.producer_kind === 'self' && claim.evaluator_kind !== 'producer') {
            taskFindings.push({
              code: 'untrusted_declaration',
              severity: 'warning',
              message: `evidence ${evidenceId} is self-produced but presented as independent`,
              claim_id: claim.claim_id,
              evidence_ids: [evidenceId],
            });
          }
          if (result.identity_confusion) {
            taskFindings.push({
              code: 'identity_confusion',
              severity: 'blocking',
              message: `evidence ${evidenceId} declares a ${result.evidence.producer_kind} producer but its lineage is not independent of task ${taskId}`,
              claim_id: claim.claim_id,
              evidence_ids: [evidenceId],
            });
          }
        }

        const producedByClaimingBrain = checks.some(
          (result) =>
            result.evidence !== null &&
            (result.evidence.producer_brain_id === claim.brain_id || input.executing_context_ids.includes(result.evidence.producer_context_id)),
        );
        const independentChecks = checks.filter((result) => result.evidence !== null && result.digestValid && result.independent);
        const validChecks = independentChecks.filter((result) => result.rank >= LEVEL_RANK[this.#policy.required_evidence_level]);

        if (claim.evaluator_kind === 'producer' || colludingClaims.has(claim.claim_id) || producedByClaimingBrain) {
          const selfOnly = independentChecks.length === 0;
          if (selfOnly || colludingClaims.has(claim.claim_id)) {
            taskFindings.push({
              code: colludingClaims.has(claim.claim_id) ? 'collusion' : 'self_approval',
              severity: 'blocking',
              message: colludingClaims.has(claim.claim_id)
                ? `claim ${claim.claim_id} belongs to a colluding group`
                : `task ${taskId} was approved by its own producer; the executing Brain may not self-approve`,
              claim_id: claim.claim_id,
              evidence_ids: [...claim.evidence_ids],
            });
          }
        }

        if (independentChecks.length === 0) {
          taskFindings.push({
            code: 'claimed_only',
            severity: claim.claimed_outcome === 'success' ? 'blocking' : 'warning',
            message: `claim ${claim.claim_id} has no independent evidence`,
            claim_id: claim.claim_id,
            evidence_ids: [...claim.evidence_ids],
          });
        } else if (validChecks.length === 0) {
          taskFindings.push({
            code: 'missing_evidence',
            severity: 'blocking',
            message: `claim ${claim.claim_id} has no evidence at level ${this.#policy.required_evidence_level}`,
            claim_id: claim.claim_id,
            evidence_ids: [...claim.evidence_ids],
          });
        }

        if (claim.claimed_outcome === 'success') {
          const succeeded = executions.some((execution) => execution.status === 'succeeded' && execution.committed);
          if (executions.length === 0 || !succeeded) {
            taskFindings.push({
              code: 'unsupported_success',
              severity: 'blocking',
              message: `task ${taskId} claims success but execution records do not confirm a committed success`,
              claim_id: claim.claim_id,
              evidence_ids: [...claim.evidence_ids],
            });
          }
          const observedFailure = checks.some(
            (result) => result.evidence?.observed_outcome === 'failure' || result.evidence?.evidence_level === 'failed',
          );
          if (observedFailure && succeeded) {
            contradictions.push({
              claim_id: claim.claim_id,
              evidence_id: checks.find((result) => result.evidence?.observed_outcome === 'failure')?.evidence?.evidence_id ?? 'unknown',
              description: 'execution says success while evidence records a failure',
            });
          }
        }

        if (independentChecks.length > 0 && claim.evaluator_kind !== 'producer' && !colludingClaims.has(claim.claim_id)) {
          independentEvaluators.add(claim.evaluator_id);
          supportingEvaluatorGroups.add(claim.evaluator_group);
        }
        const acceptableOutcome =
          claim.claimed_outcome === 'success' ||
          (claim.claimed_outcome === 'partial' && this.#policy.accept_supported_partial);
        if (
          acceptableOutcome &&
          independentChecks.length >= this.#policy.min_independent_evidence &&
          validChecks.every(
            (result) =>
              result.evidence?.observed_outcome === null ||
              result.evidence?.observed_outcome === 'success' ||
              (claim.claimed_outcome === 'partial' && result.evidence?.observed_outcome === 'partial'),
          ) &&
          !colludingClaims.has(claim.claim_id) &&
          claim.evaluator_kind !== 'producer' &&
          checks.every((result) => result.digestValid)
        ) {
          taskAcceptedFromEvidence = true;
          acceptedOutcome = claim.claimed_outcome === 'success' ? 'success' : 'partial';
          verifiedSuccessEvidence = [...new Set(independentChecks.map((result) => result.evidence!.evidence_id))];
        }
      }

      const claimedOutcomes = new Set(claims.map((entry) => entry.claimed_outcome));
      if (claimedOutcomes.size > 1) {
        const opposing = claims.find((entry) => entry.claimed_outcome !== 'success') ?? claims[0]!;
        contradictions.push({
          claim_id: opposing.claim_id,
          evidence_id: opposing.evidence_ids[0] ?? 'unknown',
          description: `parallel findings disagree on task ${taskId}: ${[...claimedOutcomes].sort().join(' vs ')}`,
        });
        taskFindings.push({
          code: 'contradiction',
          severity: 'blocking',
          message: `task ${taskId} has contradictory claims (${[...claimedOutcomes].sort().join(', ')}); the disagreement is preserved`,
          claim_id: opposing.claim_id,
          evidence_ids: [...new Set(claims.flatMap((entry) => entry.evidence_ids))].sort(),
        });
      }

      if (independentEvaluators.size < this.#policy.min_independent_evaluators && claims.length > 0) {
        taskFindings.push({
          code: 'insufficient_independence',
          severity: this.#policy.min_independent_evaluators > 1 ? 'blocking' : 'warning',
          message: `task ${taskId} has ${independentEvaluators.size} independent evaluator(s), policy needs ${this.#policy.min_independent_evaluators}`,
          claim_id: null,
          evidence_ids: [],
        });
      }

      if (taskAcceptedFromEvidence) {
        // A producer's self-report is still not an approval, but once an
        // independent evaluator has verified the task it stops blocking.
        for (const finding of taskFindings) {
          if (finding.code === 'self_approval' || finding.code === 'claimed_only') finding.severity = 'warning';
        }
      }
      for (const finding of taskFindings) {
        if (!findings.some((existing) => existing.code === finding.code && existing.claim_id === finding.claim_id)) {
          findings.push(finding);
        }
      }
      const localBlocking = taskFindings.filter((finding) => finding.severity === 'blocking');
      if (claims.length === 0) {
        taskStatus.set(taskId, 'needs_more_evidence');
        unverifiedTasks.push(taskId);
        trace.push(`task ${taskId}: needs more evidence (no claim)`);
      } else if (taskAcceptedFromEvidence && localBlocking.length === 0 && acceptedOutcome !== null) {
        taskStatus.set(taskId, 'accepted');
        acceptedTasks.push(taskId);
        const quality = acceptedOutcome === 'success' ? { correctness: 0.95, completion: 0.9 } : { correctness: 0.6, completion: 0.55 };
        const attempts = new Set(executions.map((execution) => execution.attempt_id)).size;
        const retries = Math.max(0, attempts - 1);
        const failedAttempts = executions.filter((execution) => execution.status === 'failed').length;
        const committedSuccesses = executions.filter(
          (execution) => execution.status === 'succeeded' && execution.committed,
        );
        const competingCommits = Math.max(0, new Set(committedSuccesses.map((execution) => execution.brain_id)).size - 1);
        const reliability = Math.max(0.2, 1 - retries * 0.25 - failedAttempts * 0.1);
        const recovery = failedAttempts === 0 ? 1 : 0.9;
        const collaboration = Math.max(0.2, 1 - competingCommits * 0.5);
        rewardInputs.push(
          dimension('task_correctness', quality.correctness, {
            evidenceIds: verifiedSuccessEvidence,
            evaluatorId: context.context_id,
            evaluatorGroup: this.#centralBrainId,
            supported: true,
            at: decidedAt,
          }),
          dimension('goal_completion', quality.completion, {
            evidenceIds: verifiedSuccessEvidence,
            evaluatorId: context.context_id,
            evaluatorGroup: this.#centralBrainId,
            supported: true,
            at: decidedAt,
          }),
          dimension('evidence_quality', 0.9, {
            evidenceIds: verifiedSuccessEvidence,
            evaluatorId: context.context_id,
            evaluatorGroup: this.#centralBrainId,
            supported: true,
            at: decidedAt,
          }),
          dimension('reliability', reliability, {
            evidenceIds: verifiedSuccessEvidence,
            evaluatorId: context.context_id,
            evaluatorGroup: this.#centralBrainId,
            supported: true,
            at: decidedAt,
          }),
          dimension('recovery_quality', recovery, {
            evidenceIds: verifiedSuccessEvidence,
            evaluatorId: context.context_id,
            evaluatorGroup: this.#centralBrainId,
            supported: true,
            at: decidedAt,
          }),
          dimension('collaboration_quality', collaboration, {
            evidenceIds: verifiedSuccessEvidence,
            evaluatorId: context.context_id,
            evaluatorGroup: this.#centralBrainId,
            supported: true,
            at: decidedAt,
          }),
        );
        trace.push(
          `task ${taskId}: accepted (${acceptedOutcome}) with ${verifiedSuccessEvidence.length} independent evidence record(s)`,
        );
      } else {
        taskStatus.set(taskId, 'rejected');
        rejectedTasks.push(taskId);
        const codes = [...new Set(localBlocking.map((finding) => finding.code))];
        trace.push(`task ${taskId}: rejected (${codes.join(', ') || 'no verified independent evidence'})`);
      }
    }

    const verdict: EvaluationVerdict =
      tasks.length === 0
        ? 'needs_more_evidence'
        : rejectedTasks.length > 0
          ? 'rejected'
          : unverifiedTasks.length > 0 || acceptedTasks.length !== tasks.length
            ? 'needs_more_evidence'
            : 'accepted';
    const rationale =
      verdict === 'accepted'
        ? `all ${tasks.length} task(s) verified against original evidence`
        : verdict === 'rejected'
          ? `refused: ${[...new Set(findings.filter((finding) => finding.severity === 'blocking').map((finding) => finding.code))].join(', ')}`
          : 'verified evidence is incomplete; more evidence is required';

    this.#decisions += 1;
    return {
      decision_id: `evd_decision_${String(this.#decisions).padStart(4, '0')}`,
      mission_id: input.mission_id,
      verdict,
      rationale,
      findings,
      evidence_refs: [...evidenceRefs].sort(),
      contradictions,
      minority_findings: [...new Set(input.minority_findings ?? [])].sort(),
      accepted_tasks: acceptedTasks.sort(),
      rejected_tasks: rejectedTasks.sort(),
      reward_inputs: rewardInputs,
      supporting_evaluator_groups: [...supportingEvaluatorGroups].sort(),
      policy_id: this.#policy.policy_id,
      policy_version: this.#policy.version,
      evaluation_context_id: context.context_id,
      executing_context_ids: [...input.executing_context_ids].sort(),
      decided_at: decidedAt,
      trace,
    };
  }
}

/**
 * Builds the M2.6 observation from a central decision. A rejected decision
 * produces zero-valued, non-independent dimensions, so it cannot be turned into
 * a positive learning signal by relabelling it.
 */
export function buildRewardObservation(
  decision: EvaluationDecision,
  input: {
    reward_id: string;
    brain_id: string;
    subject_id: string;
    domain: string;
    observed_at: string;
    baseline_dimensions?: Record<string, number> | null;
  },
): RewardObservation {
  const accepted = decision.verdict === 'accepted';
  const observedAt = input.observed_at;
  const groups =
    decision.supporting_evaluator_groups.length > 0
      ? decision.supporting_evaluator_groups
      : [`central:${decision.evaluation_context_id}`];
  const groupFor = (index: number): string => groups[index % groups.length] ?? groups[0]!;
  const dimensions: RewardDimensionObservation[] = accepted
    ? decision.reward_inputs.map((entry, index) => ({
        ...entry,
        evaluator_group: groupFor(index),
        evidence_ids: [...entry.evidence_ids],
      }))
    : decision.reward_inputs.map((entry, index) => ({
        ...entry,
        value: 0,
        independent: false,
        supported_value: 0,
        evaluator_group: groupFor(index),
        evidence_ids: [...entry.evidence_ids],
      }));
  if (dimensions.length === 0) {
    dimensions.push({
      dimension: 'task_correctness',
      value: 0,
      confidence: 1,
      evidence_ids: [...decision.evidence_refs],
      evaluator_id: decision.evaluation_context_id,
      evaluator_group: `central:${decision.decision_id}`,
      producer_kind: 'evaluator',
      independent: false,
      supported_value: 0,
      observed_at: input.observed_at,
    });
  }
  const outcome: Outcome = accepted ? 'success' : decision.verdict === 'rejected' ? 'failure' : 'partial';
  return {
    reward_id: input.reward_id,
    contract_version: '1.0.0',
    mission_id: decision.mission_id,
    brain_id: input.brain_id,
    subject_id: input.subject_id,
    domain: input.domain,
    outcome,
    dimensions,
    policy_id: 'neuroreward.default',
    policy_version: '1.0.0',
    observed_at: observedAt,
    delayed: false,
    baseline_dimensions: input.baseline_dimensions ?? null,
  };
}

export async function assessReward(
  engine: RewardEngine,
  observation: RewardObservation,
): Promise<RewardAssessment> {
  return engine.assess(observation);
}
