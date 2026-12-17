# M2.1 acceptance report — Brain Architecture, Local Autonomy & Authority Enforcement

Date: 2026-12-05. Scope: `neuromesh/` only. No commit, push, deploy, remote D1 access or external project
access was performed. Phase 1 source files are byte-identical except two additive `export` lines.

## 1. Preflight state (recorded before any change)

| Item | State |
|---|---|
| Repository | `/vercel/sandbox/repo`, HEAD `b3d7f9e` "Workspace starting point"; `neuromesh/` untracked in that repository (same as M1/M2.0) |
| Baseline checks | `npx tsc --noEmit` exit 0; `npx vitest run` 14 files / 70 tests passed |
| Protected files | `tests/baseline.test.ts` (883 hashed files outside `neuromesh/`) and `tests/isolation.test.ts` ran green before and after |
| M1/M2.0 inputs | `research/phase2-m1-contract-gap-analysis.md`, `research/architecture-decisions.md` (AD-10…AD-14), `research/phase2-m2-d1-compatibility-report.md`, `research/d1-test-results.md` |
| M2.0 runner evidence | **Re-run in this milestone**: `node tests/d1-spike/run-d1-spike.mjs` → `summary: 68 passed, 0 failed` (raw JSON `/tmp/m21-d1-run.json`) |

M2.0 evidence gaps carried forward unchanged: no remote (L3) D1, no deployed Worker, therefore **no measured
Worker CPU**. The 6 ms target stays provisional (AD-14).

## 2. Architecture changes

New layers, all inside `neuromesh/`:

- **Brain vocabulary extension** (`contracts/local-brain.ts`): `BRAIN_TYPES_V2`, the `local_brain` marker,
  local-specific rules (parent required, no governance rights, scope required, `max_depth ≤ 1`, no
  peer-negotiation arbitration), a V2 hierarchy walker covering `local` (the Phase 1 walker only followed
  `team`), shadow validation and rollback quarantine.
- **Ownership contracts** (`contracts/ownership.ts`): domain, department, unit and team scopes, parent
  brain, coherence rules and structured disputes (`reject_or_arbitrate`).
- **Decision contract** (`contracts/decision.ts`): auditable decision summary, authority context, scope,
  references, evidence, alternatives, confidence, provenance; raw reasoning fields are rejected.
- **Communication contract** (`contracts/brain-message.ts`): eleven message types, envelope, schema
  version, correlation id, branch-scope checks. No transport, no message pool.
- **Authority layer** (`authority/matrix.ts`, `authority/delegation.ts`, `authority/enforcer.ts`): rule
  table over Phase 1 rights, grant evaluation and chain validation, stateless enforcement gate.
- **Organization integration** (`organization/brain-organization.ts`): governed registration, ownership
  agreement checks, descendant/ancestor queries, child-brain authorization; wraps `OrganizationGraph`
  without modifying it.

Phase 1 files changed: **none**. Additive `export` lines only in `contracts/index.ts` and `index.ts`.

## 3. New contracts (field summary)

| Contract | Key fields |
|---|---|
| `BrainContractV2` | Phase 1 `BrainContract` with `type: central|team|local`; `local` requires `extensions.capabilities: ['local_brain']` and `governance.parent_brain_id` |
| `BrainOwnership` | `ownership_id`, `brain_id`, `parent_brain_id`, `domain_scopes[]`, `department_scopes[]`, `unit_scopes[]`, `team_ownerships[]`, `provenance` |
| `DelegationGrantContract` | `grant_id`, grantor/grantee, `decision_rights[]`, `scope{domains,mission_ids,unit_ids,team_ids,max_depth}`, `constraints[]`, `issued_at`, `expires_at`, `status`, `version`, `provenance` |
| `DelegationRevocationContract` | `revocation_id`, `grant_id`, `revoked_by_brain_id`, `reason`, `revoked_at`, `provenance` |
| `BrainDecision` | `decision_id`, `mission_id`, `brain_id`, `decision_type`, `authority_context`, `scope`, `input_references[]`, `evidence_references[]`, `rationale_summary`, `selected_action`, `alternatives[]`, `confidence`, `created_at`, `version`, `provenance` |
| `BrainMessage` | `message_id`, sender/recipient, `mission_id`, `correlation_id`, `message_type`, `payload_reference{kind,ref}`, `created_at`, `schema_version`, `provenance` |
| `AuthorityDecisionRecord` | `request_id`, `area`, `brain_id`, `brain_type`, `action`, `right`, `outcome`, `reasons[]`, `decided_at` |

