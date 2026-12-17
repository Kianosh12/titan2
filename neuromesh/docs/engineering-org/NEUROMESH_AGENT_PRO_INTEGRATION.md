# NeuroMesh — Agent Pro Integration Audit

Read-only audit, 2026-12-08. This report traces imports, call sites and runtime data flow. It deliberately ignores exported types and unit tests as evidence of runtime availability.

## 1. Import graph: what Agent Pro actually loads

`freellmapi/cloudflare/src/neuromesh/` imports these modules from the `neuromesh` package:

| Module | Consumer | What flows |
| --- | --- | --- |
| `hierarchy/runtime.js` | `host.ts`, `agent-runner-adapter.ts` | `HierarchicalRuntime`, task/mission types |
| `hierarchy/registry.js` | `organization.ts` | `OrganizationRegistry` |
| `hierarchy/contracts.js` | `organization.ts` | `OrganizationalNode`, `CapabilityDeclaration` |
| `contracts/local-brain.js` | `organization.ts` | `BrainContractV2` |
| `memory/fabric.js`, `memory/contracts.js` | `persistence-adapter.ts` | memory port and records |
| `planning/engine.js`, `intelligence/*` | `capability-probe.ts` | model intelligence |
| `learning/contracts.js` | `host.ts`, adapters | `Outcome` |
| `ids.js`, `version.js` | `organization.ts` | id factory, contract version |

**`engineering-org` is not in this table.** It is not imported by `freellmapi/cloudflare` at all, nor by `agent-ui`. Its only external importer is the barrel `neuromesh/src/index.ts:36` (`export * as engineeringOrg from './engineering-org/index.js'`), and nothing imports that symbol (repo-wide grep: one hit, the barrel line itself).

Consequence: 1 unit, 10 teams, 11 brains, 345 agents, 1150 sub-agents, 36 skills, 36 tools and 345 × 10 prompt layers are **unreachable from the product**. The module graph, not a feature flag, is what disconnects them.

## 2. The mission flow that does run

```
POST /v1/neuromesh/missions
  → host.ts:976   buildOrganization({ mission_id, domains, agents_per_team })
      → OrganizationRegistry.register(brn_central)
      → for each domain: register(`Team <domain>` team_brain)      organization.ts:149-167
      → for each agent:  register(`Agent <uuid>` specialist_agent) organization.ts:168-190
  → adaptive-plan.ts  teams.find(team => dimensionFor(team.domain) === dimension)   :120
      → task { team_id, agent_id, capability_id, action: 'analyze' | 'review' }      :143-145, :562-564
  → HierarchicalRuntime.delegateTask(team_id, task)                                  runtime.ts:347-356
      → requires an active mission delegation from the central brain
  → run_agent tool → createAgentRunner(...)                                          host.ts:1341
      → prompt: "You are a NeuroMesh specialist agent inside a hierarchical mission" agent-runner-adapter.ts:116
  → execution record + outcome marker → verifier role decides
```

Everything in that chain exists in code. Nothing in it consults the engineering catalog.

## 3. Answers to the eleven integration questions

| Question | Answer | Evidence |
| --- | --- | --- |
| Can Agent Pro discover all eight teams? | **No.** Teams are configured domains. Defaults: 2 units, 4 teams (`analysis`, `research`, `coding`, `security`). Limits: 8 units, 8 teams per unit. | `organization-settings.ts:23-24, 81-101` |
| Do Team Brains participate in mission planning? | **No.** The planner assigns by domain dimension; the team brain node has no model role (`ASSIGNMENT_ROLES` = central_brain, specialist, verifier). | `adaptive-plan.ts:120`, `model-assignment.ts:24` |
| Can primary Specialists be selected dynamically? | **Not from the catalog.** Agents are fixed `agent_ids` per team, assigned round-robin; `AgentRegistry.select` applies only to the light `/v1/team/run` path with 11 personas. | `organization.ts:180`, `adaptive-plan.ts:562` |
| Can Sub-Agents be composed and executed? | **No.** `subagent`/`sub_agent` has zero occurrences in `freellmapi/cloudflare/src`. | repo grep |
| Does the runtime preserve individual agent identities? | **Partially.** Every task carries `agent_id`, and execution records are per agent, but identity is `Agent <uuid>` with no specialty, skills or tools. | `organization.ts:180`, `adaptive-plan.ts:562` |
| Do dedicated prompts, skills and tools reach the executor? | **No.** One generic specialist prompt; task prompts are built from the deliverable goal; no skill procedure and no tool contract is loaded. | `agent-runner-adapter.ts:116` |
| Can the Supervisor coordinate multiple teams? | **Yes, structurally.** The central brain owns the mission and delegates to team nodes; degradation/reassignment is per task. | `runtime.ts:347-360`, `host.ts:1159` |
| Is team-to-team collaboration supported? | **No.** Delegation is central → team → its own agent. No lateral edge exists in the runtime contracts, and catalog `cross_team` lists are not imported. | `runtime.ts:351-356` |
| Does the runtime use the catalog's skills/tools? | **No.** 0 of 36 skills and 0 of the 4 `available` tools are referenced by any Worker module. | grep |
| Does the runtime apply the catalog's evaluation criteria? | **No.** Verification is the runtime's own verifier role, not a team's `evaluation` block. | `verifier-adapter.ts` |
| Can an operator load the eight teams by configuration? | **Only as names.** An operator can define up to 8 teams per unit, but each becomes a generic `Team <domain>` node with no specialist content. | `organization-settings.ts:23-24` |

## 4. The three organizations in the tree

| Organization | Where | Size | Running? |
| --- | --- | --- | --- |
| Engineering catalog | `neuromesh/src/engineering-org/` | 1 unit, 10 teams, 11 brains, 345 agents, 1150 sub-agents | no |
| Agent Pro mission org | `freellmapi/cloudflare/src/neuromesh/organization.ts:102` | 1 central brain + ≤3 domains × (1 team brain + 1–4 agents) | yes |
| Light team personas | `freellmapi/cloudflare/src/agent-core/personas.ts` (11), registered `worker.ts:162` | 11 specialist profiles used by `/v1/team/run` | yes |

They share contract types and id helpers (`ids.js`, `contracts/*`, `hierarchy/*`), which is why the system looks integrated at the type level while no catalog instance is ever constructed at runtime.

## 5. What a real integration would have to change (not done here)

Recorded for the next mission, not implemented in this audit:

1. Build `buildOrganization()` from `engineering-org` or register its brains/agents into the mission registry (a construction call at `host.ts:976`).
2. Add a `team_brain` assignment role if team brains are to reason, or keep them as addressing nodes and document that.
3. Map specialty profiles to agent nodes so `agent_id` carries `specialty_id` and `role`.
4. Feed `corePromptSections` output into the executor instead of the generic prompt.
5. Bind catalog tools to the Worker's tool registry (32 of 36 are still `proposed`).
6. Decide whether team-to-team handoffs (`cross_team` in `teams.ts`) become runtime edges.

None of these was applied. The catalog and the runtime remain as described.
