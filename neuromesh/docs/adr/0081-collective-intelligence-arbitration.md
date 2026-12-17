# ADR 0081 — Collective intelligence arbitration: commit boundary and recovery

Status: proposed (implementation not authorized)
Date: 2026-12-06
Scope: NeuroMesh arbitration as executed by the Cloudflare Worker Mission Host.

## Context

The Brain arbitration engines already exist in Core and are not to be replaced:
`negotiate()` and `arbitrate()` live in `neuromesh/src/hierarchy/negotiation.ts`,
`synthesizeFindings()` in `neuromesh/src/collaboration/synthesis.ts`. What does not
exist is a definition of when their results become durable, in particular for the
Worker host, which commits checkpoints *between* its two execution passes.

The earlier draft of this ADR placed the final `CentralArbitrationDecision` inside the
`arbitrated` checkpoint. That is impossible as stated: the decision object is created
only by `arbitrate()`, which runs inside `HierarchicalRuntime` during pass 2, after the
checkpoint is written. A checkpoint can commit inputs; it cannot commit a decision that
has not been created yet.

Four properties of the current code shape the decision:

1. The runtime is the **only** `negotiate()` call site (`neuromesh/src/hierarchy/runtime.ts:584`)
   and the **only** `arbitrate()` call site (`:589`). It refuses an escalated conflict with
   no escalation record (`:587`) or no arbitration input (`:588`).
2. `arbitrate()` enforces the authority boundary itself — central-brain identity
   (`neuromesh/src/hierarchy/negotiation.ts:379`), one decision per escalation (`:381`),
   rationale of at least 8 characters (`:382-383`) — and copies preserved minorities from
   the escalation (`:391`). No second path may create a decision.
3. The host commits `verified` before pass 2 (`freellmapi/cloudflare/src/neuromesh/host.ts:791`)
   and runs pass 2 over committed evidence (`:797-800`), then commits `completed` (`:803`).
   A resume after `verified` re-runs pass 2 only.
4. `synthesizeFindings()` has **no production call site** today; only tests call it. The
   host would be its first real consumer (`neuromesh/src/collaboration/index.ts:4`).

## Decision

Adopt **Option A: the host computes negotiation once and transports the decision-free
outcome into the runtime.** The runtime remains the only creator of
`CentralArbitrationDecision`; the host owns orchestration, persistence and matching.

| Option | What it means | Trade-off | Verdict |
|---|---|---|---|
| **A. Precomputed outcome passthrough** | Host calls `negotiate()` once, commits the outcome, hands it to the runtime through one optional field | One file changed in Core (~35 lines); one authoritative result; zero re-execution on restore | **Chosen** |
| B. Host pre-decides, runtime re-negotiates | Host supplies arbitration content; runtime calls `negotiate()` again | Two outcome objects, differing timestamps, arbitration paid before escalation is known | Rejected |
| C. Arbitration wholly in the host | Host calls `arbitrate()` itself | A second authority path outside central enforcement | Rejected |

## 1. Three objects, three authors

| Object | Created by | Contains | Persisted |
|---|---|---|---|
| **A. Negotiation Outcome** — `NegotiationOutcome` (`neuromesh/src/hierarchy/negotiation.ts:125`) | host (`collective.ts`), one `negotiate()` per eligible conflict; pure, no provider call | `conflict_id`, status, resolution, `decided_by`, rounds, positions, minority findings, decision-free escalation, policy id and version | `arbitrated` checkpoint |
| **B. Provider Arbitration Response** — new Worker-only type | host, from the Central Brain call, after structural validation | conflict id, escalation id, `expected_decision_id`, status (`resolved`/`unresolved`), resolution, rationale, evidence ids, authority boundary, `decided_at`, route and channel, per-attempt metadata, response digest | `arbitration.response` event plus checkpoint; immutable |
| **C. Central Arbitration Decision** — `CentralArbitrationDecision` (`neuromesh/src/hierarchy/negotiation.ts:112`) | **only** the runtime, via `arbitrate()` | decision id, escalation id, arbitrator, resolution, rationale, evidence ids, preserved minorities, `decided_at`, authority boundary | mission result only; never the `arbitrated` checkpoint |

The host may copy C into the mission result and telemetry. It must never construct,
default or repair one, and a test asserts that a host-built decision is refused.

## 2. Fresh-run lifecycle

1. Pass 1 completes; artifacts and `OriginalEvidence` are committed.
2. Independent verification completes; `saveCheckpoint('verified')` is written (`host.ts:791`).
3. The host assembles evidence and assessments **from checkpoint state**, not memory.
4. `synthesizeFindings()` runs deterministically over host-built findings and evidence.
5. Eligible conflicts are selected by section 6; ineligible topics are recorded as
   preserved and never negotiated.
