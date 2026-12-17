# Architecture decisions (Phase 1)

Each decision states the choice, the reason, the alternative rejected, and the consequence.

## AD-1 Contracts are data plus pure validators

Choice: every contract is a TypeScript interface with a `validateX(value): X` function that collects
issues and throws `ValidationError`.
Why: later phases need to load definitions from storage, D1, JSON or a Worker boundary, so shapes must
be checkable independently of construction; throwing constructors would couple validation to the
authoring path.
Rejected: classes with guards (not serialisable), Zod at the boundary (adds a runtime dependency and a
second schema language in Phase 1).
Consequence: optional fields need explicit checks; branded ids give compile-time protection but runtime
prefix checks are still required.

## AD-2 Branded string ids with kind prefixes

Choice: `BrainId`, `AgentId`, … are branded strings with a per-kind prefix checked at runtime.
Why: cross-contract references are the main source of wiring mistakes, and ids appear in logs,
storage and messages where object identity is unavailable.
Rejected: UUID-only strings (lose kind at a glance), object ids (not serialisable).
Consequence: every fixture needs a cast; a relaxed prefix regex allows short test ids.

## AD-3 Isolation by construction, proven by tests

Choice: `neuromesh` is a separate package with its own config and tests; imports must stay under
`src`; a baseline test pins 883 protected files and both git HEADs.
Why: the brief requires independence and forbids touching Agent Mode, `agent-ui` and `FreeLLMAPI`.
Rejected: a folder inside `cloudflare/src` (shares build, types and runtime with the protected tree).
Consequence: some duplication of concepts with `agent-core` is deliberate; integration is a later,
explicit step.

## AD-4 Ten fixed layers with trust metadata

Choice: layer keys, precedence, trust and protected status are one table; a caller cannot override them.
Why: prompt injection defence must not depend on the order a caller assembles layers.
Rejected: free-form section lists (order and trust become caller policy), per-agent trust overrides.
Consequence: a legitimate need for a new layer is a contract change, not a configuration tweak.

## AD-5 Deterministic renderer with a non-cryptographic fingerprint

Choice: sorted directives, fixed headings, whole-layer budget eviction, FNV-1a 64 fingerprint.
Why: tests and evidence need byte-stable output without a crypto dependency in a runtime-neutral
module; truncating inside a protected layer would silently weaken policy.
Rejected: SHA-256 from `node:crypto` (breaks runtime neutrality), character-level truncation (splits
rules mid-sentence).
Consequence: the fingerprint detects change, not tampering; signing is deferred.

## AD-6 Registries validate on write and gate by major version

Choice: one generic registry; duplicates and incompatible majors throw; latest version is selected
unless pinned.
Why: silent best-effort loading hides contract drift.
Rejected: last-write-wins maps, lenient semver matching.
Consequence: a v2 contract family needs an explicit migration in a later phase.

## AD-7 Evidence ladder and adaptation as proposal

Choice: evidence levels `claimed < executed < verified` with artefact hashes; adaptation is a proposal
validated against a policy, never applied.
Why: the failure mode to prevent is an agent editing its own policy after one lucky run.
Rejected: an `apply()` method with a permission flag (implementation would land in Phase 1 and bypass
the approval gate).
Consequence: Phase 2 must add execution, approval, rollback and observation windows.

## AD-8 In-memory adapters only

Choice: interfaces plus in-memory implementations; no D1, file or network provider.
Why: the brief caps Phase 1 at foundation; storage choice is a Phase 2+ deployment decision.
Rejected: reusing the Cloudflare D1 store (couples the module to protected infrastructure).
Consequence: persistence durability and migrations are out of scope here.

## AD-9 Four reference specialists, adapted structure only

Choice: backend architect, security engineer, code reviewer, technical writer; original text, MIT
attribution to `agency-agents`.
Why: enough Definition-of-Done cover without inventing a roster the brief forbids.
Rejected: importing the upstream catalogue (licence and quality unverified, and it would be a second
source of truth).
Consequence: skill coverage is intentionally thin; a real catalogue needs review per skill.

## AD-10 Fenced commit token for D1 mission commits (Phase 2, M1; revised in M1 rev 3)

