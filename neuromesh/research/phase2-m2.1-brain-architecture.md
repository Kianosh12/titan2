# M2.1 — Brain Architecture, Local Autonomy & Authority Enforcement

Scope: `neuromesh/` only. No Phase 1 contract was edited; the Phase 1 validators stay byte-identical and
keep rejecting a `local` brain. M2.1 adds an independent, version-aware extension layer and an enforcement
layer above the Phase 1 contracts. M2.2 (engines, cycle, model inference, team formation, mesh) is not
started.

## 1. Contract map this milestone builds on

| Phase 1 / M1–M2.0 source | What M2.1 reuses | What M2.1 adds |
|---|---|---|
| `src/contracts/brain.ts` — `BrainContract`, `DECISION_RIGHTS`, `AUTONOMY_LEVELS`, `ARBITRATION_MODES`, `BRAIN_TYPES` | every field verbatim; `validateBrainContract` is called unchanged for `central`/`team` | `src/contracts/local-brain.ts`: `BrainContractV2`, marker, shadow validation, v2 hierarchy walker, rollback quarantine |
| `src/contracts/common.ts` — `Provenance`, `Extensions` | `validateProvenance` in every new contract | — |
| `src/contracts/mission.ts` — `MissionId`, mission states | mission references are branded ids | decision/message contracts link to missions and events |
| `src/contracts/events.ts` — mesh events, payload references | event ids reused in decision `input_references` | Brain communication contract is a **typed message envelope**, not a second event bus |
| `src/contracts/evidence.ts` | evidence ids in decisions | evidence-required authority area |
| `src/persistence/interfaces.ts` | durable-write boundary stays provider-neutral | no persistence code in the brain domain; quarantine is a pure classifier |
| `src/organization/graph.ts` — `OrganizationGraph` | unchanged, wrapped | `src/organization/brain-organization.ts` adds governed registration and a hierarchy walker that covers `local` |
| `src/validation.ts`, `src/version.ts`, `src/ids.ts` | `finish`, `expect*`, `isCompatibleContract`, branded ids | grant/message ids use explicit patterns because `ids.ts` gains no new kinds |

## 2. Dependency direction

```
contracts/local-brain  ──uses──> contracts/brain (Phase 1, unchanged), common, version, validation
contracts/ownership    ──uses──> common, ids, validation
contracts/decision     ──uses──> brain (DECISION_RIGHTS), common, ids, validation
contracts/brain-message──uses──> common, version, validation, ids
authority/matrix       ──uses──> contracts/brain (DECISION_RIGHTS), contracts/local-brain (BrainTypeV2)
authority/delegation   ──uses──> contracts/brain, contracts/ownership, contracts/local-brain
authority/enforcer     ──uses──> authority/matrix, authority/delegation, contracts/local-brain
organization/brain-organization ──uses──> organization/graph, all of the above
```

No module below `organization/` imports the graph, the persistence boundary or a transport. The layer is
pure data + pure functions + one stateless class, so it is deterministic and terminal.

## 3. Backward compatibility decision (see AD-15)

`BRAIN_TYPES` stays `['central','team']`. M1 §7.5 option A suggested appending `'local'` to the Phase 1
constant; M2.1 rejects that specific step and records why:

- Appending `'local'` makes `validateBrainContract` **accept** a local document while every local-specific
  rule (parent required, rights subset, scope ceiling) lives in the v2 walker. Any consumer that calls the
  Phase 1 validator directly would then admit a structurally ungoverned brain — the exact fail-open path
  M1 §7.3 describes.
- Keeping the Phase 1 enum closed means the old validator **hard-rejects** `local` (fail-closed), which is
  also the correct rollback behaviour: a Phase 1 build refuses, rather than silently under-governs.

The v2 layer therefore owns the new vocabulary:

- `BRAIN_TYPES_V2 = ['central','team','local']` lives in `contracts/local-brain.ts`.
- A `local` document must carry `extensions.capabilities: ['local_brain']` (AD-12). Without it, the v2
  validator rejects the document; with it on a non-local type, it also rejects (prevents relabelling).
- `shadowValidateBrain` runs both validators and returns a verdict plus a rollback classification:
  `legacy_readable` | `v2_only_quarantine` | `invalid`. Nothing silently upgrades.

## 4. Authority model

Ten brief-mandated areas map onto the nine existing `DECISION_RIGHTS`; no parallel right taxonomy exists.
An area is a *named rule* over a Phase 1 right plus owner types, scope kind, delegability and escalation.

