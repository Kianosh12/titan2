# NeuroMesh — Agent Hierarchy Audit

Read-only audit, 2026-12-08. Every identifier, count and link below is read from `neuromesh/src/engineering-org/` (catalog) and `freellmapi/cloudflare/src/neuromesh/` (runtime).

## 1. The hierarchy that exists

```
NeuroMesh Engineering Unit            unt_engineering                  compose.ts:56, 407
└── Team (10)                          tm_<teamKey>                     compose.ts:64
    └── Team Brain                     brn_team-<teamKey>               compose.ts:60, 351
        └── Primary Specialist Agent (115 × 3 roles)                  compose.ts:215
            agt_<specialtySlug>.<lead|builder|verifier>               roles.ts:23-25
            └── Sub-Agent (10 per specialty, attached to lead only)   compose.ts:150, 217
                sub_<specialtySlug>.<scope>                           compose.ts:72
                └── Skills (36 definitions) and Tools (36 definitions)
```

Counts: 1 unit, 10 teams, **11 brains** (1 central + 10 team; `tests/engineering-org.test.ts:114`), **345 agents**, **1150 sub-agents** (`:39-40`), 36 skills (`skills.ts:11`), 36 tools (`tools.ts:17`).

## 2. Identity scheme

| Level | Id format | Example | Source |
| --- | --- | --- | --- |
| Unit | fixed | `unt_engineering` | `compose.ts:56` |
| Team | `tm_<key>` | `tm_backend` | `compose.ts:64` |
| Team brain | `brn_team-<key>` | `brn_team-backend` | `compose.ts:60` |
| Central brain | fixed | `brn_engineering` | `compose.ts:57` |
| Core agent | `agt_<slug>.<role>` | `agt_backend-api-engineering.lead` | `roles.ts:23-25` |
| Sub-agent | `sub_<slug>.<scope>` | `sub_backend-api-engineering.review` | `compose.ts:72-74` |
| Skill | `skl_<key>` | `skl_research.source-evaluation` | `compose.ts:68` |
| Tool | `tol_<key>` | `tol_repository-search` | `tools.ts:19` |

Identities are unique by construction (115 unique specialty slugs × unique role/scope labels), and the catalog asserts uniqueness at import (`specialties/index.ts:59-70`).

## 3. Core roles (how 115 becomes 345)

`CORE_ROLES` (`roles.ts:13-15`):

| Role | Name | Rank | Authority |
| --- | --- | --- | --- |
| `lead` | Specialty Lead | 1 | decides, owns the specialty output, parents the sub-agents |
| `builder` | Specialty Engineer | 2 | produces the work |
| `verifier` | Specialty Verifier | 3 | independently judges the work |

Each specialty instantiates all three (`compose.ts:216-217`). They share the specialty's mission base, families, skills and tools; they differ in authority, mission text, evaluation criteria and output contract. This is **role separation inside a specialty**, not three independent specialties.

## 4. Sub-agents

- 10 scopes, identical for every specialty: `recon`, `research`, `analysis`, `options`, `build`, `test-design`, `verify`, `review`, `document`, `handoff` (`roles.ts:197-207`).
- Built **only for the lead** (`compose.ts:217`): `role.key === 'lead'` → `buildSubAgents(...)`, otherwise `[]`.
- Each carries `parent` = the lead agent, `report_to_parent: true`, and capability ids of the specialty's families plus the specialty itself (`compose.ts:150-166`).
- Consequence: **115 × 10 = 1150 sub-agents; there are no specialty-specific sub-agent definitions.** All 1150 are instances of the same ten generic scopes. A "Backend API" sub-agent and a "Network Routing" sub-agent differ only by the parent specialty's data flowing into the contract, not by a distinct authored definition.
- The category the mission calls "specialized sub-agents" therefore exists as a **level**, not as a set of authored specialists.

## 5. Parent-child wiring

