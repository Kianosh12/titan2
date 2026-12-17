/**
 * Stage 5 P2 — evolution control plane, Library half.
 *
 * One entry point so the Worker and the tests import the same surface: contracts,
 * the single lifecycle aggregate, observation derivation, diagnosis, proposal
 * generation and candidate evaluation. No store lives here.
 */
export * from './contracts.js';
export { EvolutionAggregate, EvolutionError, assertParentOrganizationVersion, assertProposalTargetAllowed, classifyAuthorization, evolutionId, type EvolutionErrorCode, type TransitionRequest } from './lifecycle.js';
export { deriveCostGrowth, deriveObservations, type MissionTaskRecord } from './observations.js';
export { confirmedOnly, diagnose } from './diagnosis.js';
export { generateProposals, rejectionRecord, type ProposalContext } from './proposals.js';
export { compareProposals, evaluateProposal, validateCandidateOrganization } from './evaluation.js';
