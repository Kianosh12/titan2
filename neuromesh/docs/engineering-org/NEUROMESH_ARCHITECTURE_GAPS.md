# NeuroMesh — Architecture Gaps

Read-only audit, 2026-12-08. Gaps are ordered by consequence, not by ease of fix. Nothing was changed.

## 1. Gap register

### G1 — The engineering organization is not wired to any runtime (blocking)

- Evidence: `neuromesh/src/index.ts:36` is the only importer of `engineering-org`; `freellmapi/cloudflare/src/**` imports `hierarchy`, `planning`, `memory`, `intelligence`, `learning` and `contracts` from the `neuromesh` package, but never `engineering-org`.
- Effect: 1 unit, 10 teams, 11 brains, 345 agents, 1150 sub-agents, 345 prompt sets, 36 skills, 36 tools — 0 registered, 0 executed.
- Severity: blocking. Every other gap is secondary to this one.

### G2 — Two different organizations share one vocabulary (blocking)

- Catalog: 10 named teams with charters (`teams.ts`). Runtime: `Team <domain>` nodes built from config, defaults `analysis`/`research` (`organization-settings.ts:81-101`, `organization.ts:146-167`).
- Effect: the product's organization cannot be described by the audited architecture; a user sees generic domain teams.
- Overlap is nominal only: the runtime default includes a domain called `security`, which is a string match with `teams.ts:83`, not the same entity.

### G3 — Team Brains have no cognition and no downward delegation (high)

- `compose.ts:370`: team brain `delegation: { grants: [], max_depth: 0 }`; `governance.child_brain_ids: []` (`:368`).
- `compose.ts:389-393`: the central brain grants each team brain a scope with `max_depth: 0` and `max_agents: 100`.
- No `team_brain` model role exists (`model-assignment.ts:24`), so a brain is never invoked.
- Effect: the Team Brain level is a governance document, not a coordinating agent. Planning, specialist selection, sub-agent composition, team memory, parallel policy and evaluation are absent from the brain object (see `NEUROMESH_TEAM_BRAIN_AUDIT.md` §4).

### G4 — No specialty-specific sub-agents (high)

- `roles.ts:197-207`: 10 generic scopes (`recon`, `research`, `analysis`, `options`, `build`, `test-design`, `verify`, `review`, `document`, `handoff`), reused for all 115 specialties (`compose.ts:150`), attached to the lead role only (`compose.ts:217`).
- Effect: 1150 sub-agent contracts exist, but zero authored sub-specialists. The "specialized sub-agents beneath primary specialists" described in the reference architecture is not implemented as authored content.

### G5 — 19 specialties duplicate subjects across teams (medium)

Eight cross-team collisions covering 19 specialties; the most consequential are identical-name pairs: `arch.microservices` / `be.microservices`, `test.security` / `sec.security-testing`. Full table in `NEUROMESH_EIGHT_TEAM_MAPPING.md` §5.
Effect: two teams can be assigned the same subject with different criteria, and a planner has no rule for which wins.

### G6 — The organization has 10 teams where 8 were specified (medium)

`teams.ts:2` states ten teams. `deployment` (10 specialties) has no reference counterpart, and QA is split into `test` (18) and `quality` (8).
Effect: any exact eight-team enumeration (UI, planning, reporting) cannot be derived from the catalog without a mapping table, which does not exist in source.

### G7 — Skills are declared far below their own target (medium)

- `validate.ts:22`: `CAPACITY_TARGET = { core: 3, sub: 10, skills: 25, tools: 10 }`.
- Measured bindings: skills 6–16 per specialty (median 11); 0 of 115 reaches 25.
- Effect: a `skillGap` is reported by the validator for every specialty; the documented capacity target is not met by the catalog it governs. The check is advisory, so validation still passes (`tests/engineering-org.test.ts:85`).

### G8 — 32 of 36 tools are unimplemented (medium)

`tools.ts`: 4 `status: 'available'` (`tol_repository-search`, `tol_file-reader`, `tol_test-runner`, `tol_diff-reader`), 32 `status: 'proposed'`.
Effect: most specialty work depends on tools that have a contract and no implementation. None is bound to the Worker tool registry.

### G9 — Frontend is the only team with an intermediate level (low)

`teams.ts:289-340`: frontend has 3 sub-teams (web-ui, mobile-ui, desktop-ui); the other nine have `sub_teams: []`.
Effect: the hierarchy's depth is inconsistent across teams, so "unit → team → sub-team → specialist" is true in 1 of 10 teams.

### G10 — No team-scoped memory or context store (medium)

Memory modules (`neuromesh/src/memory/*`) are mission- and record-scoped; no team memory exists, and no runtime team node carries a memory reference.
Effect: the "memory or context management" capability expected of a Team Brain has no implementation at any level of that team.

### G11 — Process Designer does not exist (medium, scope-relevant)

Case-insensitive search for `process designer`, `process_designer`, `ProcessDesigner`, `process-designer` across `neuromesh`, `freellmapi/cloudflare`, `agent-ui/src` (excluding `node_modules`): **zero matches**. Not a specialist, sub-agent, brain capability, role, skill, prompt or service. The nearest artifact is the descriptive `ProcessStep[]` field on an agent definition (`neuromesh/src/contracts/agent.ts:38,69`).

### G12 — Cross-team collaboration is declared but not executable (low)

`teams.ts` `cross_team` lists exist for most teams (e.g. network → backend, security, deployment, os), and teams carry `comms_channel: channel:team-<key>` (`compose.ts:330`). No runtime edge implements lateral delegation: `delegateTask` only accepts the team's own agents under a central mission grant (`runtime.ts:351-356`).

