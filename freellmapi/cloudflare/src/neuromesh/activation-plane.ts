/**
 * Stage 5 P4 — the controlled activation plane.
 *
 * It composes the P4 Library gates over the accepted P1 resolution, the P2
 * evolution plane and the P3 simulation plane. It is the only P4 writer of the
 * active organization pointer, and it writes it through one guarded batch in
 * `ActivationStore.activate`.
 *
 * Ordering is deliberate:
 * 1. eligibility is checked from stored evidence (no writes);
 * 2. the request and its plan are persisted as `pending`;
 * 3. the authorization is consumed with a guarded single-use update;
 * 4. the pointer, record, request, route and stage move in one batch;
 * 5. the proposal's own lifecycle catches up.
 *
 * A crash between 4 and 5 leaves the organization activated and the proposal
 * authorized; `recover()` finds that pair and finishes step 5. It never leaves
 * two active versions, because the pointer move is one guarded statement.
 */
import {
  ACTIVATION_CONTRACT_VERSION,
  ActivationError,
  assertActivationTransition,
  assertRolloutPolicy,
  cohortFor,
  decideRollout,
  defaultRolloutPolicy,
  evaluateActivationEligibility,
  evaluateStageHealth,
  MANDATORY_DIMENSIONS,
  planProblems,
  validateRollbackTarget,
  type ActivationAuthorization,
  type ActivationBinding,
  type ActivationEligibility,
  type ActivationLineage,
  type ActivationPlan,
  type ActivationRecord,
  type ActivationRequest,
  type ActivationStatus,
  type ActivationTransition,
  type HealthObservation,
  type MandatoryDimension,
  type RetainedVersionRef,
  type RollbackDecision,
  type RolloutPolicy,
  type RolloutStage,
  type StageHealth,
} from '../../../../neuromesh/src/activation/index.js';
import { organizationDigest, organizationShapeOf, organizationVersionId } from '../../../../neuromesh/src/organization/version.js';
import { canonicalJson, digestOf } from '../../../../neuromesh/src/durable/canonical.js';
import type { EvolutionProposal, EvolutionState } from '../../../../neuromesh/src/evolution/index.js';
import type { ValidationDecision, ValidationReport } from '../../../../neuromesh/src/simulation/index.js';
import type { SimulationRun } from '../../../../neuromesh/src/simulation/index.js';
import { ActivationStore, type ActivationAssignment, type CandidateVersionRow, type D1DatabaseLike, type RolloutRoute, type RolloutStageRow } from './activation-store.js';
import { EvolutionPlane } from './evolution-plane.js';
import { SimulationPlane } from './simulation-plane.js';
import { OrganizationVersionStore } from './organization-version.js';

export interface ActivationPlaneDeps {
  db: D1DatabaseLike;
  now?: () => string;
  /** Overrides for tests; the defaults compose the accepted planes. */
  evolutions?: EvolutionPlane;
  simulations?: SimulationPlane;
  organizations?: OrganizationVersionStore;
}

export type ActivationFailure =
  | { status: 'unavailable'; code: 'migration_not_applied'; message: string }
  | { status: 'not_found'; message: string }
  | { status: 'invalid_request'; message: string }
  | { status: 'conflict'; message: string }
  | { status: 'ineligible'; message: string; eligibility: ActivationEligibility }
  | { status: 'authorization_required'; message: string }
  | { status: 'revision_conflict'; message: string; current_revision: number };

export type ActivationResult<T> = ({ status: 'ok'; value: T; warnings?: string[] }) | ActivationFailure;

export interface ActivationStatusView {
  record: ActivationRecord;
  plan: ActivationPlan | null;
  route: RolloutRoute | null;
  stage: RolloutStageRow | null;
  stage_health: StageHealth | null;
  last_decision: ReturnType<typeof decideRollout> | null;
  /** Mandatory dimensions the pre-activation gate deferred to the canary. */
  canary_evidence_required: readonly MandatoryDimension[];
  observations: number;
  rollback: { record: import('../../../../neuromesh/src/activation/index.js').RollbackRecord | null; decisions: RollbackDecision[] } | null;
  lineage: ActivationLineage;
  transitions: ActivationTransition[];
  proposal_state: EvolutionState | null;
  proposal_sync: 'in_sync' | 'pending_recovery' | 'unknown';
}

const SYSTEM = { kind: 'system' as const, id: 'activation-plane' };

function transitionId(activationId: string, from: string, to: string, idempotencyKey: string | null): string {
  return `actt_${activationId}_${from}_${to}_${idempotencyKey ?? 'auto'}`;
}

function asStage(policy: RolloutPolicy, index: number): RolloutStage | null {
  return policy.stages.find((stage) => stage.index === index) ?? null;
}

export class ActivationPlane {
  readonly store: ActivationStore;
  readonly evolutions: EvolutionPlane;
  readonly simulations: SimulationPlane;
  readonly organizations: OrganizationVersionStore;
  readonly #now: () => string;

  constructor(deps: ActivationPlaneDeps) {
    this.store = new ActivationStore(deps.db, deps.now);
    this.#now = deps.now ?? (() => new Date().toISOString());
    this.evolutions = deps.evolutions ?? new EvolutionPlane({ db: deps.db, now: deps.now });
    this.simulations = deps.simulations ?? new SimulationPlane({ db: deps.db, now: deps.now });
    this.organizations = deps.organizations ?? new OrganizationVersionStore(deps.db as never, deps.now);
  }

