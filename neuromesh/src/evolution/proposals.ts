/**
 * Stage 5 P2 — competing proposals for one diagnosis.
 *
 * A diagnosis does not imply a fix: the same gap can be closed by patching an
 * agent, adding a skill, extending a team's capability, rewiring collaboration,
 * minting a specialty or reorganizing. The generator emits the whole candidate
 * set (bounded by policy) instead of one answer, so the comparison has something
 * to choose between.
 *
 * Nothing here touches the active organization: proposals carry their parent
 * version and are inert until a human authorizes them.
 */
import { digestOf, canonicalJson } from '../durable/canonical.js';
import {
  EVOLUTION_POLICY_V1,
  isStructuralProposal,
  type DiagnosisKind,
  type EvolutionDiagnosis,
  type EvolutionEvidenceRef,
  type EvolutionProposal,
  type EvolutionPolicy,
  type ProposalAlternative,
  type ProposalCost,
  type ProposalKind,
  type ProposalTarget,
  type RiskLevel,
  type StructuralDiff,
} from './contracts.js';
import { assertProposalTargetAllowed } from './lifecycle.js';

interface Template {
  kind: ProposalKind;
  op: StructuralDiff['op'];
  pathSuffix: string;
  risk: RiskLevel;
  cost: ProposalCost;
  title: (subject: string, diagnosis: EvolutionDiagnosis) => string;
  problem: (subject: string, diagnosis: EvolutionDiagnosis) => string;
  rationale: string;
  after: (subject: string) => string;
  constraints: string[];
  assumptions: string[];
}

const TEMPLATES: Readonly<Record<ProposalKind, Template>> = Object.freeze({
  fix_agent: {
    kind: 'fix_agent',
    op: 'patch_agent',
    pathSuffix: 'agents',
    risk: 'low',
    cost: { effort: 'small', latency_delta_ms: 0, operational_complexity: 1 },
    title: (subject) => `Correct the agent handling ${subject}`,
    problem: (subject) => `the agent execution behind ${subject} produces the observed gap`,
    rationale: 'a correction inside an existing agent changes no structure and is reversible by restoring its previous prompt',
    after: (subject) => `prompt and guard for the agent behind ${subject}`,
    constraints: ['no new tool permissions', 'reversible by restoring the previous prompt'],
    assumptions: ['the gap is in execution, not in the catalog'],
  },
  add_skill: {
    kind: 'add_skill',
    op: 'add_skill',
    pathSuffix: 'skills',
    risk: 'low',
    cost: { effort: 'small', latency_delta_ms: 0, operational_complexity: 1 },
    title: (subject) => `Add the missing skill for ${subject}`,
    problem: (subject) => `no skill in the current catalog covers ${subject}`,
    rationale: 'a skill is a bounded capability with its own success criteria; it adds no agent and no team',
    after: (subject) => `skill declaration for ${subject}`,
    constraints: ['the skill must declare its own evidence level', 'no permission expansion'],
    assumptions: ['the capability is missing rather than misrouted'],
  },
  team_capability: {
    kind: 'team_capability',
    op: 'extend_team_capability',
    pathSuffix: 'teams',
    risk: 'medium',
    cost: { effort: 'medium', latency_delta_ms: 0, operational_complexity: 2 },
    title: (subject) => `Extend the team capability covering ${subject}`,
    problem: (subject) => `the owning team's declared capability does not cover ${subject}`,
    rationale: 'the capability belongs to a canonical team, so extending it keeps the 10-team shape intact',
    after: (subject) => `declared capability entry for ${subject}`,
    constraints: ['team count stays at 10', 'QA/Quality, Tester and Deployment stay independent'],
    assumptions: ['the gap sits inside one existing team'],
  },
  brain_collaboration: {
    kind: 'brain_collaboration',
    op: 'rewire_brain_link',
    pathSuffix: 'brains',
    risk: 'medium',
    cost: { effort: 'medium', latency_delta_ms: 120, operational_complexity: 2 },
    title: (subject) => `Rewire brain collaboration around ${subject}`,
    problem: (subject) => `handoffs around ${subject} lose context or verification`,
    rationale: 'collaboration is already a first-class contract in the cognition layer; rewiring reuses it',
    after: (subject) => `brain link for ${subject}`,
    constraints: ['the central brain keeps final synthesis', 'no new runtime'],
    assumptions: ['the gap is coordination, not capability'],
  },
  new_specialty: {
    kind: 'new_specialty',
    op: 'add_specialty',
    pathSuffix: 'specialties',
    risk: 'high',
    cost: { effort: 'large', latency_delta_ms: 0, operational_complexity: 3 },
    title: (subject) => `Create a specialty for ${subject}`,
    problem: (subject) => `no specialty owns ${subject}, so it has no owner, no tests and no review path`,
    rationale: 'a specialty gives the capability an owner and a verification path, at the cost of changing the catalog',
    after: (subject) => `specialty profile for ${subject}`,
    constraints: ['the specialty count changes, so the canonical shape changes', 'a human must authorize the change'],
    assumptions: ['the capability is durable, not incidental'],
  },
  org_structure: {
    kind: 'org_structure',
    op: 'reorganize',
    pathSuffix: 'organization',
    risk: 'high',
    cost: { effort: 'large', latency_delta_ms: 0, operational_complexity: 5 },
    title: (subject) => `Reorganize the units that own ${subject}`,
    problem: (subject) => `responsibility for ${subject} is split across units, which is the root of the gap`,
    rationale: 'reorganization fixes ownership rather than symptoms, and is therefore the most expensive and least reversible option',
    after: (subject) => `ownership map for ${subject}`,
    constraints: ['11 teams and 119 specialties must be preserved or re-pinned by governance', 'a human must authorize the change'],
    assumptions: ['the split is organizational, not a single agent defect'],
  },
});

