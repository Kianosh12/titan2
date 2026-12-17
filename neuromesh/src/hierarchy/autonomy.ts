/**
 * Local autonomy routing (Phase 3 §3, §4, scenario P).
 *
 * The Central Brain is the governance authority, not a mandatory approving
 * bottleneck. A decision is handled locally when the area is routine, the
 * impact is local and reversible, the team holds the right through M2.1 and the
 * local budget is not exhausted. Everything else is routed up with a reason.
 */
import type { AuthorityArea } from '../authority/matrix.js';
import { AUTHORITY_AREAS } from '../authority/matrix.js';
import type { AuthorityEnforcer, AuthorityRequest, AuthorityDecisionRecord } from '../authority/enforcer.js';
import type { DecisionRight } from '../contracts/brain.js';
import { HierarchyError } from './errors.js';

export const IMPACT_CLASSES = ['routine', 'significant', 'global'] as const;
export type ImpactClass = (typeof IMPACT_CLASSES)[number];

export const DECISION_DISPOSITIONS = ['local', 'negotiate', 'central'] as const;
export type DecisionDisposition = (typeof DECISION_DISPOSITIONS)[number];

export interface AutonomyPolicy {
  policy_id: string;
  version: string;
  routine_areas: AuthorityArea[];
  always_central_areas: AuthorityArea[];
  max_local_decisions: number;
  max_local_cost: number;
  escalate_irreversible: boolean;
}

export const DEFAULT_AUTONOMY_POLICY: AutonomyPolicy = {
  policy_id: 'pol_default_autonomy',
  version: '1.0.0',
  routine_areas: ['local_planning', 'task_decomposition', 'delegation', 'agent_assignment', 'local_execution_authorization', 'evidence_acceptance'],
  always_central_areas: [
    'mission_governance',
    'mission_evaluation',
    'department_formation',
    'global_resource_arbitration',
    'cross_domain_coordination',
    'policy_enforcement',
    'escalation_handling',
  ],
  max_local_decisions: 64,
  max_local_cost: 1000,
  escalate_irreversible: true,
};

export interface DecisionRequest {
  decision_id: string;
  mission_id: string;
  brain_id: string;
  area: AuthorityArea;
  right: DecisionRight;
  target: { domains: string[]; mission_ids?: string[]; team_ids?: string[]; unit_ids?: string[] };
  impact: ImpactClass;
  reversible: boolean;
  estimated_cost: number;
  conflict_kind: string | null;
}

export interface AutonomyUsage {
  decisions: number;
  cost: number;
}

export interface DecisionRoute {
  decision_id: string;
  disposition: DecisionDisposition;
  central_required: boolean;
  reasons: string[];
  authority: AuthorityDecisionRecord | null;
  budget_remaining: AutonomyUsage;
}

export interface LocalDecisionRecord {
  decision_id: string;
  mission_id: string;
  brain_id: string;
  area: AuthorityArea;
  right: DecisionRight;
  disposition: DecisionDisposition;
  central_invoked: boolean;
  reasons: string[];
  recorded_at: string;
}

export function emptyAutonomyUsage(): AutonomyUsage {
  return { decisions: 0, cost: 0 };
}