6. `negotiate()` runs exactly once per eligible conflict; the outcome stays decision-free.
7. Only escalated conflicts receive a Central Brain call, bounded by section 4.
8. The response is validated structurally, bound to `conflict_id` and `escalation_id`,
   and persisted as B.
9. `collective.committed` is appended with the record digest.
10. The `arbitrated` checkpoint is committed with A, B, evidence ids and digests,
    assessment provenance, stable ids and the record digest. It contains no decision.
11. Pass 2 is invoked with `{...plan, independent_evidence, independent_claims, conflicts}`;
    today only the first two are passed (`host.ts:797-800`), so `conflicts` is part of this change.
12. The runtime validates the supplied outcome (conflict id, policy id and version,
    position ids, escalation id, decision-id shape, ISO timestamp) and creates C through
    `arbitrate()`.
13. The runtime returns C with the original ids and the derived `dec_<suffix>`
    (`neuromesh/src/hierarchy/runtime.ts:592`), echoing negotiation and arbitration in
    `MissionOutcome`.
14. The host matches the runtime result against the committed record: decision id,
    escalation id, resolution, rationale, evidence ids, `decided_at`, arbitrator. A
    mismatch fails the mission as `collective_mismatch`.
15. Pass 2 consumes the binding result; `conditional`, `advisory` and `unresolved` never
    enter `plan.conflicts`.
16. Mission result and telemetry are persisted, with the decision exactly as returned.

```mermaid
sequenceDiagram
  participant H as Host
  participant S as synthesizeFindings
  participant N as negotiate
  participant P as Central Brain
  participant K as Checkpoint store
  participant R as HierarchicalRuntime
  H->>S: findings + evidence
  S-->>H: topic statuses
  H->>N: eligible conflict (once)
  N-->>H: outcome, decision-free
  H->>P: one bounded call, only if escalated
  P-->>H: provider response
  H->>K: arbitration.response + collective.committed
  H->>K: checkpoint "arbitrated" (A + B, no decision)
  H->>R: pass 2 with committed inputs
  R-->>H: MissionOutcome + CentralArbitrationDecision
  H->>H: match committed record or fail
```

## 3. Restore behaviour

**Before the arbitration commit** (no valid `arbitrated` checkpoint): restore the latest
valid earlier checkpoint; reuse committed producer and verifier evidence without
repeating their work; recompute synthesis and negotiation only when no valid collective
record exists. A provider call whose response was not durably committed is treated as
unknown — the attempt event exists without a response event — so the response may have to
be repeated, and that repeat consumes the same two-attempt budget. Never fabricate a
response; never infer a decision from an attempt.

**After the arbitration commit**: restore A and B exactly; validate mission id, plan
version, conflict id, escalation id, evidence ids, evidence digests and record digest in
that order, discarding the whole record on any failure; skip synthesis, negotiation and
all provider calls; hand the restored records to the runtime, which reconstructs C
deterministically through `arbitrate()` using the committed `decided_at` so the record is
byte-identical; verify the reconstructed ids and contents; never generate a new decision
id or a new response.

Deterministic reconstruction is not a repeated arbitration operation: `arbitrate()` is
pure, makes no provider call, and exists only to re-establish the decision inside the
authority boundary. Provider round trips after a post-commit restore are zero, and a test
asserts it.

This is why the Core change carries `arbitration.decided_at`: the runtime currently stamps
`decided_at: this.#now()` (`neuromesh/src/hierarchy/runtime.ts:598`, and again at `:634`),
which would make a reconstructed record differ from the first one on every restore.

## 4. Retry policy

Two attempts maximum per escalated conflict: one initial attempt and at most one retry.

- Retryable: `deadline_passed` 504 from the bridge
  (`freellmapi/cloudflare/src/providers/freepi-bridge.ts:138-140`),
  `provider_unavailable` 502/503, or connection loss after reaching the channel.
- Not retryable: a valid explicit `unresolved` response, authority rejection, or an
  invalid response contract.
- Every attempt is recorded separately with index, timestamps and reach flag.
- A second failure leaves the conflict `unresolved` with full provenance.
- A lost in-flight response consumes the same budget. No unbounded loop.
- No paid route without explicit authorization; zero-cost FreePi remains the only approved
  real execution route for this phase.

## 5. Provider reach telemetry

`reached` means the model channel was invoked, not that a request object was built.

| Counter | Definition |
|---|---|
| `attempted_calls` | all recorded attempts |
| `reached_calls` | channel invocations, including failed responses after invocation |
| `successful_calls` | valid successful responses |
| `failed_before_reach` / `failed_after_reach` | failures either side of invocation |
| `provider_round_trips` | equal to `reached_calls` |
| `zero_cost` | computed over all reached channels, including failed calls |
| `arbitration_calls` | new call kind, one record per arbiter attempt |
| `synthesis_runs`, `negotiation_runs`, `decision_reconstructions` | deterministic counters, never call records |

