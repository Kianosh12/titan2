/**
 * Stage 5 P4 — controlled activation, Library half.
 *
 * One entry point so the Worker and the tests import the same surface:
 * contracts, the eligibility gate, the rollout walker, the health gate and the
 * rollback checks. No store lives here.
 */
export * from './contracts.js';
export { evaluateActivationEligibility, CANARY_MEASURED_DIMENSIONS, MANDATORY_DIMENSIONS, type ActivationEligibility, type ActivationEligibilityInput, type DeferredDimension, type EligibilityCheck, type EligibilityCode, type EligibilityDecisionView, type EligibilityProposalView, type EligibilityRunView, type MandatoryDimension } from './eligibility.js';
export { cohortBucket, cohortFor, isFinalStage, nextStage, planProblems, stageAt, type RolloutCohort } from './rollout.js';
export { decideRollout, evaluateStageHealth, summarizeCohort, wilsonLowerBound, type RolloutDecisionInput, type StageHealthInput } from './health.js';
export { assertRollbackIsNonDestructive, buildRollbackDecision, buildRollbackRecord, rollbackDecisionId, rollbackId, validateRollbackTarget, type RollbackCheck, type RollbackContext, type RollbackProblem } from './rollback.js';
