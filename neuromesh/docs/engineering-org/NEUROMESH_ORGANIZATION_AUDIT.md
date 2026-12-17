# NeuroMesh Engineering Organization — Structural Architecture Audit

Read-only audit, 2026-12-08. No source file was modified; only this report set was added.

Sources audited: `neuromesh/src/engineering-org/` (catalog), `neuromesh/src/specialists/`, `neuromesh/src/contracts/`, `neuromesh/src/hierarchy/`, `neuromesh/src/integration/`, `freellmapi/cloudflare/src/neuromesh/`, `freellmapi/cloudflare/src/agent-core/`, `agent-ui/src/`.

Verification run in this audit: `npx vitest run tests/engineering-org.test.ts` → 17 passed / 17, 1 file passed (vitest 5.1.2, 762 ms).

---

## 1. Answer in one paragraph

A complete, internally validated **catalog** of an engineering organization exists: one unit, **ten** teams, 115 specialties, 345 core-agent contracts, 1150 sub-agent contracts, 36 skills and 36 tools, all rendered into `docs/engineering-org/` and pinned by tests. It is **not** the organization the product runs. Nothing in `neuromesh/src/engineering-org/` is imported by any runtime: the only importer outside the folder is the barrel `neuromesh/src/index.ts:36`, and no Worker module imports it. Agent Pro builds a different, per-mission organization from configuration (`freellmapi/cloudflare/src/neuromesh/organization.ts:102`): one central brain plus one generic team brain per *configured domain* (default `analysis`, `research`; max 3) with `agents_per_team` generic specialists (default 2, clamped 1–4). The eight reference teams do not exist there, and none of the 115 specialties, 10 team brains, 36 skills or 36 tools reaches an executor.

So: **the structural blueprint is ~91% complete against the reference; the executable organization is 0% of that blueprint.** Weighted compatibility: **6073/115 = 52.80869565217391304…%** (exact fraction; see §6).

## 2. What exists, measured

| Level | Declared in source | Runtime-registered | Evidence |
| --- | --- | --- | --- |
| Organizational unit | 1 (`unt_engineering`) | 0 | `compose.ts:56`, `compose.ts:407` |
| Teams | 10 | 0 (runtime teams are config domains) | `teams.ts` (`TEAMS`, line 10) |
| Team Brains | 10 (`brn_team-<key>`) | 0 of these; runtime creates generic `Team <domain>` brains | `compose.ts:351`, `organization.ts:149-226` |
| Central/unit brain | 1 (`brn_engineering`) | 1 per mission (`brn_central`) | `compose.ts:57`, `organization.ts:194` |
| Primary specialists | 115 lead agents (+230 builder/verifier role agents) | 0 | `roles.ts:13`, `compose.ts:217` |
| Sub-agents | 1150 (10 generic scopes × 115 leads) | 0 | `roles.ts:197-207`, `compose.ts:150` |
| Skills | 36 in 13 families | 0 | `skills.ts:11` |
| Tools | 36 (4 `available`, 32 `proposed`) | 0 | `tools.ts:17` |
| Prompt text | 345 agents × 10 layers | none of it | `prompts.ts:32-141` |

Counts are enforced at module load (`specialties/index.ts:59`) and in tests: `org.brains` 11 (`tests/engineering-org.test.ts:114`), agents `115 × 3` (`:39`), sub-agents `115 × 10` (`:40`).

## 3. Reference architecture vs actual source

| # | Reference team | Source team(s) | Specialties | Verdict |
| --- | --- | --- | --- | --- |
| 1 | Network Engineering | `network` (Network Engineering) | 8 | exact |
| 2 | Operating Systems Engineering | `os` (Operating Systems Engineering) | 10 | exact |
| 3 | AI Engineering | `ai` (AI Engineering) | 8 | exact |
| 4 | Backend & Distributed Systems | `backend` (Backend & Distributed Systems) | 12 | exact |
| 5 | Frontend & Application Engineering | `frontend` (Frontend & UI Engineering) | 8 | name differs ("UI"), scope matches |
| 6 | Software Security Engineering | `security` (Software Security Engineering) | 10 | exact |
| 7 | QA & Software Quality Engineering | `test` (Test Engineering) + `quality` (Software Quality Engineering) | 18 + 8 | one reference team split across two source teams |
| 8 | Software Architecture Engineering | `architecture` (Architecture Engineering) | 23 | exact |
| — | *(no reference team)* | `deployment` (Deployment Engineering) | 10 | outside the eight-team structure |

Per-team counts sum to 115: 8+10+8+12+8+10+10+18+8+23.

Result: **8 of 8 reference teams are represented**, but only **7 map 1:1**; QA is covered by two teams and a 10th team (Deployment) has no counterpart in the reference. The source is therefore a **10-team** organization, and `teams.ts:2` says so explicitly ("The ten engineering teams").

## 4. Level-by-level: does the hierarchy actually work?

| Property | Unit | Team | Team Brain | Specialist | Sub-agent |
| --- | --- | --- | --- | --- | --- |
| Exists in source | yes `compose.ts:407` | yes `teams.ts:10` | yes `compose.ts:351` | yes `compose.ts:215` | yes `compose.ts:150` |
| Unique identity | `unt_engineering` | `team_<key>` | `brn_team-<key>` | `agt_<team>-<specialty>-<role>` | `sub_<specialty>-<role>-<scope>` |
| Parent link | — | unit | unit brain | team + brain | policy lead only |
| Contract validation | unit shape | team contract | `validateBrainHierarchy` | `validateAgent` | `validateSubAgent` |
| Delegation | no | brain→child in contract | `delegation_depth_limit: 4` | `subagent_ids` | `report_to_parent: true` |
| Runtime use | **no** | **no** | **no** | **no** | **no** |

