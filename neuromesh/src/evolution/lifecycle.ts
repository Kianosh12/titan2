/**
 * Stage 5 P2 — the evolution aggregate.
 *
 * One state machine for evolution, built on the accepted learning lifecycle
 * rather than beside it: the states below are the mission-scale path, and the
 * authorization gate is `learning/governance.ts` (grant shape, protected
 * targets). Learning still owns "may this brain adapt?"; evolution owns "may the
 * organization change?", and both refuse to act without a dated human grant.
 *
 * The aggregate is in-memory and pure except for digesting identifiers: the
 * store persists what it emits.
 */
import { digestOf, canonicalJson } from '../durable/canonical.js';
import { assertGovernanceGrant, isProtectedTarget, type GovernanceGrant } from '../learning/governance.js';
import {
  EVOLUTION_TRANSITIONS,
  canTransition,
  isEvolutionState,
  isStructuralProposal,
  type EvolutionActor,
  type EvolutionDecision,
  type EvolutionEvidenceRef,
  type EvolutionLineage,
  type EvolutionProposal,
  type EvolutionState,
  type EvolutionTransition,
} from './contracts.js';

export type EvolutionErrorCode =
  | 'invalid_request'
  | 'invalid_transition'
  | 'authorization_required'
  | 'governance_violation'
  | 'structural_activation_blocked'
  | 'activation_disabled'
  | 'parent_version_conflict';

export class EvolutionError extends Error {
  constructor(
    readonly code: EvolutionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'EvolutionError';
  }
}

/** Targets a proposal may never touch, whoever produced it. */
const FORBIDDEN_TARGETS: readonly string[] = [
  'governance',
  'security_policy',
  'authority',
  'permissions',
  'ownership',
  'approval',
  'agent_lite',
];

export function assertProposalTargetAllowed(path: string): void {
  const normalized = path.toLowerCase();
  if (FORBIDDEN_TARGETS.some((target) => normalized.includes(target)) || isProtectedTarget(normalized)) {
    throw new EvolutionError('governance_violation', `a proposal may not modify "${path}": it is outside the evolution boundary`);
  }
}

/**
 * The one place that decides whether an evolution transition may be authorized.
 * A system or policy actor can never authorize; only a human actor carrying a
 * dated `activation` grant inside the proposal's own scope can.
 */
export function classifyAuthorization(input: {
  proposal: Pick<EvolutionProposal, 'requires_human_authorization' | 'structural_diff' | 'risk'>;
  decision: EvolutionDecision;
}): { allowed: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (input.proposal.requires_human_authorization !== true) {
    reasons.push('proposal does not declare that it requires human authorization');
  }
  if (input.decision.actor.kind !== 'human') {
    reasons.push(`actor "${input.decision.actor.id}" is ${input.decision.actor.kind}; only a human may authorize`);
  }
  if (!input.decision.actor.id) reasons.push('the authorizing actor is unnamed');
  if (input.decision.decision !== 'authorize') reasons.push('the recorded decision is not an authorization');
  let grant: GovernanceGrant | null = input.decision.grant;
  if (!grant) reasons.push('no governance grant accompanies the decision');
  if (grant) {
    try {
      assertGovernanceGrant(grant, 'activation');
    } catch (error) {
      reasons.push(error instanceof Error ? error.message : 'invalid governance grant');
      grant = null;
    }
    if (grant && grant.scope !== 'activation') reasons.push(`grant scope "${grant.scope}" cannot authorize activation`);
  }
  if (!input.decision.reason.trim()) reasons.push('the decision carries no reason');
  return { allowed: reasons.length === 0, reasons };
}

export interface TransitionRequest {
  to: EvolutionState;
  actor: EvolutionActor;
  at: string;
  reason: string;
  evidence?: readonly EvolutionEvidenceRef[];
  decision?: EvolutionDecision | null;
}

/**
 * A proposal's lifecycle: the current proposal plus its recorded transitions.
 * Every step checks the transition table and, where the step is a gate, the
 * governance rule that guards it.
 */
export class EvolutionAggregate {
  #proposal: EvolutionProposal;
  #transitions: EvolutionTransition[] = [];
  #decisions: EvolutionDecision[] = [];
  #supersedes: string | null = null;

  private constructor(proposal: EvolutionProposal) {
    this.#proposal = proposal;
  }

  static open(proposal: EvolutionProposal, input?: { supersedes?: string | null }): EvolutionAggregate {
    const aggregate = new EvolutionAggregate(proposal);
    aggregate.#supersedes = input?.supersedes ?? null;
    return aggregate;
  }

  get proposal(): EvolutionProposal {
    return this.#proposal;
  }

  get state(): EvolutionState {
    return this.#proposal.state;
  }

  get transitions(): readonly EvolutionTransition[] {
    return this.#transitions;
  }