| Area | Right | Owner types | Scope | Delegable | Escalation |
|---|---|---|---|---|---|
| `mission_governance` | `mission.plan` | central | mission | no | — |
| `mission_evaluation` | `mission.approve` | central, team, local | domain | yes | parent |
| `department_formation` | `agent.define` | central | mission | no | — |
| `global_resource_arbitration` | `resource.allocate` | central | mission | no | — |
| `cross_domain_coordination` | `conflict.resolve` | central | mission | no | — |
| `policy_enforcement` | `policy.set` | central | mission | no | — |
| `escalation_handling` | `conflict.resolve` | central, team | domain | no | central |
| `local_planning` | `mission.plan` | team, local | domain | yes | parent |
| `task_decomposition` | `mission.plan` | team, local | domain | yes | parent |
| `delegation` | `mission.assign` | central, team, local | domain | yes | parent |
| `agent_assignment` | `mission.assign` | team, local | team | yes | parent |
| `local_execution_authorization` | `mission.approve` | team, local | team | yes | parent |
| `evidence_acceptance` | `mission.approve` | team, local | domain | yes | parent |

`NON_DELEGABLE_RIGHTS` = `policy.set`, `agent.define`, `skill.register`, `mission.cancel`,
`resource.allocate`, `conflict.resolve`. A grant that carries one of them is invalid, and the enforcer
denies a non-central caller of a non-delegable area even when a grant exists.

Enforcement order (first failing check sets the outcome, every check appends a reason):

1. `invalid_brain` — the requester does not pass `validateBrainContractV2`.
2. `metadata_authority_conflict` — `extensions` tries to declare authority, scope, rights or delegation.
3. `unknown_authority_area`.
4. `brain_type_not_owner` — a local brain asking for a central area yields `requires_escalation`; a
   central brain asking for a local-only area yields `denied`.
5. `right_not_held` — the right is neither in `decision_rights` nor in a valid delegated grant.
6. `out_of_scope` / `cross_domain_requires_arbitration` — target scope is checked against
   `BrainScope`; central is mission-global.
7. `invalid_delegation` — `delegated_via` names a grant that is expired, revoked, out of chain, or
   broader than its grantor.
8. `non_delegable_area`.
9. `missing_evidence` for `evidence_acceptance`.

Outcomes: `allowed` | `denied` | `requires_arbitration` | `requires_escalation`, each with a decision id,
the reason list and `decided_at`. The decision record itself is an `AuthorityDecision` (auditable; no raw
reasoning).

## 5. Delegation

`DelegationGrantContract` = the brief's eleven fields. Rules enforced in `validateDelegationChain`:

- grantor and grantee exist and differ; grantor is an ancestor direction (grantor → grantee is downward);
- `decision_rights` ⊆ grantor's rights and ∩ `NON_DELEGABLE_RIGHTS` = ∅;
- `scope.domains` ⊆ grantor's scope domains unless the grantor is central;
- `expires_at` is null or strictly after `issued_at`; an `expired` status with a future expiry is rejected;
- a revocation makes the grant invalid from `revoked_at` on; revoker must be the grantor or its ancestor;
- the grant graph is acyclic (bounded DFS, cycle reported with the participating grant ids);
- chain depth ≤ every link's `max_depth` and ≤ `MAX_DELEGATION_DEPTH` (3), so traversal is bounded.

`effectiveDelegatedAuthority` returns the rights and domains a brain actually holds via grants at `now`;
expired and revoked grants contribute nothing.

## 6. Ownership

`BrainOwnership` carries `DomainScope`, `DepartmentScope`, `UnitScope`, `TeamOwnership` and
`parent_brain_id`. A brain with no scope of any kind is rejected. Coherence rules reject a second
exclusive claim on the same domain, unit, department or team. `findOwnershipDisputes` returns the same
conflicts as structured disputes so a `requires_arbitration` request can be raised instead of a hard
failure; validation itself remains fail-closed.

## 7. Research patterns (what was read, what was taken)

All notes were read on 2026-12-05. Only patterns were adapted; no code was copied.

