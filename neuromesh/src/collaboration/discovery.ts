/**
 * Capability discovery and collaboration matching (Phase 4 §6).
 *
 * A participant is discoverable by declared capability and its M2.1 scope. The
 * score is evidence-based (verified reliability, workload, collaboration
 * history, uncertainty); activity volume never contributes. Capability never
 * implies authority: a candidate whose scope cannot contain the requested scope
 * is rejected outright.
 */
import type { IssueList } from '../validation.js';
import { check, expectArray, expectIsoTimestamp, expectNonNegativeNumber, expectRecord, expectString, finish } from '../validation.js';
import { isVersion } from '../version.js';
import type { BrainTypeV2 } from '../contracts/local-brain.js';
import type { FiniteScope } from '../contracts/scope-relations.js';
import { isScopeContained } from '../contracts/scope-relations.js';

export interface ParticipantCapability {
  capability_id: string;
  domain: string;
  actions: string[];
}

export interface Participant {
  brain_id: string;
  brain_type: BrainTypeV2;
  capabilities: ParticipantCapability[];
  scope: FiniteScope;
  decision_rights: string[];
  workload: { active_units: number; max_units: number };
  reliability: { verified_successes: number; verified_failures: number; uncertainty: number; evidence_ids: string[] };
  collaboration: { successful: number; failed: number; teams: string[] };
  available: boolean;
}

export interface CollaborationQuery {
  mission_id: string;
  capability_id: string;
  action: string;
  domain: string;
  scope: FiniteScope;
  exclude_brain_ids?: string[];
  max_candidates?: number;
}

export interface MatchPolicy {
  policy_id: string;
  version: string;
  min_reliability: number;
  max_workload_ratio: number;
  max_candidates: number;
  require_scope_containment: boolean;
}

export const DEFAULT_MATCH_POLICY: MatchPolicy = {
  policy_id: 'pol_default_matching',
  version: '1.0.0',
  min_reliability: 0.5,
  max_workload_ratio: 0.9,
  max_candidates: 8,
  require_scope_containment: true,
};

export interface CollaboratorMatch {
  brain_id: string;
  brain_type: BrainTypeV2;
  score: number;
  capability: ParticipantCapability;
  workload_ratio: number;
  reliability: number;
  uncertainty: number;
  collaboration_ratio: number;
  evidence_ids: string[];
  reasons: string[];
}

export interface MatchResult {
  mission_id: string;
  capability_id: string;
  matches: CollaboratorMatch[];
  capability_gaps: string[];
  rejected: { brain_id: string; reason: string }[];
  policy_id: string;
  policy_version: string;
}

function validatePolicy(value: unknown): MatchPolicy {
  const issues: IssueList = [];
  const policy = (expectRecord(issues, value, '$') ? value : {}) as Partial<MatchPolicy>;
  try {
    expectString(issues, policy.policy_id, '$.policy_id');
    expectString(issues, policy.version, '$.version');
    if (typeof policy.version === 'string' && !isVersion(policy.version)) issues.push({ path: '$.version', message: 'must be semver' });
    for (const key of ['min_reliability', 'max_workload_ratio'] as const) {
      const number = policy[key];
      if (typeof number !== 'number' || number < 0 || number > 1) issues.push({ path: `$.${key}`, message: 'must be in [0,1]' });
    }
    if (typeof policy.max_candidates !== 'number' || !Number.isInteger(policy.max_candidates) || policy.max_candidates < 1 || policy.max_candidates > 32) {
      issues.push({ path: '$.max_candidates', message: 'must be an integer in [1,32]' });
    }
    check(issues, typeof policy.require_scope_containment === 'boolean', '$.require_scope_containment', 'must be boolean');
  } finally {
    finish('MatchPolicy', issues);
  }
  return policy as MatchPolicy;
}

function reliabilityOf(participant: Participant): number {
  const successes = participant.reliability.verified_successes;
  const failures = participant.reliability.verified_failures;
  return (successes + 1) / (successes + failures + 2);
}

function collaborationRatio(participant: Participant): number {
  const successes = participant.collaboration.successful;
  const failures = participant.collaboration.failed;
  return (successes + 1) / (successes + failures + 2);
}

