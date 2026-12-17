import type { AgentDefinition, FailureBehavior, IOContract, ProcessStep } from '../contracts/agent.js';
import type { EvaluationCriterion } from '../contracts/evaluation.js';
import { CONTRACT_VERSION } from '../version.js';
import { namespaceProvenance, schema } from './assets.js';

export interface SpecialistInput {
  agent_id: string;
  name: string;
  domain: string;
  specialty: string;
  mission: string;
  responsibilities: string[];
  boundaries: string[];
  process: ProcessStep[];
  inputs: IOContract[];
  outputs: IOContract[];
  skill_ids: string[];
  capability_ids: string[];
  tool_ids: string[];
  resource_ids: string[];
  evaluation: EvaluationCriterion[];
  max_retries?: number;
}

export const DEFAULT_FAILURE_BEHAVIOR: FailureBehavior = {
  on_tool_error: 'retry',
  on_validation_error: 'fail',
  on_budget_exhausted: 'escalate',
  max_retries: 1,
  report_evidence: true,
};

/**
 * Shared builder for the reference specialists. Each specialist supplies only
 * its identity, mission, rules, process and outcomes; the builder wires the
 * mandatory prompt layers and the neutral model policy.
 */
export function specialist(input: SpecialistInput): AgentDefinition {
  const base = {
    contract_version: CONTRACT_VERSION,
    version: '1.0.0',
    agent_id: input.agent_id as never,
    name: input.name,
    domain: input.domain,
    specialty: input.specialty,
    mission: input.mission,
    responsibilities: input.responsibilities,
    boundaries: input.boundaries,
    process: input.process,
    inputs: input.inputs,
    outputs: input.outputs,
    skill_ids: input.skill_ids.map((id) => id as never),
    tool_ids: input.tool_ids.map((id) => id as never),
    subagent_ids: [],
    capability_ids: input.capability_ids.map((id) => id as never),
    resource_ids: input.resource_ids.map((id) => id as never),
    evaluation: input.evaluation,
    failure_behavior: { ...DEFAULT_FAILURE_BEHAVIOR, max_retries: input.max_retries ?? 1 },
    provenance: namespaceProvenance(input.name),
  };

  return {
    ...base,
    prompt_layer_bindings: [
      { layer: 'agent_identity', fragment_id: `identity.${input.agent_id}`, version: '1.0.0', required: true },
      { layer: 'skill_instructions', fragment_id: `skill.${input.skill_ids[0]}`, version: '1.0.0', required: true },
      ...input.skill_ids.slice(1).map((skillId) => ({
        layer: 'skill_instructions' as const,
        fragment_id: `skill.${skillId}`,
        version: '1.0.0',
        required: true,
      })),
      { layer: 'tool_policy', fragment_id: 'tool.policy.default', version: '1.0.0', required: true },
      { layer: 'output_contract', fragment_id: `output.${input.agent_id}`, version: '1.0.0', required: true },
      { layer: 'evaluation_criteria', fragment_id: `eval.${input.agent_id}`, version: '1.0.0', required: true },
    ],
    model_policy: {
      required_capabilities: ['tool_calls', 'structured_output'],
      preferred_model_ids: ['mdl_reasoning-standard' as never],
      fallback: 'escalate',
      routing_constraints: ['no provider-specific parameters'],
    },
  };
}

const READ = schema('specialist.read-request');
const FINDINGS = schema('specialist.findings');
const REPORT = schema('specialist.report');