  /** Replay a persisted transition (restart), validating it like a live one. */
  replay(transition: EvolutionTransition): void {
    if (transition.proposal_id !== this.#proposal.proposal_id) {
      throw new EvolutionError('invalid_request', 'transition belongs to another proposal');
    }
    if (transition.from !== this.#proposal.state) {
      throw new EvolutionError('invalid_transition', `stored transition leaves "${transition.from}" but the proposal is "${this.#proposal.state}"`);
    }
    if (!canTransition(transition.from, transition.to)) {
      throw new EvolutionError('invalid_transition', `"${transition.from}" cannot become "${transition.to}"`);
    }
    this.#transitions.push(transition);
    this.#proposal = { ...this.#proposal, state: transition.to };
  }

  recordDecision(decision: EvolutionDecision): void {
    if (decision.proposal_id !== this.#proposal.proposal_id) {
      throw new EvolutionError('invalid_request', 'decision belongs to another proposal');
    }
    this.#decisions.push(decision);
  }

  /**
   * The only writer of state. Gates:
   *
   * - the transition must exist in the table;
   * - `awaiting_authorization → authorized` needs a human grant and a reason;
   * - `authorized → activated` needs a policy that permits activation, and a
   *   structural change can never be activated by this plane.
   */
  async transition(
    request: TransitionRequest,
    policy: { allow_activation: boolean; allow_structural_activation: boolean },
  ): Promise<EvolutionTransition> {
    const from = this.#proposal.state;
    const to = request.to;
    if (!isEvolutionState(to)) throw new EvolutionError('invalid_request', `"${String(to)}" is not an evolution state`);
    if (!canTransition(from, to)) {
      throw new EvolutionError('invalid_transition', `"${from}" cannot become "${to}"`);
    }
    if (!request.reason.trim()) throw new EvolutionError('invalid_request', 'every transition needs a reason');
    if (Number.isNaN(Date.parse(request.at))) throw new EvolutionError('invalid_request', 'every transition needs a timestamp');

    if (to === 'authorized') {
      const decision = request.decision;
      if (!decision) {
        throw new EvolutionError('authorization_required', 'authorization needs a recorded decision');
      }
      if (decision.decision !== 'authorize') {
        throw new EvolutionError('authorization_required', `decision is "${decision.decision}", not an authorization`);
      }
      const verdict = classifyAuthorization({ proposal: this.#proposal, decision });
      if (!verdict.allowed) {
        throw new EvolutionError('authorization_required', verdict.reasons.join('; '));
      }
      this.#decisions.push(decision);
    }

    if (to === 'activated') {
      if (isStructuralProposal(this.#proposal) && !policy.allow_structural_activation) {
        throw new EvolutionError(
          'structural_activation_blocked',
          'structural organization changes are not activated by the evolution plane; they need a governed change',
        );
      }
      if (!policy.allow_activation) {
        throw new EvolutionError('activation_disabled', 'the active evolution policy does not permit activation');
      }
    }

    if (this.#proposal.state === 'authorized' && to === 'activated' && this.#decisions.length === 0) {
      throw new EvolutionError('authorization_required', 'activation needs the authorization decision that preceded it');
    }

    const evidence = request.evidence ?? [];
    const transition: EvolutionTransition = {
      transition_id: await evolutionId('evt', {
        proposal_id: this.#proposal.proposal_id,
        proposal_version: this.#proposal.version,
        from,
        to,
        at: request.at,
        actor: request.actor,
        reason: request.reason,
      }),
      proposal_id: this.#proposal.proposal_id,
      proposal_version: this.#proposal.version,
      from,
      to,
      actor: request.actor,
      at: request.at,
      reason: request.reason,
      evidence: [...evidence],
      parent_organization_version: this.#proposal.parent_organization_version,
    };
    this.#transitions.push(transition);
    this.#proposal = { ...this.#proposal, state: to, updated_at: request.at };
    return transition;
  }

  /** The audit view: everything that led here, still attached to the proposal. */
  lineage(input: { observation_ids?: readonly string[]; superseded_by?: string | null } = {}): EvolutionLineage {
    return {
      proposal_id: this.#proposal.proposal_id,
      diagnosis_id: this.#proposal.diagnosis_id,
      parent_organization_version: this.#proposal.parent_organization_version,
      supersedes: this.#supersedes,
      superseded_by: input?.superseded_by ?? null,
      observation_ids: [...(input?.observation_ids ?? [])],
      transitions: [...this.#transitions],
      decisions: [...this.#decisions],
      state: this.#proposal.state,
    };
  }
}

/** Deterministic identifiers: the same content at the same moment is one id. */
export async function evolutionId(prefix: string, payload: unknown): Promise<string> {
  const digest = await digestOf(canonicalJson(payload));
  return `${prefix}_${digest.slice(0, 32)}`;
}

/**
 * A proposal whose parent is not the organization it was computed against is
 * stale: applying it would silently rewrite a different organization.
 */
export function assertParentOrganizationVersion(proposal: Pick<EvolutionProposal, 'parent_organization_version'>, expected: string): void {
  if (proposal.parent_organization_version !== expected) {
    throw new EvolutionError(
      'parent_version_conflict',
      `proposal was derived from ${proposal.parent_organization_version}, not ${expected}`,
    );
  }
}

export { EVOLUTION_TRANSITIONS };