Exact reach points:

- **FreePi** — `runFreepiViaBridge` (`freellmapi/cloudflare/src/providers/freepi-bridge.ts:105`)
  once the hub's `/forward` response proves delivery: a reply, `deadline_passed`
  (`:138`), or `bridge_error`. `bridge_unreachable` (`:120-126`) and
  `configuration_error` (`:52`) are **not** reached.
- **Pool** — as soon as `callModelWithTools` is entered
  (`freellmapi/cloudflare/src/neuromesh/model-provider-adapter.ts:101`). The D1 guard
  (`:98`) is before reach; an empty reply (`:114`) is after.

`ModelRouteError` (`freellmapi/cloudflare/src/neuromesh/model-provider-adapter.ts:34-42`)
gains `channel` and `reached`, and `instrumentProvider` records them instead of inferring
reach from the error class. This corrects three current defects:

- `provider_round_trips` counts only `ok` calls (`telemetry.ts:85,89`);
- every failure is recorded with `channel: 'unreached'` (`telemetry.ts:149`);
- cost is derived from successful channels only (`telemetry.ts:87,99`).

## 6. Evidence independence

`SynthesisEvidence.independent` is a **declared boolean**
(`neuromesh/src/collaboration/synthesis.ts:41`). `evidenceValid()` (`:141-153`) accepts a
true value on `independent && producer_brain_id !== finding.brain_id && digest_valid &&
level === 'verified'` — a declaration, not proof. The host therefore builds the evidence
records itself and sets independence only when **all** of the following hold:

1. The evidence id is present in the committed checkpoint set.
2. The digest recomputed over the canonical payload equals `OriginalEvidence.digest`
   (`neuromesh/src/hierarchy/evaluation.ts:285`).
3. `producer_brain_id`, `producer_agent_id` and `producer_context_id` are present
   (`evaluation.ts:75-77`) and the producer brain differs from the finding's brain. A null
   `producer_agent_id` cannot satisfy check 6 and therefore counts as correlated.
4. No other supporting finding in the topic shares that `producer_context_id`, `task_id`
   or `attempt_id`, and payload source references do not intersect — a shared origin
   collapses to one unit.
5. The producing task is not the task whose claim is supported.
6. `producer_kind !== 'self'` and the evaluator agent differs from the producer agent
   (`freellmapi/cloudflare/src/neuromesh/verifier-adapter.ts:1-7`).
7. `evidence_level === 'verified'` with a success or partial observed outcome.

Core already computes two of these: `checkEvidence()`
(`neuromesh/src/hierarchy/evaluation.ts:278-294`) returns the recomputed digest
(`:285`) and a derived `independent` flag (`:287-294`) that trusts `producer_kind`
`independent|human|external|system` and otherwise requires the producer brain to differ
from the claiming brain and to be outside the executing set. Reuse it for checks 2 and 3
instead of re-deriving them. It does **not** compare the evaluator agent with the producer
agent, so check 6 stays a host-side comparison. Any failure sets `independent = false`, which synthesis
records as correlated support; correlated support never satisfies the trigger and never
becomes a position weight. No independence score or probability is invented.

**Trigger**: `status === 'contradictory'` (`synthesis.ts:224`) **and** at least two
distinct producing brains **and** at least two values with
`independent_support >= policy.min_independent_support` (default `1`, `:61`; filter at
`:218`) **and** checks 1-7 hold for every supporting unit **and** all positions map to
registered team brains.

Two constraints that change behaviour and were misstated in the earlier draft:

- The policy floors (`min_confidence 0.5`, `max_uncertainty 0.5`, `:59-60`) drop a finding
  whose **declared confidence** is below 0.5 or whose **declared uncertainty** exceeds
  0.5, recording it as `uncertain` (`:191`). They do not threshold a derived support
  weight; support is integer counts per value.
- `neuromesh/src/planning/collaboration.ts:114` (`evidenceForOutputs`) hardcodes
  `independent: true` (`:121`) and `digest_valid: true` (`:124`) for every output. It is
  not imported by the Worker path and is unchanged, but it must never be used to build
  Worker evidence.

## 7. Preserved decisions and enforcement

Option A; Core change limited to `neuromesh/src/hierarchy/runtime.ts`; `negotiate()` and
`synthesizeFindings()` untouched; central-brain authority boundary intact; no majority
vote; `bound`, `conditional`, `advisory`, `unresolved` semantics unchanged; the four
protected files untouched; no D1 migration; no Storm Orchestrator, Agent Lite or Agent Pro
UI work. Exception register: none.

