/**
 * Structured negotiation and conflict resolution (Phase 3 §8).
 *
 * Resolution order is fixed: local resolution, then negotiation between the
 * affected Team Brains, then escalation to the Central Brain. Disagreement is
 * data, not noise: every minority position and finding survives into the
 * escalation record and the final decision, so a resolution never silently
 * deletes what it outvoted.
 */
import type { IssueList } from '../validation.js';
import {
  check,
  expectArray,
  expectEnum,
  expectIsoTimestamp,
  expectNonNegativeNumber,
  expectPositiveInteger,
  expectRecord,
  expectString,
  finish,
} from '../validation.js';
import { isVersion } from '../version.js';
import { HierarchyError } from './errors.js';

export const CONFLICT_KINDS = [
  'plan',
  'resource',
  'responsibility',
  'findings',
  'confidence',
  'schedule',
  'priority',
  'objective',
] as const;
export type ConflictKind = (typeof CONFLICT_KINDS)[number];

export const RESOLUTION_LAYERS = ['local', 'negotiation', 'central_brain'] as const;
export type ResolutionLayer = (typeof RESOLUTION_LAYERS)[number];

export const TIE_BREAKS = ['higher_confidence', 'lexicographic', 'central'] as const;
export type TieBreak = (typeof TIE_BREAKS)[number];

export const CONFLICT_ID = /^cfl_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ESCALATION_ID = /^esc_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface ConflictRecord {
  conflict_id: string;
  mission_id: string;
  kind: ConflictKind;
  description: string;
  involved_team_ids: string[];
  scope_domains: string[];
  blocked_task_ids: string[];
  detected_at: string;
  /** A local attempt must be recorded before negotiation is offered. */
  local_attempt: { attempted: boolean; outcome: 'resolved' | 'unresolved' | 'not_possible'; note: string };
}

export interface NegotiationPosition {
  position_id: string;
  conflict_id: string;
  team_id: string;
  proposal: string;
  confidence: number;
  evidence_ids: string[];
  findings: string[];
  submitted_at: string;
}

export interface NegotiationPolicy {
  policy_id: string;
  version: string;
  max_rounds: number;
  quorum_teams: number;
  tie_break: TieBreak;
  preserve_minority: true;
  max_positions: number;
  escalate_on: string[];
}

export const DEFAULT_NEGOTIATION_POLICY: NegotiationPolicy = {
  policy_id: 'pol_default_negotiation',
  version: '1.0.0',
  max_rounds: 3,
  quorum_teams: 2,
  tie_break: 'central',
  preserve_minority: true,
  max_positions: 16,
  escalate_on: ['unresolved', 'global_impact', 'authority_boundary'],
};

export interface RoundRecord {
  round: number;
  supports: { proposal: string; teams: string[]; weight: number }[];
  agreement: string | null;
  eliminated: string[];
  note: string;
}

export interface EscalationRecord {
  escalation_id: string;
  conflict_id: string;
  mission_id: string;
  kind: ConflictKind;
  reason: string;
  to: 'central_brain';
  positions: NegotiationPosition[];
  minority_findings: string[];
  rounds: RoundRecord[];
  created_at: string;
  decision: CentralArbitrationDecision | null;
}

export interface CentralArbitrationDecision {
  decision_id: string;
  escalation_id: string;
  arbitrator_brain_id: string;
  resolution: string;
  rationale: string;
  evidence_ids: string[];
  preserved_minority_findings: string[];
  decided_at: string;
  /** Decisions that touched global impact or authority boundaries are recorded. */
  authority_boundary: boolean;
}

export interface NegotiationOutcome {
  conflict_id: string;
  kind: ConflictKind;
  status: 'resolved' | 'escalated';
  resolution: string | null;
  decided_by: ResolutionLayer;
  rounds: RoundRecord[];
  positions: NegotiationPosition[];
  minority_findings: string[];
  escalation: EscalationRecord | null;
  policy_id: string;
  policy_version: string;
}

