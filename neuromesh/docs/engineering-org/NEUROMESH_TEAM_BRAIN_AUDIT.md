# NeuroMesh — Team Brain Audit

Read-only audit, 2026-12-08. Catalog brains: `neuromesh/src/engineering-org/teams.ts` (spec) and `compose.ts:351-378` (contract). Runtime brains: `freellmapi/cloudflare/src/neuromesh/organization.ts:146-226`.

## 1. Headline

**10 team-brain contracts exist in the catalog; 0 are registered at runtime.** All eight reference teams have a brain *subject*, reached through 9 of the 10 catalog brains (QA is covered by `test` and `quality`). The brains that actually run are generic per-domain nodes created from organization settings; they carry no engineering knowledge and are never invoked as a model role.

## 2. What a catalog Team Brain actually contains

Every team brain (`compose.ts:355-376`) has, from real source:

| Field | Value pattern |
| --- | --- |
| `brain_id` | `brn_team-<key>` |
| `name` | `<Team name> brain` |
| `domain` | the team's domain, e.g. `backend-distributed-systems` |
| `charter` | hand-authored 1–2 sentence authority statement per team |
| `decision_rights` | 4–5 rights per team (counted below) |
| `autonomy` | `bounded`, escalation rules from `brain_escalation` (2 per team) |
| `governance` | `parent_brain_id: brn_engineering`, `child_brain_ids: []`, `arbitration: 'escalate'`, `inherit_then_override` |
| `scope` | one domain, one team; `mission_ids: []` |
| `delegation` | **`grants: []`, `max_depth: 0`** |
| `owned_agent_ids` | all member agents of the team |
| `skill_ids` / `tool_ids` | union over member agents, computed in `buildTeam` (`compose.ts:307-313`) |
| `prompt_layer_refs` | `['unit_policy', 'team_instructions']` — layer *labels*, no brain prompt body |

So a team brain is: identity + charter + decision rights + escalation + ownership, **without** delegation authority, without a communication channel of its own, and without a prompt text of its own. Team-level instruction text exists only inside each agent's prompt (`prompts.ts:69`).

## 3. The ten brains

| Team | Brain id | Rights | Escalation rules | Owned agents | Delegation | Parent |
| --- | --- | --- | --- | --- | --- | --- |
| Network | `brn_team-network` | 4 | 2 | 24 | none, depth 0 | `brn_engineering` |
| OS | `brn_team-os` | 4 | 2 | 30 | none, depth 0 | `brn_engineering` |
| AI | `brn_team-ai` | 5 | 2 | 24 | none, depth 0 | `brn_engineering` |
| Backend | `brn_team-backend` | 4 | 2 | 36 | none, depth 0 | `brn_engineering` |
| Frontend | `brn_team-frontend` | 4 | 2 | 24 | none, depth 0 | `brn_engineering` |
| Security | `brn_team-security` | 4 | 2 | 30 | none, depth 0 | `brn_engineering` |
| Deployment | `brn_team-deployment` | 5 | 2 | 30 | none, depth 0 | `brn_engineering` |
| Test | `brn_team-test` | 4 | 2 | 54 | none, depth 0 | `brn_engineering` |
| Quality | `brn_team-quality` | 5 | 2 | 24 | none, depth 0 | `brn_engineering` |
| Architecture | `brn_team-architecture` | 5 | 2 | 69 | none, depth 0 | `brn_engineering` |

Owned agents = specialties × 3 core roles (e.g. architecture 23 × 3 = 69). All ten are structurally identical apart from their authored content; the central brain grants each a scope with `max_depth: 0` and `max_agents: 100` (`compose.ts:389-393`).

## 4. Eight-team comparison matrix

Legend: ✔ present in source · ✗ absent · — not applicable.

