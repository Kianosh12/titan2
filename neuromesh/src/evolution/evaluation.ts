/**
 * Stage 5 P2 — candidate organization evaluation and proposal comparison.
 *
 * The evaluator receives a *candidate organization version* and judges it on its
 * own bytes: shape, identity, digest and parent. It never calls the active
 * organization builder and never writes the active pointer, so evaluating a
 * candidate cannot change what the organization is.
 *
 * Comparison is not "highest model score wins": a proposal dominated on every
 * dimension is out, and the survivors are ordered by explicit, auditable
 * tie-breaks (evidence independence, reversibility, need coverage).
 */
import { EXPECTED_SPECIALTY_COUNT, SPECIALTIES } from '../engineering-org/index.js';
import { TEAMS } from '../engineering-org/teams.js';
import {
  ORGANIZATION_VERSION_SCHEMA,
  OrganizationVersionError,
  isCanonicalShape,
  organizationDigest,
  organizationShapeOf,
  organizationVersionId,
} from '../organization/version.js';
import {
  EVALUATION_DIMENSIONS,
  type CandidateOrganization,
  type CandidateValidation,
  type CandidateViolation,
  type DiagnosisKind,
  type DimensionScore,
  type EvaluationDimension,
  type EvolutionDiagnosis,
  type EvolutionProposal,
  type ProposalComparison,
  type ProposalEvaluation,
  type ProposalKind,
  type ProposalRanking,
} from './contracts.js';

/**
 * How well each proposal shape addresses each diagnosis kind, 0..1. This is a
 * declared table rather than a model opinion, so a reader can disagree with it
 * and a test can pin it.
 */
const NEED_COVERAGE: Readonly<Record<DiagnosisKind, Readonly<Record<ProposalKind, number>>>> = Object.freeze({
  capability_gap: { fix_agent: 0.7, add_skill: 0.9, team_capability: 0.6, brain_collaboration: 0.4, new_specialty: 0.75, org_structure: 0.3 },
  specialty_gap: { fix_agent: 0.4, add_skill: 0.6, team_capability: 0.5, brain_collaboration: 0.3, new_specialty: 0.95, org_structure: 0.4 },
  team_capability_gap: { fix_agent: 0.6, add_skill: 0.55, team_capability: 0.9, brain_collaboration: 0.45, new_specialty: 0.5, org_structure: 0.4 },
  collaboration_bottleneck: { fix_agent: 0.35, add_skill: 0.3, team_capability: 0.6, brain_collaboration: 0.9, new_specialty: 0.3, org_structure: 0.55 },
  verification_gap: { fix_agent: 0.6, add_skill: 0.55, team_capability: 0.5, brain_collaboration: 0.85, new_specialty: 0.45, org_structure: 0.3 },
  coverage_gap: { fix_agent: 0.4, add_skill: 0.9, team_capability: 0.6, brain_collaboration: 0.35, new_specialty: 0.7, org_structure: 0.3 },
  cost_regression: { fix_agent: 0.85, add_skill: 0.4, team_capability: 0.55, brain_collaboration: 0.7, new_specialty: 0.3, org_structure: 0.35 },
});

const REVERSIBILITY: Readonly<Record<ProposalKind, number>> = Object.freeze({
  fix_agent: 0.95,
  add_skill: 0.9,
  team_capability: 0.6,
  brain_collaboration: 0.7,
  new_specialty: 0.35,
  org_structure: 0.1,
});

const RISK_SCORE: Readonly<Record<EvolutionProposal['risk'], number>> = Object.freeze({
  low: 0.9,
  medium: 0.6,
  high: 0.3,
});

const EFFORT_SCORE: Readonly<Record<EvolutionProposal['cost']['effort'], number>> = Object.freeze({
  small: 1,
  medium: 0.6,
  large: 0.3,
});

function round(value: number): number {
  return Math.round(Math.max(0, Math.min(1, value)) * 1000) / 1000;
}