export function validateNegotiationPolicy(value: unknown): NegotiationPolicy {
  const issues: IssueList = [];
  const policy = (expectRecord(issues, value, '$') ? value : {}) as Partial<NegotiationPolicy>;
  try {
    expectString(issues, policy.policy_id, '$.policy_id');
    expectString(issues, policy.version, '$.version');
    if (typeof policy.version === 'string' && !isVersion(policy.version)) {
      issues.push({ path: '$.version', message: 'must be a semver string' });
    }
    if (typeof policy.max_rounds !== 'number' || !Number.isInteger(policy.max_rounds) || policy.max_rounds < 1 || policy.max_rounds > 8) {
      issues.push({ path: '$.max_rounds', message: 'must be an integer in [1,8]' });
    }
    if (typeof policy.quorum_teams !== 'number' || !Number.isInteger(policy.quorum_teams) || policy.quorum_teams < 1) {
      issues.push({ path: '$.quorum_teams', message: 'must be a positive integer' });
    }
    expectEnum(issues, policy.tie_break, '$.tie_break', TIE_BREAKS);
    check(issues, policy.preserve_minority === true, '$.preserve_minority', 'minority findings may never be discarded');
    if (typeof policy.max_positions !== 'number' || !Number.isInteger(policy.max_positions) || policy.max_positions < 2 || policy.max_positions > 64) {
      issues.push({ path: '$.max_positions', message: 'must be an integer in [2,64]' });
    }
    expectArray(issues, policy.escalate_on, '$.escalate_on');
  } finally {
    finish('NegotiationPolicy', issues);
  }
  return policy as NegotiationPolicy;
}

export function validateConflict(value: unknown): ConflictRecord {
  const issues: IssueList = [];
  const conflict = (expectRecord(issues, value, '$') ? value : {}) as Partial<ConflictRecord>;
  try {
    if (typeof conflict.conflict_id !== 'string' || !CONFLICT_ID.test(conflict.conflict_id)) {
      issues.push({ path: '$.conflict_id', message: 'must match cfl_<name>' });
    }
    expectString(issues, conflict.mission_id, '$.mission_id');
    expectEnum(issues, conflict.kind, '$.kind', CONFLICT_KINDS);
    expectString(issues, conflict.description, '$.description', { minLength: 8 });
    expectArray(issues, conflict.involved_team_ids, '$.involved_team_ids', { minLength: 2 });
    if (new Set(conflict.involved_team_ids ?? []).size !== (conflict.involved_team_ids ?? []).length) {
      issues.push({ path: '$.involved_team_ids', message: 'teams must be unique' });
    }
    expectArray(issues, conflict.scope_domains, '$.scope_domains', { minLength: 1 });
    expectArray(issues, conflict.blocked_task_ids, '$.blocked_task_ids');
    expectIsoTimestamp(issues, conflict.detected_at, '$.detected_at');
    if (expectRecord(issues, conflict.local_attempt, '$.local_attempt')) {
      const attempt = conflict.local_attempt as ConflictRecord['local_attempt'];
      check(issues, typeof attempt.attempted === 'boolean', '$.local_attempt.attempted', 'must be a boolean');
      expectEnum(issues, attempt.outcome, '$.local_attempt.outcome', ['resolved', 'unresolved', 'not_possible'] as const);
      expectString(issues, attempt.note, '$.local_attempt.note');
    } else {
      issues.push({ path: '$.local_attempt', message: 'a local resolution attempt must be recorded' });
    }
  } finally {
    finish('ConflictRecord', issues);
  }
  return conflict as ConflictRecord;
}