## 2. The 345 claim, explained exactly

| Quantity | Value | How it is produced |
| --- | --- | --- |
| Unique specialty definitions | 115 | `EXPECTED_SPECIALTY_COUNT` (`specialties/index.ts:44`), asserted at import |
| Primary specialist definitions | 115 leads | one per specialty, `CORE_ROLES[0]` |
| Sub-agent definitions | 1150 | 10 generic scopes × 115 leads (`roles.ts:197-207`, `compose.ts:217`) |
| Composed agent instances | 345 | 115 × 3 core roles (`compose.ts:216-217`, asserted `tests/engineering-org.test.ts:39`) |
| Total composed definitions | 1495 | 345 + 1150 |
| Executable agent implementations | 0 | no runtime import (G1) |
| Skills | 36 in 13 families | `skills.ts:11` |
| Tool definitions | 36 (4 available, 32 proposed) | `tools.ts:17` |

**345 = 115 × 3 role variants.** It is not 115 × 3 teams, and not 345 independent agents: the three role agents of one specialty share its identity, families, skills and tools, and differ in authority and output. Treating 345 as "agents with independent capability" overstates the organization by 3×.

## 3. Category findings

| Category | Count | Detail |
| --- | --- | --- |
| Missing teams | 0 of 8 reference subjects | all represented; QA split in two |
| Missing Team Brains | 0 of 8 subjects | 10 brains cover 8 subjects |
| Missing organizational parent | 0 | every specialty has team + brain |
| Duplicated / overlapping | 19 specialties in 8 cross-team collisions | §G5 |
| Misplaced specialties | 0 | no specialty contradicts its team |
| Outside the eight-team structure | 10 (`deployment`) | class E |
| Disconnected from runtime | 1495 definitions, 11 brains, 36 skills, 36 tools | class F, §G1 |
| Non-executable components | all catalog levels | §G1, §G3, §G4 |

## 4. Final executive report

| Metric | Result |
| --- | --- |
| Teams found vs 8 expected | **10 vs 8** (8 of 8 subjects represented; 7 exact, 1 split into 2; 1 extra team) |
| Team Brains found vs 8 expected | **10 catalog brains vs 8** (all 8 subjects covered); **0 registered at runtime** |
| Correctly mapped specialties | **105** (21/23 of 115); 87 without a duplicate flag, 18 also flagged duplicate |
| Unmapped specialties | **10** (`deployment`, outside the eight-team structure; 1 of them also flagged duplicate) |
| Misplaced specialties | **0** |
| Primary Specialists | **115** (345 role agents if builder/verifier counted) |
| Sub-Agents | **1150** (10 generic scopes × 115 leads; none authored per specialty) |
| Actual composed agents | **345 core + 1150 sub = 1495 definitions** |
| Skills / tools | **36 skills (13 families) / 36 tools (4 available, 32 proposed)** |
| Executable agents from the catalog | **0** |
| Agents accessible to Agent Pro from the catalog | **0** |
| Process Designer | **does not exist** (0 matches) |
| Organizational architecture compatibility | **6073/115 = 52.8086956521739130434782608695652173913043478260869565217391…%** |

### Scoring method (reproducible)

Nine criteria with fixed weights; each measured from source, not estimated.

| Criterion | Weight | Measured | Points |
| --- | --- | --- | --- |
| C1 team topology vs eight-team structure | 12 | 8 subjects / 10 source teams | 9.6 |
| C2 specialties mapped to a reference team | 16 | 105/115 = 21/23 | 336/23 |
| C3 specialty definition completeness | 12 | 115/115 | 12 |
| C4 six hierarchy levels present as contracts | 8 | 6/6 | 8 |
| C5 Team Brain depth (5 attributes) | 7 | 4/5 × 10 brains | 5.6 |
| C6 catalog registered in a runtime | 22 | 0/11 brains, 0/345 agents | 0 |
| C7 Agent Pro integration (7 checks) | 17 | 0/7 | 0 |
| C8 Process Designer exists | 3 | 0/1 | 0 |
| C9 verification assets (validator, docs, tests) | 3 | present, 17 tests pass | 3 |

Total = 9.6 + 336/23 + 12 + 8 + 5.6 + 0 + 0 + 0 + 3 = **6073/115**.

Bucket split: static conformance 52.808695652173913043… of a possible 58 (91.05% of that bucket); executable conformance **0 of 42**.

The percentage is expressed as an exact fraction and a full-precision decimal expansion; no rounding or truncation was applied.

## 5. What was verified and how

- `npx vitest run tests/engineering-org.test.ts` → 17 passed / 17 (1 file), 2026-12-08. This proves the catalog's own structure (10 teams, 115 specialties, 345 agents, 1150 sub-agents, 11 brains, 10 prompt layers) and its validator.
- Counts of skills, tools and per-specialty bindings were recomputed from source in this audit, independently of the tests.
- Runtime claims come from reading `host.ts`, `organization.ts`, `organization-settings.ts`, `adaptive-plan.ts`, `agent-runner-adapter.ts` and `runner.ts`, not from tests or fixtures.

Not verified: no mission was executed against a live model during this audit, so the runtime behaviour is established from code paths, not from a fresh trace.

## 6. Constraints honoured

Read-only: no application source was modified, no agent renamed, moved or deleted, no team or brain created, no Supervisor/Planner/EventBus/Mission Engine contract changed, no agent registered or executed, no fixture treated as production, no skill/prompt/capability counted as an agent, no export treated as a runtime availability.