  async available(): Promise<ActivationFailure | null> {
    const simulationGap = await this.simulations.available();
    if (simulationGap) {
      if (simulationGap.status === 'unavailable') return { status: 'unavailable', code: 'migration_not_applied', message: simulationGap.message };
      return { status: 'invalid_request', message: simulationGap.message };
    }
    if (!(await this.store.available())) {
      return { status: 'unavailable', code: 'migration_not_applied', message: 'migration 0015 has not been applied to this database' };
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // Evidence basis
  // -------------------------------------------------------------------------

  private async basis(proposalId: string, runId: string | null): Promise<{
    proposal: EvolutionProposal | null;
    run: SimulationRun | null;
    report: ValidationReport | null;
    decision: ValidationDecision | null;
  }> {    const proposalView = await this.evolutions.proposalView(proposalId);
    const proposal = proposalView.status === 'ok' ? proposalView.value.proposal : null;
    let run: SimulationRun | null = null;
    if (runId) {
      const loaded = await this.simulations.simulations.getRun(runId);
      run = loaded;
    } else if (proposal) {
      const runs = await this.simulations.simulations.listRuns({ proposal_id: proposalId, limit: 50 });
      run = runs.find((candidate) => candidate.status === 'completed') ?? runs[0] ?? null;
    }
    const report = run ? await this.simulations.simulations.getReport(run.run_id) : null;
    const decision = run ? await this.simulations.simulations.getDecision(run.run_id) : null;
    return { proposal, run, report, decision };
  }

  /**
   * The mandatory dimensions the pre-activation gate deferred to the canary:
   * exactly the ones the stored validation report states it could not measure.
   * Nothing is added here — and when the report cannot be read, the gate
   * demands all of them rather than none.
   */
  private async canaryDimensions(record: ActivationRecord): Promise<readonly MandatoryDimension[]> {
    const report = await this.simulations.simulations.getReport(record.simulation_run_id);
    if (!report) return MANDATORY_DIMENSIONS;
    const unmeasurable = new Set<string>(report.unmeasurable);
    return MANDATORY_DIMENSIONS.filter((dimension) => unmeasurable.has(dimension));
  }

  private async activePointer(): Promise<{ version_id: string; revision: number }> {
    const resolution = await this.organizations.resolve();
    return { version_id: resolution.version.version_id, revision: resolution.version.revision };
  }

  private async authorizationFor(authorizationId: string | null): Promise<{ authorization: ActivationAuthorization | null; consumed: boolean }> {
    if (!authorizationId) return { authorization: null, consumed: false };
    return {
      authorization: await this.store.getAuthorization(authorizationId),
      consumed: await this.store.isAuthorizationConsumed(authorizationId),
    };
  }

  /**
   * Read-only preview. It reports exactly what `requestActivation` would
   * decide, and writes nothing — no request row, no consumed grant.
   */
  async eligibilityPreview(proposalId: string, query: {
    run_id?: string;
    authorization_id?: string;
    candidate_digest?: string;
    candidate_version_id?: string;
    validation_report_id?: string;
    parent_organization_version?: string;
    parent_revision?: number;
  } = {}): Promise<ActivationResult<{ eligibility: ActivationEligibility; binding: ActivationBinding }>> {
    const gap = await this.available();
    if (gap) return gap;
    const { proposal, run, report, decision } = await this.basis(proposalId, query.run_id ?? null);
    if (!proposal) return { status: 'not_found', message: `no proposal "${proposalId}"` };
    const active = await this.activePointer();
    const { authorization, consumed } = await this.authorizationFor(query.authorization_id ?? null);
    const binding: ActivationBinding = {
      proposal_id: proposal.proposal_id,
      proposal_version: proposal.version,
      candidate_digest: query.candidate_digest ?? run?.candidate_digest ?? '',
      candidate_version_id: query.candidate_version_id ?? run?.candidate_organization_version ?? '',
      parent_organization_version: query.parent_organization_version ?? proposal.parent_organization_version,
      validation_report_id: query.validation_report_id ?? report?.report_id ?? '',
    };
    const eligibility = evaluateActivationEligibility({
      now: this.#now(),
      proposal: {
        proposal_id: proposal.proposal_id,
        version: proposal.version,
        revision: proposal.revision,
        state: proposal.state,
        kind: proposal.kind,
        parent_organization_version: proposal.parent_organization_version,
        requires_human_authorization: proposal.requires_human_authorization,
        updated_at: proposal.updated_at,
      },
      run: run
        ? {
            run_id: run.run_id,
            proposal_id: run.proposal_id,
            proposal_version: run.proposal_version,
            parent_organization_version: run.parent_organization_version,
            candidate_organization_version: run.candidate_organization_version,
            candidate_digest: run.candidate_digest,
            status: run.status,
            results: run.results,
          }
        : null,
      report,
      decision: decision
        ? { decision_id: decision.decision_id, report_id: decision.report_id, outcome: decision.outcome, activates: decision.activates }
        : null,
      authorization,
      authorizationConsumed: consumed,
      active,
      request: {
        ...binding,
        parent_revision: query.parent_revision ?? active.revision,
      },
    });
    return { status: 'ok', value: { eligibility, binding } };
  }

  // -------------------------------------------------------------------------
  // Authorization
  // -------------------------------------------------------------------------

  /**
   * Record a human grant bound to one candidate. It is refused when the actor
   * is not human, when the grant is not time-bounded, and when the report it
   * names has not passed — a grant cannot manufacture its own evidence.
   */
  async authorize(input: {
    proposal_id: string;
    proposal_version?: number;
    run_id?: string;
    candidate_digest?: string;
    candidate_version_id?: string;
    parent_organization_version?: string;
    validation_report_id?: string;
    actor: { kind: string; id: string };
    expires_at: string;
    reason: string;
    granted_at?: string;
  }): Promise<ActivationResult<ActivationAuthorization>> {
    const gap = await this.available();
    if (gap) return gap;
    if (input.actor.kind !== 'human' || !input.actor.id.trim()) {
      return { status: 'authorization_required', message: 'only a human actor can authorize an activation' };
    }
    if (!input.expires_at || Number.isNaN(Date.parse(input.expires_at))) {
      return { status: 'invalid_request', message: 'expires_at must be an ISO timestamp' };
    }
    if (!input.reason.trim()) return { status: 'invalid_request', message: 'an authorization needs a reason' };
    const { proposal, run, report } = await this.basis(input.proposal_id, input.run_id ?? null);
    if (!proposal) return { status: 'not_found', message: `no proposal "${input.proposal_id}"` };
    if (proposal.state !== 'awaiting_authorization') {
      return { status: 'invalid_request', message: `the proposal is "${proposal.state}"; a grant can only be issued while it awaits authorization` };
    }
    if (!run || !report) return { status: 'invalid_request', message: 'a candidate can only be authorized after a validated simulation' };
    if (input.validation_report_id && input.validation_report_id !== report.report_id) {
      return { status: 'invalid_request', message: `the named report is not the report for run ${run.run_id}` };
    }
    if (report.verdict !== 'passed') {
      return { status: 'invalid_request', message: `the validation verdict is "${report.verdict}"; nothing can be authorized on it` };
    }
    const grantedAt = input.granted_at ?? this.#now();
    if (Date.parse(grantedAt) < Date.parse(report.created_at)) {
      return { status: 'invalid_request', message: 'the authorization must be granted after the validation report exists' };
    }
    if (Date.parse(grantedAt) >= Date.parse(input.expires_at)) {
      return { status: 'invalid_request', message: 'the authorization expires before it is granted' };
    }
    if (input.proposal_version !== undefined && input.proposal_version !== proposal.version) {
      return { status: 'invalid_request', message: `the proposal is version ${proposal.version}, not ${input.proposal_version}` };
    }
    const candidateDigest = input.candidate_digest ?? run.candidate_digest;
    const candidateVersionId = input.candidate_version_id ?? run.candidate_organization_version;
    if (candidateDigest !== run.candidate_digest || candidateVersionId !== run.candidate_organization_version) {
      return { status: 'invalid_request', message: 'the authorization names a candidate the validation did not judge' };
    }
    const parent = input.parent_organization_version ?? proposal.parent_organization_version;
    if (parent !== run.parent_organization_version) {
      return { status: 'invalid_request', message: 'the named parent is not the parent the validation ran against' };
    }
    const authorization: ActivationAuthorization = {
      authorization_id: `authz_${(await digestOf(canonicalJson({
        proposal_id: proposal.proposal_id,
        proposal_version: proposal.version,
        candidate_digest: candidateDigest,
        candidate_version_id: candidateVersionId,
        parent,
        validation_report_id: report.report_id,
        actor: input.actor.id,
        granted_at: grantedAt,
      }))).slice(0, 24)}`,
      contract_version: ACTIVATION_CONTRACT_VERSION,
      proposal_id: proposal.proposal_id,
      proposal_version: proposal.version,
      candidate_digest: candidateDigest,
      candidate_version_id: candidateVersionId,
      parent_organization_version: parent,
      validation_report_id: report.report_id,
      actor: { kind: 'human', id: input.actor.id },
      granted_at: grantedAt,
      expires_at: input.expires_at,
      reason: input.reason,
      scope: 'single_activation',
    };
    // The grant also drives the proposal's own authorization gate (P2), so a
    // candidate reaches `authorized` only through this human decision.
    if (proposal.state === 'awaiting_authorization') {
      const gate = await this.evolutions.decideNow(proposal.proposal_id, {
        decision: 'authorize',
        actor: { kind: 'human', id: input.actor.id },
        reason: input.reason,
        grant: {
          granted_by: input.actor.id,
          scope: 'activation',
          reason: input.reason,
          granted_at: grantedAt,
        },
      });
      if (gate.status !== 'ok') {
        if (gate.status === 'authorization_required') return { status: 'authorization_required', message: gate.message };
        return { status: 'invalid_request', message: `the proposal authorization gate refused the grant: ${gate.message}` };
      }
    }
    const stored = await this.store.saveAuthorization(authorization);
    if (stored.status === 'ok' || stored.status === 'duplicate') return { status: 'ok', value: stored.value };
    if (stored.status === 'migration_not_applied') return { status: 'unavailable', code: 'migration_not_applied', message: 'migration 0015 has not been applied to this database' };
    if (stored.status === 'not_found') return { status: 'conflict', message: 'the authorization could not be stored' };
    if (stored.status === 'revision_conflict') return { status: 'conflict', message: 'the authorization could not be stored' };
    return { status: 'conflict', message: stored.message };
  }

  // -------------------------------------------------------------------------
  // Activation
  // -------------------------------------------------------------------------

  /**
   * Request activation. Idempotent on `idempotency_key`: a retry returns the
   * stored outcome instead of moving the pointer a second time.
   */
  async requestActivation(input: {
    proposal_id: string;
    run_id?: string;
    authorization_id: string;
    idempotency_key: string;
    requested_by: { kind: 'human' | 'system' | 'policy'; id: string };
    policy?: RolloutPolicy;
    expected_parent_revision?: number;
    /** The candidate the caller believes it is activating; a mismatch is refused. */
    candidate_digest?: string;
  }): Promise<ActivationResult<ActivationStatusView>> {
    const gap = await this.available();
    if (gap) return gap;
    if (!input.idempotency_key.trim()) return { status: 'invalid_request', message: 'idempotency_key is required' };
    if (input.requested_by.kind !== 'human') {
      return { status: 'authorization_required', message: 'an activation must be requested by a human actor' };
    }

    const existing = await this.store.getRequestByKey(input.idempotency_key);
    if (existing) {
      const sameBinding = existing.proposal_id === input.proposal_id && existing.authorization_id === input.authorization_id;
      if (!sameBinding) return { status: 'conflict', message: 'the idempotency key already belongs to another activation' };
      const view = await this.status(existing.activation_id);
      return view;
    }

    const openRoute = await this.store.openRoute();
    if (openRoute) {
      return { status: 'conflict', message: `activation "${openRoute.activation_id}" already has an open rollout; finish or roll it back first` };
    }

    const { proposal, run, report, decision } = await this.basis(input.proposal_id, input.run_id ?? null);
    if (!proposal) return { status: 'not_found', message: `no proposal "${input.proposal_id}"` };
    if (!run) return { status: 'invalid_request', message: 'activation needs a completed simulation run' };
    const active = await this.activePointer();
    const { authorization, consumed } = await this.authorizationFor(input.authorization_id);
    const binding: ActivationBinding = {
      proposal_id: proposal.proposal_id,
      proposal_version: proposal.version,
      candidate_digest: input.candidate_digest ?? run.candidate_digest,
      candidate_version_id: run.candidate_organization_version,
      parent_organization_version: proposal.parent_organization_version,
      validation_report_id: report?.report_id ?? '',
    };
    const parentRevision = input.expected_parent_revision ?? active.revision;
    const eligibility = evaluateActivationEligibility({
      now: this.#now(),
      proposal: {
        proposal_id: proposal.proposal_id,
        version: proposal.version,
        revision: proposal.revision,
        state: proposal.state,
        kind: proposal.kind,
        parent_organization_version: proposal.parent_organization_version,
        requires_human_authorization: proposal.requires_human_authorization,
        updated_at: proposal.updated_at,
      },
      run: {
        run_id: run.run_id,
        proposal_id: run.proposal_id,
        proposal_version: run.proposal_version,
        parent_organization_version: run.parent_organization_version,
        candidate_organization_version: run.candidate_organization_version,
        candidate_digest: run.candidate_digest,
        status: run.status,
        results: run.results,
      },
      report,
      decision: decision
        ? { decision_id: decision.decision_id, report_id: decision.report_id, outcome: decision.outcome, activates: decision.activates }
        : null,
      authorization,
      authorizationConsumed: consumed,
      active,
      request: { ...binding, parent_revision: parentRevision },
    });
    if (eligibility.status !== 'eligible') {
      return {
        status: 'ineligible',
        message: eligibility.blockers.map((blocker) => blocker.code).join(', '),
        eligibility,
      };
    }

    const now = this.#now();
    const policy = input.policy ?? defaultRolloutPolicy(now);
    try {
      assertRolloutPolicy(policy);
    } catch (error) {
      return { status: 'invalid_request', message: error instanceof Error ? error.message : String(error) };
    }
    const structural = planProblems(policy);
    if (structural.length > 0) return { status: 'invalid_request', message: structural.join('; ') };

    // The candidate bytes are the ones the run judged, re-hashed here so a
    // mutated run row cannot smuggle different bytes into the active pointer.
    const shape = (() => {
      try {
        return organizationShapeOf(run.candidate_document);
      } catch {
        return null;
      }
    })();
    if (!shape) return { status: 'invalid_request', message: 'the run does not carry a canonical candidate document' };
    const digest = await digestOf(canonicalJson(run.candidate_document)).catch(() => null);
    if (digest === null || digest !== run.candidate_digest) {
      return { status: 'invalid_request', message: 'the candidate bytes no longer hash to the digest the run recorded' };
    }
    const candidateRevision = active.revision + 1;
    // Two digests with two jobs: the run's integrity digest (canonical JSON)
    // and the organization version digest the P1 resolver validates.
    const versionDigest = await organizationDigest(run.candidate_document);
    const versionId = await organizationVersionId({
      revision: candidateRevision,
      source: 'persisted',
      digest: versionDigest,
    });
    if (versionId !== run.candidate_organization_version) {
      return { status: 'invalid_request', message: 'the candidate version id does not derive from the judged bytes and the expected revision' };
    }

    const planBase = {
      activation_id: '',
      candidate_version_id: versionId,
      parent_version_id: active.version_id,
      policy,
      declared_at: now,
    };
    const activationId = `act_${(await digestOf(canonicalJson({ ...binding, parent_revision: parentRevision, idempotency_key: input.idempotency_key }))).slice(0, 24)}`;
    const plan: ActivationPlan = {
      ...planBase,
      plan_id: `plan_${(await digestOf(canonicalJson(planBase))).slice(0, 24)}`,
      activation_id: activationId,
      plan_digest: await digestOf(canonicalJson({ ...planBase, activation_id: activationId })),
    };
    const request: ActivationRequest = {
      activation_id: activationId,
      contract_version: ACTIVATION_CONTRACT_VERSION,
      idempotency_key: input.idempotency_key,
      proposal_id: proposal.proposal_id,
      proposal_version: proposal.version,
      candidate_digest: run.candidate_digest,
      candidate_version_id: versionId,
      parent_organization_version: active.version_id,
      parent_revision: parentRevision,
      validation_report_id: report?.report_id ?? '',
      simulation_run_id: run.run_id,
      authorization_id: input.authorization_id,
      requested_by: input.requested_by,
      requested_at: now,
      policy,
    };
    const record: ActivationRecord = {
      activation_id: activationId,
      contract_version: ACTIVATION_CONTRACT_VERSION,
      status: 'pending',
      revision: 0,
      proposal_id: proposal.proposal_id,
      proposal_version: proposal.version,
      candidate_version_id: versionId,
      candidate_revision: candidateRevision,
      candidate_digest: digest,
      parent_version_id: active.version_id,
      parent_revision: parentRevision,
      validation_report_id: report?.report_id ?? '',
      simulation_run_id: run.run_id,
      authorization_id: input.authorization_id,
      approved_by: authorization?.actor ?? { kind: 'human', id: 'unknown' },
      plan_id: plan.plan_id,
      plan_digest: plan.plan_digest,
      stage_index: 0,
      activated_at: null,
      updated_at: now,
    };
    const created = await this.store.createRequest(request, record);
    if (created.status === 'migration_not_applied') return { status: 'unavailable', code: 'migration_not_applied', message: 'migration 0015 has not been applied' };
    if (created.status === 'conflict') return { status: 'conflict', message: created.message };

    const consumedOutcome = await this.store.consumeAuthorization(input.authorization_id, activationId);
    if (consumedOutcome.status === 'conflict') {
      await this.store.markRequest(activationId, 'blocked', 'authorization already consumed');
      return { status: 'conflict', message: consumedOutcome.message };
    }
    if (consumedOutcome.status === 'not_found') return { status: 'not_found', message: `no authorization "${input.authorization_id}"` };

    const candidate: CandidateVersionRow = {
      version_id: versionId,
      revision: candidateRevision,
      digest: versionDigest,
      teams: JSON.stringify(shape.teams),
      specialty_count: shape.specialty_count,
      payload: JSON.stringify(run.candidate_document),
    };
    const activationTransition: ActivationTransition = {
      transition_id: transitionId(activationId, 'pending', 'active', input.idempotency_key),
      activation_id: activationId,
      from_status: 'pending',
      to_status: 'active',
      actor: input.requested_by,
      at: now,
      reason: `authorization ${input.authorization_id} consumed; activating ${versionId}`,
      evidence: eligibility.evidence,
      idempotency_key: input.idempotency_key,
    };
    const swapped = await this.store.activate({ candidate, request, record, policy, approved_at: now, transition: activationTransition });
    if (swapped.status === 'revision_conflict') {
      await this.store.markRequest(activationId, 'conflict', `parent revision ${parentRevision} is no longer current`);
      return { status: 'revision_conflict', message: 'another activation moved the active version first', current_revision: swapped.current_revision };
    }
    if (swapped.status === 'conflict') {
      await this.store.markRequest(activationId, 'conflict', swapped.message);
      return { status: 'conflict', message: swapped.message };
    }
    if (swapped.status === 'migration_not_applied') return { status: 'unavailable', code: 'migration_not_applied', message: 'migration 0015 has not been applied' };

    // Step 5: the proposal's own lifecycle. A failure here is recoverable and
    // reported as a warning; the pointer move above is already durable.
    const warnings: string[] = [];
    // Opening the first stage is part of activation: the record is `canary`
    // (stage 0 is routable) before any caller sees it.
    const activated = await this.store.getRecord(activationId);
    if (activated && activated.status === 'active') {
      await this.#transition(activated, 'canary', input.requested_by, 'stage 0 opened at activation', 'canary-opened', now, eligibility.evidence);
    }
    const proposalSync = await this.evolutions.activateNow(proposal.proposal_id, {
      actor: input.requested_by,
      reason: `controlled activation ${activationId} under authorization ${input.authorization_id}`,
    });
    if (proposalSync.status !== 'ok') {
      warnings.push(`proposal lifecycle sync pending: ${proposalSync.message}`);
      await this.store.appendRecovery({
        recovery_id: `rec_${activationId}_proposal_sync`,
        activation_id: activationId,
        kind: 'resume_activation',
        outcome: 'proposal_sync_pending',
        payload: JSON.stringify({ message: proposalSync.message, at: now }),
      });
    }
    const view = await this.status(activationId);
    if (view.status !== 'ok') return view;
    if (warnings.length > 0) return { ...view, warnings };
    return view;
  }

  // -------------------------------------------------------------------------
  // Status
  // -------------------------------------------------------------------------

  async status(activationId: string): Promise<ActivationResult<ActivationStatusView>> {
    const gap = await this.available();
    if (gap) return gap;
    const record = await this.store.getRecord(activationId);
    if (!record) return { status: 'not_found', message: `no activation "${activationId}"` };
    const request = await this.store.getRequest(activationId);
    const route = await this.store.openRoute();
    const ownRoute = route && route.activation_id === activationId ? route : null;
    const stage = await this.store.currentStage(activationId);
    const observations = await this.store.listObservations(activationId);
    const policy = request?.policy ?? null;
    const canaryEvidenceRequired = await this.canaryDimensions(record);
    let health: StageHealth | null = null;
    let decision: ReturnType<typeof decideRollout> | null = null;
    if (policy && stage) {
      const stagePolicy = asStage(policy, stage.stage_index);
      if (stagePolicy) {
        health = evaluateStageHealth({
          stage: stagePolicy,
          candidateVersionId: record.candidate_version_id,
          observations,
          stageOpenedAt: stage.opened_at,
          now: this.#now(),
          required_dimensions: canaryEvidenceRequired,
        });
        decision = decideRollout({ policy, stageIndex: stage.stage_index, health, now: this.#now(), paused: record.status === 'paused' });
      }
    }
    const proposalView = await this.evolutions.proposalView(record.proposal_id);
    const proposalState = proposalView.status === 'ok' ? proposalView.value.proposal.state : null;
    const rollback = await this.store.getRollbackRecord(activationId);
    const plan: ActivationPlan | null = request
      ? {
          plan_id: record.plan_id,
          activation_id: activationId,
          candidate_version_id: record.candidate_version_id,
          parent_version_id: record.parent_version_id,
          policy: request.policy,
          declared_at: request.requested_at,
          plan_digest: record.plan_digest,
        }
      : null;
    const lineage: ActivationLineage = {
      activation_id: activationId,
      proposal_id: record.proposal_id,
      proposal_version: record.proposal_version,
      parent_version_id: record.parent_version_id,
      candidate_version_id: record.candidate_version_id,
      validation_report_id: record.validation_report_id,
      authorization_id: record.authorization_id,
      rollback: rollback ? { rollback_id: rollback.rollback_id, to_version_id: rollback.to_version_id } : null,
    };
    return {
      status: 'ok',
      value: {
        record,
        plan,
        route: ownRoute,
        stage,
        stage_health: health,
        last_decision: decision,
        canary_evidence_required: canaryEvidenceRequired,
        observations: observations.length,
        rollback: rollback
          ? { record: rollback, decisions: await this.store.listRollbackDecisions(activationId) }
          : null,
        lineage,
        transitions: await this.store.listTransitions(activationId),
        proposal_state: proposalState,
        proposal_sync: proposalState === null
          ? 'unknown'
          : proposalState === 'activated' || proposalState === 'measuring' || proposalState === 'retained' || proposalState === 'rolled_back'
            ? 'in_sync'
            : 'pending_recovery',
      },
    };
  }

  async history(limit = 50): Promise<ActivationResult<{ activations: ActivationRecord[] }>> {
    const gap = await this.available();
    if (gap) return gap;
    return { status: 'ok', value: { activations: await this.store.listRecords(limit) } };
  }

  // -------------------------------------------------------------------------
  // Rollout
  // -------------------------------------------------------------------------

  /** Advance, hold, pause, retain or roll back one stage, from real evidence. */
  async advanceRollout(activationId: string, input: {
    actor: { kind: 'human' | 'system' | 'policy'; id: string };
    idempotency_key?: string;
  }): Promise<ActivationResult<ActivationStatusView>> {
    const gap = await this.available();
    if (gap) return gap;
    const record = await this.store.getRecord(activationId);
    if (!record) return { status: 'not_found', message: `no activation "${activationId}"` };
    if (!['canary', 'measuring', 'rollout_progressing'].includes(record.status)) {
      return { status: 'conflict', message: `activation "${activationId}" is ${record.status}; a rollout can only advance from an open stage` };
    }
    const request = await this.store.getRequest(activationId);
    const stageRow = await this.store.currentStage(activationId);
    if (!request || !stageRow) return { status: 'conflict', message: 'the activation has no stored plan or open stage' };
    const stagePolicy = asStage(request.policy, stageRow.stage_index);
    if (!stagePolicy) return { status: 'conflict', message: `stage ${stageRow.stage_index} is not in the stored policy` };
    const now = this.#now();
    const observations = await this.store.listObservations(activationId);
    const canaryEvidenceRequired = await this.canaryDimensions(record);
    const health = evaluateStageHealth({
      stage: stagePolicy,
      candidateVersionId: record.candidate_version_id,
      observations,
      stageOpenedAt: stageRow.opened_at,
      now,
      required_dimensions: canaryEvidenceRequired,
    });
    const decision = decideRollout({ policy: request.policy, stageIndex: stageRow.stage_index, health, now, paused: record.status === 'paused' });

    if (decision.kind === 'hold') {
      if (record.status !== 'measuring' && health.status === 'insufficient_observations') {
        await this.#transition(record, 'measuring', input.actor, `holding at stage ${stageRow.stage_index}: ${decision.reasons.join(', ')}`, input.idempotency_key ?? null, now, [
          { kind: 'health_window', id: `stage_${activationId}_${stageRow.stage_index}`, recorded_at: now },
        ]);
      }
      const view = await this.status(activationId);
      return view;
    }

    if (decision.kind === 'advance') {
      const next = request.policy.stages.find((stage) => stage.index > stageRow.stage_index);
      if (!next) return { status: 'conflict', message: 'the policy has no next stage' };
      const opened = await this.store.openNextStage({
        activationId,
        stageIndex: next.index,
        name: next.name,
        cohortPercent: next.cohort_percent,
        parentVersionId: record.parent_version_id,
        candidateVersionId: record.candidate_version_id,
        expectedRevision: record.revision,
        at: now,
      });
      if (opened.status !== 'ok') {
        return { status: 'revision_conflict', message: 'another rollout write moved this activation first', current_revision: opened.status === 'revision_conflict' ? opened.current_revision : record.revision };
      }
      await this.store.appendTransition({
        transition_id: transitionId(activationId, record.status, 'rollout_progressing', input.idempotency_key ?? `stage-${next.index}`),
        activation_id: activationId,
        from_status: record.status,
        to_status: 'rollout_progressing',
        actor: input.actor,
        at: now,
        reason: `stage ${stageRow.stage_index} passed; opening stage ${next.index} at ${next.cohort_percent}%`,
        evidence: [{ kind: 'health_window', id: `stage_${activationId}_${stageRow.stage_index}`, recorded_at: now }],
        idempotency_key: input.idempotency_key ?? `stage-${next.index}`,
      });
      await this.#driveProposal(record.proposal_id, 'measuring', input.actor, `rollout reached stage ${next.index}`);
      const view = await this.status(activationId);
      return view;
    }

    if (decision.kind === 'retain') {
      await this.store.closeRollout(activationId, 'passed', now);
      await this.#transition(record, 'retained', input.actor, `the final stage passed: ${decision.reasons.join(', ')}`, input.idempotency_key ?? null, now, [
        { kind: 'health_window', id: `stage_${activationId}_${stageRow.stage_index}`, recorded_at: now },
      ]);
      await this.#driveProposal(record.proposal_id, 'retained', input.actor, `activation ${activationId} retained`);
      const view = await this.status(activationId);
      return view;
    }

    if (decision.kind === 'expire') {
      await this.store.closeRollout(activationId, 'cancelled', now);
      await this.#transition(record, 'expired', input.actor, decision.reasons.join(', '), input.idempotency_key ?? null, now, []);
      const view = await this.status(activationId);
      return view;
    }

    if (decision.kind === 'pause') {
      await this.#transition(record, 'paused', input.actor, `escalated: ${decision.reasons.join(', ')}`, input.idempotency_key ?? null, now, []);
      await this.store.setRoutePaused(activationId, true);
      const view = await this.status(activationId);
      return view;
    }

    // `rollback`: the policy authorizes it, and only to the retained parent.
    const latest = await this.store.getRecord(activationId);
    if (!latest) return { status: 'not_found', message: `no activation "${activationId}"` };
    return this.#rollback(latest, {
      actor: input.actor,
      automatic: true,
      reason_code: 'health_threshold',
      rationale: decision.reasons.join(', '),
      idempotency_key: input.idempotency_key ?? null,
      target_version_id: null,
    });
  }

  async pause(activationId: string, input: { actor: { kind: 'human' | 'system' | 'policy'; id: string }; reason: string; idempotency_key?: string }): Promise<ActivationResult<ActivationStatusView>> {
    const gap = await this.available();
    if (gap) return gap;
    const record = await this.store.getRecord(activationId);
    if (!record) return { status: 'not_found', message: `no activation "${activationId}"` };
    if (record.status === 'paused') return this.status(activationId);
    if (!['canary', 'measuring', 'rollout_progressing'].includes(record.status)) {
      return { status: 'conflict', message: `activation "${activationId}" is ${record.status} and cannot be paused` };
    }
    const moved = await this.#transition(record, 'paused', input.actor, input.reason, input.idempotency_key ?? null, this.#now(), []);
    if (moved !== 'ok') return this.status(activationId);
    await this.store.setRoutePaused(activationId, true);
    return this.status(activationId);
  }

  async resume(activationId: string, input: { actor: { kind: 'human' | 'system' | 'policy'; id: string }; reason: string; idempotency_key?: string }): Promise<ActivationResult<ActivationStatusView>> {
    const gap = await this.available();
    if (gap) return gap;
    const record = await this.store.getRecord(activationId);
    if (!record) return { status: 'not_found', message: `no activation "${activationId}"` };
    if (record.status !== 'paused') return { status: 'conflict', message: `activation "${activationId}" is ${record.status}, not paused` };
    const to: ActivationStatus = record.stage_index === 0 ? 'canary' : 'rollout_progressing';
    const moved = await this.#transition(record, to, input.actor, input.reason, input.idempotency_key ?? null, this.#now(), []);
    if (moved !== 'ok') return this.status(activationId);
    await this.store.setRoutePaused(activationId, false);
    return this.status(activationId);
  }

  async cancel(activationId: string, input: { actor: { kind: 'human' | 'system' | 'policy'; id: string }; reason: string; idempotency_key?: string }): Promise<ActivationResult<ActivationStatusView>> {
    const gap = await this.available();
    if (gap) return gap;
    const record = await this.store.getRecord(activationId);
    if (!record) return { status: 'not_found', message: `no activation "${activationId}"` };
    if (record.status === 'cancelled') return this.status(activationId);
    const live = record.status === 'canary' || record.status === 'measuring' || record.status === 'rollout_progressing';
    if (!live && record.status !== 'paused' && record.status !== 'pending') {
      return { status: 'conflict', message: `activation "${activationId}" is ${record.status}; a finished rollout cannot be cancelled (roll it back instead)` };
    }
    const now = this.#now();
    // Cancelling a live canary stops exposure: the route closes and the record is
    // paused, then cancelled, both recorded. The active version is deliberately
    // left alone — reverting is the rollback path — so in-flight missions keep the
    // version they pinned.
    if (live) {
      await this.#transition(record, 'paused', input.actor, input.reason, input.idempotency_key ?? null, now, []);
    }
    const current = await this.store.getRecord(activationId);
    if (!current) return { status: 'not_found', message: `no activation "${activationId}"` };
    await this.store.closeRollout(activationId, 'cancelled', now);
    await this.#transition(current, 'cancelled', input.actor, input.reason, input.idempotency_key ?? null, now, []);
    return this.status(activationId);
  }

  // -------------------------------------------------------------------------
  // Health observations
  // -------------------------------------------------------------------------

  /**
   * Record one mission's health against the version it actually ran. A result
   * attributed to a version that is neither the candidate nor its parent is
   * refused and written to the audit trail instead of counted.
   */
  async recordHealth(input: {
    activation_id: string;
    observation: Omit<HealthObservation, 'activation_id'>;
  }): Promise<ActivationResult<{ observation: HealthObservation; stage_health: StageHealth | null }>> {
    const gap = await this.available();
    if (gap) return gap;
    const record = await this.store.getRecord(input.activation_id);
    if (!record) return { status: 'not_found', message: `no activation "${input.activation_id}"` };
    if (['pending', 'blocked', 'conflict', 'cancelled', 'rolled_back', 'expired'].includes(record.status)) {
      return { status: 'conflict', message: `activation "${input.activation_id}" is ${record.status}; no observation is counted for it` };
    }
    const observation: HealthObservation = { ...input.observation, activation_id: input.activation_id };
    if (observation.organization_version_id !== record.candidate_version_id && observation.organization_version_id !== record.parent_version_id) {
      await this.store.appendRecovery({
        recovery_id: `rec_${input.activation_id}_mismatch_${observation.observation_id}`,
        activation_id: input.activation_id,
        kind: 'version_mismatch',
        outcome: 'rejected',
        payload: JSON.stringify({
          observation_id: observation.observation_id,
          mission_id: observation.mission_id,
          claimed_version: observation.organization_version_id,
          candidate: record.candidate_version_id,
          parent: record.parent_version_id,
        }),
      });
      return { status: 'conflict', message: `mission ${observation.mission_id} reports version ${observation.organization_version_id}, which is neither the candidate nor its parent` };
    }
    const expectedCohort = observation.organization_version_id === record.candidate_version_id ? 'candidate' : 'baseline';
    if (observation.cohort !== expectedCohort) {
      return { status: 'invalid_request', message: `cohort "${observation.cohort}" disagrees with the version the mission ran` };
    }
    const stored = await this.store.appendObservation(observation);
    if (stored.status === 'migration_not_applied') return { status: 'unavailable', code: 'migration_not_applied', message: 'migration 0015 has not been applied' };
    const request = await this.store.getRequest(input.activation_id);
    const stageRow = await this.store.currentStage(input.activation_id);
    let health: StageHealth | null = null;
    if (request && stageRow) {
      const stagePolicy = asStage(request.policy, stageRow.stage_index);
      if (stagePolicy) {
        health = evaluateStageHealth({
          stage: stagePolicy,
          candidateVersionId: record.candidate_version_id,
          observations: await this.store.listObservations(input.activation_id),
          stageOpenedAt: stageRow.opened_at,
          now: this.#now(),
          required_dimensions: await this.canaryDimensions(record),
        });
      }
    }
    return { status: 'ok', value: { observation, stage_health: health } };
  }

  // -------------------------------------------------------------------------
  // Rollback
  // -------------------------------------------------------------------------

  async requestRollback(activationId: string, input: {
    actor: { kind: 'human' | 'system' | 'policy'; id: string };
    target_version_id?: string | null;
    reason: string;
    idempotency_key: string;
    automatic?: boolean;
  }): Promise<ActivationResult<ActivationStatusView>> {
    const gap = await this.available();
    if (gap) return gap;
    const record = await this.store.getRecord(activationId);
    if (!record) return { status: 'not_found', message: `no activation "${activationId}"` };
    const already = await this.store.getRollbackRecord(activationId);
    if (already) return this.status(activationId);
    if (!['canary', 'measuring', 'rollout_progressing', 'paused', 'retained'].includes(record.status)) {
      return { status: 'conflict', message: `activation "${activationId}" is ${record.status} and cannot be rolled back` };
    }
    return this.#rollback(record, {
      actor: input.actor,
      automatic: input.automatic ?? false,
      reason_code: input.automatic ? 'health_threshold' : 'operator',
      rationale: input.reason,
      idempotency_key: input.idempotency_key,
      target_version_id: input.target_version_id ?? null,
    });
  }

  /**
   * Shared rollback body. Validates the retained target, moves the record to
   * rollback_pending, then swaps the pointer and writes the rollback record in
   * one batch. A loss leaves the pointer untouched and the record recoverable.
   */
  async #rollback(record: ActivationRecord, input: {
    actor: { kind: 'human' | 'system' | 'policy'; id: string };
    automatic: boolean;
    reason_code: RollbackDecision['reason_code'];
    rationale: string;
    idempotency_key: string | null;
    target_version_id: string | null;
  }): Promise<ActivationResult<ActivationStatusView>> {
    const now = this.#now();
    const targetVersionId = input.target_version_id ?? record.parent_version_id;
    const targetRow = await this.store.versionRow(targetVersionId);
    if (!targetRow) return { status: 'invalid_request', message: `version "${targetVersionId}" is not retained on this database` };
    let targetPayload: unknown;
    try {
      targetPayload = JSON.parse(targetRow.payload) as unknown;
    } catch {
      return { status: 'invalid_request', message: `version "${targetVersionId}" has no readable payload` };
    }
    const digest = await organizationDigest(targetPayload).catch(() => null);
    const shape = (() => {
      try {
        return organizationShapeOf(targetPayload);
      } catch {
        return null;
      }
    })();
    const target: RetainedVersionRef = {
      version_id: targetRow.version_id,
      revision: targetRow.revision ?? 0,
      digest: digest ?? '',
      shape_ok: shape !== null && shape.specialty_count > 0,
      retained: true,
    };
    const check = validateRollbackTarget({
      context: {
        activation_id: record.activation_id,
        candidate_version_id: record.candidate_version_id,
        candidate_revision: record.candidate_revision,
        parent_version_id: record.parent_version_id,
        parent_revision: record.parent_revision,
      },
      target,
      automatic: input.automatic,
      within_policy_scope: targetVersionId === record.parent_version_id,
    });
    if (!check.ok) return { status: 'invalid_request', message: check.detail.concat(check.problems).join('; ') };
    if (digest !== targetRow.digest) {
      return { status: 'invalid_request', message: 'the retained bytes no longer hash to the recorded digest' };
    }
    const fromStatus = record.status;
    if (fromStatus !== 'rollback_pending') {
      assertActivationTransition(fromStatus, 'rollback_pending');
      const pending = await this.store.transitionRecord({
        activationId: record.activation_id,
        from: fromStatus,
        to: 'rollback_pending',
        expectedRevision: record.revision,
        transition: {
          transition_id: transitionId(record.activation_id, fromStatus, 'rollback_pending', input.idempotency_key),
          activation_id: record.activation_id,
          from_status: fromStatus,
          to_status: 'rollback_pending',
          actor: input.actor,
          at: now,
          reason: input.rationale,
          evidence: [{ kind: 'rollback_decision', id: `rbd_${record.activation_id}_${targetVersionId}`, recorded_at: now }],
          idempotency_key: input.idempotency_key,
        },
      });
      if (pending.status !== 'ok') {
        return { status: 'revision_conflict', message: 'another write moved this activation first', current_revision: pending.status === 'revision_conflict' ? pending.current_revision : record.revision };
      }
      record = pending.value;
    }
    const decision: RollbackDecision = {
      decision_id: `rbd_${record.activation_id}_${targetVersionId}`,
      activation_id: record.activation_id,
      target_version_id: targetVersionId,
      target_revision: target.revision,
      reason_code: input.reason_code,
      actor: input.actor,
      automatic: input.automatic,
      within_policy_scope: targetVersionId === record.parent_version_id,
      decided_at: now,
      rationale: input.rationale,
    };
    const rollbackRecord = {
      rollback_id: `rb_${record.activation_id}_${targetVersionId}`,
      activation_id: record.activation_id,
      from_version_id: record.candidate_version_id,
      to_version_id: targetVersionId,
      decision_id: decision.decision_id,
      applied_revision: 0,
      applied_at: now,
      idempotency_key: input.idempotency_key ?? `${record.activation_id}:${targetVersionId}`,
    };
    const applied = await this.store.applyRollback({
      activationId: record.activation_id,
      record,
      target,
      decision,
      rollback: rollbackRecord,
      expectedRevision: record.revision,
      at: now,
    });
    if (applied.status === 'revision_conflict') {
      return { status: 'revision_conflict', message: 'the active version moved before the rollback could apply', current_revision: applied.current_revision };
    }
    if (applied.status === 'conflict') return { status: 'conflict', message: applied.message };
    if (applied.status === 'migration_not_applied') return { status: 'unavailable', code: 'migration_not_applied', message: 'migration 0015 has not been applied' };
    await this.store.appendTransition({
      transition_id: transitionId(record.activation_id, 'rollback_pending', 'rolled_back', input.idempotency_key),
      activation_id: record.activation_id,
      from_status: 'rollback_pending',
      to_status: 'rolled_back',
      actor: input.actor,
      at: now,
      reason: `rolled back to ${targetVersionId}: ${input.rationale}`,
      evidence: [
        { kind: 'rollback_decision', id: decision.decision_id, recorded_at: now },
        { kind: 'health_window', id: `rollback_${record.activation_id}`, recorded_at: now },
      ],
      idempotency_key: input.idempotency_key,
    });
    await this.#driveProposal(record.proposal_id, 'rolled_back', input.actor, `activation ${record.activation_id} rolled back to ${targetVersionId}`);
    return this.status(record.activation_id);
  }

  // -------------------------------------------------------------------------
  // Recovery
  // -------------------------------------------------------------------------

  /**
   * Finish or abandon work that a crash interrupted. It never guesses: a
   * pending request is retried only when its parent is still current, and is
   * abandoned as a conflict when the world moved on.
   */
  async recover(): Promise<ActivationResult<{ recovered: number; abandoned: number; repinned: number; notes: string[] }>> {
    const gap = await this.available();
    if (gap) return gap;
    const notes: string[] = [];
    let recovered = 0;
    let abandoned = 0;
    let repinned = 0;
    const pending = await this.store.listPendingRequests();
    for (const request of pending) {
      const pointer = await this.store.pointer();
      if (!pointer) {
        abandoned += 1;
        notes.push(`${request.activation_id}: no active pointer`);
        continue;
      }
      if (pointer.revision === request.parent_revision + 1 && pointer.version_id === request.candidate_version_id) {
        // The swap committed but the request row did not: complete the pair.
        await this.store.markRequest(request.activation_id, 'active', 'recovered after commit');
        await this.store.appendRecovery({
          recovery_id: `rec_${request.activation_id}_resume`,
          activation_id: request.activation_id,
          kind: 'resume_activation',
          outcome: 'completed',
          payload: JSON.stringify({ pointer }),
        });
        recovered += 1;
        notes.push(`${request.activation_id}: pointer already at candidate; completed`);
        continue;
      }
      if (pointer.revision !== request.parent_revision || pointer.version_id !== request.parent_organization_version) {
        await this.store.markRequest(request.activation_id, 'conflict', 'the parent moved before activation completed');
        await this.store.appendRecovery({
          recovery_id: `rec_${request.activation_id}_abandon`,
          activation_id: request.activation_id,
          kind: 'abandon_activation',
          outcome: 'conflict',
          payload: JSON.stringify({ pointer }),
        });
        abandoned += 1;
        notes.push(`${request.activation_id}: parent moved; marked conflict`);
        continue;
      }
      const consumedBy = await this.store.getAuthorization(request.authorization_id);
      if (!consumedBy) {
        await this.store.markRequest(request.activation_id, 'blocked', 'authorization missing');
        abandoned += 1;
        notes.push(`${request.activation_id}: authorization missing`);
        continue;
      }
      const run = await this.simulations.simulations.getRun(request.simulation_run_id);
      const record = await this.store.getRecord(request.activation_id);
      if (!run || !record) {
        await this.store.markRequest(request.activation_id, 'blocked', 'run or record missing');
        abandoned += 1;
        notes.push(`${request.activation_id}: run or record missing`);
        continue;
      }
      const digest = await digestOf(canonicalJson(run.candidate_document)).catch(() => null);
      if (digest === null || digest !== run.candidate_digest) {
        await this.store.markRequest(request.activation_id, 'blocked', 'candidate bytes changed');
        abandoned += 1;
        notes.push(`${request.activation_id}: candidate bytes changed`);
        continue;
      }
      const shape = organizationShapeOf(run.candidate_document);
      const retried = await this.store.activate({
        candidate: {
          version_id: request.candidate_version_id,
          revision: request.parent_revision + 1,
          digest: await organizationDigest(run.candidate_document),
          teams: JSON.stringify(shape.teams),
          specialty_count: shape.specialty_count,
          payload: JSON.stringify(run.candidate_document),
        },
        request,
        record,
        policy: request.policy,
        approved_at: this.#now(),
        transition: {
          transition_id: transitionId(request.activation_id, 'pending', 'active', 'recovery'),
          activation_id: request.activation_id,
          from_status: 'pending',
          to_status: 'active',
          actor: SYSTEM,
          at: this.#now(),
          reason: 'recovery re-applied the guarded activation',
          evidence: [{ kind: 'authorization', id: request.authorization_id, recorded_at: this.#now() }],
          idempotency_key: 'recovery',
        },
      });
      if (retried.status === 'ok') {
        recovered += 1;
        notes.push(`${request.activation_id}: re-applied`);
        await this.evolutions.activateNow(request.proposal_id, { actor: SYSTEM, reason: `recovery completed activation ${request.activation_id}` });
      } else {
        await this.store.markRequest(request.activation_id, 'conflict', 'recovery could not re-apply the activation');
        abandoned += 1;
        notes.push(`${request.activation_id}: recovery conflict`);
      }
    }
    // Records whose proposal never caught up are re-synced.
    for (const record of await this.store.listRecords(200)) {
      if (!['active', 'canary', 'measuring', 'rollout_progressing', 'retained'].includes(record.status)) continue;
      const view = await this.evolutions.proposalView(record.proposal_id);
      if (view.status !== 'ok') continue;
      const state = view.value.proposal.state;
      if (state === 'authorized') {
        const synced = await this.evolutions.activateNow(record.proposal_id, { actor: SYSTEM, reason: `recovery synced proposal for ${record.activation_id}` });
        if (synced.status === 'ok') repinned += 1;
      }
    }
    return { status: 'ok', value: { recovered, abandoned, repinned, notes } };
  }

  // -------------------------------------------------------------------------
  // Mission pinning helpers
  // -------------------------------------------------------------------------

  /**
   * Pin a mission to a version. A mission already assigned keeps its pin; a new
   * mission is bucketed into the open route's cohort, so a canary touches only
   * its cohort and a rollback leaves running assignments untouched.
   */
  async assignMission(input: {
    activation_id: string;
    mission_id: string;
    now?: string;
  }): Promise<ActivationResult<ActivationAssignment>> {
    const gap = await this.available();
    if (gap) return gap;
    const record = await this.store.getRecord(input.activation_id);
    if (!record) return { status: 'not_found', message: `no activation "${input.activation_id}"` };
    const route = await this.store.openRoute();
    if (!route || route.activation_id !== input.activation_id || route.status !== 'open') {
      return { status: 'conflict', message: `activation "${input.activation_id}" has no open rollout route` };
    }
    const stage = await this.store.currentStage(input.activation_id);
    if (!stage) return { status: 'conflict', message: 'the activation has no open stage' };
    const policyStage: RolloutStage = {
      index: stage.stage_index,
      name: stage.name,
      cohort_percent: stage.cohort_percent,
      min_observations: 1,
      min_window_ms: 0,
      thresholds: {
        min_success_rate: 0,
        min_verification_rate: 0,
        max_regression_rate: 1,
        max_critical_regressions: Number.MAX_SAFE_INTEGER,
        max_latency_multiplier: Number.MAX_VALUE,
        max_retry_rate: 1,
        require_evidence_integrity: false,
      },
    };
    const cohort = cohortFor(input.mission_id, policyStage);
    const pinnedVersion = cohort === 'candidate' ? record.candidate_version_id : record.parent_version_id;
    const pinnedRevision = cohort === 'candidate' ? record.candidate_revision : record.parent_revision;
    const stored = await this.store.assignMission({
      assignment_id: `asg_${input.activation_id}_${input.mission_id}`,
      activation_id: input.activation_id,
      mission_id: input.mission_id,
      cohort,
      stage_index: stage.stage_index,
      pinned_version_id: pinnedVersion,
      pinned_revision: pinnedRevision,
      assigned_at: input.now ?? this.#now(),
    });
    if (stored.status === 'ok') return { status: 'ok', value: stored.value };
    if (stored.status === 'migration_not_applied') return { status: 'unavailable', code: 'migration_not_applied', message: 'migration 0015 has not been applied' };
    if (stored.status === 'conflict') return { status: 'conflict', message: stored.message };
    return { status: 'not_found', message: 'the assignment could not be stored' };
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  async #transition(
    record: ActivationRecord,
    to: ActivationStatus,
    actor: ActivationTransition['actor'],
    reason: string,
    idempotencyKey: string | null,
    at: string,
    evidence: ActivationTransition['evidence'],
  ): Promise<'ok' | 'conflict'> {
    assertActivationTransition(record.status, to);
    const outcome = await this.store.transitionRecord({
      activationId: record.activation_id,
      from: record.status,
      to,
      expectedRevision: record.revision,
      transition: {
        transition_id: transitionId(record.activation_id, record.status, to, idempotencyKey),
        activation_id: record.activation_id,
        from_status: record.status,
        to_status: to,
        actor,
        at,
        reason,
        evidence,
        idempotency_key: idempotencyKey,
      },
    });
    return outcome.status === 'ok' ? 'ok' : 'conflict';
  }

  /**
   * Walk the P2 proposal lifecycle to the state the activation implies. The
   * proposal machine has no shortcuts (activated → measuring → retained), so
   * each state is entered only if the table allows it from the current one.
   */
  async #driveProposal(proposalId: string, target: EvolutionState, actor: ActivationTransition['actor'], reason: string): Promise<void> {
    const view = await this.evolutions.proposalView(proposalId);
    if (view.status !== 'ok') return;
    let state = view.value.proposal.state;
    const path: EvolutionState[] = target === 'retained'
      ? ['measuring', 'retained']
      : target === 'rolled_back'
        ? state === 'activated' || state === 'measuring' ? ['rolled_back'] : []
        : [target];
    for (const next of path) {
      if (state === next) continue;
      const moved = await this.evolutions.transitionNow(proposalId, { to: next, actor, reason });
      if (moved.status !== 'ok') return;
      state = next;
    }
  }
}
