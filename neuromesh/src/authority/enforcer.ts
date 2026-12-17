import type { BrainContractV2, BrainTypeV2 } from '../contracts/local-brain.js';
import { validateBrainContractV2 } from '../contracts/local-brain.js';
import { DECISION_RIGHTS } from '../contracts/brain.js';
import type { DecisionRight } from '../contracts/brain.js';
import type { AuthorityArea } from './matrix.js';
import { AUTHORITY_AREAS, isKnownRight, ruleFor, rulesForArea } from './matrix.js';
import type { DelegationGrantContract, DelegationRevocationContract } from './delegation.js';
import { effectiveDelegatedAuthority, evaluateGrant } from './delegation.js';

export const AUTHORITY_OUTCOMES = ['allowed', 'denied', 'requires_arbitration', 'requires_escalation'] as const;
export type AuthorityOutcome = (typeof AUTHORITY_OUTCOMES)[number];

export type AuthorityReasonCode =
  | 'invalid_brain'
  | 'metadata_authority_conflict'
  | 'unknown_authority_area'
  | 'brain_type_not_owner'
  | 'right_not_held'
  | 'out_of_scope'
  | 'cross_domain_requires_arbitration'
  | 'invalid_delegation'
  | 'non_delegable_area'
  | 'invalid_escalation'
  | 'arbitration_requires_central'
  | 'missing_evidence'
  | 'delegated_authority'
  | 'invalid_decision'
  | 'unbound_record'
  | 'brain_identity_mismatch'
  | 'mission_identity_mismatch'
  | 'decision_identity_mismatch'
  | 'area_decision_type_mismatch'
  | 'right_area_mismatch'
  | 'decision_scope_exceeds_target'
  | 'record_outcome_not_allowed'
  | 'grant_mismatch'
  | 'stale_authority_record';

export type AuthorityAction = 'decide' | 'delegate' | 'assign' | 'escalate' | 'arbitrate';

export interface AuthorityTarget {
  domains: string[];
  mission_ids?: string[];
  unit_ids?: string[];
  team_ids?: string[];
}

/** Normalized evaluation target: every dimension is present and finite. */
export interface AuthorityEvaluationTarget {
  domains: string[];
  mission_ids: string[];
  unit_ids: string[];
  team_ids: string[];
}

export function normalizeAuthorityTarget(target: AuthorityTarget): AuthorityEvaluationTarget {
  return {
    domains: [...target.domains],
    mission_ids: [...(target.mission_ids ?? [])],
    unit_ids: [...(target.unit_ids ?? [])],
    team_ids: [...(target.team_ids ?? [])],
  };
}

export interface AuthorityRequest {
  request_id: string;
  brain: BrainContractV2;
  area: AuthorityArea;
  action: AuthorityAction;
  target: AuthorityTarget;
  delegated_via?: string;
  evidence_ids?: string[];
  /** Identity the record must carry to be bound to a BrainDecision. */
  mission_id?: string;
  decision_id?: string;
  now: string;
}

export interface AuthorityReason {
  code: AuthorityReasonCode;
  message: string;
}

export interface AuthorityDecisionRecord {
  request_id: string;
  mission_id: string | null;
  decision_id: string | null;
  area: AuthorityArea;
  brain_id: string;
  brain_type: BrainTypeV2;
  action: AuthorityAction;
  right: DecisionRight | null;
  outcome: AuthorityOutcome;
  reasons: AuthorityReason[];
  decided_at: string;
  /** Normalized evaluation target; every dimension present, empty = empty set. */
  target: AuthorityEvaluationTarget;
  /** Delegation grant the evaluation actually used, if any. */
  grant_id: string | null;
}

export interface AuthorityEnforcerConfig {
  grants?: readonly DelegationGrantContract[];
  revocations?: readonly DelegationRevocationContract[];
  brains?: readonly BrainContractV2[];
}

const METADATA_AUTHORITY_KEYS = [
  'authority',
  'authority_scope',
  'decision_rights',
  'rights',
  'scope',
  'delegation',
  'ownership',
  'grants',
] as const;

/**
 * Metadata may describe a brain; it may never widen what the brain may decide.
 * Anything that looks like a second authority declaration is a conflict.
 */