## 4. Modified and new files

New source (9): `src/contracts/local-brain.ts`, `src/contracts/ownership.ts`, `src/contracts/decision.ts`,
`src/contracts/brain-message.ts`, `src/authority/matrix.ts`, `src/authority/delegation.ts`,
`src/authority/enforcer.ts`, `src/organization/brain-organization.ts`, plus this report set.

New tests (8): `tests/m2-fixtures.ts`, `tests/local-brain.test.ts`, `tests/ownership.test.ts`,
`tests/decision.test.ts`, `tests/communication.test.ts`, `tests/delegation.test.ts`,
`tests/authority.test.ts`, `tests/brain-organization.test.ts`.

New research (2): `research/phase2-m2.1-brain-architecture.md` (M2.1-A),
`research/phase2-m2.1-acceptance-report.md` (this file). ADs 15–17 appended to
`research/architecture-decisions.md`.

Modified (2, additive export lines only): `src/contracts/index.ts`, `src/index.ts`.

## 5. Research sources

| Source | License | Taken | Not taken |
|---|---|---|---|
| [A2A spec](https://a2a-protocol.org/latest/specification/) | Apache-2.0 | message envelope + correlation semantics | transport, Agent Card discovery |
| [Cedar](https://docs.cedarpolicy.com/auth/authorization.html) | Apache-2.0 | PARC request shape, default deny | policy language/evaluator |
| [OPA decision logs](https://www.openpolicyagent.org/docs/management-decision-logs) | Apache-2.0 | auditable decision id/outcome/timestamp | full input recording |
| [MCP spec](https://modelcontextprotocol.io/specification/) | MIT | schema versioning, structured errors | transport/sessions |
| [LangGraph supervisor](https://github.com/langchain-ai/langgraph-supervisor) | MIT | hierarchical supervision idea | model-decided handoff |
| [MetaGPT](https://github.com/geekan/MetaGPT) | MIT | role + structured artefact pattern | global message pool, SOP prompts |
| [AutoGen](https://github.com/microsoft/AutoGen) | MIT (code) | layered core separation | archived runtime, conversational authority |

Full pattern/limitation/adaptation table: `research/phase2-m2.1-brain-architecture.md` §7.

## 6. Authority matrix

| Area | Right | Owner types | Scope | Delegable | Escalation |
|---|---|---|---|---|---|
| mission_governance | mission.plan | central | mission | no | — |
| mission_evaluation | mission.approve | central, team, local | domain | yes | parent |
| department_formation | agent.define | central | mission | no | — |
| global_resource_arbitration | resource.allocate | central | mission | no | — |
| cross_domain_coordination | conflict.resolve | central | mission | no | — |
| policy_enforcement | policy.set | central | mission | no | — |
| escalation_handling | conflict.resolve | central, team | domain | no | central |
| local_planning | mission.plan | team, local | domain | yes | parent |
| task_decomposition | mission.plan | team, local | domain | yes | parent |
| delegation | mission.assign | central, team, local | domain | yes | parent |
| agent_assignment | mission.assign | team, local | team | yes | parent |
| local_execution_authorization | mission.approve | team, local | team | yes | parent |
| evidence_acceptance | mission.approve | team, local | domain | yes | parent |

Non-delegable rights: `policy.set`, `agent.define`, `skill.register`, `mission.cancel`,
`resource.allocate`, `conflict.resolve`.

## 7. Delegation rules enforced

1. Grantor and grantee exist, differ, and the grant flows ancestor → descendant.
2. `decision_rights` ⊆ grantor's rights; no non-delegable right in a grant.
3. Scope domains ⊆ grantor's domains unless the grantor is central.
4. `expires_at` after `issued_at`; expired/revoked/not-yet-effective grants are inactive at `now`.
5. Revocation is a record; only the grantor or its ancestor may revoke.
6. Grant graph must be acyclic (bounded DFS reports the participating ids).
7. Chain depth ≤ 3 and ≤ each parent's remaining `max_depth`.
8. `effectiveDelegatedAuthority` unions only active grants; an invalid chain grants nothing.

## 8. Ownership rules enforced

- A brain must own at least one domain, department, unit or team; self-parenting is rejected.
- Two exclusive claims on one domain/department/unit, or two managing brains for one team, are conflicts:
  validation fails closed and `findOwnershipDisputes` returns structured `reject_or_arbitrate` entries.
- Ownership parent must match the brain contract parent; ownership domains must equal the brain scope
  domains (no widening through ownership); every scope unit/team needs an ownership entry.
- A child brain requires department-formation authority and a contained scope; a local brain cannot create
  a child in M2.1.

## 9. Test results (run in this milestone)

```
npx tsc --noEmit                  exit 0
npx vitest run                    21 files / 161 tests passed
  tests/local-brain.test.ts       18
  tests/authority.test.ts         18
  tests/delegation.test.ts        15
  tests/ownership.test.ts         10
  tests/decision.test.ts          10
  tests/communication.test.ts     10
  tests/brain-organization.test.ts 10
  Phase 1 suites (13 files)       70
node tests/d1-spike/run-d1-spike.mjs   68 passed, 0 failed
```

Mandatory-coverage mapping: brain identity (6 cases + marker/backward-compat), authority (14 cases incl.
metadata escalation, non-delegable, escalation/arbitration outcomes), ownership (10), decisions (10 incl.
raw-CoT rejection and evidence validation), communication (10), delegation (15 incl. expiry, revocation,
cycle, depth, upward), regression/isolation (full suite + baseline hash test).

## 10. Regression results

- All Phase 1 tests unchanged and passing (70).
- M2.0 D1 spike re-run: 68/68.
- `tests/baseline.test.ts`: 883 protected files outside `neuromesh/` unchanged.
- `tests/isolation.test.ts`: no forbidden imports or project tokens in `src/`.
- No dependency added (`package.json` unchanged).

## 11. Performance analysis (local only, not Worker CPU)

Measured on this 4-CPU container with `vite-node`, after warm-up:

| Operation | Measurement |
|---|---|
| `AuthorityEnforcer.check` × 600 over 300 brains | 3.8 ms total (~6 µs/check) |
| `validateBrainContractV2` on a local brain × 1000 | 3.6 ms total (~4 µs/call) |
| Phase 1 `validateBrainContract` rejecting a local brain × 1000 | 15.8 ms total (fail-fast on the type enum) |

Complexity: bounded parent walk (≤ 4), delegation chain (≤ 3), message/decision deep scans (depth 4),
rule lookup over ≤ 13 areas. No I/O, no globals, no clock reads inside validators or the gate.

**This is not Worker CPU.** The 10 ms hard limit and the 6 ms budget remain unmeasured; no PASS claim is
made for either.

## 12. Remaining limitations

- No model inference, no cognitive engines, no cycle: M2.1 is contract + enforcement only (as authorized).
- Nothing is persisted; durable writes must wait for the M2.2 adapter and the AD-13 commit-token protocol.
- The quarantine scan is provider-neutral (`quarantineBrainRecords` over decoded rows). The SQL predicate
  for a real store is documented but not shipped, to keep datastore logic out of the brain domain.
- A local brain cannot parent another brain in M2.1 (team formation is M2.2).
- `validateBrainContractV2` reuses the Phase 1 shape checks by presenting a local document as `type: team`;
  a future Phase 2-native validator should replace that indirection.
- Cross-colo/remote D1 behaviour, real Worker memory and CPU remain untested (no credentials).
- `BrainMessage.payload_reference.ref` accepts any non-empty token; payload schema validation belongs to
  the transport phase.

## 13. Unresolved decisions

- Whether `BrainDecision.authority_context.area` should be cross-checked against the matrix right inside
  the contract validator (today the enforcer owns that check; the decision stores both).
- Whether ownership domains must *equal* brain scope domains in every future department/unit lens, or only
  contain them. M2.1 chose equality to block widening; it may be too strict for shared departments.
- Whether a decision must reference the `AuthorityDecisionRecord` id that authorized it (would strengthen
  the audit chain, needs a persistence field).
- Delegation `max_depth` semantics: absolute chain bound (3) plus per-grant remaining hops. Alternative
  (per-brain `delegation.max_depth` as the only bound) was rejected because it cannot be checked without
  the whole grant set.

## 14. M2.2 prerequisites

1. Separate authorization for M2.2 (cognitive engines, cycle, model inference, dynamic team formation,
   memory consolidation).
2. A model provider decision and key path (none is configured for NeuroMesh; M2.1 explicitly reports
   model-dependent capabilities as unavailable).
3. The persistence adapter implementing AD-13's commit token, with M2.1's ownership/delegation/decision
   records given durable tables and idempotency keys.
4. Worker CPU measurement plan (`wrangler tail`/analytics) before any 6 ms claim.
5. A decision on the four unresolved items above, so contracts do not fork.

## 15. M2.1 finalization (implementation authorization, 2026-12-05 21:10 UTC)

Four gaps closed inside `neuromesh/`; nothing outside it was read or changed, no commit/push/deploy,
no remote D1, no dependency added, M2.2 not started.

| Correction | Module | Tests |
|---|---|---|
| Decision–authority binding (identity, area/right/action, scope containment, trusted re-evaluation, grant re-check) | `src/authority/decision-binding.ts`; `target`/`mission_id`/`decision_id`/`grant_id` on `AuthorityDecisionRecord` | `tests/decision-authority-binding.test.ts` (14) |
| Scope relations (4 finite dimensions, fixed precedence, explicit direction) + ownership ladder | `src/contracts/scope-relations.ts` | `tests/scope-relations.test.ts` (14) |
| Authority area cross-check (decision_type → action + allowed areas vs `ruleFor`) | `src/authority/decision-binding.ts` | same binding file, adversarial mutations |
| Rollback quarantine envelope (non-destructive, explicit recovery) | `src/contracts/quarantine.ts` | `tests/quarantine.test.ts` (12, incl. AD-18) |
| Local brain stays a leaf (AD-18) | validator unchanged; decision recorded | `tests/quarantine.test.ts` AD-18 block |
| Characterisation baseline pinned before the change | — | `tests/decision-authority-baseline.test.ts` (3) |

Behaviour change, deliberate and documented (AD-19): a decision is accepted only with a record that
names its `decision_id` and `mission_id`; the M2.1-shaped records produced by
`BrainOrganization.authorizeChild` (no identity) are refused as `decision_identity_mismatch`. The
legacy fixture is pinned in both the baseline and binding test files.

### Verification (final run, after the last two test additions)

- `npx tsc --noEmit` → exit 0.
- `npx vitest run` → 25 files, 206 tests passed (baseline/isolation tests included), started
  `2026-12-05T21:12:09Z`.
- `node tests/d1-spike/run-d1-spike.mjs` → `summary: 68 passed, 0 failed`; fresh run started
  `2026-12-05T21:09:55.076Z`.
- Protected-file baseline (`tests/baseline.test.ts`, inside the vitest run): unchanged, `added: []`.

### `spike/d1/last-run.json`

Generated output of the D1 runner (default `--json` path), not a hand edit. The change reported in an
earlier turn was a runner overwrite. The 68/68 run started `2026-12-05T20:54:44.817Z` was copied
verbatim to `spike/d1/evidence/m2.0-d1-spike-2026-12-05T205444Z.json`
(sha256 `48a949e8fc46614b5046ca3f54396bc22f0e4898a3c7ccb1744abb3498255be6`) before the new run
regenerated `last-run.json`. Nothing was restored or deleted; both files are kept as evidence.

### Remaining limitations (unchanged unless noted)

- The authority record is not attested: a forged record cannot widen what a decision may do (the
  decision's authorization is re-derived) but can misstate what was evaluated (AD-19).
- `validateOwnershipRelationships` is an explicit call, not wired into registration, to avoid changing
  accepted behaviour in this milestone (AD-20).
- Quarantine recovery returns the brain; re-registration still goes through `BrainOrganization.addBrain`.
- Worker CPU remains unmeasured; no PASS claim is made for the 6 ms budget or the 10 ms free-tier limit.
- `authorizeChild` still produces identity-less records; callers that require enforcement must pass
  `decision_id` and `mission_id` (the schema supports it; wiring is M2.2 persistence work).