export function validatePosition(value: unknown, conflict: ConflictRecord): NegotiationPosition {
  const issues: IssueList = [];
  const position = (expectRecord(issues, value, '$') ? value : {}) as Partial<NegotiationPosition>;
  try {
    expectString(issues, position.position_id, '$.position_id');
    expectString(issues, position.team_id, '$.team_id');
    if (position.conflict_id !== conflict.conflict_id) {
      issues.push({ path: '$.conflict_id', message: 'position belongs to a different conflict' });
    }
    if (!conflict.involved_team_ids.includes(position.team_id ?? '')) {
      issues.push({ path: '$.team_id', message: 'team is not involved in this conflict' });
    }
    expectString(issues, position.proposal, '$.proposal', { minLength: 1 });
    if (typeof position.confidence !== 'number' || position.confidence < 0 || position.confidence > 1) {
      issues.push({ path: '$.confidence', message: 'must be a number in [0,1]' });
    }
    expectArray(issues, position.evidence_ids, '$.evidence_ids');
    expectArray(issues, position.findings, '$.findings');
    expectIsoTimestamp(issues, position.submitted_at, '$.submitted_at');
  } finally {
    finish('NegotiationPosition', issues);
  }
  return position as NegotiationPosition;
}

function supportTable(positions: readonly NegotiationPosition[]): RoundRecord['supports'] {
  const proposals = [...new Set(positions.map((position) => position.proposal))].sort();
  return proposals.map((proposal) => {
    const backing = positions.filter((position) => position.proposal === proposal);
    return {
      proposal,
      teams: [...new Set(backing.map((position) => position.team_id))].sort(),
      weight: Number(backing.reduce((total, position) => total + position.confidence, 0).toFixed(6)),
    };
  });
}

function bestProposal(supports: RoundRecord['supports'], quorum: number): string | null {
  const qualified = supports.filter((entry) => entry.teams.length >= quorum);
  if (qualified.length === 0) return null;
  const ranked = [...qualified].sort((left, right) => right.weight - left.weight || left.proposal.localeCompare(right.proposal));
  const top = ranked[0]!;
  const next = ranked[1];
  if (next && next.weight === top.weight) return null;
  return top.proposal;
}

/**
 * Deterministic negotiation. Evidence-weighted support decides; a tie is
 * resolved by the configured tie-break, and `central` means the conflict is
 * escalated rather than guessed.
 */
export function negotiate(
  conflictInput: unknown,
  positionInputs: readonly unknown[],
  policyInput: unknown = DEFAULT_NEGOTIATION_POLICY,
  now = new Date().toISOString(),
): NegotiationOutcome {
  const conflict = validateConflict(conflictInput);
  const policy = validateNegotiationPolicy(policyInput);
  if (positionInputs.length < 2) throw new HierarchyError('invalid_contract', 'negotiation needs at least two positions');
  if (positionInputs.length > policy.max_positions) {
    throw new HierarchyError('limit_exceeded', `negotiation accepts at most ${policy.max_positions} positions`);
  }
  const positions = positionInputs.map((input) => validatePosition(input, conflict)).sort((left, right) =>
    left.position_id.localeCompare(right.position_id),
  );

  const minorityFindings = [...new Set(positions.flatMap((position) => position.findings))].sort();
  const rounds: RoundRecord[] = [];
  let live = positions.map((position) => ({ ...position }));
  let resolution: string | null = null;
  let qualifiedSupport = false;

  for (let round = 1; round <= policy.max_rounds; round += 1) {
    const supports = supportTable(live);
    const winner = bestProposal(supports, policy.quorum_teams);
    const qualified = supports.filter((entry) => entry.teams.length >= policy.quorum_teams);
    qualifiedSupport = qualified.length > 0;
    rounds.push({
      round,
      supports,
      agreement: winner,
      eliminated: [],
      note:
        winner !== null
          ? `proposal "${winner}" reached quorum ${policy.quorum_teams}`
          : qualified.length > 1
            ? 'several proposals reached quorum with equal weight'
            : 'no proposal reached quorum yet',
    });
    if (winner !== null) {
      resolution = winner;
      break;
    }
    // Advance the negotiation: drop the weakest option only while a stronger
    // alternative still exists, and never below two live positions.
    const ranked = [...supports].sort((left, right) => left.weight - right.weight || right.proposal.localeCompare(left.proposal));
    const weakest = ranked[0];
    if (!weakest || supports.length <= 2) {
      rounds[rounds.length - 1]!.note += '; no further deterministic concession is available';
      break;
    }
    live = live.filter((position) => position.proposal !== weakest.proposal);
    rounds[rounds.length - 1]!.eliminated.push(weakest.proposal);
  }

  const globalImpact = conflict.scope_domains.length > 1;
  const unresolved = resolution === null;
  const escalate = unresolved || globalImpact;
  if (!escalate) {
    return {
      conflict_id: conflict.conflict_id,
      kind: conflict.kind,
      status: 'resolved',
      resolution,
      decided_by: 'negotiation',
      rounds,
      positions,
      minority_findings: minorityFindings.filter((finding) =>
        positions.some((position) => position.proposal !== resolution && position.findings.includes(finding)),
      ),
      escalation: null,
      policy_id: policy.policy_id,
      policy_version: policy.version,
    };
  }

  const reason = unresolved
    ? qualifiedSupport
      ? 'tie between qualified proposals'
      : 'no proposal reached quorum'
    : 'the conflict has global impact and requires Central Brain arbitration';
  const escalation: EscalationRecord = {
    escalation_id: `esc_${conflict.conflict_id.replace(/^cfl_/, '')}`,
    conflict_id: conflict.conflict_id,
    mission_id: conflict.mission_id,
    kind: conflict.kind,
    reason,
    to: 'central_brain',
    positions: positions.map((position) => ({ ...position, evidence_ids: [...position.evidence_ids], findings: [...position.findings] })),
    minority_findings: minorityFindings,
    rounds,
    created_at: now,
    decision: null,
  };
  return {
    conflict_id: conflict.conflict_id,
    kind: conflict.kind,
    status: 'escalated',
    resolution: null,
    decided_by: 'central_brain',
    rounds,
    positions,
    minority_findings: minorityFindings,
    escalation,
    policy_id: policy.policy_id,
    policy_version: policy.version,
  };
}

