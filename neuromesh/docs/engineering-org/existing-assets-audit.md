# Existing asset audit

> Generated from `src/engineering-org/audit.ts`. Every id below is checked
> against its module by the test suite, so a deleted or renamed asset fails the
> build rather than lingering in this table.

Dispositions: **KEEP** 12 · **IMPROVE** 4 · **REBUILD** 2 · **MISSING** 1

| Asset | Kind | Disposition | Path |
| --- | --- | --- | --- |
| agt_backend-architect | agent | IMPROVE | src/specialists/definitions.ts |
| agt_security-engineer | agent | IMPROVE | src/specialists/definitions.ts |
| agt_code-reviewer | agent | IMPROVE | src/specialists/definitions.ts |
| agt_technical-writer | agent | KEEP | src/specialists/definitions.ts |
| skl_api-contract-design | skill | KEEP | src/specialists/skills.ts |
| skl_data-model-review | skill | KEEP | src/specialists/skills.ts |
| skl_threat-modeling | skill | KEEP | src/specialists/skills.ts |
| skl_secure-code-review | skill | KEEP | src/specialists/skills.ts |
| skl_change-review | skill | KEEP | src/specialists/skills.ts |
| skl_test-evidence-review | skill | KEEP | src/specialists/skills.ts |
| skl_technical-writing | skill | KEEP | src/specialists/skills.ts |
| tol_repository-search | tool | KEEP | src/specialists/assets.ts |
| tol_file-reader | tool | KEEP | src/specialists/assets.ts |
| tol_test-runner | tool | KEEP | src/specialists/assets.ts |
| tol_diff-reader | tool | KEEP | src/specialists/assets.ts |
| brn_neuromesh-core | brain | IMPROVE | src/specialists/catalog.ts |
| organization.layer | organization | REBUILD | src/organization/brain-organization.ts |
| coverage.111-missing | organization | MISSING | research/open-source-agent-discovery/05-coverage-and-gap-analysis.md |
| organization.agent-connector | organization | REBUILD | src/engineering-org/specialties/connector.ts |

## Detail

### `agt_backend-architect` — IMPROVE

- Kind: agent
- Path: `src/specialists/definitions.ts`
- Strengths: Contract-valid AgentDefinition with typed IO and evaluation; Clear process steps and failure behaviour
- Gaps: Generic mission that is not anchored to one of the 115 specialties; No team, no sub-agent scopes, no bound skill catalog
- Action: Kept in place. Its role is expressed in the new unit by the three Backend roles per specialty (system design, API, data), which add specialty knowledge, sub-agents and skills.

### `agt_security-engineer` — IMPROVE

- Kind: agent
- Path: `src/specialists/definitions.ts`
- Strengths: Security-focused mission with review and evidence language; Explicit boundaries
- Gaps: Single security persona for ten distinct security specialties; No threat-model or supply-chain scope
- Action: Kept in place. The new unit separates application security, secure architecture, identity, authn/authz, vulnerability research, secure coding, cloud security, cryptography, security testing and supply chain.

### `agt_code-reviewer` — IMPROVE

- Kind: agent
- Path: `src/specialists/definitions.ts`
- Strengths: Independent-review stance; Evidence-oriented evaluation criteria
- Gaps: Review is not separated from authoring per specialty; No access to the shared skill procedures
- Action: Kept in place. Every specialty now has a dedicated Verifier role that cannot author the artifact it judges.

### `agt_technical-writer` — KEEP

- Kind: agent
- Path: `src/specialists/definitions.ts`
- Strengths: Task-oriented writing mission; Honest reporting of unverified claims
- Gaps: Not linked to the generated reference documents
- Action: Kept as the writing role; the generated catalog in `docs/engineering-org/` is its reference surface.

### `skl_api-contract-design` — KEEP

- Kind: skill
- Path: `src/specialists/skills.ts`
- Strengths: Schema-first procedure; Validation checks and dependency structure
- Gaps: Overlaps conceptually with `skl_design-interface-contract`; the ids differ, so no duplicate registration
- Action: Kept. Documented as the existing skill that the new catalog complements rather than replaces.

### `skl_data-model-review` — KEEP

- Kind: skill
- Path: `src/specialists/skills.ts`
- Strengths: Review-oriented data modelling checks
- Gaps: No migration or index-cost procedure
- Action: Kept; the new catalog adds migration planning and query-plan analysis as separate skills.

### `skl_threat-modeling` — KEEP

