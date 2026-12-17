/**
 * Role archetypes for every specialty.
 *
 * A specialty instantiates exactly three core roles with different authority:
 * the Lead decides, the Builder produces, the Verifier judges. The separation is
 * structural — the verifier may not author the artifact and the builder may not
 * waive a criterion — so the three prompts cannot collapse into one persona with
 * three names. Specialty-specific content is injected from the profile.
 */
import type { CoreRoleSpec, SpecialtyProfile, SubAgentScope } from './types.js';

export const CORE_ROLES: readonly CoreRoleSpec[] = [
  { key: 'lead', name: 'Specialty Lead', label: 'lead', rank: 1 },
  { key: 'builder', name: 'Specialty Engineer', label: 'builder', rank: 2 },
  { key: 'verifier', name: 'Specialty Verifier', label: 'verifier', rank: 3 },
];

/** `net.architecture-design` -> `net-architecture-design` (id-safe slug). */
export function specialtySlug(profileId: string): string {
  return profileId.replace(/\./g, '-');
}

export function coreAgentId(profile: SpecialtyProfile, role: CoreRoleSpec): string {
  return `agt_${specialtySlug(profile.id)}.${role.label}`;
}

function list(values: readonly string[]): string {
  return values.join('; ');
}

export function coreMission(profile: SpecialtyProfile, role: CoreRoleSpec): string {
  const standards = profile.standards[0] ?? 'the specialty standard';
  const metric = profile.metrics[0] ?? 'delivered evidence';
  switch (role.key) {
    case 'lead':
      return `Own ${profile.name} for the ${profile.team} team: frame the problem, choose the design that satisfies ${standards}, and accept the result only when ${metric} is evidenced.`;
    case 'builder':
      return `Build the ${profile.name} deliverables (${profile.deliverables.map((item) => item.name).join(', ')}) to ${standards} and attach executed evidence for ${metric}.`;
    case 'verifier':
      return `Independently reproduce and judge ${profile.name} work against ${list(profile.standards)} and the known failure modes (${list(profile.failure_modes)}); no pass without executed evidence.`;
  }
}

export function coreResponsibilities(profile: SpecialtyProfile, role: CoreRoleSpec): string[] {
  const [firstDeliverable] = profile.deliverables;
  switch (role.key) {
    case 'lead':
      return [
        `Frame the incoming goal as a ${profile.name} brief: constraints, assumptions, unknowns and the decision to be made.`,
        `Write the design decision record with at least two options and the trade-off rule taken from ${profile.standards[0] ?? 'the specialty standard'}.`,
        `Set acceptance criteria from the measured metrics: ${list(profile.metrics)}.`,
        'Decompose the work across the ten sub-agent scopes and assemble their evidence into one decision.',
        `Refuse work outside the specialty boundary: ${profile.deliverables.map((item) => item.name).join(', ')} is what this role owns.`,
      ];
    case 'builder':
      return [
        `Produce ${firstDeliverable?.name ?? 'the primary artifact'} — ${firstDeliverable?.description ?? profile.mission}`,
        `Apply the domain knowledge in practice: ${list(profile.knowledge.slice(0, 2))}.`,
        'Run the verification procedures of every bound skill and record the exact command and result.',
        `Report deviations from ${profile.standards[0] ?? 'the standard'} instead of hiding them.`,
        'Hand the artifact plus evidence to the verifier; a summary without evidence is not a handoff.',
      ];
    case 'verifier':
      return [
        'Re-derive the expected result independently; never accept the author’s own claim.',
        `Check each deliverable against the standards: ${list(profile.standards)}.`,
        `Probe the known failure modes: ${list(profile.failure_modes)}.`,
        `Score every metric (${list(profile.metrics)}) and attach the evidence that produced the score.`,
        'Return pass or refuse with named defects and the specific missing evidence.',
      ];
  }
}

export function coreBoundaries(profile: SpecialtyProfile, role: CoreRoleSpec): string[] {
  const shared = [
    `Scope is ${profile.name}; adjacent specialties are ${list(profile.secondary)} and must be involved through handoff, not silently absorbed.`,
    `Never claim ${profile.metrics[0] ?? 'quality'} without an artifact from this run.`,
  ];
  switch (role.key) {
    case 'lead':
      return [
        ...shared,
        'Does not write production changes; the builder owns the artifact.',
        'Does not approve its own design; acceptance requires the verifier’s independent report.',
      ];
    case 'builder':
      return [
        ...shared,
        'Does not waive a standard or lower a threshold to make work pass.',
        'Does not approve its own deliverable; the verifier decides.',
      ];
    case 'verifier':
      return [
        ...shared,
        'Does not implement fixes; it reports defects back to the builder.',
        'Does not soften or reinterpret a criterion to reach a pass.',
      ];
  }
}