Choice: two identities, one batch. `commit_token` is minted per invocation (UUID v4) and is unique in
`checkpoints`; `idempotency_key` is deterministic from the *logical* identity only —
`SHA-256(mission_id, plan_version, unit_index, stage_id)`, length-prefixed, with no revision, token or payload
in the input. Statement 1 is the CAS `UPDATE missions SET revision = revision + 1, commit_token = :token
WHERE mission_id = :m AND revision = :expected AND NOT EXISTS (SELECT 1 FROM checkpoints WHERE
idempotency_key = :key)`; statement 2 inserts the checkpoint only where the row carries `:token` at
`:expected + 1`; statements 3–6 (`mission_transitions`, `decisions`, `memory_records`, `evidence_refs`) repeat
that identical fence.
Why: a predicate on `revision = expected + 1` alone is satisfied by any winner's commit, so a stale writer's
checkpoint passed the guard and was stopped only by `UNIQUE(mission_id, unit_index)` — evidence in
`research/phase2-m1-contract-gap-analysis.md` §5.2. And a key derived from the expected revision made a
legitimate retry by a new invocation compute a different key: the old token-equality rule then reported
`conflict` for a durable unit, and a re-run either bumped the revision without effect or collided into a
false `(1,0)` invariant violation (§5.3.2, proven in §5.7 scenario A).
Rejected: `changes() = 1` (needs an undocumented D1 single-connection guarantee), lease rows (no renewable
lock without Durable Objects), two round trips (the window the fence exists to close), token equality as the
replay test (a new invocation's token is never the one of record).
Consequence: one commit and one checkpoint per invocation; a `(0,0)` change pair is resolved by the key and
its content, never by the token; `(1,0)`, `(0,1)` and any nonzero secondary count on a losing batch are
`invariant_violation`, never retried. The D1-batch atomicity this rests on is M2.0's spike, not a fact.

## AD-11 `local` brain type is additive with a Phase 2-only walker (Phase 2, M1)

Choice: append `'local'` to `BRAIN_TYPES`, require `extensions.capabilities: ['local_brain']` on documents
that may contain it, and enforce parent/rights/scope in a Phase 2 walker that covers every non-central brain.
Why: Phase 1 `validateBrainHierarchy` walks only `type === 'team'` (`src/contracts/brain.ts:196`), so a local
brain would be accepted without parent, scope or cycle checks; and the version gate cannot help, because
`src/registries/registry.ts:40` validates before the major check at `:45`.
Rejected: `type: 'team'` with `delegation.max_depth = 0` (mixes rank with depth), a `governance_rank` schema
replacement (Phase 1 contract break).
Consequence: rolling back to a Phase 1 build makes persisted `local` brains unreadable; the quarantine query
in `research/phase2-m1-contract-gap-analysis.md` §7.1 must ship with the datastore, not only in docs.

## AD-12 Checkpoint replay is decided by key plus content (Phase 2, M1 rev 3)

Choice: the checkpoint stores `payload_json` in a canonical form (sorted keys, declared field order for
arrays, no insignificant whitespace, UTF-8) and `payload_sha256` over it. Replay verifies identity fields,
the incoming digest against `payload_sha256`, and `SHA-256(payload_json)` against `payload_sha256`; all three
must pass for `replay_ok`.
Why: a matching `idempotency_key` proves "same logical operation", not "same content". Since the key is
revision-free by AD-10, a caller bug that re-runs a unit with different inputs would otherwise be recorded as
a successful replay. Nondeterministic fields (token, `attempt_no`, timestamps, durations, invocation ids) are
excluded from the hashed payload precisely so that legitimate retries remain byte-identical.
Rejected: overwrite-on-conflict ("latest wins", hides the defect), digest-only comparison without the stored
bytes (cannot re-derive later), hashing the whole row (turns every retry into a mismatch).
Consequence: same key with different content is `invariant_violation` naming the failing check and stops the
mission; the payload is capped at 64 KB target (§8, §9 rule 5). Tests T-1…T-6 in §5.7 pin the behaviour.

## AD-13 Commit tokens are registered and single-use (Phase 2, M2.0)

Choice: add `commit_tokens (commit_token PK, mission_id, created_at)`; S1 gains
`AND NOT EXISTS (SELECT 1 FROM commit_tokens WHERE commit_token = ?)` and a new S7 inserts the token
under the same fence. The M1 rev-3 six-statement set is rejected.
Why: at L2, a new invocation reusing an already-spent token advanced the mission revision and landed
transition, decision and memory rows while `ON CONFLICT DO NOTHING` swallowed the checkpoint on
`UNIQUE(commit_token)` — `changes [1,0,1,1,1,0]`, revision 1 → 2, no checkpoint for the unit. The
fence alone cannot catch this because S1 writes the replayed token into the mission row, which then
satisfies the fence. Evidence: `research/phase2-m2-d1-compatibility-report.md` §8 and
`research/d1-test-results.md` T7.
Rejected: dropping `UNIQUE(commit_token)` from `checkpoints` (loses the last-resort duplicate guard),
a `commit_attempts` table keyed by (mission, revision) (a second CAS witness that a stale writer can
satisfy), relying on callers to mint unique tokens (T7 exists because they do not).
Consequence: every commit is 6 statements plus one per decision/memory/evidence row plus S7; token
reuse, cross-mission tokens and a checkpoint without a successful CAS all resolve to `conflict` with
`rows_written = 0`.

## AD-14 D1 facts Phase 2 may rely on (Phase 2, M2.0, L2 only)

Choice: treat the following as verified for the persistence design, and nothing else: `batch()` runs
statements in array order in one transaction and rolls back completely on any failure; `meta.changes`
is the only reliable per-statement commit witness (`SELECT changes()` returns 0); foreign keys are
enforced and cannot be switched off (`PRAGMA foreign_keys = OFF` is silently ignored); `BEGIN`,
`SAVEPOINT` and `PRAGMA journal_mode` are rejected; 100 bound parameters per statement, 101 rejected;
`RETURNING` works; `ON CONFLICT DO NOTHING` swallows every unique conflict on the row; one 6-statement
commit writes 13 rows (index rows count toward `rows_written`).
Why: these were measured at L2 (`spike/d1/src/worker.mjs`, evidence in `research/d1-test-results.md`)
rather than assumed from SQLite.
Rejected: `changes()` as a decision channel (returned 0), deriving the commit result from wall-clock or
`meta.duration` (integer ms, not CPU), any claim about remote D1 (no L3 authorization in M2.0).
Consequence: S1 must stay the first statement of the batch; a commit must be split if a single
statement would exceed 100 parameters; write-quota estimates use 13 rows per unit commit; Worker CPU
for the commit stays *provisional — not measured* until a deployed Worker reports it.

## AD-15 The Phase 1 brain vocabulary stays closed; `local` enters through a versioned extension layer (M2.1)

Choice: `BRAIN_TYPES` remains `['central','team']`. `BRAIN_TYPES_V2` (`central|team|local`) and
`validateBrainContractV2` live in `contracts/local-brain.ts`; a `local` document must carry
`extensions.capabilities: ['local_brain']` (AD-12) and a parent brain. `shadowValidateBrain` runs both
validators and classifies every stored document as `legacy_readable`, `v2_only_quarantine` or `invalid`.
Why: M1 §7.5 option A (appending `'local'` to `BRAIN_TYPES`) makes the Phase 1 validator *accept* a local
brain while none of its parent/rights/scope rules apply, because `validateBrainHierarchy` only follows
`team` parents — a fail-open path. Keeping the Phase 1 enum closed makes the old validator hard-reject
`local` (fail-closed) and leaves rollback with an explicit quarantine instead of silent under-governance.
Rejected: editing `brain.ts` (allowed only with proven necessity; the extension layer proves it is not
needed), a boolean `is_local` flag, renaming `team`.
Consequence: two vocabularies exist and must stay aligned by test; `BrainOrganization.addBrain` is the
only registration path used by callers and validates V2 first; `validateBrainContractV2` reuses the
Phase 1 shape checks by presenting a local document with `type: 'team'` and then applying local rules.

## AD-16 Authority is a rule table over Phase 1 decision rights, enforced by a stateless gate (M2.1)

Choice: the ten brief-mandated authority areas are named rules over the existing nine `DECISION_RIGHTS`
(`authority/matrix.ts`); `AuthorityEnforcer.check` returns exactly `allowed | denied |
requires_arbitration | requires_escalation` with stable reason codes, default deny.
Why: the failure mode to prevent is authority that exists only in a prompt. A local brain asking for a
central area escalates instead of being silently allowed; extension metadata that declares authority is
a hard deny; a non-delegable right stays denied even when a grant exists.
Rejected: a second rights enum (parallel taxonomy), prompt-level scoping, a policy language runtime
(Rego/Cedar evaluated in-process), reading the clock inside the gate (the caller passes `now`).
Consequence: adding an area requires a matrix entry and a test; areas and rights are not 1:1, so the
matrix, not the right, decides ownership; `AuthorityDecisionRecord` stores ids, codes and messages only
(extended in AD-19 with the normalized `target`, `mission_id`, `decision_id` and `grant_id`).

## AD-17 Delegation is a record with direction, bounded depth and fail-closed revocation (M2.1)

Choice: a grant is valid only if it flows ancestor → descendant in the brain hierarchy, carries only
rights the grantor holds, no non-delegable right, a scope the grantor owns (unless central), an expiry
after issue, no revocation, no grant-graph cycle, and a chain of at most `MAX_DELEGATION_DEPTH = 3`
links; each child grant's `scope.max_depth` must fit inside the parent's remaining hops.
Why: delegation is the only way a local brain can exercise a right it does not own, so every widening
path must be closed in code; ownership never transfers with a grant.
Rejected: time-of-check grants cached in the brain contract (grants are evaluated at the request's
`now`), free-form depth, allowing the grantor's ancestors to revoke implicitly (they must appear in the
revocation record and are checked explicitly).
Consequence: a revoke is a new record, never an edit; `effectiveDelegatedAuthority` unions only active
grants and reports chain issues separately; a grant set that fails chain validation grants nothing.

## AD-18 A `local` brain is a leaf: it may sit under a team, never under another local brain (M2.1 finalization)

Choice: `local → local` parenting is rejected by `validateBrainHierarchyV2`; a `local` brain under a
`team` (or `central`) parent is accepted when ownership and the rest of the hierarchy rules hold; a
`local` brain holds only the rights in its contract (`mission.plan` in the reference fixtures) and no
implicit governance right — the enforcer denies or escalates `mission_governance` and
`department_formation` for it.
Why: a local brain has no governance vocabulary of its own. Changing the parent to `local` would create
a chain whose rights, ownership containment and delegation depth are undefined, and the natural
follow-on is a hierarchy of local brains treated as a team — which this milestone does not model.
Rejected: allowing local→local so a "local swarm" can form early (that is M2.2 team-formation
semantics, and it would need rights and ownership rules that do not exist yet); inheriting the parent's
decision rights automatically (rights never flow implicitly, only through a grant — AD-17).
Consequence: `tests/quarantine.test.ts` (AD-18 block) pins both directions and the absence of implicit
rights. When M2.2 introduces local teams it must revisit this decision explicitly, not by relaxing the
validator.

## AD-19 A `BrainDecision` is accepted only with a verifiable authority record (M2.1 finalization)