Static contracts are complete and pass schema validation (`tests/engineering-org.test.ts:85,90`). No level is read by a runtime. The distinction the mission asked for is stark: **every level is a static definition; zero levels are executable from this catalog.**

## 5. How "345 agents" is produced

- `EXPECTED_SPECIALTY_COUNT = 115` (`specialties/index.ts:44`).
- `CORE_ROLES` = lead, builder, verifier (`roles.ts:13-15`).
- `org.agents = 115 × 3 = 345` (`compose.ts:217` loop over `CORE_ROLES`; asserted `tests/engineering-org.test.ts:39`).
- Sub-agents: built only for the lead role (`compose.ts:217`), `SUB_AGENT_SCOPES` has 10 entries (`roles.ts:197-207`), so `115 × 10 = 1150` (`:40`).
- Total composed definitions = **1495**.

345 is **115 specialties × 3 role variants**, not 345 independent agents and not 115 × 3 teams. The three role agents of one specialty share specialty identity, skills and tools, and differ only in authority, mission and output contract (`tests/engineering-org.test.ts:44-52` asserts the three are materially different). Independent *specialty* identities: 115. Independent *agent* identities: 345. Executable: 0 (from this catalog).

## 6. Compatibility score — explicit method

Weights are fixed by how directly each criterion proves the reference architecture is implemented. Each criterion is measured against source, not estimated.

| # | Criterion | Weight | Measured | Score |
| --- | --- | --- | --- | --- |
| C1 | Team topology matches the eight-team structure | 12 | 8 of 8 reference teams represented, source has 10 teams → 8/10 | 9.6 |
| C2 | Specialties assigned to a reference team | 16 | 105 of 115 (10 in `deployment`) = 21/23 | 336/23 = 14.608695652173913043… |
| C3 | Specialty definition completeness (mission, standards, deliverables, failure modes, families, skills, tools) | 12 | 115/115, validated at import | 12 |
| C4 | All six hierarchy levels present as contracts | 8 | 6/6 | 8 |
| C5 | Team Brain depth (charter, decision rights, escalation, parent link, own prompt body) | 7 | 4/5 attributes × 10 brains; no brain-level prompt body | 5.6 |
| C6 | Catalog registered in a runtime (brains + agents) | 22 | 0 of 11 brains, 0 of 345 agents | 0 |
| C7 | Agent Pro integration (teams discoverable, brains in planning, specialists selectable, sub-agents composed, prompts/skills/tools delivered, cross-team coordination) | 17 | 0 of 7 | 0 |
| C8 | Process Designer exists | 3 | 0 matches in source | 0 |
| C9 | Verification assets (validator, generated docs, tests) | 3 | validator + 137 generated files (115 specialty pages, 10 team pages, 3 catalogs, 9 unit-level reports) + 17 passing tests | 3 |

Sum = 9.6 + 336/23 + 12 + 8 + 5.6 + 0 + 0 + 0 + 3 = **6073/115 = 52.808695652173913043478260869565217391304347826…**

Split: static conformance **52.808695652173913043…** of 58 possible (91.05% of the static bucket), executable conformance **0 of 42**.

The exact figure is a fraction; the decimal expansion above repeats and is written in full precision, not rounded.

## 7. Where the two organizations diverge

| Concern | Catalog | Agent Pro runtime | Consequence |
| --- | --- | --- | --- |
| Team identity | 10 named engineering teams | config domains (`analysis`, `research`, `coding`, `security` by default, `organization-settings.ts:81-101`) | the eight teams cannot be discovered |
| Team brain | charter + rights + escalation, 10 contracts | generic node, charter string built from the domain name (`organization.ts:149-167`) | team brains carry no engineering knowledge |
| Specialist selection | per-specialty lead/builder/verifier | `Agent <uuid>` round-robin over `agent_ids` | no specialty identity at runtime |
| Agent action space | standards, skills, tools per specialty | only `analyze` / `review` (`organization.ts:180`, `adaptive-plan.ts:145,564`) | no specialist ever "builds" |
| Prompts | 10-layer prompt per agent (`prompts.ts`) | one generic executor prompt (`agent-runner-adapter.ts`) | no catalog prompt reaches a model |

This is not a small wiring gap: the two organizations share a contract vocabulary (`AgentDefinition`, `BrainContract`, `SubAgentContract`) but not a single instance.

## 8. Process Designer

Absent. A case-insensitive search for `process designer`, `process_designer`, `ProcessDesigner`, `process-designer` across `neuromesh`, `freellmapi/cloudflare` and `agent-ui/src` (excluding `node_modules`) returns **zero matches**. It is not a specialist, sub-agent, team-brain capability, role, skill, prompt or service. The nearest concept is the static `ProcessStep[]` field a definition carries (`neuromesh/src/contracts/agent.ts:38,69`) — descriptive steps, not an assignable agent.

## 9. What this audit did not do

- Did not register, instantiate or execute any agent from the catalog.
- Did not treat skills, prompts or capability labels as agents.
- Did not treat test fixtures as production implementations: the runtime claims here come from `host.ts`/`organization.ts`, not from test doubles.
- Did not modify source, rename agents, or create teams/brains.

Companion reports: `NEUROMESH_EIGHT_TEAM_MAPPING.md`, `NEUROMESH_AGENT_HIERARCHY.md`, `NEUROMESH_TEAM_BRAIN_AUDIT.md`, `NEUROMESH_AGENT_PRO_INTEGRATION.md`, `NEUROMESH_ARCHITECTURE_GAPS.md`.