const CATALOG_TEAM = new Map(SPECIALTIES.map((profile) => [profile.id as string, profile.team as string]));

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Ownership check for a candidate that names specialties: an id must exist in the
 * catalog, and the team it is attached to must be the catalog's team. A candidate
 * that re-homes a specialty is changing ownership, which a version document may
 * not do silently.
 */
function specialtyMappingViolations(payload: unknown): string[] {
  const document = isRecord(payload) ? payload : {};
  const violations: string[] = [];
  const specialties = Array.isArray(document.specialties) ? document.specialties : [];
  for (const entry of specialties) {
    if (!isRecord(entry) || typeof entry.id !== 'string') continue;
    const team = typeof entry.team === 'string' ? entry.team : null;
    const catalogTeam = CATALOG_TEAM.get(entry.id);
    if (catalogTeam === undefined) {
      violations.push(`specialty "${entry.id}" is not in the canonical catalog`);
    } else if (team !== null && team !== catalogTeam) {
      violations.push(`specialty "${entry.id}" is mapped to "${team}" but the catalog places it in "${catalogTeam}"`);
    }
  }
  const agents = Array.isArray(document.agents) ? document.agents : [];
  for (const entry of agents) {
    if (!isRecord(entry) || typeof entry.specialty_id !== 'string') continue;
    if (!CATALOG_TEAM.has(entry.specialty_id)) {
      violations.push(`agent "${String(entry.id ?? 'unknown')}" names specialty "${entry.specialty_id}", which is not in the catalog`);
    }
  }
  return violations;
}

/**
 * Validate a candidate organization without touching the active one.
 *
 * `expectedParent` is the version the caller believes it is evolving; a
 * candidate derived from another parent is a conflict, not a candidate.
 */
export async function validateCandidateOrganization(
  candidate: CandidateOrganization,
  expectedParent: string,
): Promise<CandidateValidation> {
  const violations: CandidateViolation[] = [];
  let teamCount = 0;
  let specialtyCount = 0;

  if (candidate.schema_version !== ORGANIZATION_VERSION_SCHEMA) {
    violations.push({
      code: 'schema_incompatible',
      detail: `schema_version ${candidate.schema_version} is not ${ORGANIZATION_VERSION_SCHEMA}`,
    });
  }
  if (candidate.parent_version_id !== expectedParent) {
    violations.push({
      code: 'parent_version_conflict',
      detail: `candidate descends from ${candidate.parent_version_id} but ${expectedParent} is the active parent`,
    });
  }

  try {
    const digest = await organizationDigest(candidate.payload);
    if (digest !== candidate.digest) {
      violations.push({ code: 'digest_mismatch', detail: 'candidate bytes do not match its recorded digest' });
    }
  } catch (error) {
    violations.push({
      code: 'unreadable_payload',
      detail: error instanceof Error ? error.message : 'candidate payload is unreadable',
    });
  }

  try {
    const shape = organizationShapeOf(candidate.payload);
    teamCount = shape.teams.length;
    specialtyCount = shape.specialty_count;
    if (!isCanonicalShape(shape)) {
      violations.push({
        code: 'shape_mismatch',
        detail: `${shape.teams.length} teams / ${shape.specialty_count} specialties is not the canonical ${TEAMS.length} / ${EXPECTED_SPECIALTY_COUNT} shape`,
      });
    }
    for (const detail of specialtyMappingViolations(candidate.payload)) {
      violations.push({ code: 'shape_mismatch', detail });
    }
  } catch (error) {
    if (error instanceof OrganizationVersionError) {
      violations.push({ code: 'shape_mismatch', detail: error.message });
    } else {
      violations.push({
        code: 'unreadable_payload',
        detail: error instanceof Error ? error.message : 'candidate shape is unreadable',
      });
    }
  }

  const expectedId = await organizationVersionId({ revision: candidate.revision, source: 'persisted', digest: candidate.digest });
  if (expectedId !== candidate.version_id) {
    violations.push({
      code: 'identity_mismatch',
      detail: `version id "${candidate.version_id}" does not match its revision and digest ("${expectedId}")`,
    });
  }

  return {
    status: violations.length === 0 ? 'valid' : 'invalid',
    violations,
    organization_version_id: candidate.version_id,
    team_count: teamCount,
    specialty_count: specialtyCount,
    parent_organization_version: expectedParent,
  };
}