Enforcement: `succeeded` (`freellmapi/cloudflare/src/neuromesh/host.ts:994`) becomes
`secondPassAllSucceeded && collectiveGate.ok`, and `verificationRefused` (`:847`) includes
the gate, so a material unresolved, conditional or advisory topic cannot pass as a
completed mission. Reviewer verdicts remain evidence; they never become positions or
decisions.

## 8. Stable ids and digests

- `col_<missionHash12>_<planVersion>_<evidenceHash12>`
- `asm_<colSuffix>_<taskHash8>_<brainHash8>`
- `cfl_<colSuffix>_<topicHash10>`
- `esc_<conflictSuffix>` (`neuromesh/src/hierarchy/negotiation.ts:331`)
- `arb_<conflictSuffix>`
- `par_<conflictSuffix>`
- `dec_<conflictSuffix>` — runtime-owned, recorded only as expected

Record digest: canonical JSON over the outcome, response, attempts and provenance, evidence
ids and evidence digests. Reuse requires **all** of: mission id, plan version, conflict
id, escalation id, evidence ids, evidence digests, record digest, id shapes and outcome
validation. A single failure discards the record.

Storage: `CheckpointPosition.collective?` inside the existing position JSON
(`freellmapi/cloudflare/src/neuromesh/checkpoint.ts:22-27`) and a new stage value
`arbitrated` (`checkpoint.ts:20`). `digestMaterial` (`checkpoint.ts:99`) hashes the stored
position verbatim, so existing checkpoints keep their digests and no migration is needed.

## 9. File change list

Core (1 file):

- `neuromesh/src/hierarchy/runtime.ts` — `ConflictInput.outcome?`,
  `arbitration.decided_at?`, reuse branch and validator (~35 lines).

Worker:

- `freellmapi/cloudflare/src/neuromesh/collective.ts` (new)
- `freellmapi/cloudflare/src/neuromesh/host.ts`
- `freellmapi/cloudflare/src/neuromesh/checkpoint.ts` (2 lines)
- `freellmapi/cloudflare/src/neuromesh/telemetry.ts`
- `freellmapi/cloudflare/src/neuromesh/model-provider-adapter.ts`
- `freellmapi/cloudflare/src/providers/freepi-bridge.ts`
- optionally `freellmapi/cloudflare/src/neuromesh/agent-runner-adapter.ts` (capture
  self-reported confidence as metadata only)

No route, store or migration change. `GET /v1/neuromesh/missions/:id` already returns the
stored result, so the collective block is visible without a new endpoint.

## 10. Test matrix

1. Commit boundary: the `arbitrated` checkpoint contains A and B and no decision.
2. Single negotiation execution: one `negotiate()` per eligible conflict per mission.
3. Runtime sole author: a host-constructed decision is refused.
4. Fresh lifecycle: runtime decision matches the committed record, id for id.
5. Pre-commit restore: earlier checkpoint, evidence reuse, no duplicate verification.
6. Lost response: attempt without response, budget preserved, no fabricated decision.
7. Post-commit restore: zero provider calls, byte-equal reconstruction.
8. Digest tampering: record discarded, mission fails as `collective_mismatch`.
9. Retry policy: one retry, then `unresolved` with provenance.
10. Reach telemetry: failed-after-reach counts as reached; cost basis includes it.
11. Common-source independence collapse: shared context/task/attempt is correlated.
12. Trigger matrix: `supported`, `correlated_only`, `contradictory`,
    `insufficient_evidence`.
13. Four binding states: `bound`, `conditional`, `advisory`, `unresolved`.
14. Regression plus the four protected-file hashes.

## 11. Risks and accepted limitations

- **Riskiest assumption**: two real teams can produce a contradictory topic with
  independently verified support inside one mission. Prove it with a zero-cost FreePi run
  before the binding gate is built.
- `support_weight` is evidence quantity, not probability.
- One attempt can repeat after a crash inside the commit window, within the two-attempt
  budget.
- Single-team missions can never form two positions and so can never arbitrate; that is a
  deliberate boundary.
- `neuromesh/src/planning/collaboration.ts` remains a latent hazard (hardcoded
  independence).
- One paid call per escalating conflict, only when a paid route is explicitly authorized.

## Consequences

- Arbitration becomes durable **before** pass 2, so a resumed mission never re-pays for a
  negotiation or an arbiter call.
- The checkpoint is honest about what exists at commit time: inputs, never a decision.
- The Core change is one optional field plus a validator in one file; old checkpoints stay
  valid and no migration is needed.
- The decision object stays inside the authority boundary, which keeps `arbitrate()` as the
  single enforceable choke point for central-brain authority.
- Cost: two writers of negotiation-adjacent state exist for a moment (host computes,
  runtime consumes). They are not symmetric — the host cannot decide — and step 14's
  match-or-fail is what keeps them from drifting.