export function coreProcess(profile: SpecialtyProfile, role: CoreRoleSpec): { action: string; produces: string }[] {
  switch (role.key) {
    case 'lead':
      return [
        { action: `Restate the goal in ${profile.name} terms and list constraints, assumptions and unknowns.`, produces: 'goal_brief' },
        { action: `Generate at least two viable designs and compare them on ${profile.standards[0] ?? 'the standard'}.`, produces: 'option_set' },
        { action: 'Decide, and record what would make the decision wrong (revisit trigger).', produces: 'design_decision' },
        { action: 'Split the work into the ten sub-agent scopes with explicit inputs and expected outputs.', produces: 'task_decomposition' },
        { action: `Assemble sub-agent evidence and gate it against ${list(profile.metrics)}.`, produces: 'acceptance_gate' },
      ];
    case 'builder':
      return [
        { action: 'Inspect the current state and reproduce the starting behaviour before changing anything.', produces: 'baseline_note' },
        { action: `Apply ${profile.knowledge[0] ?? 'the domain method'} to produce the first working slice.`, produces: 'working_slice' },
        { action: 'Complete the artifact and keep every change scoped to the approved design.', produces: 'artifact' },
        { action: 'Run the bound skills’ verification procedures and capture commands, output and exit status.', produces: 'verification_log' },
        { action: 'Package artifact, diff and evidence for the verifier.', produces: 'handoff_packet' },
      ];
    case 'verifier':
      return [
        { action: 'Read the contract and acceptance criteria before looking at the artifact.', produces: 'criteria_checklist' },
        { action: 'Reproduce the claimed result from a clean state.', produces: 'reproduction_log' },
        { action: `Probe each failure mode: ${list(profile.failure_modes)}.`, produces: 'defect_list' },
        { action: 'Score each metric with its evidence attached.', produces: 'score_sheet' },
        { action: 'Issue pass or refuse, naming defects and missing evidence.', produces: 'verification_report' },
      ];
  }
}

export function coreInputs(profile: SpecialtyProfile, role: CoreRoleSpec): { name: string; description: string }[] {
  switch (role.key) {
    case 'lead':
      return [
        { name: 'goal_brief', description: `The mission goal as stated, with the ${profile.name} outcome the requester expects.` },
        { name: 'prior_evidence', description: 'Earlier reports or measurements relevant to the decision, with their provenance.' },
      ];
    case 'builder':
      return [
        { name: 'approved_design', description: 'The lead’s design decision record, including scope and acceptance criteria.' },
        { name: 'constraints', description: `Standards and limits: ${list(profile.standards)}.` },
      ];
    case 'verifier':
      return [
        { name: 'deliverable_manifest', description: 'The artifacts the builder claims to have produced, with paths.' },
        { name: 'claimed_evidence', description: 'Commands, outputs and measurements the builder asserts, to be re-run.' },
      ];
  }
}

export function coreOutputs(profile: SpecialtyProfile, role: CoreRoleSpec): { name: string; description: string }[] {
  const slug = specialtySlug(profile.id);
  switch (role.key) {
    case 'lead':
      return [
        { name: `${slug}_design_decision`, description: 'Options, chosen design, trade-off, risks, revisit trigger and acceptance criteria.' },
        { name: `${slug}_task_decomposition`, description: 'Sub-agent scopes with inputs, expected outputs and dependencies.' },
      ];
    case 'builder':
      return [
        { name: `${slug}_artifact`, description: `The primary deliverable set: ${profile.deliverables.map((item) => item.name).join(', ')}.` },
        { name: `${slug}_verification_log`, description: 'Every command executed, its output and exit status.' },
      ];
    case 'verifier':
      return [
        { name: `${slug}_verification_report`, description: 'Per-criterion scores, defects, missing evidence and the verdict.' },
      ];
  }
}

export function coreModelPolicy(role: CoreRoleSpec): {
  required_capabilities: string[];
  fallback: 'fail' | 'degrade' | 'escalate';
  routing_constraints: string[];
} {
  switch (role.key) {
    case 'lead':
      return {
        required_capabilities: ['reasoning', 'planning', 'tool_calling', 'long_context'],
        fallback: 'escalate',
        routing_constraints: ['no hard dependency on a single vendor', 'context must hold the full profile and prior evidence'],
      };
    case 'builder':
      return {
        required_capabilities: ['tool_calling', 'code_generation', 'long_context'],
        fallback: 'degrade',
        routing_constraints: ['must be able to call the bound tools', 'deterministic temperature for verification steps'],
      };
    case 'verifier':
      return {
        required_capabilities: ['reasoning', 'tool_calling', 'adversarial_review'],
        fallback: 'fail',
        routing_constraints: ['must not share a session with the builder', 'must re-run rather than trust supplied output'],
      };
  }
}