Choice: `AuthorityDecisionRecord` gains a normalized `target` (all four dimensions present),
`mission_id`, `decision_id` and `grant_id`. `verifyDecisionAuthority(decision, record, context)` re-derives
everything from trusted state: the brain from the registered set, the right and action from
`DECISION_TYPE_AUTHORITY` (decision_type → action + allowed areas) cross-checked with `ruleFor(area,
brain.type)`, the scope containment against the record target, and a fresh `AuthorityEnforcer` run with
the trusted brains/grants/revocations. A record whose outcome is not `allowed`, whose brain/type, area,
right, action, grant or scope disagree, or that does not name this decision and mission, is denied.
Why: M2.1's record was descriptive only — nothing linked a decision to the evaluation that authorised
it, so any allowed record for the same brain and area could be replayed for a different decision, and
`authority_context` was caller-supplied. Re-evaluating instead of comparing fields makes tampering with
`authority_context` ineffective: the context is re-derived, not trusted.
Compatibility: this is a deliberate, documented behaviour change. Records produced without
`decision_id`/`mission_id` (the M2.1 shape, e.g. `BrainOrganization.authorizeChild`) **cannot** be
accepted by the new path — they resolve to `decision_identity_mismatch` / `unbound_record`. The legacy
fixture is pinned in `tests/decision-authority-baseline.test.ts` before the change and in
`tests/decision-authority-binding.test.ts` after it. Callers that need enforcement must pass
`decision_id` and `mission_id` into the enforcer request.
Rejected: trusting `authority_context` after shape validation (a forged right/area/scope would pass);
matching only the record's `area` and `outcome` (replay across decisions); hashing the whole record
(does not bind to the registered brain); making the binding validate the stored record and not re-run
the gate (a revoked grant recorded as allowed would stay allowed).
Limitations: the record is not cryptographically attested, so a forged record can misstate what was
evaluated — but the decision's own authorization is re-derived, so it cannot widen what the decision
may do; `decision_scope_exceeds_target` still uses the record target as the outer bound.
Consequence: `AuthorityReasonCode` gains the binding codes; the enforcer always stores the normalized
target; `grant_id` records the delegated path the evaluation used (`null` otherwise) and must match the
decision's grant reference exactly.

## AD-20 Scope relations use four finite dimensions with one fixed precedence (M2.1 finalization)

Choice: `contracts/scope-relations.ts` treats a scope as `domains × mission_ids × unit_ids × team_ids`
of finite sets; an absent/empty dimension is the empty set, never a wildcard. `compareScopes(a, b)`
describes `a` relative to `b` and applies `equal > contained_by > contains > overlaps > disjoint`;
`contained_by` means `a ⊂ b` and `contains` means `a ⊃ b`, decided per dimension. `isScopeContained(a,
b)` is `a ⊆ b`; `scopeIntersection` and `validateScopeContainment` share the same comparison.
Ownership gets its own containment ladder (domain ⊃ department ⊃ unit; teams only by the same team) and
`validateOwnershipRelationships` rejects unknown parents, cycles, child expansion and overlapping
exclusive claims between unrelated brains, while permitting non-exclusive overlap and governed
containment by an ancestor.
Why: M2.1 reported only exact duplicate exclusive claims, so a child could claim a department or unit its
parent did not hold and nothing noticed; authority containment also had no shared definition.
Rejected: interpreting an empty dimension as "all" (that is exactly the silent broadening the milestone
forbids); treating a department claim as covering its whole domain (expansion); rejecting all exclusive
overlap including parent-child containment (that is the stated governance relationship).
Consequence: containment is per dimension, so an empty dimension adds no constraint but never widens a
scope; `empty` on a comparison means "no dimension shares a member", not "one dimension is empty".
`validateBrainHierarchyV2` still owns hierarchy validity; the ownership relationship validator is a
separate explicit call — this milestone does not wire it into registration to avoid changing accepted
behaviour.

## AD-21 Rollback quarantine is a versioned envelope with explicit recovery (M2.1 finalization)

Choice: `contracts/quarantine.ts` wraps a stored `local` document in an envelope
(`kind: 'neuromesh.brain.quarantine'`, `envelope_version`, `reason`, `required_capability: 'local_brain'`,
`minimum_reader_version`, `quarantined_at`, `payload`). `resolveStoredBrain(value, reader)` returns
`active` only for a reader that declares `local_brain` and meets the version floor; otherwise a local
brain is `quarantined`. An envelope is *always* `quarantined` on read — `recoverQuarantined(envelope,
reader)` is the only way back, and it re-validates the original payload with the V2 validator.
Why: AD-15 promises rollback to a Phase 1 reader without silent under-governance, but M2.1 only described
the predicate. A reader without the capability must not crash and must not treat the record as active;
the payload must survive byte-for-byte so a later reader can recover it.
Rejected: deleting or rewriting the document on rollback (loses the only copy); activating an envelope
when the reader is capable (automatic activation is the outcome the milestone forbids); migrating the
payload to a Phase 1 `team` shape (that would be a silent migration).
Compatibility: Phase 1's `validateBrainContract` still hard-rejects `local` when called on the bare
document — the quarantine layer never changes that; a rollback reader sees the envelope, not a fake team
brain.
Limitations: recovery returns the brain to the caller but does not re-register it (registration remains
`BrainOrganization.addBrain`, which runs V2 validation); the envelope carries no signature.
Consequence: `recoverQuarantined` fails closed on a tampered, missing, non-local or wrongly versioned
payload; the reader version floor defaults to `2.0.0` and is stored per envelope so it can be raised.

## Evidence note: `spike/d1/last-run.json` (M2.1 finalization)

`spike/d1/last-run.json` is generated output of `tests/d1-spike/run-d1-spike.mjs` (its default write
path). The file reported as changed during an earlier turn was overwritten by a spike run, not edited by
hand: it now holds a complete 68/68 run started `2026-12-05T20:54:44.817Z` (scenarios T1–T10 plus the
§6 probes). Provenance cannot be recovered beyond that timestamp — the file is untracked and the runner
rewrites it in place — so the current content is preserved (not restored or deleted) and a fresh run in
this milestone is compared against it; the runner's output on this run is quoted in the M2.1 acceptance
report.

## AD-22 Cognitive engines are independent versioned contracts behind a capability gate (M2.2)

Choice: one `CognitiveEngine<I, O>` per responsibility (perception, context, semantic, knowledge,
hypothesis, planning, critic, decision, executive, memory), each carrying `engine_id`, `engine_version`,
`contract_version`, a `capabilities` declaration and `provenance`. `CognitiveEngineRegistry` rejects a
duplicate id/version unless replacement is explicit, and by default refuses engines that declare model
inference, non-deterministic behavior or external side effects.
Why: M2.1 proved governance, not cognition. A single Brain class with ten implicit phases cannot be
verified stage by stage or replaced by an adapter. The gate makes capability claims explicit instead of
letting a fixture pretend to be a model.
Rejected: a fat Brain orchestrator (untestable responsibility boundaries); letting the runtime inspect
`uses_model_inference` only (too late — a bad engine would already be selected).
Consequence: M2.2 core executes deterministic engines only; a provider-backed engine is registered with
`allowModelInference` but the runtime still refuses to run it and returns `model_inference_unavailable`.

## AD-23 The cycle is a validated transition table; replanning is conditional (M2.2)

Choice: `STAGE_TRANSITIONS` fixes the legal edges. `evidence_critique → planning` loops on rejection and
`evaluation → replanning` loops on failure; all other edges are forward-only. `failed` and `cancelled` are
reachable from every live stage; a terminal node has no outgoing edge. Completeness requires every stage
except `replanning`, which only runs after a failed evaluation.
Why: the milestone forbids silent stage skipping. Making replanning mandatory would force a failed
execution into every run; making it optional in the table (rather than omitting the requirement) keeps
"did this cycle need to replan?" observable in the trace.
Rejected: a single "next stage" function without a table (invalid transitions become untestable);
treating `replanning` as required (a passing first execution would then have to invent a failure).
Consequence: `assertStageSequence` and `assertStagesCovered` throw `transition_invalid` /
`trace_incomplete` before a result is returned.

## AD-24 The decision engine proposes; a separate gate re-derives authority (M2.2)

Choice: `decision` engine output is only a candidate. `evaluateDecisionAuthority` looks the brain up in
the trusted registry, checks mission identity, holds the decision scope inside `BrainOwnership`, calls
`crossCheckDecisionAuthority`, runs `AuthorityEnforcer.check`, then `verifyDecisionAuthority` against the
produced record. Only `record.outcome === 'allowed' && verification.outcome === 'allowed'` opens execution.
Why: M2.1 requires that caller-supplied authority metadata is never proof. Re-running both M2.1 checks in
the gate keeps one authority path; the cognitive layer adds no parallel permission system.
Rejected: trusting `decision.authority_context` (self-declared); skipping the ownership check until
execution (the plan would already be built outside the domain).
Consequence: an unregistered brain, wrong mission, wrong area/right pair, missing right, revoked grant or
out-of-ownership scope all end as `authority_denied` / `ownership_violation` with no execution stage run.