export function routeDecision(
  request: DecisionRequest,
  policy: AutonomyPolicy,
  enforcer: AuthorityEnforcer,
  requestContext: Omit<AuthorityRequest, 'request_id' | 'brain' | 'area' | 'action' | 'target' | 'now'> & {
    brain: AuthorityRequest['brain'];
    now: string;
  },
  usage: AutonomyUsage = emptyAutonomyUsage(),
): DecisionRoute {
  if (!AUTHORITY_AREAS.includes(request.area)) {
    throw new HierarchyError('invalid_contract', `unknown authority area ${request.area}`);
  }
  const reasons: string[] = [];
  const authority = enforcer.check({
    request_id: request.decision_id,
    brain: requestContext.brain,
    area: request.area,
    action: 'decide',
    target: request.target,
    ...(requestContext.delegated_via ? { delegated_via: requestContext.delegated_via } : {}),
    ...(requestContext.evidence_ids ? { evidence_ids: requestContext.evidence_ids } : {}),
    mission_id: request.mission_id,
    now: requestContext.now,
  });

  const budgetRemaining: AutonomyUsage = {
    decisions: Math.max(0, policy.max_local_decisions - usage.decisions),
    cost: Math.max(0, policy.max_local_cost - usage.cost),
  };
  const central = (why: string[]): DecisionRoute => ({
    decision_id: request.decision_id,
    disposition: 'central',
    central_required: true,
    reasons: why,
    authority,
    budget_remaining: budgetRemaining,
  });

  if (policy.always_central_areas.includes(request.area)) {
    return central([`area "${request.area}" is reserved to the Central Brain`]);
  }
  if (!policy.routine_areas.includes(request.area)) {
    return central([`area "${request.area}" is not on the routine list`]);
  }
  if (request.impact === 'global') return central(['global impact requires Central Brain arbitration']);
  if (request.conflict_kind !== null) {
    if (request.impact === 'significant') return central(['a significant conflict needs Central Brain resolution']);
    return {
      decision_id: request.decision_id,
      disposition: 'negotiate',
      central_required: false,
      reasons: [`conflict "${request.conflict_kind}" can be negotiated between the affected teams`],
      authority,
      budget_remaining: budgetRemaining,
    };
  }
  if (request.impact === 'significant' && authority.outcome !== 'allowed') {
    return central([`authority outcome ${authority.outcome} for a significant decision`]);
  }
  if (policy.escalate_irreversible && !request.reversible && request.impact !== 'routine') {
    return central(['an irreversible non-routine decision must be approved centrally']);
  }
  if (authority.outcome !== 'allowed') {
    if (authority.outcome === 'requires_arbitration' || authority.outcome === 'requires_escalation') {
      return central(authority.reasons.map((reason) => `${reason.code}: ${reason.message}`));
    }
    return central([`authority denied locally: ${authority.reasons.map((reason) => reason.code).join(', ') || 'denied'}`]);
  }
  if (request.estimated_cost > budgetRemaining.cost) {
    return central([`local cost budget exhausted (${usage.cost}/${policy.max_local_cost})`]);
  }
  if (budgetRemaining.decisions === 0) return central(['local decision budget exhausted']);
  reasons.push('routine local decision inside the team grant');
  return {
    decision_id: request.decision_id,
    disposition: 'local',
    central_required: false,
    reasons,
    authority,
    budget_remaining: budgetRemaining,
  };
}

export function consumeBudget(usage: AutonomyUsage, request: DecisionRequest): AutonomyUsage {
  return { decisions: usage.decisions + 1, cost: usage.cost + request.estimated_cost };
}

/** Bounded, append-only record of decisions taken without the Central Brain. */
export class LocalDecisionLedger {
  readonly #entries: LocalDecisionRecord[] = [];
  readonly #maxEntries: number;

  constructor(options: { max_entries?: number } = {}) {
    this.#maxEntries = options.max_entries ?? 512;
  }

  record(route: DecisionRoute, request: DecisionRequest, at: string): LocalDecisionRecord {
    const entry: LocalDecisionRecord = {
      decision_id: request.decision_id,
      mission_id: request.mission_id,
      brain_id: request.brain_id,
      area: request.area,
      right: request.right,
      disposition: route.disposition,
      central_invoked: route.central_required,
      reasons: [...route.reasons],
      recorded_at: at,
    };
    this.#entries.push(entry);
    if (this.#entries.length > this.#maxEntries) this.#entries.shift();
    return { ...entry };
  }

  all(): LocalDecisionRecord[] {
    return this.#entries.map((entry) => ({ ...entry, reasons: [...entry.reasons] }));
  }

  count(disposition?: DecisionDisposition): number {
    if (!disposition) return this.#entries.length;
    return this.#entries.filter((entry) => entry.disposition === disposition).length;
  }

  centralInvocations(): number {
    return this.#entries.filter((entry) => entry.central_invoked).length;
  }
}