| Source | License | Pattern taken | Limitation seen | Adaptation in M2.1 | Why adopted |
|---|---|---|---|---|---|
| A2A Protocol spec, <https://a2a-protocol.org/latest/specification/> | Apache-2.0 | message envelope with `messageId`, `contextId`, `taskId`, explicit role; task as the stateful unit | transport and discovery (Agent Card, HTTP/JSON-RPC) are out of M2.1 scope; A2A has no authority semantics | message envelope fields `message_id`, `correlation_id`, `mission_id`, `message_type`, `payload_reference`; no transport | the brief asks for a typed message contract; A2A is the closest published envelope |
| Cedar, <https://docs.cedarpolicy.com/auth/authorization.html> | Apache-2.0 | PARC request shape (principal, action, resource, context); default deny; forbid overrides permit | policy language + evaluator is a runtime dependency we must not add; no notion of delegation chains | request = brain + area + target + context; default deny; any failed check refuses | maps one-to-one onto "who, what right, on what scope, with what evidence" |
| OPA decision logs, <https://www.openpolicyagent.org/docs/management-decision-logs> | Apache-2.0 | every decision gets an id, the input, the result and a timestamp for audit | decision logs ship full input, which can contain sensitive payloads | `AuthorityDecision` stores ids, codes and messages only — no payload bodies | auditable decisions without a policy engine |
| MCP specification, <https://modelcontextprotocol.io/specification/> | MIT | explicit schema versions, structured results, error objects separate from protocol errors | tool transport, sessions and hosts are out of scope | `schema_version` on every message; validation errors carry issue paths | version-aware contracts are the M1/M2.0 house style |
| LangGraph supervisor, <https://github.com/langchain-ai/langgraph-supervisor> | MIT | supervisor delegates through explicit handoff tools; multi-level supervisors | handoff is prompt/tool-call driven — the model decides authority; the library itself says it is a convenience over the tool pattern | delegation becomes a signed grant record checked by code, never by a prompt | the gap this milestone exists to close |
| MetaGPT, <https://github.com/geekan/MetaGPT> | MIT | role specialization + structured artefacts instead of free dialogue; publish/subscribe message pool | SOP is encoded in prompts and role prompts, not enforceable contracts | `decision_type` and typed message categories; artefacts referenced by id | structured communication reduces drift; we keep the envelope, drop the pool |
| AutoGen, <https://github.com/microsoft/AutoGen> | MIT (code) / CC-BY-4.0 (docs) | layered core: message passing separated from agent API | archived; authority is conversational (GroupChat manager) | authority layer is separate from brain contracts, same layering idea | separation of concerns matches "enforcement is not a prompt" |

Rejected patterns: Rego/Cedar policy evaluation (runtime dependency, and policy text is not type-checked
by our build), A2A transport (no network in M2.1), LangGraph-style model-decided handoff (prompt-level
authority), MetaGPT's global pool (adds shared mutable state the Free-tier runtime cannot keep).

## 8. Performance envelope (design, not measurement)

- All traversals are bounded: parent walks stop at `MAX_BRAIN_HIERARCHY_DEPTH = 4`, delegation chains at
  `MAX_DELEGATION_DEPTH = 3`, message deep-scan at depth 4, decision field scan at depth 4.
- `AuthorityEnforcer.check` is O(R + G + A) for R rules (≤ 13), G grants of one brain (≤ bounded chain),
  A ancestor hops; no I/O, no allocation of unbounded structures, no randomness, no clock reads except
  the caller-supplied `now`.
- No state lives in module globals; every class instance is per-request. Nothing here assumes memory
  survives an invocation.
- **This is a complexity argument and a local wall-clock observation, not Worker CPU.** The 6 ms target
  remains provisional (AD-14); M2.0 measured nothing on a deployed Worker and M2.1 does not change that.

## 9. Module plan (M2.1-B…D)

| Milestone | Files |
|---|---|
| B | `src/contracts/local-brain.ts`, `src/contracts/ownership.ts`, `src/contracts/decision.ts`, `src/contracts/brain-message.ts` |
| C | `src/authority/matrix.ts`, `src/authority/delegation.ts`, `src/authority/enforcer.ts` |
| D | `src/organization/brain-organization.ts`; `src/contracts/index.ts` and `src/index.ts` gain export lines only |
| E | `tests/m2-fixtures.ts`, `tests/local-brain.test.ts`, `tests/ownership.test.ts`, `tests/decision.test.ts`, `tests/communication.test.ts`, `tests/delegation.test.ts`, `tests/authority.test.ts`, `tests/brain-organization.test.ts` |

Phase 1 source files that change in M2.1: **none**. The two index files gain additive exports, which the
regression suite proves harmless.