## AD-25 Plan revisions are monotonic and history is never dropped (M2.2)

Choice: a revision must raise `plan.version`; every plan is appended to `plan_history`; the revision
budget counts versions greater than 1 and is enforced both before planning and after a failed evaluation.
A critic rejection returns to `planning` (same cycle); a failed evaluation goes through `replanning`.
Why: "replanning must preserve previous plan and evaluation history" needs an ordered record; without a
monotonic version a planner could silently return the rejected plan.
Rejected: overwriting the current plan (loses the rejected artifact the trace references); counting
critique loops and evaluation loops in different budgets (two ways to exceed the same limit).
Consequence: `revision_limit_exceeded` stops a cycle after `max_revisions` revisions; the end-to-end test
records three plan versions and two evaluations.

## AD-26 Cognitive memory is scoped, provenance-carrying and not a persistence claim (M2.2)

Choice: `working` and `durable` records are separate tiers keyed by mission and brain; durable writes
require provenance; a write that crosses its mission or brain boundary is rejected. The only shipped
adapter is `InMemoryCognitiveMemory`, which is explicitly process-local.
Why: M2.0/M2.1 persistence contracts are synchronous and D1-backed; a cognitive runtime that quietly
wrote to an in-process map and called it durable would break resume across invocations.
Rejected: writing stage context into `mission_*` tables (not this milestone's schema); a KV cache
(non-authoritative by decision).
Consequence: pause/resume works through the returned `CycleCheckpoint` object, not through memory; a D1
checkpoint adapter is deferred to a later milestone.

## AD-27 Traces store inspectable summaries, never reasoning (M2.2)

Choice: `buildTraceEntry` stores bounded, key-redacted summaries plus mission/brain/cycle/stage/engine ids,
status, retry count, evidence refs, decision refs, failure and logical order. Secret-looking keys become
`[redacted]`; reasoning-like keys (`reasoning`, `thoughts`, `chain_of_thought`, `scratchpad`) become
`[omitted:reasoning]`; `assertTraceSafe` refuses a payload that still carries either. `validateCycleTrace`
checks ordering, required stages, failure information and decision references at settlement.
Why: M2.1 already rejected raw chain-of-thought in decisions; the trace is the artifact most likely to
leak it. Validation at settlement means an incomplete trace fails the cycle instead of shipping.
Rejected: storing full inputs/outputs (size and leakage); trusting engine-provided summaries without
re-sanitizing (engines are replaceable).
Consequence: a completed cycle's trace must name every required stage and every successful decision entry
must carry its decision id.

## AD-28 Durable execution is an additive async port, not a rewrite (M2.3)

Choice: `src/durable/contracts.ts` defines `DurablePersistence` as an async boundary beside the synchronous
Phase 1 interfaces. `ExecutionCoordinator` owns commit ordering; the cognitive runtime gains no database
dependency.
Why: Phase 1/M2.2 contracts are frozen and synchronous; making them async would break every existing caller.
Rejected: a monolithic persistence manager (couples lease, journal, checkpoint and revision rules); Core
importing D1 APIs (makes the runtime untestable off D1).
Consequence: L1 (`InMemoryDurablePersistence`) and L2 (`D1DurablePersistence`) satisfy one port; `backend`
and `durable` on the port state what each proves.

## AD-29 Replay is decided on key and payload before the revision (M2.3)

Choice: the logical key is SHA-256 over `(mission_id, plan_version, unit_index, stage_id)` from the
operation's own progress, and the canonical payload digest excludes timestamps, worker ids and tokens.
`ExecutionCoordinator.commit` classifies idempotency first, then compare-and-swap on the mission revision.
Why: a retry after a successful commit arrives with a stale expected revision; checking the revision first
reported `stale_revision` for what is a safe replay.
Rejected: reusing the mission row's current plan version for the key (a resumed or replanned mission would
silently generate a new key for the same operation).
Consequence: same key + same payload returns the stored receipt; same key + different payload is
`idempotency_conflict` and never overwrites.

## AD-30 A checkpoint is evidence, never permission (M2.3)

Choice: `evaluateCheckpointForResume` treats every stored envelope as untrusted: structural/version check,
digest recomputation, mission/brain identity, ownership re-derivation, plan re-validation, decision-to-plan
binding, historical `verifyDecisionAuthority`, a fresh `evaluateDecisionAuthority`, evidence digests, and
revision/journal/digest-chain consistency. `working.authority.allowed` is never read as authorization.
Why: the M2.2 audit showed resume inherited stored authority; a stored decision must expire with the grant
that produced it.
Rejected: trusting the stored `AuthorityDecisionRecord.outcome`; comparing only decision ids.
Consequence: revoked grants, ownership movement and unregistered brains all classify as `recovery_rejected`
and require a new decision.

## AD-31 One batch is the commit; success is read back (M2.3)

Choice: the D1 commit is a single `batch()` of fenced statements (mission CAS, checkpoint, events,
idempotency, token, optional recovery metadata). Each secondary write is conditional on the new mission head,
and success is verified by re-reading `revision` and `commit_token`.
Why: M2.0 showed `changes()` is not a reliable write proof on D1 and that a declared-but-missing table fails
the whole batch.
Rejected: per-statement commits (torn state); relying on `meta.changes`.
Consequence: a torn L1 simulation leaves mission+checkpoint without journal or idempotency, and recovery
classifies it `recovery_conflict` instead of resuming.

## AD-32 Memory engine is recall-only; storage has one gateway (M2.3)

Choice: `MemoryInput` carries only a `recall` operation over entries the gateway already resolved inside the
mission/brain scope; `CognitiveMemoryGateway` is the only read/write path and enforces scope and durable
provenance. `CognitiveCycleRequest.memory_refs` is resolved at cycle entry and unknown or foreign references
raise `memory_reference_invalid`.
Why: the M2.2 memory engine was declared, registered and never invoked while the runtime wrote the store
directly.
Rejected: keeping a second storage-shaped engine contract (misleading); letting the engine touch the store.
Consequence: only the memory engine sees entry contents, and only for the caller's scope.

## AD-33 A terminal cycle records one non-resumable checkpoint (M2.3)

Choice: `#settle` returns a checkpoint for `completed`, `failed` and `cancelled` with the last executed stage
and the terminal status; structural validation accepts those statuses, and the trust validator still refuses
to resume anything that is not `paused`.
Why: a completed mission needs a durable final record; without it the commit protocol had nothing to write
and the run could not be inspected after restart.
Rejected: marking the terminal record `paused` (would make a finished mission resumable).
Consequence: the M2.2 assertion that completion returns `checkpoint === null` was updated to the documented
terminal checkpoint.

## AD-34 Sparse routing only; no broadcast route exists (M2.4)

Choice: `MESH_ROUTE_KINDS` is `direct | capability`. A capability route resolves against advertised
capabilities and ownership scope and is bounded by `max_fan_out`; cross-scope collaboration is allowed only
where a governing (`central`) brain is one end of the route.
Why: full-mesh broadcast makes fan-out, cost and leakage unbounded and lets any brain see every mission.
Rejected: a `broadcast` kind with a downstream filter (the filter becomes the real policy, and cost is paid
before rejection).
Consequence: a message with any other route kind is rejected at validation, and discovery never returns a
brain whose ownership does not cover the request.

## AD-35 Message claims are data; acceptance and execution re-derive trust (M2.4)

Choice: `validateMeshMessage` checks a message against the trusted registry and store only — sender identity
and type, active state, scope containment, advertised capability, sequence, correlation, causation, expiry,
size and secret material. `message.claims` and any authority-shaped field are never read as permission, and a
message carrying one is rejected (`authority_claim_not_permitted`). Execution adds a second boundary:
`authorizeMeshExecution` runs the M2.1 enforcer for the unit's action and scope.
Why: a peer can write any field; only the registry and the enforcer hold ground truth. A single boundary would
let an accepted message become a grant.
Rejected: trusting a signed-by-peer claim (there is no key infrastructure in this milestone); authorizing at
publish only (a message can outlive a revoked grant).
Consequence: two independent checks must both pass for a unit to run, and both are covered by adversarial
tests.