export function arbitrate(
  escalationInput: unknown,
  input: {
    decision_id: string;
    arbitrator_brain_id: string;
    resolution: string;
    rationale: string;
    evidence_ids: readonly string[];
    authority_boundary: boolean;
    decided_at: string;
  },
  centralBrainId: string,
): EscalationRecord {
  const escalation = escalationInput as EscalationRecord | null;
  if (!escalation || typeof escalation !== 'object' || typeof escalation.escalation_id !== 'string') {
    throw new HierarchyError('invalid_contract', 'escalation record is malformed');
  }
  if (!ESCALATION_ID.test(escalation.escalation_id)) {
    throw new HierarchyError('invalid_contract', 'escalation id is malformed');
  }
  if (input.arbitrator_brain_id !== centralBrainId) {
    throw new HierarchyError('unauthorized', `only the Central Brain (${centralBrainId}) may arbitrate a global conflict`);
  }
  if (escalation.decision !== null) throw new HierarchyError('invalid_contract', 'this escalation already has a decision');
  if (input.rationale.trim().length < 8) throw new HierarchyError('invalid_contract', 'a decision needs a rationale');
  if (input.resolution.trim().length === 0) throw new HierarchyError('invalid_contract', 'a decision needs a resolution');
  const decision: CentralArbitrationDecision = {
    decision_id: input.decision_id,
    escalation_id: escalation.escalation_id,
    arbitrator_brain_id: input.arbitrator_brain_id,
    resolution: input.resolution,
    rationale: input.rationale,
    evidence_ids: [...input.evidence_ids],
    preserved_minority_findings: [...escalation.minority_findings],
    decided_at: input.decided_at,
    authority_boundary: input.authority_boundary,
  };
  return { ...escalation, decision, positions: escalation.positions.map((position) => ({ ...position })) };
}

export function minorityReport(outcome: NegotiationOutcome): string[] {
  if (outcome.escalation?.decision) {
    return [...outcome.escalation.decision.preserved_minority_findings];
  }
  return [...outcome.minority_findings];
}

/**
 * Stable negotiation identity: one conflict has exactly one negotiation, so the
 * id is derived from the conflict id and never from the run that computed it.
 * A committed outcome replayed by a later pass keeps the same identity.
 */
