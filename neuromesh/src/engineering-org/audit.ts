/**
 * Audit of the assets that existed before this unit was built, with a
 * disposition for each: KEEP, IMPROVE, REBUILD or MISSING.
 *
 * The agent, skill, tool and brain ids below are the ones actually shipped in
 * their modules; the two `organization` entries name a layer and a coverage gap,
 * not a declared identifier. The test suite checks that every path exists and
 * that every agent, skill, tool and brain id is still a quoted literal in its
 * module, so this audit cannot describe an asset that was deleted or renamed.
 */
export type Disposition = 'KEEP' | 'IMPROVE' | 'REBUILD' | 'MISSING';

export interface ExistingAssetAudit {
  readonly id: string;
  readonly kind: 'agent' | 'skill' | 'tool' | 'brain' | 'organization';
  readonly path: string;
  readonly disposition: Disposition;
  readonly strengths: readonly string[];
  readonly gaps: readonly string[];
  readonly action: string;
}

export const EXISTING_ASSETS: readonly ExistingAssetAudit[] = [
  {
    id: 'agt_backend-architect',
    kind: 'agent',
    path: 'src/specialists/definitions.ts',
    disposition: 'IMPROVE',
    strengths: ['Contract-valid AgentDefinition with typed IO and evaluation', 'Clear process steps and failure behaviour'],
    gaps: ['Generic mission that is not anchored to one of the 115 specialties', 'No team, no sub-agent scopes, no bound skill catalog'],
    action: 'Kept in place. Its role is expressed in the new unit by the three Backend roles per specialty (system design, API, data), which add specialty knowledge, sub-agents and skills.',
  },
  {
    id: 'agt_security-engineer',
    kind: 'agent',
    path: 'src/specialists/definitions.ts',
    disposition: 'IMPROVE',
    strengths: ['Security-focused mission with review and evidence language', 'Explicit boundaries'],
    gaps: ['Single security persona for ten distinct security specialties', 'No threat-model or supply-chain scope'],
    action: 'Kept in place. The new unit separates application security, secure architecture, identity, authn/authz, vulnerability research, secure coding, cloud security, cryptography, security testing and supply chain.',
  },
  {
    id: 'agt_code-reviewer',
    kind: 'agent',
    path: 'src/specialists/definitions.ts',
    disposition: 'IMPROVE',
    strengths: ['Independent-review stance', 'Evidence-oriented evaluation criteria'],
    gaps: ['Review is not separated from authoring per specialty', 'No access to the shared skill procedures'],
    action: 'Kept in place. Every specialty now has a dedicated Verifier role that cannot author the artifact it judges.',
  },
  {
    id: 'agt_technical-writer',
    kind: 'agent',
    path: 'src/specialists/definitions.ts',
    disposition: 'KEEP',
    strengths: ['Task-oriented writing mission', 'Honest reporting of unverified claims'],
    gaps: ['Not linked to the generated reference documents'],
    action: 'Kept as the writing role; the generated catalog in `docs/engineering-org/` is its reference surface.',
  },
  {
    id: 'skl_api-contract-design',
    kind: 'skill',
    path: 'src/specialists/skills.ts',
    disposition: 'KEEP',
    strengths: ['Schema-first procedure', 'Validation checks and dependency structure'],
    gaps: ['Overlaps conceptually with `skl_design-interface-contract`; the ids differ, so no duplicate registration'],
    action: 'Kept. Documented as the existing skill that the new catalog complements rather than replaces.',
  },
  {
    id: 'skl_data-model-review',
    kind: 'skill',
    path: 'src/specialists/skills.ts',
    disposition: 'KEEP',
    strengths: ['Review-oriented data modelling checks'],
    gaps: ['No migration or index-cost procedure'],
    action: 'Kept; the new catalog adds migration planning and query-plan analysis as separate skills.',
  },
  {
    id: 'skl_threat-modeling',
    kind: 'skill',
    path: 'src/specialists/skills.ts',
    disposition: 'KEEP',
    strengths: ['Boundary and abuse-case method'],
    gaps: ['No supply-chain or cloud-control extension'],
    action: 'Kept; supply-chain and cloud security skills are added in the new catalog.',
  },
  {
    id: 'skl_secure-code-review',
    kind: 'skill',
    path: 'src/specialists/skills.ts',
    disposition: 'KEEP',
    strengths: ['Location-based findings', 'Depends on threat modelling, which resolves'],
    gaps: ['No language-specific checklist data'],
    action: 'Kept unchanged.',
  },
  {
    id: 'skl_change-review',
    kind: 'skill',
    path: 'src/specialists/skills.ts',
    disposition: 'KEEP',
    strengths: ['Diff-scoped review procedure'],
    gaps: ['No rollback or release-gate step'],
    action: 'Kept; release gating and rollback planning are separate skills in the new catalog.',
  },
  {
    id: 'skl_test-evidence-review',
    kind: 'skill',
    path: 'src/specialists/skills.ts',
    disposition: 'KEEP',
    strengths: ['Evidence inspection before acceptance', 'Depends on change review, which resolves'],
    gaps: ['Covers review of evidence, not generation of it'],
    action: 'Kept; the new catalog adds execution-evidence capture and regression design.',
  },
  {
    id: 'skl_technical-writing',
    kind: 'skill',
    path: 'src/specialists/skills.ts',
    disposition: 'KEEP',
    strengths: ['Audience and task framing'],
    gaps: ['No reference-generation rule'],
    action: 'Kept; `doc.reference-generation` adds the generated-reference rule without duplicating this skill.',
  },
  {
    id: 'tol_repository-search',
    kind: 'tool',
    path: 'src/specialists/assets.ts',
    disposition: 'KEEP',
    strengths: ['Read-only, workspace-scoped, honestly marked available'],
    gaps: ['None material for this unit'],
    action: 'Reused with the same contract id; the new catalog does not redefine its behaviour.',
  },
  {
    id: 'tol_file-reader',
    kind: 'tool',
    path: 'src/specialists/assets.ts',
    disposition: 'KEEP',
    strengths: ['Line-range reads with secret-file refusal'],
    gaps: [],
    action: 'Reused unchanged.',
  },
  {
    id: 'tol_test-runner',
    kind: 'tool',
    path: 'src/specialists/assets.ts',
    disposition: 'KEEP',
    strengths: ['Returns the runner’s own exit status', 'Approval required'],
    gaps: ['No matrix or sharding support'],
    action: 'Reused unchanged; matrix execution stays PROPOSED as a separate tool rather than overloading this one.',
  },
  {
    id: 'tol_diff-reader',
    kind: 'tool',
    path: 'src/specialists/assets.ts',
    disposition: 'KEEP',
    strengths: ['Baseline diff without touching the worktree'],
    gaps: [],
    action: 'Reused unchanged.',
  },
  {
    id: 'brn_neuromesh-core',
    kind: 'brain',
    path: 'src/specialists/catalog.ts',
    disposition: 'IMPROVE',
    strengths: ['Valid central brain with charter and decision rights'],
    gaps: ['No team brains, no delegation grants, no agent ownership'],
    action: 'Kept for the specialist catalog. The unit adds `brn_engineering` plus ten team brains with disjoint agent ownership and delegation grants.',
  },
  {
    id: 'organization.layer',
    kind: 'organization',
    path: 'src/organization/brain-organization.ts',
    disposition: 'REBUILD',
    strengths: ['Brain hierarchy validation and graph utilities'],
    gaps: ['No team layer, no specialty map, no coverage measurement', 'No mechanism to bind skills and tools per specialty'],
    action: 'Rebuilt additively in `src/engineering-org/`: 10 teams, 115 specialty profiles, 345 core agents, 1150 sub-agents, shared skill and tool catalogs, and generated coverage.',
  },
  {
    id: 'coverage.111-missing',
    kind: 'organization',
    path: 'research/open-source-agent-discovery/05-coverage-and-gap-analysis.md',
    disposition: 'MISSING',
    strengths: [],
    gaps: ['Before this unit, 4 specialists covered at most 4 of 115 specialties and no team structure existed'],
    action: 'Built from scratch: every specialty now has a profile, three core roles and ten sub-agent scopes.',
  },
  {
    id: 'organization.agent-connector',
    kind: 'organization',
    path: 'src/engineering-org/specialties/connector.ts',
    disposition: 'REBUILD',
    strengths: [
      'A complete connector stack outside this unit: registry, connections, adapters, vault, policy, audit and revocation',
      'A live connector acceptance path that executes a real GitHub capability',
    ],
    gaps: [
      'The connector runtime lived inside the deployment team as one specialist and was not a team of its own',
      'No team brain, charter or ownership over the connector execution contract',
      'Capability discovery was reachable from a generalist but not owned by any team',
    ],
    action: 'Promoted to the `connector` team (Agent Connector Engineering) with four specialties and a team brain that owns discovery, execution, scope governance and revocation; the existing runtime is reused unchanged.',
  },
];

export const AUDIT_COUNTS = EXISTING_ASSETS.reduce(
  (counts, asset) => {
    counts[asset.disposition] += 1;
    return counts;
  },
  { KEEP: 0, IMPROVE: 0, REBUILD: 0, MISSING: 0 } as Record<Disposition, number>,
);