## AD-36 Aggregation is deterministic and preserves contradictions; arbitration needs `conflict.resolve` (M2.4)

Choice: `aggregateContributions` is a pure function over sorted contributions, so identical input yields
byte-identical output. Contradictory evidence is reported by `detectConflicts` and carried into the aggregate
rather than voted away; `arbitrateConflict` refuses any brain that does not hold `conflict.resolve` in the
conflicting scope.
Why: silent winner-selection hides exactly the information a reviewer needs, and majority vote would be an
authority the contracts never granted.
Rejected: last-writer-wins; majority voting; letting the coordinator arbitrate by default.
Consequence: a run can complete with explicit unresolved conflicts, and the resolution path is a governed
decision, not consensus.

## AD-37 Mesh durability rides on M2.3 primitives and its own two tables (M2.4)

Choice: `MeshPersistence` is a separate port with `mesh_messages` (unique `(mission_id, idempotency_key)`) and
`mesh_checkpoints` (unique `(mission_id, revision)`, `lease_id` + `fencing_token`). Checkpoints use the M2.3
lease fence and revision CAS; the store never writes mission, journal or idempotency rows.
Why: the mission journal is M2.3's commit record; reusing its tables for chatty mesh traffic would mix two
lifecycles and break its batch invariants.
Rejected: storing mesh messages as journal events (unbounded journal growth); a second lease implementation
(two fencing sources).
Consequence: a stale collaborator's checkpoint is refused with `lease_lost`, and recovery recomputes pending
units from the last mesh checkpoint.

## AD-38 Mesh test doubles are declared adapters, never modelled as intelligent agents (M2.4)

Choice: `LocalMeshTransport` and `InMemoryMeshStore` are deterministic adapters with injectable partitioning,
expiry, delivery failure and (store) non-durability. Tests assert observable behaviour: statuses, rejection
codes, stored rows, replay effects and trace contents.
Why: describing a scripted worker as an autonomous agent would misstate what was verified, and the milestone
explicitly forbids that claim.
Rejected: a probabilistic worker simulator (non-deterministic evidence).
Consequence: capabilities proven are protocol, authorization, delivery, aggregation and durable recovery —
not model intelligence, which remains M2.5+.


## AD-39 Model capability is declared, never assumed (M2.5)

Choice: every capability value is an evidence record with `kind` (`measured`/`inferred`/`declared`/`unknown`),
confidence, provenance, observation time and a `synthetic` flag. Missing evidence resolves to `unknown` with a
null value, and unknown never satisfies a numeric floor or ceiling.
Why: leaving a value absent and implicit lets a planner treat "we did not measure it" as "it is fine", which is
the exact failure mode an intelligence layer must not have.
Rejected: defaulting missing capabilities to a neutral 0.5; merging declared and measured into one scale.
Consequence: a candidate without measured context or cost evidence is excluded, even when it is the only one.

## AD-40 Selection is a pure, explainable function over an explicit policy (M2.5)

Choice: `selectModel` takes profiles, evaluations, availability, `now` and a `SuitabilityPolicy`, and returns a
ranking with per-component contributions plus an exclusion list carrying rejection codes and constraint failures.
Ranking is total (score, evidence quality, cost, latency, `model_id`).
Why: a decision that cannot explain itself cannot be reviewed, and a non-total order makes the same inputs pick
different winners.
Rejected: an opaque model score; implicit weights; a default model substituted when nobody qualifies.
Consequence: "no eligible model" is a first-class outcome, and changing a weight is a visible policy change.

## AD-41 Budgets are uncertainty-aware and never rounded down (M2.5)

Choice: estimated values are projected at `value × (1 + uncertainty)`; a projection above the limit is `blocked`,
high uncertainty inside the limit is `constrained`, a limit without an estimate is `unbounded`, and execution is
allowed only on `within`.
Why: a plan that "fits" only because an uncertain estimate was rounded down will fail mid-run.
Rejected: point estimates; treating a missing estimate as zero.
Consequence: bounded plans must carry estimates, and a blocked budget stops the plan before model selection.

## AD-42 Replanning is bounded, minimal and authority-preserving (M2.5)

Choice: `AdaptivePlanner.revise` refuses after `max_revisions` (5), `max_identical_revisions` (2) and
`max_model_switches` (2); completed steps must remain byte-identical on a stable projection; the child keeps
`plan_id`/`brain_id` and increments the version; every accepted revision records trigger, evidence ids, changed
tasks, preserved completed tasks, risk and resource impact.
Why: unbounded replanning is a loop that burns budget and hides a failing assumption, and a revision that
touches completed work invalidates the evidence the mission already paid for.
Rejected: full replans from scratch; letting a revision widen scope "because the plan needed it".
Consequence: a mission that exhausts revisions stops with an explicit `revision_limit`, not a silent thrash.

## AD-43 Model recommendations are advisory and pass through M2.1 authority (M2.5)

Choice: `authorizeModelRecommendation` refuses scope expansion, foreign brains/missions and unknown areas before
evaluation, then delegates to `AuthorityEnforcer.check` and returns its record; `grants_authority` is always
`false`. Invocation states are recorded separately (selected, available, invoked, responded, validated).
Why: a recommendation that could grant its own authority would make the enforcer decorative, and collapsing
"responded" into "validated" would overstate what a run proved.
Rejected: self-authorizing planner overrides; treating any non-empty response as validated.
Consequence: the layer can advise a switch and reconcile budgets, but a switch still needs an authority decision.

## AD-44 No provider adapter ships with the intelligence layer (M2.5)

Choice: `ModelExecutionAdapter` is an interface with `availability`, `invoke` and an optional `validate`. M2.5
ships none, and no test claims live inference.
Why: shipping a simulated adapter as "model intelligence" would be a false claim about what was verified.
Rejected: a canned-response adapter to make selection look exercised end to end.
Consequence: executed/validated states are only reachable when a real adapter is supplied by a later milestone.

## AD-45 Learning state is a new layer with its own id space (M2.6)

Choice: M2.6 lives in `src/learning/` and defines its own id patterns (`exp_`, `knw_`, `rwd_`, `adp_`, `xpr_`,
`ptn_`, `tmb_`, `ext_`) instead of adding kinds to the Phase 1 `ids.ts` table or reusing `MemoryRecord`.
Why: Phase 1 memory is mission working state; learning records carry revision chains, retention classes and
reward ledgers that would have forced breaking changes on an accepted contract.
Rejected: widening `MemoryKind` and `MemoryStore` (touches accepted Phase 1 behaviour); a second event bus.
Consequence: the two layers interoperate through evidence ids and mission/brain scope, never through shared rows.

## AD-46 The in-memory learning store is not a durability claim (M2.6)

Choice: `InMemoryLearningStore` is documented as a process-local adapter used by unit scenarios; only
`D1LearningStore` on real local D1 supports the durability, recovery and fencing claims.
Why: M2.3 established that restart recovery must be demonstrated against a real database, and a memory map
would make "survives restart" untestable and misleading.
Rejected: a file-backed JSON store (still not the production path, adds a second persistence dialect).
Consequence: every durability statement in the M2.6 report names the D1 suite; in-memory results are labelled
"deterministic test implementation".

## AD-47 Knowledge is a revision chain, and removal leaves a tombstone (M2.6)

Choice: semantic and procedural knowledge is append-only. A correction, contradiction, deprecation or archive is
a new revision that supersedes the previous one; `contradictions` accumulate rather than replace. Retention
expiry and governed deletion write a `KnowledgeTombstone` holding the last revision and the record digest.
Why: overwriting would destroy exactly the evidence a reviewer needs when a learned strategy turns out wrong,
and silent deletion makes memory poisoning undetectable after the fact.
Rejected: mutable rows with `updated_at` (loses history); hard deletes (no audit).
Consequence: a memory id can be read as "current" or as a full chain, and a tombstoned id resolves to `null`
while its digest remains queryable.