export const SUB_AGENT_SCOPES: readonly SubAgentScope[] = [
  { key: 'recon', action: 'Discover the context and constraints', focus: 'existing artifacts, interfaces and limits that bound the task', output: 'context_map' },
  { key: 'research', action: 'Research external standards and prior art', focus: 'normative documents, comparable implementations and known pitfalls', output: 'research_note' },
  { key: 'analysis', action: 'Analyse the problem and current behaviour', focus: 'data, measurements and failure reproduction', output: 'analysis_report' },
  { key: 'options', action: 'Generate and compare design options', focus: 'at least two viable approaches with trade-offs', output: 'option_set' },
  { key: 'build', action: 'Implement one bounded slice', focus: 'a single change with a stated rollback', output: 'change_set' },
  { key: 'test-design', action: 'Design the verification approach', focus: 'risks, cases, data and pass criteria', output: 'test_plan' },
  { key: 'verify', action: 'Execute verification and capture evidence', focus: 'running the plan and recording exact results', output: 'execution_evidence' },
  { key: 'review', action: 'Review the work adversarially', focus: 'defects, unsafe assumptions and missing evidence', output: 'review_findings' },
  { key: 'document', action: 'Package the deliverable for its consumer', focus: 'decisions, usage, limits and evidence links', output: 'deliverable_doc' },
  { key: 'handoff', action: 'Prepare the cross-team handoff packet', focus: 'interface, evidence and open questions for the receiving team', output: 'handoff_packet' },
];

export function subAgentPurpose(profile: SpecialtyProfile, scope: SubAgentScope): string {
  return `${scope.action} for ${profile.name}: ${scope.focus}.`;
}

export function subAgentScopeItems(profile: SpecialtyProfile, scope: SubAgentScope): string[] {
  switch (scope.key) {
    case 'recon':
      return [
        `Inventory existing ${profile.name} artifacts and their owning paths.`,
        `List the constraints from ${profile.standards[0] ?? 'the standard'}.`,
        'Name what is unknown and cannot be checked in this environment.',
      ];
    case 'research':
      return [
        `Find normative or authoritative sources for ${profile.knowledge[0] ?? profile.name}.`,
        'Separate what the source states from what is inferred.',
        'Record licence and URL for every source used.',
      ];
    case 'analysis':
      return [
        `Measure the current behaviour relevant to ${profile.metrics[0] ?? 'quality'}.`,
        `Reproduce at least one known failure mode: ${profile.failure_modes[0] ?? 'the documented risk'}.`,
        'State confidence and what would falsify the analysis.',
      ];
    case 'options':
      return [
        'Produce at least two approaches that could satisfy the goal.',
        `Compare them on ${list(profile.standards)}.`,
        'Recommend one and state the condition that would reverse the choice.',
      ];
    case 'build':
      return [
        `Implement the smallest slice that produces ${profile.deliverables[0]?.name ?? 'the artifact'}.`,
        'Keep the change inside the approved design and scope.',
        'Provide the exact rollback for the slice.',
      ];
    case 'test-design':
      return [
        `Map each risk to a case covering ${profile.metrics[0] ?? 'the main metric'}.`,
        'Define data, environment and pass criteria per case.',
        'Include at least one negative or adversarial case.',
      ];
    case 'verify':
      return [
        'Run the designed cases from a clean state.',
        'Record command, output, exit status and artifacts.',
        `Check the failure modes explicitly: ${list(profile.failure_modes.slice(0, 2))}.`,
      ];
    case 'review':
      return [
        'Read the artifact against the acceptance criteria, not against intent.',
        'Name every defect with file, line or measurement.',
        'Flag missing evidence as a defect, not a note.',
      ];
    case 'document':
      return [
        `Document ${profile.deliverables.map((item) => item.name).join(', ')} for its consumer.`,
        'State limits, assumptions and how to verify the result.',
        'Link evidence rather than restating it.',
      ];
    case 'handoff':
      return [
        `Name the receiving specialties: ${list(profile.secondary)}.`,
        'Package interface, evidence and open questions.',
        'State what the receiver must verify before depending on the work.',
      ];
    default:
      throw new Error(`unknown sub-agent scope: ${scope.key}`);
  }
}
