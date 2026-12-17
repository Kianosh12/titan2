/**
 * Stage 5 P2 — the evolution control plane.
 *
 * It composes the Library pieces over the existing D1 database and the accepted
 * Stage 5 P1 organization resolution. It is a seam, not a runtime: the plane
 * never schedules work, never calls a model and never writes the active
 * organization pointer.
 *
 * The whole point of the plane is that its strongest possible outcome is a
 * recorded human decision. Activation is refused by policy in P2.
 */
import {
  EVOLUTION_POLICY_V1,
  EvolutionAggregate,
  EvolutionError,
  assertParentOrganizationVersion,
  compareProposals,
  deriveCostGrowth,
  deriveObservations,
  diagnose as diagnoseObservations,
  evaluateProposal,
  evolutionId,
  generateProposals,
  validateCandidateOrganization,
  type CandidateOrganization,
  type CandidateValidation,
  type EvolutionDecision,
  type EvolutionDiagnosis,
  type EvolutionEvidenceRef,
  type EvolutionProposal,
  type EvolutionState,
  type EvolutionTransition,
  type ProposalComparison,
  type ProposalEvaluation,
} from '../../../../neuromesh/src/evolution/index.js';
import { TEAMS } from '../../../../neuromesh/src/engineering-org/teams.js';
import { ACTIVATION_POLICY_V1 } from '../../../../neuromesh/src/activation/index.js';
import {
  ORGANIZATION_VERSION_SCHEMA,
  organizationDigest,
  organizationVersionId,
} from '../../../../neuromesh/src/organization/version.js';
import { OrganizationVersionStore } from './organization-version.js';
import { readMissionEvidence } from './evolution-evidence.js';
import { EvolutionStore, type D1DatabaseLike } from './evolution-store.js';

export interface EvolutionPlaneDeps {
  db: D1DatabaseLike;
  now?: () => string;
}

interface ActiveParent {
  version_id: string;
  revision: number;
  payload: unknown;
}

export type PlaneFailure =
  | { status: 'unavailable'; code: 'migration_not_applied'; message: string }
  | { status: 'not_found'; message: string }
  | { status: 'invalid_request'; message: string }
  | { status: 'conflict'; message: string }
  | { status: 'authorization_required'; message: string }
  | { status: 'revision_conflict'; message: string; current_revision: number };

export type PlaneResult<T> = { status: 'ok'; value: T } | PlaneFailure;

/**
 * The canonical organization as a version document. It is derived from the
 * canonical shape and the authored team domains; it is not a second catalog and
 * never replaces the active version.
 */
function canonicalDocument(): unknown {
  return {
    units: [{ unit_id: 'unit_canonical', teams: TEAMS.map((team) => ({ domain: team.domain })) }],
  };
}

export class EvolutionPlane {
  readonly store: EvolutionStore;
  readonly #now: () => string;

  constructor(deps: EvolutionPlaneDeps) {
    this.store = new EvolutionStore(deps.db);
    this.#now = deps.now ?? (() => new Date().toISOString());
  }

  /** The active organization, read-only: the parent every proposal is derived from. */
  async activeParent(): Promise<ActiveParent> {
    const resolution = await new OrganizationVersionStore(this.store.db as unknown as D1Database).resolve();
    const row = await this.store.db
      .prepare(`SELECT v.payload AS payload
        FROM neuromesh_organization_active a
        JOIN neuromesh_organization_versions v ON v.version_id = a.version_id
        WHERE a.id = 1`)
      .bind()
      .first<{ payload: string }>();
    const version = resolution.version;
    if (row && version.revision > 0) {
      let payload: unknown = canonicalDocument();
      try {
        payload = JSON.parse(row.payload) as unknown;
      } catch {
        payload = canonicalDocument();
      }
      return { version_id: version.version_id, revision: version.revision, payload };
    }
    return { version_id: version.version_id, revision: version.revision, payload: canonicalDocument() };
  }