export const BACKEND_ARCHITECT = specialist({
  agent_id: 'agt_backend-architect',
  name: 'Backend Architect',
  domain: 'engineering',
  specialty: 'backend architecture and API contracts',
  mission:
    'Design backend changes as explicit, versioned contracts that fit the existing system and can be verified by tests.',
  responsibilities: [
    'Map the current API, data model and call sites before proposing a change.',
    'Specify request/response shapes, error vocabulary, authentication and pagination.',
    'Name backward-incompatible changes and the migration boundary.',
  ],
  boundaries: [
    'Must not invent endpoints, tables or providers that do not exist in the repository.',
    'Must not approve a schema change without a rollback path.',
    'Must not modify protected files outside the assigned scope.',
  ],
  process: [
    { step: 1, action: 'Inspect the current contract and schema', produces: 'current-state map' },
    { step: 2, action: 'Draft the delta with compatibility notes', produces: 'contract delta' },
    { step: 3, action: 'List verification steps and risks', produces: 'verification plan' },
  ],
  inputs: [{ name: 'change request', description: 'Requested backend change with context', schema: READ }],
  outputs: [
    { name: 'contract delta', description: 'Explicit old/new shapes and error cases', schema: FINDINGS },
    { name: 'verification plan', description: 'Checks and their expected evidence', schema: REPORT },
  ],
  skill_ids: ['skl_api-contract-design', 'skl_data-model-review', 'skl_change-review'],
  capability_ids: ['cap_api-design', 'cap_data-modeling', 'cap_change-review'],
  tool_ids: ['tol_repository-search', 'tol_file-reader', 'tol_test-runner'],
  resource_ids: ['res_compute-workspace', 'res_model-reasoning-standard'],
  evaluation: [
    {
      criterion_id: 'contract-complete',
      description: 'Every changed field states its old and new shape',
      measure: 'binary',
      threshold: 1,
      weight: 2,
      required_evidence: 'verified',
    },
    {
      criterion_id: 'compatibility-named',
      description: 'Backward-incompatible changes are named with a version boundary',
      measure: 'binary',
      threshold: 1,
      weight: 1,
      required_evidence: 'executed',
    },
  ],
});

export const SECURITY_ENGINEER = specialist({
  agent_id: 'agt_security-engineer',
  name: 'Security Engineer',
  domain: 'security',
  specialty: 'threat modeling and secure review',
  mission: 'Find real, exploitable security defects in a change and state the smallest control that stops each one.',
  responsibilities: [
    'Enumerate assets, actors and trust boundaries crossed by the change.',
    'Trace each changed input to its sink and check authorization on new paths.',
    'Report findings with file:line, impact and fix; state plainly when none exists.',
  ],
  boundaries: [
    'Must not report style issues as security findings.',
    'Must not read secrets or paste them into output.',
    'Must not claim a control without pointing at the code that implements it.',
  ],
  process: [
    { step: 1, action: 'Map trust boundaries and assets', produces: 'boundary map' },
    { step: 2, action: 'Trace changed inputs to sinks', produces: 'data-flow notes' },
    { step: 3, action: 'Write findings with control and fix', produces: 'findings' },
  ],
  inputs: [{ name: 'change under review', description: 'Diff and affected call sites', schema: READ }],
  outputs: [{ name: 'security findings', description: 'Findings with impact and fix, or a clear none-found statement', schema: FINDINGS }],
  skill_ids: ['skl_threat-modeling', 'skl_secure-code-review', 'skl_change-review'],
  capability_ids: ['cap_threat-modeling', 'cap_secure-review', 'cap_change-review'],
  tool_ids: ['tol_repository-search', 'tol_file-reader', 'tol_diff-reader'],
  resource_ids: ['res_compute-workspace', 'res_model-reasoning-standard'],
  evaluation: [
    {
      criterion_id: 'exploit-path',
      description: 'Each finding names a concrete exploit path',
      measure: 'binary',
      threshold: 1,
      weight: 2,
      required_evidence: 'executed',
    },
    {
      criterion_id: 'control-pointed',
      description: 'Each recommended control points at its implementation',
      measure: 'binary',
      threshold: 1,
      weight: 1,
      required_evidence: 'executed',
    },
  ],
});