export function detectMetadataAuthorityEscalation(brain: BrainContractV2): { escalated: boolean; keys: string[] } {
  const extensions = (brain.extensions ?? {}) as Record<string, unknown>;
  const keys = Object.keys(extensions).filter((key) => (METADATA_AUTHORITY_KEYS as readonly string[]).includes(key));
  const capabilities = Array.isArray(extensions.capabilities)
    ? extensions.capabilities.filter((entry): entry is string => typeof entry === 'string')
    : [];
  const rightsInCapabilities = capabilities.filter((entry) => isKnownRight(entry));
  return { escalated: keys.length > 0 || rightsInCapabilities.length > 0, keys: [...keys, ...rightsInCapabilities].sort() };
}

function outside(target: readonly string[] | undefined, owned: readonly string[]): string[] {
  if (!target || target.length === 0) return [];
  return target.filter((entry) => !owned.includes(entry));
}

export class AuthorityEnforcer {
  readonly #grants: readonly DelegationGrantContract[];
  readonly #revocations: readonly DelegationRevocationContract[];
  readonly #brains: readonly BrainContractV2[];

  constructor(config: AuthorityEnforcerConfig = {}) {
    this.#grants = config.grants ?? [];
    this.#revocations = config.revocations ?? [];
    this.#brains = config.brains ?? [];
  }

  check(request: AuthorityRequest): AuthorityDecisionRecord {
    const reasons: AuthorityReason[] = [];
    const base = {
      request_id: request.request_id,
      mission_id: request.mission_id ?? null,
      decision_id: request.decision_id ?? null,
      area: request.area,
      brain_id: request.brain?.brain_id ?? 'unknown',
      brain_type: (request.brain?.type ?? 'central') as BrainTypeV2,
      action: request.action,
      decided_at: request.now,
      target: normalizeAuthorityTarget(request.target),
      grant_id: request.delegated_via ?? null,
    };
    const decide = (outcome: AuthorityOutcome, right: DecisionRight | null = null): AuthorityDecisionRecord => ({
      ...base,
      right,
      outcome,
      reasons,
    });

    let brain: BrainContractV2;
    try {
      brain = validateBrainContractV2(request.brain);
    } catch (error) {
      const issue = (error as { issues?: { path: string; message: string }[] }).issues?.[0];
      reasons.push({ code: 'invalid_brain', message: issue ? `${issue.path}: ${issue.message}` : 'brain contract is invalid' });
      return decide('denied');
    }

    const metadata = detectMetadataAuthorityEscalation(brain);
    if (metadata.escalated) {
      reasons.push({
        code: 'metadata_authority_conflict',
        message: `extensions declare authority (${metadata.keys.join(', ')}); authority comes from contracts, not metadata`,
      });
      return decide('denied');
    }

    if (!(AUTHORITY_AREAS as readonly string[]).includes(request.area)) {
      reasons.push({ code: 'unknown_authority_area', message: `unknown authority area "${request.area}"` });
      return decide('denied');
    }

    if (request.action === 'escalate' && !brain.governance.parent_brain_id) {
      reasons.push({ code: 'invalid_escalation', message: 'this brain has no parent to escalate to' });
      return decide('denied');
    }
    if (request.action === 'arbitrate' && brain.type !== 'central') {
      reasons.push({ code: 'arbitration_requires_central', message: 'only the central brain arbitrates across domains' });
      return decide('requires_escalation');
    }

    const rule = ruleFor(request.area, brain.type);
    if (!rule) {
      const centralOnly = rulesForArea(request.area).every(
        (candidate) => candidate.owners.length === 1 && candidate.owners[0] === 'central',
      );
      reasons.push({
        code: 'brain_type_not_owner',
        message: `a ${brain.type} brain does not own "${request.area}"${centralOnly ? ' (central-only)' : ''}`,
      });
      return decide(brain.type === 'central' || !brain.governance.parent_brain_id ? 'denied' : 'requires_escalation');
    }

    const right = rule.right;
    const delegated = request.delegated_via ? this.#evaluateDelegation(request, brain, right) : null;
    const ownsRight = brain.decision_rights.includes(right);

    let effectiveDomains: readonly string[] = brain.scope.domains;
    if (!ownsRight) {
      const delegatedAuthority = delegated?.grant
        ? { rights: delegated.grant.decision_rights, domains: delegated.grant.scope.domains }
        : this.#effectiveAuthority(brain.brain_id, request.now);
      if (!delegatedAuthority.rights.includes(right)) {
        reasons.push({
          code: 'right_not_held',
          message: `a ${brain.type} brain holds neither "${right}" nor a valid grant for it`,
        });
        return decide('denied', right);
      }
      reasons.push({ code: 'delegated_authority', message: `"${right}" exercised through delegation` });
      effectiveDomains = delegatedAuthority.domains;
    }

    if (!rule.delegable && brain.type !== 'central') {
      reasons.push({ code: 'non_delegable_area', message: `"${request.area}" is never delegated outside the central brain` });
      return decide('denied', right);
    }

    if (delegated && !delegated.valid) {
      for (const message of delegated.reasons) reasons.push({ code: 'invalid_delegation', message });
      return decide('denied', right);
    }

    if (request.area === 'evidence_acceptance' && (request.evidence_ids ?? []).length === 0) {
      reasons.push({ code: 'missing_evidence', message: 'evidence acceptance requires at least one evidence reference' });
      return decide('denied', right);
    }

    if (brain.type !== 'central') {
      const domainViolations = outside(request.target.domains, effectiveDomains);
      const unitViolations = outside(request.target.unit_ids, brain.scope.unit_ids);
      const teamViolations = outside(request.target.team_ids, brain.scope.team_ids);
      if (domainViolations.length > 0 || unitViolations.length > 0 || teamViolations.length > 0) {
        const target = [...domainViolations, ...unitViolations, ...teamViolations].join(', ');
        const touchesOwn = request.target.domains.some((domain) => effectiveDomains.includes(domain));
        if (touchesOwn && request.target.domains.length > 1) {
          reasons.push({
            code: 'cross_domain_requires_arbitration',
            message: `target spans domains outside "${brain.brain_id}": ${target}`,
          });
          return decide('requires_arbitration', right);
        }
        reasons.push({
          code: 'out_of_scope',
          message: `target is outside the ${brain.type} brain scope: ${target}`,
        });
        return decide('requires_escalation', right);
      }
    }

    return decide('allowed', right);
  }