- Kind: skill
- Path: `src/specialists/skills.ts`
- Strengths: Boundary and abuse-case method
- Gaps: No supply-chain or cloud-control extension
- Action: Kept; supply-chain and cloud security skills are added in the new catalog.

### `skl_secure-code-review` — KEEP

- Kind: skill
- Path: `src/specialists/skills.ts`
- Strengths: Location-based findings; Depends on threat modelling, which resolves
- Gaps: No language-specific checklist data
- Action: Kept unchanged.

### `skl_change-review` — KEEP

- Kind: skill
- Path: `src/specialists/skills.ts`
- Strengths: Diff-scoped review procedure
- Gaps: No rollback or release-gate step
- Action: Kept; release gating and rollback planning are separate skills in the new catalog.

### `skl_test-evidence-review` — KEEP

- Kind: skill
- Path: `src/specialists/skills.ts`
- Strengths: Evidence inspection before acceptance; Depends on change review, which resolves
- Gaps: Covers review of evidence, not generation of it
- Action: Kept; the new catalog adds execution-evidence capture and regression design.

### `skl_technical-writing` — KEEP

- Kind: skill
- Path: `src/specialists/skills.ts`
- Strengths: Audience and task framing
- Gaps: No reference-generation rule
- Action: Kept; `doc.reference-generation` adds the generated-reference rule without duplicating this skill.

### `tol_repository-search` — KEEP

- Kind: tool
- Path: `src/specialists/assets.ts`
- Strengths: Read-only, workspace-scoped, honestly marked available
- Gaps: None material for this unit
- Action: Reused with the same contract id; the new catalog does not redefine its behaviour.

### `tol_file-reader` — KEEP

- Kind: tool
- Path: `src/specialists/assets.ts`
- Strengths: Line-range reads with secret-file refusal
- Gaps: none material
- Action: Reused unchanged.

### `tol_test-runner` — KEEP

- Kind: tool
- Path: `src/specialists/assets.ts`
- Strengths: Returns the runner’s own exit status; Approval required
- Gaps: No matrix or sharding support
- Action: Reused unchanged; matrix execution stays PROPOSED as a separate tool rather than overloading this one.

### `tol_diff-reader` — KEEP

- Kind: tool
- Path: `src/specialists/assets.ts`
- Strengths: Baseline diff without touching the worktree
- Gaps: none material
- Action: Reused unchanged.

### `brn_neuromesh-core` — IMPROVE

- Kind: brain
- Path: `src/specialists/catalog.ts`
- Strengths: Valid central brain with charter and decision rights
- Gaps: No team brains, no delegation grants, no agent ownership
- Action: Kept for the specialist catalog. The unit adds `brn_engineering` plus ten team brains with disjoint agent ownership and delegation grants.

### `organization.layer` — REBUILD

- Kind: organization
- Path: `src/organization/brain-organization.ts`
- Strengths: Brain hierarchy validation and graph utilities
- Gaps: No team layer, no specialty map, no coverage measurement; No mechanism to bind skills and tools per specialty
- Action: Rebuilt additively in `src/engineering-org/`: 10 teams, 115 specialty profiles, 345 core agents, 1150 sub-agents, shared skill and tool catalogs, and generated coverage.

### `coverage.111-missing` — MISSING

- Kind: organization
- Path: `research/open-source-agent-discovery/05-coverage-and-gap-analysis.md`
- Strengths: none recorded
- Gaps: Before this unit, 4 specialists covered at most 4 of 115 specialties and no team structure existed
- Action: Built from scratch: every specialty now has a profile, three core roles and ten sub-agent scopes.

### `organization.agent-connector` — REBUILD

- Kind: organization
- Path: `src/engineering-org/specialties/connector.ts`
- Strengths: A complete connector stack outside this unit: registry, connections, adapters, vault, policy, audit and revocation; A live connector acceptance path that executes a real GitHub capability
- Gaps: The connector runtime lived inside the deployment team as one specialist and was not a team of its own; No team brain, charter or ownership over the connector execution contract; Capability discovery was reachable from a generalist but not owned by any team
- Action: Promoted to the `connector` team (Agent Connector Engineering) with four specialties and a team brain that owns discovery, execution, scope governance and revocation; the existing runtime is reused unchanged.

## Why nothing was deleted

An existing contract-valid asset is kept unless it is wrong. The new unit adds
ids; it does not rename or retire existing ones, so the earlier specialist
catalog keeps working while the 119-specialty organization is available beside it.