function covers(participant: Participant, query: CollaborationQuery): ParticipantCapability | null {
  return (
    participant.capabilities.find(
      (capability) =>
        capability.capability_id === query.capability_id &&
        capability.domain === query.domain &&
        (capability.actions.includes(query.action) || capability.actions.includes('*')),
    ) ?? null
  );
}

/**
 * Deterministic matching. A candidate must declare the capability, be available,
 * pass the workload/reliability floors and (by default) be able to own the
 * requested scope. No Central approval is involved in ordinary discovery.
 */
export function discoverCollaborators(
  query: CollaborationQuery,
  participants: readonly Participant[],
  policyInput: unknown = DEFAULT_MATCH_POLICY,
): MatchResult {
  const policy = validatePolicy(policyInput);
  const issues: IssueList = [];
  expectString(issues, query.mission_id, '$.mission_id');
  expectString(issues, query.capability_id, '$.capability_id');
  expectString(issues, query.action, '$.action');
  expectString(issues, query.domain, '$.domain');
  expectArray(issues, query.scope?.domains, '$.scope.domains', { minLength: 1 });
  finish('CollaborationQuery', issues);
  if (participants.length > 256) throw new Error('too many participants');
  const exclude = new Set(query.exclude_brain_ids ?? []);
  const rejected: { brain_id: string; reason: string }[] = [];
  const matches: CollaboratorMatch[] = [];

  for (const participant of [...participants].sort((left, right) => left.brain_id.localeCompare(right.brain_id))) {
    if (exclude.has(participant.brain_id)) continue;
    if (!participant.available) {
      rejected.push({ brain_id: participant.brain_id, reason: 'unavailable' });
      continue;
    }
    const capability = covers(participant, query);
    if (!capability) {
      rejected.push({ brain_id: participant.brain_id, reason: 'capability_not_advertised' });
      continue;
    }
    if (policy.require_scope_containment) {
      const scope: FiniteScope = {
        domains: [...query.scope.domains],
        mission_ids: [...(query.scope.mission_ids ?? [])],
        team_ids: [...(query.scope.team_ids ?? [])],
        unit_ids: [...(query.scope.unit_ids ?? [])],
      };
      if (!isScopeContained(scope, participant.scope)) {
        rejected.push({ brain_id: participant.brain_id, reason: 'scope_not_contained' });
        continue;
      }
    }
    const workload = participant.workload.max_units <= 0 ? 1 : participant.workload.active_units / participant.workload.max_units;
    if (workload >= policy.max_workload_ratio) {
      rejected.push({ brain_id: participant.brain_id, reason: 'workload_exceeded' });
      continue;
    }
    const reliability = reliabilityOf(participant);
    if (reliability < policy.min_reliability) {
      rejected.push({ brain_id: participant.brain_id, reason: 'reliability_below_floor' });
      continue;
    }
    const collaboration = collaborationRatio(participant);
    const domainBonus = participant.capabilities.some((entry) => entry.domain === query.domain) ? 1 : 0;
    const missionBonus = (participant.scope.mission_ids ?? []).includes(query.mission_id) ? 1 : 0;
    const score =
      reliability * 0.45 +
      (1 - workload) * 0.2 +
      collaboration * 0.15 +
      (1 - participant.reliability.uncertainty) * 0.1 +
      domainBonus * 0.05 +
      missionBonus * 0.05;
    matches.push({
      brain_id: participant.brain_id,
      brain_type: participant.brain_type,
      score: Number(score.toFixed(6)),
      capability,
      workload_ratio: Number(workload.toFixed(6)),
      reliability: Number(reliability.toFixed(6)),
      uncertainty: participant.reliability.uncertainty,
      collaboration_ratio: Number(collaboration.toFixed(6)),
      evidence_ids: [...participant.reliability.evidence_ids].sort(),
      reasons: [
        `declares ${capability.capability_id}.${query.action}`,
        `verified reliability ${reliability.toFixed(2)}`,
        `workload ${(workload * 100).toFixed(0)}%`,
        ...(domainBonus ? ['domain match'] : []),
        ...(missionBonus ? ['mission scope match'] : []),
      ],
    });
  }

  matches.sort((left, right) => right.score - left.score || left.brain_id.localeCompare(right.brain_id));
  const limit = Math.min(query.max_candidates ?? policy.max_candidates, policy.max_candidates);
  const capabilityGaps =
    matches.length === 0
      ? [`no available participant advertises ${query.capability_id}.${query.action} for ${query.domain}`]
      : [];
  return {
    mission_id: query.mission_id,
    capability_id: query.capability_id,
    matches: matches.slice(0, limit),
    capability_gaps: capabilityGaps,
    rejected,
    policy_id: policy.policy_id,
    policy_version: policy.version,
  };
}