  /**
   * Observe the missions' persisted tasks and diagnose them.
   *
   * Diagnoses are stored whether they are confirmed or not: an
   * `insufficient_data` diagnosis is a finding about the evidence, and it
   * produces no proposal.
   */
  async diagnoseNow(input: { mission_ids?: readonly string[]; limit?: number } = {}): Promise<PlaneResult<{
    observations: number;
    diagnoses: EvolutionDiagnosis[];
    stored: number;
  }>> {
    if (!(await this.store.available())) {
      return { status: 'unavailable', code: 'migration_not_applied', message: 'migration 0013 has not been applied to this database' };
    }
    const records = await readMissionEvidence(this.store.db, { mission_ids: input.mission_ids, limit: input.limit });
    const observations = [...deriveObservations(records), ...deriveCostGrowth(records)];
    const diagnoses = await diagnoseObservations(observations, { policy: EVOLUTION_POLICY_V1, diagnosed_at: this.#now() });
    let stored = 0;
    for (const diagnosis of diagnoses) {
      const outcome = await this.store.saveDiagnosis(diagnosis);
      if (outcome.status === 'ok') stored += 1;
    }
    return { status: 'ok', value: { observations: observations.length, diagnoses, stored } };
  }

  /**
   * Generate the competing proposals for a stored diagnosis, evaluate them
   * against a candidate organization version derived from the parent, compare
   * them, and persist all of it. The active organization is not touched.
   */
  async proposeNow(diagnosisId: string): Promise<PlaneResult<{
    proposals: EvolutionProposal[];
    evaluations: ProposalEvaluation[];
    comparison: ProposalComparison;
    superseded: string[];
  }>> {
    if (!(await this.store.available())) {
      return { status: 'unavailable', code: 'migration_not_applied', message: 'migration 0013 has not been applied to this database' };
    }
    const diagnosis = await this.store.getDiagnosis(diagnosisId);
    if (!diagnosis) return { status: 'not_found', message: `no diagnosis "${diagnosisId}"` };
    if (diagnosis.status !== 'confirmed') {
      return { status: 'invalid_request', message: `diagnosis "${diagnosisId}" is ${diagnosis.status}; no proposal may be built on it` };
    }

    const parent = await this.activeParent();
    const now = this.#now();
    const proposals = await generateProposals(diagnosis, {
      parentOrganizationVersion: parent.version_id,
      now,
      team: diagnosis.subject.kind === 'team' ? diagnosis.subject.id : null,
    });
    if (proposals.length === 0) {
      return { status: 'invalid_request', message: 'the diagnosis produced no candidate' };
    }

    const candidate = await this.candidateFor(parent);
    const validation = await validateCandidateOrganization(candidate, parent.version_id);
    const evaluations: ProposalEvaluation[] = [];
    const stored: EvolutionProposal[] = [];
    for (const proposal of proposals) {
      assertParentOrganizationVersion(proposal, parent.version_id);
      const recorded = await this.store.recordProposal(proposal, parent.version_id);
      if (recorded.status === 'parent_version_conflict') {
        return { status: 'conflict', message: `proposal parent "${recorded.actual}" is not the active "${recorded.expected}"` };
      }
      if (recorded.status !== 'ok' && recorded.status !== 'duplicate') {
        return { status: 'conflict', message: `proposal "${proposal.proposal_id}" could not be recorded (${recorded.status})` };
      }
      const effective = recorded.status === 'ok' ? proposal : recorded.value;
      stored.push(effective);
      evaluations.push(evaluateProposal({ proposal: effective, diagnosis, candidate: validation, evaluated_at: now }));
    }

    const comparison = compareProposals({ diagnosis, evaluations, compared_at: now });
    await this.store.saveComparison(comparison);
    const keep = stored.map((proposal) => proposal.proposal_id);
    const superseded = await this.store.supersedeOpen(
      diagnosisId,
      keep,
      { at: now, reason: (proposal) => `superseded by ${comparison.recommended_proposal_id ?? 'a newer proposal set'}` },
    );
    return { status: 'ok', value: { proposals: stored, evaluations, comparison, superseded: superseded.superseded } };
  }

  /**
   * The candidate organization version this evaluation judges: the parent's own
   * document at the next revision. A non-structural proposal changes no
   * organization document, which is exactly what makes it evaluable here.
   */
  private async candidateFor(parent: ActiveParent): Promise<CandidateOrganization> {
    const digest = await organizationDigest(parent.payload);
    const revision = parent.revision + 1;
    return {
      version_id: await organizationVersionId({ revision, source: 'persisted', digest }),
      revision,
      schema_version: ORGANIZATION_VERSION_SCHEMA,
      digest,
      parent_version_id: parent.version_id,
      payload: parent.payload,
    };
  }

  async listProposals(diagnosisId?: string): Promise<PlaneResult<EvolutionProposal[]>> {
    if (!(await this.store.available())) {
      return { status: 'unavailable', code: 'migration_not_applied', message: 'migration 0013 has not been applied to this database' };
    }
    return { status: 'ok', value: await this.store.listProposals({ diagnosis_id: diagnosisId }) };
  }

  async proposalView(proposalId: string): Promise<PlaneResult<{
    proposal: EvolutionProposal;
    transitions: EvolutionTransition[];
    decisions: EvolutionDecision[];
    lineage: Awaited<ReturnType<EvolutionStore['lineage']>>;
  }>> {
    if (!(await this.store.available())) {
      return { status: 'unavailable', code: 'migration_not_applied', message: 'migration 0013 has not been applied to this database' };
    }
    const proposal = await this.store.getProposal(proposalId);
    if (!proposal) return { status: 'not_found', message: `no proposal "${proposalId}"` };
    const [transitions, decisions, lineage] = await Promise.all([
      this.store.listTransitions(proposalId),
      this.store.listDecisions(proposalId),
      this.store.lineage(proposalId),
    ]);
    return { status: 'ok', value: { proposal, transitions, decisions, lineage } };
  }

  /**
   * Record a decision and, when it is an authorization, advance the proposal.
   * Only a human actor with a dated activation grant can do this; a system actor
   * is refused by the aggregate, not by this method.
   */
  async decideNow(proposalId: string, input: {
    decision: 'authorize' | 'reject' | 'defer';
    actor: { kind: 'human' | 'system' | 'policy'; id: string };
    grant?: EvolutionDecision['grant'];
    reason: string;
  }): Promise<PlaneResult<{ proposal: EvolutionProposal; decision: EvolutionDecision; transition: EvolutionTransition }>> {
    if (!(await this.store.available())) {
      return { status: 'unavailable', code: 'migration_not_applied', message: 'migration 0013 has not been applied to this database' };
    }
    const proposal = await this.store.getProposal(proposalId);
    if (!proposal) return { status: 'not_found', message: `no proposal "${proposalId}"` };
    const at = this.#now();
    const decision: EvolutionDecision = {
      decision_id: await evolutionId('dec', { proposal_id: proposalId, decision: input.decision, actor: input.actor, at }),
      proposal_id: proposalId,
      proposal_version: proposal.version,
      decision: input.decision,
      actor: input.actor,
      grant: input.grant ?? null,
      reason: input.reason,
      evidence: [...proposal.evidence],
      decided_at: at,
    };
    if (input.decision !== 'authorize') {
      const moved = await this.moveTo(proposal, 'rejected', { kind: input.actor.kind, id: input.actor.id }, input.reason, null);
      if (moved.status !== 'ok') return moved;
      await this.store.recordDecision(decision);
      return { status: 'ok', value: { proposal: moved.value.proposal, decision, transition: moved.value.transition } };
    }
    const moved = await this.moveTo(proposal, 'authorized', { kind: input.actor.kind, id: input.actor.id }, input.reason, decision);
    if (moved.status !== 'ok') return moved;
    await this.store.recordDecision(decision);
    return { status: 'ok', value: { proposal: moved.value.proposal, decision, transition: moved.value.transition } };
  }

  /** Any other lifecycle step, with the same gates as the Library aggregate. */
  async transitionNow(proposalId: string, input: {
    to: EvolutionState;
    actor: { kind: 'human' | 'system' | 'policy'; id: string };
    reason: string;
    evidence?: readonly EvolutionEvidenceRef[];
  }): Promise<PlaneResult<{ proposal: EvolutionProposal; transition: EvolutionTransition }>> {
    if (!(await this.store.available())) {
      return { status: 'unavailable', code: 'migration_not_applied', message: 'migration 0013 has not been applied to this database' };
    }
    const proposal = await this.store.getProposal(proposalId);
    if (!proposal) return { status: 'not_found', message: `no proposal "${proposalId}"` };
    return this.moveTo(proposal, input.to, input.actor, input.reason, null, input.evidence);
  }

  /**
   * The one path from `authorized` to `activated`, added for P4.
   *
   * It differs from `transitionNow` in two ways only: it passes the P4 policy
   * (which permits a non-structural activation) and it replays the stored
   * decisions into the aggregate, so the aggregate's "activation needs the
   * authorization decision that preceded it" gate is satisfied by the recorded
   * human decision, not by a caller's claim. P2's own methods and its default
   * policy are untouched.
   */
  async activateNow(proposalId: string, input: {
    actor: { kind: 'human' | 'system' | 'policy'; id: string };
    reason: string;
    evidence?: readonly EvolutionEvidenceRef[];
  }): Promise<PlaneResult<{ proposal: EvolutionProposal; transition: EvolutionTransition }>> {
    if (!(await this.store.available())) {
      return { status: 'unavailable', code: 'migration_not_applied', message: 'migration 0013 has not been applied to this database' };
    }
    const proposal = await this.store.getProposal(proposalId);
    if (!proposal) return { status: 'not_found', message: `no proposal "${proposalId}"` };
    const decisions = await this.store.listDecisions(proposalId);
    return this.moveTo(
      proposal,
      'activated',
      input.actor,
      input.reason,
      null,
      input.evidence,
      ACTIVATION_POLICY_V1,
      decisions,
    );
  }

  private async moveTo(
    proposal: EvolutionProposal,
    to: EvolutionState,
    actor: EvolutionTransition['actor'],
    reason: string,
    decision: EvolutionDecision | null,
    evidence?: readonly EvolutionEvidenceRef[],
    policy: { allow_activation: boolean; allow_structural_activation: boolean } = EVOLUTION_POLICY_V1,
    replay: readonly EvolutionDecision[] = [],
  ): Promise<PlaneResult<{ proposal: EvolutionProposal; transition: EvolutionTransition }>> {
    const aggregate = EvolutionAggregate.open(proposal);
    for (const stored of replay) aggregate.recordDecision(stored);
    if (decision) aggregate.recordDecision(decision);
    let transition: EvolutionTransition;
    try {
      transition = await aggregate.transition(
        {
          to,
          actor,
          at: this.#now(),
          reason,
          evidence: evidence ?? proposal.evidence,
          decision,
        },
        policy,
      );
    } catch (error) {
      if (!(error instanceof EvolutionError)) throw error;
      if (error.code === 'authorization_required' || error.code === 'governance_violation') {
        return { status: 'authorization_required', message: error.message };
      }
      if (error.code === 'structural_activation_blocked' || error.code === 'activation_disabled') {
        return { status: 'authorization_required', message: error.message };
      }
      if (error.code === 'invalid_transition') return { status: 'conflict', message: error.message };
      return { status: 'invalid_request', message: error.message };
    }
    const appended = await this.store.appendTransition(proposal, transition, proposal.revision);
    if (appended.status === 'revision_conflict') {
      return {
        status: 'revision_conflict',
        message: `proposal moved to "${appended.current_state}" at revision ${appended.current_revision}`,
        current_revision: appended.current_revision,
      };
    }
    if (appended.status === 'parent_version_conflict') {
      return { status: 'conflict', message: 'the proposal was derived from another organization' };
    }
    if (appended.status !== 'ok' && appended.status !== 'duplicate') {
      return { status: 'invalid_request', message: `transition "${transition.transition_id}" was not recorded (${appended.status})` };
    }
    const updated = (await this.store.getProposal(proposal.proposal_id)) ?? aggregate.proposal;
    return { status: 'ok', value: { proposal: updated, transition: appended.value } };
  }

  /**
   * Evaluate a *supplied* candidate organization document against the active
   * parent, without activating anything. This is the seam a later stage uses to
   * judge a real proposed organization.
   */
  async evaluateCandidate(input: {
    revision: number;
    payload: unknown;
    schema_version?: number;
    version_id?: string;
    digest?: string;
    parent_organization_version?: string;
  }): Promise<PlaneResult<CandidateValidation>> {
    const parent = await this.activeParent();
    if (!Number.isInteger(input.revision) || input.revision < 0) {
      return { status: 'invalid_request', message: 'revision must be a non-negative integer' };
    }
    const digest = input.digest ?? await organizationDigest(input.payload);
    const candidate: CandidateOrganization = {
      version_id: input.version_id ?? await organizationVersionId({ revision: input.revision, source: 'persisted', digest }),
      revision: input.revision,
      schema_version: input.schema_version ?? ORGANIZATION_VERSION_SCHEMA,
      digest,
      parent_version_id: input.parent_organization_version ?? parent.version_id,
      payload: input.payload,
    };
    const validation = await validateCandidateOrganization(candidate, parent.version_id);
    return { status: 'ok', value: validation };
  }
}