## AD-48 Reward integrity is a pass in front of aggregation, not a post-hoc filter (M2.6)

Choice: `RewardEngine.assess` normalises every dimension before aggregating: claim-only values are capped at
`claimed_value_cap`, self-rewards drop to zero without independent evidence, unsupported values fall back to the
supported value, one evaluator group is treated as collusion, historical jumps are capped, and a degrading guard
dimension raises a Goodhart flag. Unusable observations stay in the ledger with their flags.
Why: aggregating claimed numbers and discounting later lets a single inflated dimension dominate the weighted
mean; the cap has to be applied to the value that enters the aggregate.
Rejected: blacklisting evaluators after the fact; copying the reward policy per observation (breaks
reproducibility).
Consequence: `usable_for_learning` is derived from flags, reward records are recomputable from their own
dimensions, and the ledger refuses a second payload for the same reward id.

## AD-49 Learning never reaches authority, permissions, security or governance (M2.6)

Choice: `PROTECTED_ADAPTATION_TARGETS` and `PROTECTED_EFFECTS` are checked in three independent places: extension
registration, `assertAdaptationTarget` at proposal time, and `classifyActivation` before activation. A memory
deletion needs a `memory_deletion` governance grant; a medium-risk activation needs an `activation` grant.
Why: the value of a learning system is that it can be wrong; if a wrong lesson could widen its own permissions,
the failure would be unrecoverable.
Rejected: a single check at the API layer (a second call path would bypass it); prompt-level instructions.
Consequence: no M2.6 code path can produce an authority or policy record, and tests assert each refusal.

## AD-50 Adaptation needs an experiment, and high risk is never automatic (M2.6)

Choice: the lifecycle is `proposed → experimental → validated → active → reverted`. Promotion requires a
completed experiment whose verdict is `improved` with confidence ≥ 0.6 and a sample floor from policy; below the
floor the verdict is `insufficient_sample`. Low risk may auto-activate only when policy allows it, medium risk
needs an approval recorded on the record, high risk never activates inside the learning engine. Rollback
re-materialises the previous configuration and refuses unless its digest matches the replaced snapshot.
Why: "learning" without a measured comparison is a guess, and an unmeasured change that is hard to undo is the
worst combination.
Rejected: statistical significance testing on fixture data (would imply a rigour the fixtures cannot support —
the confidence is documented as a bounded heuristic); silent revert (every step is a revision).
Consequence: an adversarial or noisy proposal ends `rejected` or stays `validated`, never `active`, and every
transition is queryable.

## AD-51 The extension registry is open by declaration, closed on protected effects (M2.6)

Choice: an extension registers a manifest (id, contract version, kind, capabilities, schemas, resource envelope,
dependencies, provenance requirements, effects, determinism, health) plus an implementation. Registration is
open — no central allowlist, no core change — but an incompatible major version, a protected effect, or
destructive deletion without a governance grant is refused. Discovery is deterministic and resolves by capability.
Why: the brief asks for an open architecture; an open architecture without a declared effect boundary is a way to
smuggle authority changes through a plugin.
Rejected: a static enumeration of algorithms (the milestone forbids a closed set); dynamic code loading (out of
scope and unsafe).
Consequence: a custom algorithm or reward function is exercised through the same engine, and extension health is
data that discovery consumers must check.

## AD-52 Learning durability reuses M2.3 conventions, not its tables (M2.6)

Choice: six additive tables (`learning_experiences`, `learning_knowledge`, `learning_tombstones`,
`learning_rewards`, `learning_adaptations`, `learning_experiments`), digest-based idempotency, CAS on `revision`
via `MAX(revision)` equality, and an optional fence that reads the M2.3 `execution_leases` row before an
adaptation write. No mission, journal or idempotency row is written by the learning store.
Why: mixing learning revisions into the mission journal would merge two lifecycles and break M2.3 batch
invariants; reusing the lease table (read-only) avoids a second fencing source.
Rejected: a new lease table (two sources of truth); storing learning state inside `mission_runtime_state`.
Consequence: a stale worker's adaptation write fails with `guard_violation`, and a replay of identical bytes is
`duplicate`, never a second revision.

## AD-53 One organizational contract shape covers all five node kinds (Phase 3)

Choice: `central_brain`, `team_brain`, `specialist_agent`, `cognitive_unit` and `skill` share one versioned
`OrganizationalNode` contract, distinguished by `node_kind` and an implementation `{type_id, version}`.
Why: the brief asks for an explicit hierarchy that stays extensible; separate per-kind contracts would force the
orchestrator to know every future agent type.
Rejected: a closed agent taxonomy; untyped extension maps (they hide capability declarations from delegation).
Consequence: a new team or agent implementation registers by declaring a new `type_id`; core orchestration and
delegation only read capabilities, scope and budgets. Authority metadata inside `extensions` is refused.

## AD-54 Organizational snapshots never restore authority (Phase 3)

Choice: `OrganizationRegistry.snapshot()` stores nodes, membership edges and change history only. `restore()`
verifies structure and always returns `authority_revalidation_required: true`.
Why: a checkpoint that proves authority is an escalation primitive — a stale or forged snapshot could resurrect a
revoked grant.
Rejected: storing delegation validity or grants in the snapshot; trust-on-restore heuristics.
Consequence: recovery revalidates every delegation against current brains, grants and revocations; invalid
delegations are dropped with reasons and never silently reinstated.

## AD-55 Task delegation is a scope-bound record over M2.1, not a second authority system (Phase 3)