function dimension(score: number, rationale: string): DimensionScore {
  return { score: round(score), rationale };
}

/**
 * Score one proposal. Every score is a declared function of typed fields — risk,
 * cost, diff shape, diagnosis confidence and candidate validity — so two runs on
 * the same inputs produce the same numbers.
 */
export function evaluateProposal(input: {
  proposal: EvolutionProposal;
  diagnosis: EvolutionDiagnosis;
  candidate: CandidateValidation;
  evaluated_at: string;
  evaluator?: string;
}): ProposalEvaluation {
  const { proposal, diagnosis, candidate } = input;
  const coverage = NEED_COVERAGE[diagnosis.kind][proposal.kind];
  const latencyPenalty = Math.min(proposal.cost.latency_delta_ms, 1000) / 1000;
  const confidence = diagnosis.confidence;
  const independence = Math.min(1, confidence.independent_origins / 3) * 0.7
    + (confidence.verified_evidence > 0 ? 0.3 : 0.1);
  const invalid = candidate.status === 'invalid';

  const dimensions: Record<EvaluationDimension, DimensionScore> = {
    need_coverage: dimension(
      coverage,
      `declared coverage of ${diagnosis.kind} by a ${proposal.kind} proposal is ${coverage}`,
    ),
    organization_compatibility: dimension(
      invalid ? 0 : proposal.structural_diff.structural ? 0.4 : 0.9,
      invalid
        ? `candidate organization is invalid: ${candidate.violations.map((violation) => violation.code).join(', ')}`
        : proposal.structural_diff.structural
          ? 'changes the organization shape, which the canonical contract does not allow without governance'
          : 'leaves the organization shape untouched',
    ),
    cost_latency: dimension(
      EFFORT_SCORE[proposal.cost.effort] * (1 - latencyPenalty * 0.5),
      `effort ${proposal.cost.effort}, latency delta ${proposal.cost.latency_delta_ms}ms`,
    ),
    operational_complexity: dimension(
      (6 - proposal.cost.operational_complexity) / 5,
      `operational complexity ${proposal.cost.operational_complexity}/5`,
    ),
    regression_risk: dimension(RISK_SCORE[proposal.risk], `declared risk ${proposal.risk}`),
    evidence_quality_independence: dimension(
      independence,
      `${confidence.independent_origins} independent origins, ${confidence.missions} missions, ${confidence.verified_evidence} verified evidence refs`,
    ),
    reversibility: dimension(REVERSIBILITY[proposal.kind], `a ${proposal.kind} change is ${REVERSIBILITY[proposal.kind] >= 0.8 ? 'cheap' : 'expensive'} to reverse`),
    structural_change: dimension(proposal.structural_diff.structural ? 0.2 : 1, proposal.structural_diff.structural ? 'changes structure' : 'changes no structure'),
  };

  return {
    evaluation_id: `eval_${proposal.proposal_id.replace(/^prop_/, '')}`,
    contract_version: '1.0.0',
    proposal_id: proposal.proposal_id,
    proposal_version: proposal.version,
    parent_organization_version: proposal.parent_organization_version,
    candidate,
    dimensions,
    evaluated_at: input.evaluated_at,
    evaluator: input.evaluator ?? 'evolution-control-plane',
  };
}

function dominates(left: ProposalEvaluation, right: ProposalEvaluation): boolean {
  let strictlyBetter = false;
  for (const dimensionName of EVALUATION_DIMENSIONS) {
    const a = left.dimensions[dimensionName].score;
    const b = right.dimensions[dimensionName].score;
    if (a < b) return false;
    if (a > b) strictlyBetter = true;
  }
  return strictlyBetter;
}