| Link | Stored as | Validated |
| --- | --- | --- |
| unit → team | team `unit_id` / unit `team_ids` | `validateUnit` |
| team → team brain | brain `scope.team_ids`, `owned_agent_ids` | `validateBrainContract` |
| team brain → central brain | `governance.parent_brain_id` | `validateBrainHierarchy` |
| agent → team/brain | agent extensions `team`, `specialty_id`, `role`; brain `owned_agent_ids` | `validateAgent` |
| sub-agent → lead | `parent.id` | `validateSubAgent` |

The central brain owns no agents (`owned_agent_ids: []`, `compose.ts:395`); it owns the ten team brains through `child_brain_ids` and grants each a delegation scope with `max_depth: 0` (`compose.ts:389-393`). Team brains declare **`delegation.grants: []` and `max_depth: 0`** (`compose.ts:370`) while listing their agents in `owned_agent_ids`. So in the catalog, authority flows central → team brain only; a team brain owns agents but holds no grant that lets it delegate *work* to them.

## 6. Skills and tools

- 36 skills in 13 families (`skills.ts`), 36 tools (`tools.ts`).
- Binding is derived, not authored per agent: the union of the specialty's families' skills plus declared skill dependencies (`skills.ts:598`), and tools whose `families` intersect the specialty's families.
- Resulting coverage: skills 6–16 per specialty (median 11; target 25 in `validate.ts:22`), tools 7–26 per specialty (median 19; target 10).
- Tool readiness: **4 of 36 tools are `status: 'available'`** (`tol_repository-search`, `tol_file-reader`, `tol_test-runner`, `tol_diff-reader`); the other **32 are `status: 'proposed'`**.
- Skills and tools are declarations. No catalog skill or tool is bound to any runtime tool registry.

## 7. Prompt delivery

`corePromptSections` (`prompts.ts:32-141`) generates 10 layers per agent: `global_constitution`, `cognitive_runtime`, `unit_policy`, `team_instructions`, `agent_identity`, `task_instructions`, `skill_instructions`, `tool_policy`, `output_contract`, `evaluation_criteria`. Content is generated from the specialty profile and the team spec, so every one of the 345 agents has a full, specialty-specific prompt **as a string**. It is produced only inside this package: no runtime imports `prompts.ts` (see `NEUROMESH_AGENT_PRO_INTEGRATION.md`).

## 8. Is the hierarchy executable?

| Level | Static identity | Parent link | Delegation expressed | Runtime use |
| --- | --- | --- | --- | --- |
| Unit | yes | — | — | no |
| Team | yes | yes | n/a | no |
| Team brain | yes | yes | grant from central, depth 0 | no |
| Specialist | yes | yes | owns sub-agents | no |
| Sub-agent | yes | yes | `report_to_parent` | no |
| Skills / tools | yes | bound to agents | — | no |

No module outside `neuromesh/src/engineering-org/` imports the folder except the barrel export `neuromesh/src/index.ts:36` (`export * as engineeringOrg`), which nothing consumes. The runtime hierarchy it actually uses is built in `freellmapi/cloudflare/src/neuromesh/organization.ts:102` from config: `brn_central` → `Team <domain>` nodes → `Agent <uuid>` nodes, 2 brains-level nodes per domain and `agents_per_team` agents (default 2, `organization.ts:109`).

## 9. Hierarchy gaps

1. **No specialty-specific sub-agents** — 10 generic scopes reused 115 times.
2. **Team brain cannot delegate downward in its own contract** — empty grants, `max_depth: 0` (`compose.ts:370`).
3. **Central brain owns zero agents** — every agent is reached through a team brain that has no delegation grant.
4. **Frontend is the only team with sub-teams** (web-ui, mobile-ui, desktop-ui, `teams.ts:289-340`); the other nine teams have `sub_teams: []`, so an intermediate level exists in 1 of 10 teams.
5. **No runtime presence** — 0 of 1495 definitions is registered.