Choice: a `TaskDelegation` names an M2.1 grant (or the delegator's right) as its basis and is approved by the
existing `AuthorityEnforcer` (`delegation` area, `mission.assign`). It is refused when the delegate is outside the
delegator's structural subtree, when capability actions or domains exceed the delegator, when a right is
non-delegable, or when the parent delegation expired.
Why: local autonomy must not weaken decision binding; duplicating authority rules would let the two drift.
Rejected: a phase-3-only permission table; implicit delegation by task assignment.
Consequence: `revalidateDelegation` is the only way to use a delegation for sensitive work, and it re-derives
validity from current state before execution and after recovery.

## AD-56 Central evaluation is a separate context that cannot self-approve (Phase 3)

Choice: evaluation is an `evaluation`-kind context inside the Central Brain. It reads original evidence through a
port, recomputes SHA-256 digests and treats producer claims as claims. Success requires independent evidence at
the policy level, a committed execution record, no collusion and no unresolved contradiction.
Why: a team that can approve its own result makes evidence meaningless; a declaration of trust must never be
sufficient.
Rejected: a second independent authority service; accepting summed self-reports; a post-hoc filter only.
Consequence: rejected decisions emit zero-valued, non-independent reward dimensions, so self-reported success
cannot become a positive learning signal.

## AD-57 Escalation preserves disagreement instead of fabricating consensus (Phase 3)

Choice: negotiation is deterministic and bounded (evidence-weighted support, quorum, policy tie-break). A tie,
missing quorum or a multi-domain conflict escalates to the Central Brain. Escalation and arbitration records keep
all positions and minority findings.
Why: silently discarding a minority finding destroys information the Central Brain needs for a correct decision.
Rejected: majority-wins deletion; automatic confidence averaging; unresolved conflicts ending as success.
Consequence: only `brn_core` may arbitrate; a second arbitration of the same escalation is refused.

## AD-58 Team formation is evidence-scored and applied only as a revision-checked proposal (Phase 3)

Choice: `proposeTeamFormation` scores agents by verified reliability, uncertainty and experience, excludes
below-floor agents, records unmet requirements and risk, and returns a rollback revision. Applying it goes
through `applyOrganizationalChange` under a revision check.
Why: formation must be justified by evidence, and an organizational mutation must be reversible.
Rejected: first-fit assignment; mutating the registry during planning.
Consequence: a proposal built against a different organizational revision is refused as `stale_organization`.

## AD-59 Routine decisions stay local; the Central Brain is not an approval bottleneck (Phase 3)

Choice: `routeDecision` keeps a decision local only when the area is routine, impact is not global, the decision
is reversible when non-trivial, the enforcer returns `allowed`, and local decision/cost budgets remain.
`LocalDecisionLedger` records whether the Central Brain was invoked.
Why: centralized governance is not centralized execution; requiring central approval for every routine step
contradicts the phase's core principle.
Rejected: approving every task centrally; treating any team decision as an escalation.
Consequence: global impact, reserved areas, cross-domain scope and authority refusals route up with explicit
reasons; tests assert zero central invocations for a routine run.

## AD-60 Organizational recovery revalidates and never re-runs committed work (Phase 3)

Choice: `MissionCheckpoint` stores structure, completed tasks, attempts, delegations and evidence ids.
`recoverMission` restores structure, revalidates every delegation and returns resumable work via `planResume`;
committed tasks are skipped.
Why: replaying committed work duplicates side effects, and trusting a checkpoint's authority breaks revocation.
Rejected: replay-from-start; restoring delegation status from the checkpoint without a current check.
Consequence: a revocation during downtime invalidates the delegation on recovery, and duplicate planned ids are
reported rather than executed twice.

## AD-61 Organizational learning goes through M2.6 plasticity (Phase 3)

Choice: organizational changes are converted to an `AdaptationProposal` (`collaboration_pattern`) with previous
and proposed configuration, evidence, risk and a snapshot rollback, then submitted to
`NeuroplasticityController`.
Why: a second learning engine would create two sources of truth for adaptation and violate the M2.6 contract.
Rejected: a phase-3 adaptation store; direct strategy mutation from the runtime.
Consequence: high-risk organizational changes require approval, and rollback remains snapshot-based.
## AD-62 Phase 4 cognitive events ride the M2.4 envelope (Phase 4)

Choice: `CognitiveEvent` carries the collaboration vocabulary and converts to the existing `MeshMessage` with
`toMeshMessage`; delivery, D1 records, claims and idempotency stay in the M2.4 mesh.
Why: a second bus would duplicate persistence, delivery records and recovery logic.
Rejected: a standalone event store; per-kind transports.
Consequence: event schemas evolve by compatible `1.x` versions; a `2.x` major is refused until the adapter changes.

## AD-63 Routing is a replaceable selector over bounded subscriptions (Phase 4)

Choice: `SparseEventRouter` computes recipients from subscriptions through a `RecipientSelector`; the default
selector matches topic, mission, domain, capability and direct links and never the producer. Limits: 256
subscriptions, 16 per brain, 8 recipients per event, 32 queued per brain.
Why: fan-out must be bounded and topology replaceable without rewriting the core.
Rejected: broadcast to all participants; a hardcoded team topology.
Consequence: overflow returns `backpressure`; dedupe is `recipient:event_id`; selector swaps roll back by identity.

## AD-64 Capability discovery never implies authority (Phase 4)

Choice: discovery returns matches, rejection reasons and capability gaps; authority still comes only from the
Phase 2/3 authority contracts.
Why: capability and permission are different facts; inferring rights from declarations would be escalation.
Rejected: granting scoped execution from a match; implicit delegation.
Consequence: a matched Brain still needs an explicit, bounded delegation before sensitive execution.

## AD-65 Synthesis is evidence-first; majority is not proof (Phase 4)

Choice: independent support requires verified, digest-valid evidence from a Brain other than the claimant;
contradictions keep every value, `agreement` stays null and `requires_central` becomes true; uncertain findings
stay flagged and the result may declare insufficient evidence.
Why: correlated repetition is not independent confirmation, and disagreement must stay visible.
Rejected: majority voting; discarding minority findings.
Consequence: one independent finding outweighs any number of correlated claims (tested).

## AD-66 Knowledge exchange keeps the M2.6 lifecycle and Central-only validation (Phase 4)

Choice: publishable stages are raw, hypothesis and candidate; only the Central Brain validates, with original
evidence and a new revision; sync reports conflicts without a winner.
Why: automatic promotion would create a second trust path beside M2.6.
Rejected: per-team validation; message-to-memory auto-ingest.
Consequence: deprecated knowledge leaves retrieval; scope containment is checked on publish and retrieve.

## AD-67 Collaboration reward counts unique verified evidence (Phase 4)

Choice: attribution counts unique, independent, verified evidence; duplicate citations are counted once and
flagged; shared non-independent evidence across brains is flagged `collusion` and earns zero units.
Why: message volume and claim counts are gameable and do not measure contribution.
Rejected: activity-based scoring; self-reported completion.
Consequence: reward observations set `independent: false` when the attribution has flags.

## AD-68 Fabric recovery restores only live subscriptions and revalidates authority (Phase 4)

Choice: checkpoints store completed units, attempts, subscription ids and sequence; recovery restores only
subscriptions for active brains that are not expired, reports dropped ids, recomputes resumable units and always
revalidates authority.
Why: an old checkpoint must never revive expired authority or paused participants.
Rejected: replay from start; blind restore of subscription state.
Consequence: committed work is never re-executed; dropped subscriptions are visible in the recovery result.

## AD-69 Topology proposals are versioned, evidence-backed and reversible (Phase 4)

Choice: `TopologyProposal` lists changes with evidence ids, rationale, risk and reversibility; `apply` records
added ids, removed subscriptions and both selectors; `rollback` reverses everything and compares selectors by
identity.
Why: changing routing is a governed change that must be undoable, and two selectors can share a strategy id.
Rejected: in-place silent selector and subscription edits.
Consequence: rollback restores the previous selector object even when the replacement reuses the same strategy.
## AD-70 Mission understanding keeps explicit requirements apart from inferred assumptions (Phase 5)

Choice: `MissionBrief` records source (`explicit` | `inferred`) and confidence per requirement, lists missing
information, and leaves capability gains null unless supplied. Complexity and risk are deterministic estimates.
Why: a planner that invents certainty cannot be audited, and Phase 5 §3 requires the distinction.
Rejected: a single merged requirement list; fabricated probabilities.
Consequence: only explicit items satisfy acceptance; inferred items are cited as assumptions in traces.

## AD-71 Plans are versioned hierarchical contracts converted down to M2.5 (Phase 5)

Choice: `CognitivePlan` adds node kinds (mission/team/specialist/subtask/verification), assignments, evidence,
verification, recovery, branches and a revision record; `toLegacyPlan` produces the accepted M2.5 plan.
Why: M2.5 execution must stay untouched and Phase 5 needs richer structure.
Rejected: extending the M2.5 `Plan` in place; a parallel execution path.
Consequence: every Phase 5 plan validates (cycles, depth, caps) and converts to a valid M2.5 plan (tested).

## AD-72 Strategy selection is a replaceable scored contract with directives (Phase 5)

Choice: a strategy returns a clamped score, a reason and structural directives; the engine owns decomposition.
11 built-ins ship; the registry is bounded and refuses duplicates and malformed versions.
Why: planning structure must adapt to mission context without hardcoding one universal strategy.
Rejected: strategy objects that build plans themselves.
Consequence: new strategies plug in without touching the engine (tested).

## AD-73 Hard constraints gate plans; soft dimensions stay named and Pareto-compared (Phase 5)

Choice: `evaluatePlan` first rejects on hard failures (capability, dependency, resource, risk, verification,
evidence, irreversibility, authority, committed removal), then scores ten named dimensions; `comparePlans`
returns a Pareto front and a documented lexicographic tie-break.
Why: an opaque aggregate score hides trade-offs and lets soft preferences override gates.
Rejected: weighted single score; majority of dimensions.
Consequence: rejected alternatives and their reasons stay in the comparison and the decision trace.

## AD-74 Model identity is part of evidence judgement (Phase 5)

Choice: agreement between outputs from the same brain, the same model or sharing an evidence record is
correlated, never independent; outputs convert to Phase 4 synthesis inputs without re-implementing synthesis.
Why: a model repeating itself is not corroboration.
Rejected: treating distinct runs as independent; majority across models as proof.
Consequence: correlated agreement yields no independent consensus (tested).

## AD-75 Uncertainty drives gathering only with a calibrated gain (Phase 5)

Choice: `decideInformationGathering` detours only when a supplied information gain meets the threshold; otherwise
the uncertainty is reported and execution proceeds.
Why: inventing probabilities would fabricate confidence.
Rejected: automatic re-plan loops on any uncertainty; heuristic gain values.
Consequence: a mission with unmeasured uncertainty still executes, and the trace records why.

## AD-76 Revisions preserve committed work and revalidate authority (Phase 5)

Choice: replanning versions the plan, records trigger/reason/evidence, freezes committed nodes, requires delegated
actions for new nodes, and caps revisions; recovery restores the revision, drops inactive assignments and reports
that authority was not restored.
Why: recovery must never revive expired authority or redo committed work.
Rejected: rewriting plans in place; restoring delegation from a checkpoint.
Consequence: committed removal or reassignment is refused (tested).

## AD-77 Decision traces record summaries, never model reasoning (Phase 5)

Choice: `DecisionTraceLog` stores inputs, candidates, constraints, criteria, evidence ids, assumptions, rationale
and the selected artifact; entries are bounded and secret-shaped text is redacted with recorded fields.
Why: planning must be auditable without exposing hidden chain-of-thought or credentials.
Rejected: free-form narrative logs; storing raw prompts.
Consequence: every strategy, plan, model and replan decision has a trace entry.

## AD-78 Only validated learning adaptations influence planning (Phase 5)

Choice: the engine consults a learning port and applies only `validated` adaptations, citing their evidence; a
validated strategy is included in candidates even when outside the top three.
Why: candidates and hypotheses must not silently steer planning.
Rejected: applying all signals; letting planning write governance.
Consequence: unvalidated signals leave the trace evidence empty (tested).

## AD-79 Memory keeps stage and lifecycle as independent axes (Phase 6)

Choice: `MemoryRecordV1.stage` is the forward-only pipeline position (twelve documented stages) and
`lifecycle` is what the record currently is (observation, hypothesis, candidate, validated, superseded,
rejected, archived); `validated` requires a validation record.
Why: where a record sits in capture→archive is not what it is, and conflating them made storage look like trust.
Rejected: one state enum for both; a `rejected` stage.
Consequence: usage, retrieval and storage can never promote a record (tested: B, C, H).

## AD-80 Capture deduplicates only the same record with the same content (Phase 6)

Choice: a capture is a duplicate only when the same `memory_id` already holds an identical content digest
(category, subject, statement, evidence set). Two brains recording the same observation stay two records.
Why: cross-brain corroboration is evidence; suppressing it at capture destroys the input consolidation needs.
Rejected: global digest dedupe at capture; digest without category.
Consequence: consolidation (not capture) detects duplicates and corroboration (tested: F, G).

## AD-81 Validation is promotion by a non-owner with grounded evidence (Phase 6)

Choice: `evaluate` refuses the owner, requires every cited evidence id to exist on the record, and requires at
least `min_independent_sources` distinct sources; unvalidated confidence is capped.
Why: a stored or popular memory must not become trusted, and a validator may not cite evidence it does not hold.
Rejected: any-evidence-overlap; owner validation with a second signature; confidence carried in from capture.
Consequence: forged or thin validation fails with a named error (tested: B, D, M).

## AD-82 Removal has three distinct, auditable meanings (Phase 6)

Choice: `supersede` keeps evidence and adds a forward link; `expire` is TTL-only and never reactivates;
`archive` retains the record out of retrieval; `forget` is governed deletion by the owner or central brain and
writes a tombstone with the last revision and digest.
Why: forgetting retrieval priority, expiring retention and deleting evidence are different acts.
Rejected: delete-on-expire; archive-on-supersede; tombstone without digest.
Consequence: recovery over the same port restores expired/superseded state unchanged (tested: H, I, J, extras).

## AD-83 Retrieval rank is relevance, never truth (Phase 6)

Choice: strategy scorers are replaceable and versioned; the final score multiplies by an effective priority that
decays with age to a floor; hits carry their real stage, lifecycle and `validated` flag.
Why: a relevant memory is not automatically a reliable one, and repetition must not manufacture trust.
Rejected: rank as confidence; usage-driven promotion; hard-wired single strategy.
Consequence: default search omits superseded/expired; both remain retrievable on request (tested: D, E, extras).

## AD-84 Consolidation proposes; only apply commits, idempotently (Phase 6)

Choice: `derive_knowledge`, `merge_duplicates`, `conflict` and `outdated` proposals carry sources and rationale;
derived records are `candidate` with source links and capped confidence; apply is keyed by an idempotency token
and resumable from a checkpoint; conflicts are linked, never merged.
Why: bounded, reversible proposals keep contradiction history and survive interruption without duplicate commits.
Rejected: auto-derived trusted knowledge; majority merge; unkeyed apply.
Consequence: replaying the same token is a no-op (tested: F, G, U).

## AD-85 Integrity guards extend M2.6 and protect policy targets (Phase 6)

Choice: `detectRewardManipulation` flags forged provenance, duplicate evidence digests, one-sided citation of a
known contradiction, confidence above the evidence, and task substitution; `evaluation_policy`, `reward_policy`
and `evidence_policy` join the M2.6 protected adaptation targets.
Why: these are the cheat paths M2.6 does not already cover, and policy rewriting via learning is escalation.
Rejected: trusting the observation's own task id; letting plasticity retarget evaluation policy.
Consequence: flagged claims are unusable, protected targets throw (tested: K, L, O, Z).

## AD-86 Cross-brain sharing is scope-first and sync preserves disagreement (Phase 6)

Choice: publication is owner-only; team scope requires team ids; global requires `validated`; `sync` returns both
sides plus links, never a winner.
Why: a brain must not gain all memories by existing, and exchange must not silently resolve contradictions.
Rejected: global-by-default sharing; recency-wins merge; implicit access from discovery.
Consequence: contradiction groups survive sync; provenance and ownership are unchanged (tested: Q, R, S, T).

## AD-87 A composition seam, not a fourth orchestrator (Phase 7)

Choice: `src/integration/` owns stage order, boundary rules, audit and traceability; planning, delegation,
evaluation, collaboration, memory and learning stay with their Phase 3-6 owners and are only called.
Why: individually green modules are not an integrated system, and duplicating execution or evaluation would create a
second source of truth.
Rejected: a new mission runtime; moving orchestration logic into the seam; a parallel event bus.
Consequence: the seam has no evaluation/delegation/retrieval logic of its own; the Phase 5 plan and the Phase 3
mission plan are supplied by the caller and linked by plan id and task domain (tested: scenarios 1-8).

## AD-88 Evaluation gates promotion at the seam (Phase 7)

Choice: only a task accepted by central evaluation may promote experience; promotion additionally needs a non-owner
validator citing at least two distinct evidence bodies the record holds; a brain whose reward claim fails integrity
cannot promote its own memory.
Why: the failure mode that matters is unverified work quietly becoming trusted knowledge.
Rejected: promoting on task success alone; trusting the owner's own validator id; counting one evidence twice.
Consequence: refused promotions carry a reason and the mission still records the experience as an unvalidated record
(tested: scenarios 2, 3; security suite).

## AD-89 Audit is bounded, redacted and truncation-aware (Phase 7)

Choice: `MissionAuditTrail` stores decisions and references only, redacts secret-shaped text at append, and on
overflow keeps head, tail and every stage/refusal/recovery entry plus an explicit `truncation` entry.
Why: an audit that silently drops provenance is worse than none, and prompts or chain of thought must never be stored.
Rejected: unbounded logs; silent ring-buffer eviction; storing raw model output.
Consequence: truncation is itself auditable and stage records survive any bound (tested: audit trail case).

## AD-90 Recovery restores state, never permissions (Phase 7)

Choice: integrated recovery is revalidated on the final tree - a checkpoint restored into an organization without a
live delegation reports `authority_revalidation_required: true`, keeps committed task ids and returns no task to
re-run; replayed captures reuse the stored revision instead of rewriting it.
Why: recovery is the classic privilege-restoration path and the classic duplicate-commit path.
Rejected: resuming with checkpointed grants; re-capturing a validated record at a new revision.
Consequence: no privilege restoration and no duplicate committed operation (tested: fault-injection suite).