function total(evaluation: ProposalEvaluation): number {
  const sum = EVALUATION_DIMENSIONS.reduce((accumulator, name) => accumulator + evaluation.dimensions[name].score, 0);
  return Math.round((sum / EVALUATION_DIMENSIONS.length) * 1000) / 1000;
}

/**
 * Compare competing proposals.
 *
 * Order: drop dominated proposals, then rank survivors by evidence independence,
 * reversibility, need coverage and finally total. Every discarded option keeps
 * its reason in `rejected`, and the result is a recommendation only.
 */
export function compareProposals(input: {
  diagnosis: EvolutionDiagnosis;
  evaluations: readonly ProposalEvaluation[];
  compared_at: string;
}): ProposalComparison {
  const { diagnosis, evaluations } = input;
  const valid = evaluations.filter((evaluation) => evaluation.candidate.status === 'valid');
  const ranking: ProposalRanking[] = evaluations.map((evaluation) => {
    const dominatedBy = evaluations
      .filter((other) => other.proposal_id !== evaluation.proposal_id && dominates(other, evaluation))
      .map((other) => other.proposal_id)
      .sort();
    return {
      proposal_id: evaluation.proposal_id,
      total: total(evaluation),
      dominated: dominatedBy.length > 0,
      dominated_by: dominatedBy,
    };
  }).sort((a, b) => b.total - a.total || a.proposal_id.localeCompare(b.proposal_id));

  const survivors = valid.filter((evaluation) => !ranking.find((entry) => entry.proposal_id === evaluation.proposal_id)?.dominated);
  const tieBreak: readonly EvaluationDimension[] = [
    'evidence_quality_independence',
    'reversibility',
    'need_coverage',
    'organization_compatibility',
  ];
  const ordered = [...survivors].sort((a, b) => {
    for (const dimensionName of tieBreak) {
      const difference = b.dimensions[dimensionName].score - a.dimensions[dimensionName].score;
      if (difference !== 0) return difference;
    }
    return total(b) - total(a);
  });

  const recommended = ordered[0] ?? null;
  const rejected: { proposal_id: string; reason: string }[] = [];
  for (const evaluation of evaluations) {
    if (recommended && evaluation.proposal_id === recommended.proposal_id) continue;
    const entry = ranking.find((candidate) => candidate.proposal_id === evaluation.proposal_id);
    if (evaluation.candidate.status === 'invalid') {
      rejected.push({
        proposal_id: evaluation.proposal_id,
        reason: `candidate organization is invalid: ${evaluation.candidate.violations.map((violation) => violation.code).join(', ')}`,
      });
    } else if (entry?.dominated) {
      rejected.push({ proposal_id: evaluation.proposal_id, reason: `dominated on every dimension by ${entry.dominated_by.join(', ')}` });
    } else {
      const weaker = tieBreak.find(
        (dimensionName) => recommended !== null
          && evaluation.dimensions[dimensionName].score < recommended.dimensions[dimensionName].score,
      );
      rejected.push({
        proposal_id: evaluation.proposal_id,
        reason: weaker
          ? `lower ${weaker} (${evaluation.dimensions[weaker].score}) than the recommended option (${recommended?.dimensions[weaker].score})`
          : 'not selected: equal scores under the declared tie-break order',
      });
    }
  }

  return {
    comparison_id: `cmp_${diagnosis.diagnosis_id.replace(/^dx_/, '')}`,
    contract_version: '1.0.0',
    diagnosis_id: diagnosis.diagnosis_id,
    parent_organization_version: recommended?.parent_organization_version ?? evaluations[0]?.parent_organization_version ?? '',
    evaluations: [...evaluations],
    ranking,
    recommended_proposal_id: recommended?.proposal_id ?? null,
    selection_rationale: recommended
      ? `survivor of dominance, then ordered by ${tieBreak.join(' > ')}`
      : 'no valid candidate survived: every evaluated proposal failed candidate validation',
    rejected,
    activation: 'requires_human_authorization',
    policy: 'dominance_then_lexicographic',
    compared_at: input.compared_at,
  };
}