| Capability | Network | OS | AI | Backend | Frontend | Security | QA (test+quality) | Architecture |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Dedicated brain contract | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ (2 brains) | ✔ |
| Team-specific charter | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| Decision rights | ✔ 4 | ✔ 4 | ✔ 5 | ✔ 4 | ✔ 4 | ✔ 4 | ✔ 4 + 5 | ✔ 5 |
| Escalation rules to unit brain | ✔ 2 | ✔ 2 | ✔ 2 | ✔ 2 | ✔ 2 | ✔ 2 | ✔ 2 each | ✔ 2 |
| Own system-prompt body | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Planning / task decomposition | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Specialist selection | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Sub-agent composition | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Team-scoped memory / context store | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Internal communication channel | ✔ `channel:team-<key>` (team contract, `compose.ts:330`) | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| Parallel execution policy | ✗ (no field) | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Result evaluation | ✔ quality criteria on team contract (`compose.ts:333-345`) | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| Brain registered at runtime | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |

Reading: the brains are **content-complete for identity, authority and escalation**, and **empty for cognition**: no planning, selection, composition, memory, parallelism or evaluation belongs to the brain object. Planning and evaluation live one level down (planner contract) and one level up (central brain), and execution lives in the runtime, which never loads these brains at all.

## 5. The brains that actually run

`buildOrganization` (`organization.ts:102`) creates, per mission:

| Node | Fields | Difference from a catalog brain |
| --- | --- | --- |
| Central brain | `brn_central`, charter "Owns the mission…", decision rights incl. plan/assign/approve | generic mission text, no engineering unit |
| Team brain × domains | `node_kind: 'team_brain'`, `name: Team <domain>`, charter `Owns the <domain> domain inside a delegated mission segment`, `capabilities: [<domain> × team.actions]`, `delegation_depth_limit: 3`, `child_ids: []` | name and charter are string-formatted from the domain; default domains are `analysis`, `research` (max 3) |
| Specialist agent × agents_per_team | `node_kind: 'specialist_agent'`, `name: Agent <uuid>`, capability `<domain> × ['analyze','review']`, `delegation_depth_limit: 1` | no specialty, no skills, no tools, no prompt |

Brain contract for a runtime team (`organization.ts:216-224`): `decision_rights: ['mission.plan','mission.assign']`, `parent: brn_central`, **`child_ids: []`**, `owned_agent_ids: team.agent_ids`. The team brain owns its agents but declares no children, so coordination happens through the registry and the orchestrator, not through the brain contract.

Model roles confirm this: `ASSIGNMENT_ROLES = ['central_brain', 'specialist', 'verifier']` (`neuromesh/src/integration/model-assignment.ts:24`). **There is no `team_brain` model role**, so no team brain is ever given a model call; it is an addressing and provenance node.

## 6. Escalation and arbitration

- Catalog: team → central is declared (`governance.parent_brain_id`, `escalation_path`), and the central brain arbitrates `central_decides` (`compose.ts:389`).
- Runtime: `arbitration: 'escalate'`, `parent: brn_central`; task delegation is gated by a mission grant held by the central brain (`neuromesh/src/hierarchy/runtime.ts:356` — a team with no active mission delegation raises `unauthorized`).
- Team-to-team escalation exists only through the central brain; there is no lateral channel in either implementation.

## 7. Team Brain verdict

| Question | Answer |
| --- | --- |
| Does a team brain exist per reference team? | Yes, as contracts: 10 brains cover all 8 subjects |
| Is it unique and parented? | Yes |
| Can it plan or decompose work? | No — no such field or method anywhere |
| Can it select specialists? | No — selection is the planner's, the runtime's round-robin, or the light path's `AgentRegistry` |
| Can it compose sub-agents? | No — sub-agents are built at compose time by role, not by a brain |
| Does it hold team memory? | No — no team-scoped memory store exists |
| Can it coordinate children? | Not in its contract (`grants: []`, `child_ids: []`) |
| Is it used by the runtime? | No — 0 of 10 registered; runtime team brains are different objects |

The eight-team Team Brain level is, in implementation terms, **a documented governance stub**: real identity and real authority text, zero executable behaviour.