export interface CollaborationRequest {
  request_id: string;
  mission_id: string;
  requester_brain_id: string;
  requested_brain_id: string;
  capability_id: string;
  action: string;
  domain: string;
  scope: FiniteScope;
  evidence_requirements: { min_evidence: number; independent: boolean };
  expires_at: string;
  created_at: string;
}

export function validateCollaborationRequest(value: unknown): CollaborationRequest {
  const issues: IssueList = [];
  const request = (expectRecord(issues, value, '$') ? value : {}) as Partial<CollaborationRequest>;
  try {
    for (const key of ['request_id', 'mission_id', 'requester_brain_id', 'requested_brain_id', 'capability_id', 'action', 'domain'] as const) {
      expectString(issues, request[key], `$.${key}`);
    }
    expectArray(issues, (request.scope as FiniteScope | undefined)?.domains, '$.scope.domains', { minLength: 1 });
    expectNonNegativeNumber(issues, request.evidence_requirements?.min_evidence, '$.evidence_requirements.min_evidence');
    check(issues, typeof request.evidence_requirements?.independent === 'boolean', '$.evidence_requirements.independent', 'must be boolean');
    expectIsoTimestamp(issues, request.created_at, '$.created_at');
    expectIsoTimestamp(issues, request.expires_at, '$.expires_at');
  } finally {
    finish('CollaborationRequest', issues);
  }
  return request as CollaborationRequest;
}

/** A match is only a suggestion: the requesting brain still has to send a bound request. */
export function toCollaborationRequest(
  match: CollaboratorMatch,
  input: { request_id: string; mission_id: string; requester_brain_id: string; scope: FiniteScope; created_at: string; ttl_ms: number },
): CollaborationRequest {
  return validateCollaborationRequest({
    request_id: input.request_id,
    mission_id: input.mission_id,
    requester_brain_id: input.requester_brain_id,
    requested_brain_id: match.brain_id,
    capability_id: match.capability.capability_id,
    action: match.capability.actions[0] ?? 'execute',
    domain: match.capability.domain,
    scope: input.scope,
    evidence_requirements: { min_evidence: 1, independent: true },
    created_at: input.created_at,
    expires_at: new Date(Date.parse(input.created_at) + input.ttl_ms).toISOString(),
  });
}

export function participantFromRecord(record: {
  brain_id: string;
  brain_type: BrainTypeV2;
  capabilities: readonly { capability_id: string; domain: string; actions: readonly string[] }[];
  scope: FiniteScope;
  decision_rights: readonly string[];
}, evidence: Participant['reliability'] = { verified_successes: 1, verified_failures: 0, uncertainty: 0.2, evidence_ids: [] }): Participant {
  return {
    brain_id: record.brain_id,
    brain_type: record.brain_type,
    capabilities: record.capabilities.map((capability) => ({
      capability_id: capability.capability_id,
      domain: capability.domain,
      actions: [...capability.actions],
    })),
    scope: {
      domains: [...record.scope.domains],
      mission_ids: [...(record.scope.mission_ids ?? [])],
      team_ids: [...(record.scope.team_ids ?? [])],
      unit_ids: [...(record.scope.unit_ids ?? [])],
    },
    decision_rights: [...record.decision_rights],
    workload: { active_units: 0, max_units: 4 },
    reliability: evidence,
    collaboration: { successful: 0, failed: 0, teams: [] },
    available: true,
  };
}