const CANDIDATES: Readonly<Record<DiagnosisKind, readonly ProposalKind[]>> = Object.freeze({
  capability_gap: ['fix_agent', 'add_skill', 'new_specialty', 'brain_collaboration'],
  specialty_gap: ['new_specialty', 'add_skill', 'fix_agent'],
  team_capability_gap: ['team_capability', 'fix_agent', 'brain_collaboration'],
  collaboration_bottleneck: ['brain_collaboration', 'team_capability', 'org_structure'],
  verification_gap: ['brain_collaboration', 'fix_agent', 'add_skill'],
  coverage_gap: ['add_skill', 'new_specialty', 'fix_agent'],
  cost_regression: ['fix_agent', 'brain_collaboration', 'team_capability'],
});

function targetFor(kind: ProposalKind, diagnosis: EvolutionDiagnosis, team: string | null): ProposalTarget {
  const id = diagnosis.subject.id;
  const specialty = diagnosis.subject.kind === 'specialty' ? id : null;
  return {
    team,
    specialty,
    agent: diagnosis.subject.kind === 'agent' ? id : null,
    brain_link: kind === 'brain_collaboration' || kind === 'org_structure' ? id : null,
  };
}

function successCriteria(diagnosis: EvolutionDiagnosis): string[] {
  const subject = diagnosis.subject.id;
  const origins = diagnosis.confidence.independent_origins;
  return [
    `the ${diagnosis.kind} signal for "${subject}" disappears across at least ${origins} independent origins`,
    `no new failure origin appears for "${subject}" in the following missions`,
    'the change is recorded in evolution lineage with its evidence references',
  ];
}

function failureCriteria(diagnosis: EvolutionDiagnosis): string[] {
  const subject = diagnosis.subject.id;
  return [
    `the signal for "${subject}" persists or increases after the change`,
    'verification evidence stays absent, so the effect cannot be attributed',
    'the change needs a second structural change to work, which means the diagnosis was wrong',
  ];
}

export interface ProposalContext {
  parentOrganizationVersion: string;
  /** Team key the subject belongs to, when the caller knows it. */
  team?: string | null;
  now: string;
  policy?: EvolutionPolicy;
  produced_by?: string;
}

/**
 * Generate the competing candidate set for one confirmed diagnosis.
 *
 * A non-confirmed diagnosis yields nothing: a proposal built on `insufficient_data`
 * would launder a guess into a plan.
 */
export async function generateProposals(
  diagnosis: EvolutionDiagnosis,
  context: ProposalContext,
): Promise<EvolutionProposal[]> {
  if (diagnosis.status !== 'confirmed') return [];
  const policy = context.policy ?? EVOLUTION_POLICY_V1;
  const team = context.team ?? null;
  const all = CANDIDATES[diagnosis.kind];
  const chosen = all.slice(0, Math.max(1, policy.max_proposals_per_diagnosis));
  const subject = diagnosis.subject.id;
  const proposals: EvolutionProposal[] = [];

  for (const kind of chosen) {
    const template = TEMPLATES[kind];
    const path = `${template.pathSuffix}/${subject}`;
    assertProposalTargetAllowed(path);
    const structural = isStructuralProposal({ kind });
    const alternatives: ProposalAlternative[] = chosen
      .filter((other) => other !== kind)
      .map((other) => ({
        alternative_id: `${kind}-vs-${other}`,
        kind: other,
        description: TEMPLATES[other].title(subject, diagnosis),
        rejected: true,
        rejection_reason: structural
          ? `"${other}" was not chosen for this proposal because this option needs a governed structural change`
          : `"${other}" was not chosen because it changes more structure than this option`,
      }));

    const proposalId = await digestOf(canonicalJson({
      namespace: 'neuromesh.evolution.proposal',
      diagnosis_id: diagnosis.diagnosis_id,
      kind,
      parent_organization_version: context.parentOrganizationVersion,
      version: 1,
    }));

    const evidence: EvolutionEvidenceRef[] = [...diagnosis.evidence];
    proposals.push({
      proposal_id: `prop_${proposalId.slice(0, 32)}`,
      contract_version: '1.0.0',
      version: 1,
      revision: 0,
      diagnosis_id: diagnosis.diagnosis_id,
      kind,
      title: template.title(subject, diagnosis),
      problem: template.problem(subject, diagnosis),
      rationale: template.rationale,
      target: targetFor(kind, diagnosis, team),
      parent_organization_version: context.parentOrganizationVersion,
      structural_diff: {
        op: template.op,
        path,
        before: null,
        after: template.after(subject),
        structural,
      },
      risk: template.risk,
      cost: template.cost,
      constraints: [...template.constraints, 'cannot be activated without a human authorization decision'],
      assumptions: [...template.assumptions, 'the diagnosis evidence is representative of the following missions'],
      success_criteria: successCriteria(diagnosis),
      failure_criteria: failureCriteria(diagnosis),
      evidence,
      alternatives,
      requires_human_authorization: true,
      state: 'proposed',
      produced_by: context.produced_by ?? 'evolution-control-plane',
      created_at: context.now,
      updated_at: context.now,
    });
  }
  return proposals;
}

/** Why a proposal was rejected, kept with the proposal rather than dropped. */
export function rejectionRecord(proposal: EvolutionProposal, reason: string): {
  proposal_id: string;
  proposal_version: number;
  reason: string;
} {
  return { proposal_id: proposal.proposal_id, proposal_version: proposal.version, reason };
}