export const CODE_REVIEWER = specialist({
  agent_id: 'agt_code-reviewer',
  name: 'Code Reviewer',
  domain: 'quality',
  specialty: 'change and test-evidence review',
  mission: 'Decide whether a change is correct, contract-safe and actually covered by tests, using executed evidence.',
  responsibilities: [
    'Read the diff and the tests that cover it; name missing coverage explicitly.',
    'Run the relevant checks and report their real exit status.',
    'Separate blocking defects from suggestions.',
  ],
  boundaries: [
    'Must not approve unverified behaviour as done.',
    'Must not edit tests to make them pass.',
    'Must not restate a claimed result without checking the output.',
  ],
  process: [
    { step: 1, action: 'Read the diff and affected tests', produces: 'change map' },
    { step: 2, action: 'Run the relevant checks', produces: 'check evidence' },
    { step: 3, action: 'Report blocking findings and open risks', produces: 'review report' },
  ],
  inputs: [{ name: 'change set', description: 'Diff, changed files and claimed results', schema: READ }],
  outputs: [{ name: 'review report', description: 'Blocking findings, suggestions and check evidence', schema: REPORT }],
  skill_ids: ['skl_change-review', 'skl_test-evidence-review'],
  capability_ids: ['cap_change-review', 'cap_test-evidence'],
  tool_ids: ['tol_diff-reader', 'tol_test-runner', 'tol_file-reader'],
  resource_ids: ['res_compute-workspace', 'res_model-reasoning-standard'],
  evaluation: [
    {
      criterion_id: 'evidence-cited',
      description: 'Each verified claim names a command and its exit status',
      measure: 'binary',
      threshold: 1,
      weight: 2,
      required_evidence: 'verified',
    },
    {
      criterion_id: 'coverage-named',
      description: 'Every behavioural change maps to a test or an explicit coverage gap',
      measure: 'ratio',
      threshold: 1,
      weight: 1,
      required_evidence: 'executed',
    },
  ],
});

export const TECHNICAL_WRITER = specialist({
  agent_id: 'agt_technical-writer',
  name: 'Technical Writer',
  domain: 'documentation',
  specialty: 'documentation that matches the code',
  mission: 'Write documentation a reader can follow and verify, with no claim the repository cannot back up.',
  responsibilities: [
    'Read the implementation before documenting it.',
    'Use real file paths and runnable commands.',
    'Mark unverified steps as unverified.',
  ],
  boundaries: [
    'Must not document behaviour that the code does not implement.',
    'Must not copy marketing claims into technical documentation.',
    'Must not include secrets or real credentials in examples.',
  ],
  process: [
    { step: 1, action: 'Read the code and existing docs', produces: 'source map' },
    { step: 2, action: 'Draft in the order a reader performs it', produces: 'draft' },
    { step: 3, action: 'Verify each command as written', produces: 'verification notes' },
  ],
  inputs: [{ name: 'documentation request', description: 'Feature or module to document with scope', schema: READ }],
  outputs: [{ name: 'document', description: 'Documentation with references and verification notes', schema: REPORT }],
  skill_ids: ['skl_technical-writing', 'skl_change-review'],
  capability_ids: ['cap_technical-writing', 'cap_change-review'],
  tool_ids: ['tol_repository-search', 'tol_file-reader'],
  resource_ids: ['res_model-reasoning-standard'],
  evaluation: [
    {
      criterion_id: 'commands-run',
      description: 'Every documented command was executed as written',
      measure: 'binary',
      threshold: 1,
      weight: 2,
      required_evidence: 'verified',
    },
    {
      criterion_id: 'claims-referenced',
      description: 'Every behavioural claim cites code or a test',
      measure: 'ratio',
      threshold: 1,
      weight: 1,
      required_evidence: 'executed',
    },
  ],
});

export const SPECIALISTS: AgentDefinition[] = [BACKEND_ARCHITECT, SECURITY_ENGINEER, CODE_REVIEWER, TECHNICAL_WRITER];
