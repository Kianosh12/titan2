/**
 * Acceptance matrix for Phase 1. Every criterion from the mission brief is
 * listed once with either an automated test or an explicitly documented
 * verification. tests/acceptance.test.ts enforces that both forms are present
 * and that no criterion is orphaned.
 */
export type AcceptanceVerification =
  | { kind: 'test'; refs: string[] }
  | { kind: 'documented'; rationale: string };

export interface AcceptanceCriterion {
  id: string;
  requirement: string;
  verification: AcceptanceVerification;
}

export const ACCEPTANCE_CRITERIA: AcceptanceCriterion[] = [
  {
    id: 'AC-01',
    requirement: 'NeuroMesh is an independent foundational architecture with its own package, config and tests.',
    verification: { kind: 'test', refs: ['tests/isolation.test.ts::default Vite config selects agent-ui; neuromesh runs its own', 'tests/isolation.test.ts::package declares no runtime dependencies'] },
  },
  {
    id: 'AC-02',
    requirement: 'No existing Agent Mode, agent-ui or FreeLLMAPI source file is modified.',
    verification: { kind: 'test', refs: ['tests/baseline-governance.test.ts::accounts for every drifted path independently of the evaluator'] },
  },
  {
    id: 'AC-03',
    requirement: 'Brain contract supports central and team brains with hierarchical governance, local autonomy, ownership and delegation.',
    verification: { kind: 'test', refs: ['tests/brain-governance.test.ts::a team brain may not exceed its parent decision rights', 'tests/brain-governance.test.ts::central brain has no parent; team brain requires one', 'tests/brain-governance.test.ts::hierarchy cycle and unknown parent are rejected'] },
  },
  {
    id: 'AC-04',
    requirement: 'Agent, Unit, Team and Skill contracts are validated and references are checked.',
    verification: { kind: 'test', refs: ['tests/contracts.test.ts::agent definition requires mandatory prompt layers', 'tests/contracts.test.ts::team roles may only reference members', 'tests/contracts.test.ts::skill dependency cycle is rejected', 'tests/contracts.test.ts::unit requires a valid brain and boundaries'] },
  },
  {
    id: 'AC-05',
    requirement: 'Capability, Resource, Evidence, Provenance, Event, Memory, Evaluation and Adaptation contracts exist with validators.',
    verification: { kind: 'test', refs: ['tests/contracts.test.ts::verified evidence requires a sha256 artifact', 'tests/contracts.test.ts::capability tested level requires evidence', 'tests/contracts.test.ts::adaptation proposal must satisfy policy', 'tests/contracts.test.ts::mesh event and message validate actor, seq and payload', 'tests/contracts.test.ts::memory record requires scope, retention and provenance'] },
  },
  {
    id: 'AC-06',
    requirement: 'Ten prompt layers exist in a fixed precedence with a deterministic renderer and override prevention.',
    verification: { kind: 'test', refs: ['tests/prompt-composition.test.ts::rendering is byte-identical across runs', 'tests/prompt-composition.test.ts::layer order and trust are fixed', 'tests/prompt-precedence.test.ts::untrusted directives cannot override trusted policy', 'tests/prompt-precedence.test.ts::protected layers are never dropped for budget'] },
  },
  {
    id: 'AC-07',
    requirement: 'Skill, tool, sub-agent, agent, model and resource registries reject duplicates and incompatible majors.',
    verification: { kind: 'test', refs: ['tests/registries.test.ts::duplicate id and version is rejected', 'tests/registries.test.ts::incompatible contract major is rejected', 'tests/registries.test.ts::skill order is dependency-first', 'tests/registries.test.ts::subagent tree enforces depth and child limits'] },
  },
  {
    id: 'AC-08',
    requirement: 'The organizational graph exposes agents, skills, tools and ownership through queries.',
    verification: { kind: 'test', refs: ['tests/organization.test.ts::unit and team membership resolve to agents', 'tests/organization.test.ts::effective skills include team and unit inheritance', 'tests/organization.test.ts::ownership conflict and dangling references fail validation'] },
  },
  {
    id: 'AC-09',
    requirement: 'The lifecycle exposes explicit states, legal transitions, bounded retries and terminal states.',
    verification: { kind: 'test', refs: ['tests/lifecycle.test.ts::mission reaches completed through legal transitions', 'tests/lifecycle.test.ts::illegal transition is rejected', 'tests/lifecycle.test.ts::failed mission retries at most max_attempts', 'tests/lifecycle.test.ts::agent lifecycle enforces its own table'] },
  },
  {
    id: 'AC-10',
    requirement: 'Persistence, memory and event transport remain interfaces with minimal adapters.',
    verification: { kind: 'test', refs: ['tests/persistence.test.ts::definition stores keep versions and clone values', 'tests/persistence.test.ts::memory store enforces validation, ttl and cap', 'tests/events.test.ts::bus filters, counts dropped overflow and survives listener errors'] },
  },
  {
    id: 'AC-11',
    requirement: 'At least three representative specialists exist as validated Agent contracts with provenance.',
    verification: { kind: 'test', refs: ['tests/specialists.test.ts::catalog validates four specialists', 'tests/specialists.test.ts::specialists are adapted with licence provenance', 'tests/specialists.test.ts::each specialist renders a prompt from its bindings'] },
  },
  {
    id: 'AC-12',
    requirement: 'The research directory records sources, patterns, licensing, limitations and decisions.',
    verification: { kind: 'documented', rationale: 'research/ holds references.md, architecture-decisions.md, architecture/foundation.md, agent-design/agency-agents.md, orchestration/hierarchical-brains.md and evaluation/prompt-evaluation.md; reviewed by a human.' },
  },
  {
    id: 'AC-13',
    requirement: 'Every acceptance criterion has an explicit test or documented verification.',
    verification: { kind: 'test', refs: ['tests/acceptance.test.ts::every criterion has verification and unique id', 'tests/acceptance.test.ts::test references point at real test cases'] },
  },
  {
    id: 'AC-14',
    requirement: 'Type checking and the full test suite pass on the final tree.',
    verification: { kind: 'documented', rationale: 'npm run typecheck (tsc --noEmit) and npm test (vitest run) in neuromesh/, results quoted in the final report.' },
  },
];