export const NEGOTIATION_ID = /^neg_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function negotiationIdFor(conflictId: string): string {
  return `neg_${conflictId.replace(/^cfl_/, '')}`;
}

/** Structural shape of a negotiation outcome produced by `negotiate()`. */
function validateOutcomeShape(value: unknown): NegotiationOutcome {
  const issues: IssueList = [];
  const outcome = (expectRecord(issues, value, '$') ? value : {}) as Partial<NegotiationOutcome>;
  expectString(issues, outcome.conflict_id, '$.conflict_id', { pattern: CONFLICT_ID });
  expectEnum(issues, outcome.kind, '$.kind', CONFLICT_KINDS);
  expectEnum(issues, outcome.status, '$.status', ['resolved', 'escalated'] as const);
  expectEnum(issues, outcome.decided_by, '$.decided_by', RESOLUTION_LAYERS);
  check(
    issues,
    outcome.resolution === null || typeof outcome.resolution === 'string',
    '$.resolution',
    'must be a string or null',
  );
  if (expectArray(issues, outcome.rounds, '$.rounds', { minLength: 1 })) {
    outcome.rounds.forEach((round, index) => {
      const at = `$.rounds[${index}]`;
      if (!expectRecord(issues, round, at)) return;
      expectPositiveInteger(issues, round.round, `${at}.round`);
      if (expectArray(issues, round.supports, `${at}.supports`)) {
        round.supports.forEach((support, supportIndex) => {
          const supportAt = `${at}.supports[${supportIndex}]`;
          if (!expectRecord(issues, support, supportAt)) return;
          expectString(issues, support.proposal, `${supportAt}.proposal`);
          if (expectArray(issues, support.teams, `${supportAt}.teams`)) {
            support.teams.forEach((team, teamIndex) => expectString(issues, team, `${supportAt}.teams[${teamIndex}]`));
          }
          expectNonNegativeNumber(issues, support.weight, `${supportAt}.weight`);
        });
      }
      check(
        issues,
        round.agreement === null || typeof round.agreement === 'string',
        `${at}.agreement`,
        'must be a string or null',
      );
      if (expectArray(issues, round.eliminated, `${at}.eliminated`)) {
        round.eliminated.forEach((proposal, proposalIndex) =>
          expectString(issues, proposal, `${at}.eliminated[${proposalIndex}]`),
        );
      }
      expectString(issues, round.note, `${at}.note`);
    });
  }
  if (expectArray(issues, outcome.positions, '$.positions', { minLength: 2 })) {
    outcome.positions.forEach((position, index) => {
      if (!expectRecord(issues, position, `$.positions[${index}]`)) return;
      expectString(issues, position.position_id, `$.positions[${index}].position_id`);
    });
  }
  if (expectArray(issues, outcome.minority_findings, '$.minority_findings')) {
    outcome.minority_findings.forEach((finding, index) =>
      expectString(issues, finding, `$.minority_findings[${index}]`),
    );
  }
  expectString(issues, outcome.policy_id, '$.policy_id');
  check(
    issues,
    typeof outcome.policy_version === 'string' && isVersion(outcome.policy_version),
    '$.policy_version',
    'must be a semantic version',
  );
  if (outcome.escalation !== null && expectRecord(issues, outcome.escalation, '$.escalation')) {
    const at = '$.escalation';
    expectString(issues, outcome.escalation.escalation_id, `${at}.escalation_id`, { pattern: ESCALATION_ID });
    expectString(issues, outcome.escalation.conflict_id, `${at}.conflict_id`, { pattern: CONFLICT_ID });
    expectString(issues, outcome.escalation.mission_id, `${at}.mission_id`);
    expectEnum(issues, outcome.escalation.kind, `${at}.kind`, CONFLICT_KINDS);
    expectString(issues, outcome.escalation.reason, `${at}.reason`);
    check(issues, outcome.escalation.to === 'central_brain', `${at}.to`, 'must be central_brain');
    if (expectArray(issues, outcome.escalation.positions, `${at}.positions`, { minLength: 2 })) {
      outcome.escalation.positions.forEach((position, index) => {
        if (!expectRecord(issues, position, `${at}.positions[${index}]`)) return;
        expectString(issues, position.position_id, `${at}.positions[${index}].position_id`);
      });
    }
    if (expectArray(issues, outcome.escalation.minority_findings, `${at}.minority_findings`)) {
      outcome.escalation.minority_findings.forEach((finding, index) =>
        expectString(issues, finding, `${at}.minority_findings[${index}]`),
      );
    }
    expectArray(issues, outcome.escalation.rounds, `${at}.rounds`, { minLength: 1 });
    expectIsoTimestamp(issues, outcome.escalation.created_at, `${at}.created_at`);
  }
  finish('negotiation outcome', issues);
  return value as NegotiationOutcome;
}