  #evaluateDelegation(
    request: AuthorityRequest,
    brain: BrainContractV2,
    right: DecisionRight,
  ): { valid: boolean; reasons: string[]; grant: DelegationGrantContract | null } {
    const grant = this.#grants.find((candidate) => candidate.grant_id === request.delegated_via);
    const reasons: string[] = [];
    if (!grant) return { valid: false, reasons: [`unknown grant "${request.delegated_via}"`], grant: null };
    if (grant.grantee_brain_id !== brain.brain_id) {
      reasons.push(`grant "${grant.grant_id}" is issued to ${grant.grantee_brain_id}, not ${brain.brain_id}`);
    }
    const evaluation = evaluateGrant(grant, this.#revocations, request.now);
    if (!evaluation.active) reasons.push(...evaluation.reasons);
    if (!grant.decision_rights.includes(right)) {
      reasons.push(`grant "${grant.grant_id}" does not cover "${right}"`);
    }
    const outsideGrant = outside(request.target.domains, grant.scope.domains);
    if (outsideGrant.length > 0) {
      reasons.push(`target domains outside grant scope: ${outsideGrant.join(', ')}`);
    }
    const authority = effectiveDelegatedAuthority(brain.brain_id, {
      brains: this.#brains,
      grants: this.#grants,
      revocations: this.#revocations,
      now: request.now,
    });
    if (authority.issues.length > 0) reasons.push(...authority.issues);
    return { valid: reasons.length === 0, reasons, grant };
  }

  #effectiveAuthority(brainId: string, now: string): { rights: string[]; domains: string[] } {
    if (this.#grants.length === 0) return { rights: [], domains: [] };
    const authority = effectiveDelegatedAuthority(brainId, {
      brains: this.#brains,
      grants: this.#grants,
      revocations: this.#revocations,
      now,
    });
    const domains = [...new Set(Object.values(authority.domains_by_right).flat())];
    return { rights: authority.rights, domains };
  }
}