/**
 * Validate a host-supplied, already committed negotiation outcome against the
 * conflict it claims to settle. A committed outcome is replayed, never
 * recomputed, so it must be structurally whole, belong to this exact conflict
 * and cover exactly the committed positions. It may not carry a Central Brain
 * decision: arbitration stays the runtime's alone (`arbitrate()`).
 */
export function validateNegotiationOutcome(
  value: unknown,
  conflictInput: unknown,
  positionInputs?: readonly unknown[],
): NegotiationOutcome {
  const outcome = validateOutcomeShape(value);
  const conflict = validateConflict(conflictInput);
  if (outcome.conflict_id !== conflict.conflict_id) {
    throw new HierarchyError('invalid_contract', 'a committed negotiation outcome belongs to another conflict');
  }
  if (outcome.kind !== conflict.kind) {
    throw new HierarchyError('invalid_contract', 'a committed negotiation outcome has the wrong conflict kind');
  }
  if (outcome.status === 'resolved') {
    if (outcome.decided_by !== 'negotiation' || outcome.resolution === null || outcome.escalation !== null) {
      throw new HierarchyError('invalid_contract', 'a resolved outcome settles in negotiation and carries no escalation');
    }
  } else if (outcome.decided_by !== 'central_brain' || outcome.resolution !== null || outcome.escalation === null) {
    throw new HierarchyError('invalid_contract', 'an escalated outcome is undecided and carries an escalation record');
  }
  const committed: NegotiationPosition[] = outcome.positions.map((position) => validatePosition(position, conflict));
  if (positionInputs) {
    const supplied = positionInputs
      .map((input) => validatePosition(input, conflict))
      .map((position) => position.position_id)
      .sort();
    const recorded = committed.map((position) => position.position_id).sort();
    if (supplied.length !== recorded.length || supplied.some((id, index) => id !== recorded[index])) {
      throw new HierarchyError('invalid_contract', 'a committed negotiation outcome does not cover the conflict positions');
    }
  }
  const escalation = outcome.escalation;
  if (escalation) {
    if (escalation.conflict_id !== conflict.conflict_id || escalation.kind !== conflict.kind) {
      throw new HierarchyError('invalid_contract', 'the escalation record belongs to another conflict');
    }
    if (escalation.mission_id !== conflict.mission_id) {
      throw new HierarchyError('invalid_contract', 'the escalation record belongs to another mission');
    }
    if (escalation.escalation_id !== `esc_${conflict.conflict_id.replace(/^cfl_/, '')}`) {
      throw new HierarchyError('invalid_contract', 'the escalation record has an unstable identity');
    }
    if (escalation.decision !== null) {
      throw new HierarchyError(
        'invalid_contract',
        'a committed negotiation outcome may not carry a Central Brain decision; arbitration stays in the runtime',
      );
    }
    const escalatedIds = escalation.positions.map((position) => position.position_id).sort();
    const outcomeIds = committed.map((position) => position.position_id).sort();
    if (escalatedIds.length !== outcomeIds.length || escalatedIds.some((id, index) => id !== outcomeIds[index])) {
      throw new HierarchyError('invalid_contract', 'the escalation record does not cover the committed positions');
    }
  }
  return { ...outcome, positions: committed };
}
