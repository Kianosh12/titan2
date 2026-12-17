# NeuroMesh — Post-Phase 7 Architecture Closure Review

**Date:** 2026-12-07
**Scope:** review only. No production code, test, baseline, governance ledger or
snapshot was modified. No deployment, remote migration, commit or push.
**Method:** read the Phase 7 acceptance/verification documents against the source,
re-ran the docstring-related suites and the type check, and exercised three
uncovered lifecycle paths with a temporary probe test (created, run, deleted).

Verdicts use **PASS / FAIL / OPEN** only. Findings that are defects are backed by
a command whose output is quoted here.

---

## 1. Phase 7 acceptance matrix

Criteria are the eleven "Final Acceptance Criteria" of the Phase 7 mandate.

| # | Criterion | Status | Evidence | Limitation |
|---|---|---|---|---|
| 1 | Real end-to-end lifecycle demonstrated by integration tests | **PASS** | `src/integration/lifecycle.ts`; `tests/phase7-integration.test.ts` scenario 1 asserts all 15 stages in order | Only the happy path asserts the full stage list (see F1) |
| 2 | Planner, Supervisor, TeamOrchestrator, Specialists keep their responsibilities | **PASS** | seam calls `planning.plan`, `runtime.run`, `collaboration`, `memory.capture`; no execution logic in the seam (`lifecycle.ts:91-125`) | neuromesh seam is not wired to the Cloudflare MissionSupervisor (F6) |
| 3 | Parallel execution and dependency handling validated | **PASS** | `tests/phase3-runtime.test.ts:125`, `tests/phase5-planning.test.ts:63,280`, `tests/mesh-collaboration.test.ts:165`; cited by `phase7-integration-test-matrix.md` row B/F5 | validated, not measured (§4 of the mandate asks for measurement) |
| 4 | Partial failures and recovery do not corrupt state or duplicate work | **FAIL** | mid-mission recovery passes (`phase7-fault-injection.test.ts` recovery test); **late cancellation does neither stop work nor report cancelled** — see F2 | probe: status `completed` with `isCancelled()` true |
| 5 | Concurrent missions remain isolated | **OPEN** | no Phase 7 test runs two `IntegratedMissionLifecycle` instances concurrently; per-mission state is local, shared memory uses revision CAS | isolation is structural, not tested |
| 6 | Memory, NeuroReward, Neuroplasticity cooperate without violating Phase 6 integrity | **PASS** | `lifecycle.ts:399-470` (capture → validate → promote), `tests/phase7-integration.test.ts` scenario 4, `tests/learning-plasticity-guards.test.ts` | reward-integrity chokepoint recorded as a flag and enforced at promotion |
| 7 | Events and evidence provide a reconstructable mission history | **FAIL (narrow)** | redaction + truncation test `tests/phase7-integration.test.ts` (every stage record kept); traceability asserted at `:81` | failure paths omit a stage and late cancellation duplicates four stages (F1, F2); the contract at `src/integration/contracts.ts:22-23` says "never omitted" |
| 8 | Performance measurements reproducible and honestly qualified | **OPEN** | `phase7-acceptance-report.md:74-75` states none were run; §7/§11 marked unmeasured | no Phase 7 latency/throughput/ memory benchmark exists |
| 9 | Full regression tests pass | **PASS** | run record 2026-12-07 18:12 UTC: 67 files, 674 passed, 2 skipped; Phase 7 suites 2026-12-07 18:17 UTC | not re-run this turn by instruction (evidence not stale: fixtures changed 12-07 00:06, suites passed after) |
| 10 | Type checking and relevant governance checks pass | **PASS** | `npx tsc --noEmit` exit 0 this turn; baseline + governance suites green in the same 18:12 run | — |
| 11 | No meaningful test or security guarantee weakened | **PASS** | no test, baseline or ledger file was modified in this review; protected-file hashes match (see §2) | — |

### 1.1 Failure-scenario coverage (mandate §3, 15 scenarios)

| Scenario | Evidence | Status |
|---|---|---|
| Specialist failure during parallel execution | `phase7-fault-injection.test.ts` committed-evidence test | PASS |
| Malformed / incomplete specialist output | delegation rejection test | PASS (narrow) |
| Memory read/write failure | storage-failure test | PASS |
| Duplicate execution attempts | duplicate-capture test | PASS |
| Mission interruption and recovery | recovery/revalidation test | PASS |
| Pause/resume/cancel races | cancellation before execution only | **FAIL** (late-cancel path, F2) |
| Provider timeout / rate limits | not in Phase 7; earlier-phase retry tests only | OPEN |
| D1 temporary unavailability | not tested | OPEN |
| Corrupted memory records | digest refusal in `tests/memory-d1.test.ts` | PASS (Phase 6 evidence) |
| Reward evaluation failure | integrity flag + refusal tests | PASS |
| Plasticity candidate regression | `tests/learning-plasticity-guards.test.ts` | PASS |
| Missing / delayed events | dropped-stream test (`useChatEngine`) only | OPEN at the seam |
| Unexpected process termination | restart recovery in `tests/memory-d1.test.ts` | PASS (memory only) |

---

## 2. Four documentation decisions

All four files are byte-identical to the pinned baseline, so no "docstring was
changed while a test failed" drift survives on this tree:

```
55db5486…9cd8a3  agent-ui/src/hooks/useChatEngine.ts
6abb6290…47e8ad  agent-ui/src/api/orchestrator.ts
2b26b405…78f5afd freellmapi/cloudflare/src/agent-core/agent-registry.ts
81c8e786…604d45  freellmapi/cloudflare/src/bridge-hub.ts
```
(`neuromesh/.baseline/workspace-baseline.json` holds the same `6abb6290…` entry;
the other three are pinned in the same baseline set.)

| File | Documented behaviour | Code | Test | Decision |
|---|---|---|---|---|
| `bridge-hub.ts:369` | `bridgeInflight` returns `-1` when the count cannot be read; callers must not treat it as idle | `ws-released` loop breaks only on `inflight === 0` (`bridge-hub.ts:360-363`); `released = inflight === 0` | `tests/bridge-hub.test.ts` | **Docstring authoritative and correct.** No change. |
| `agent-registry.ts` `select`/`best` | `select` applies a strict weighted floor and may return `[]`; `best` falls back to the first enabled specialist | `score > min`; `best` falls back | `tests/agent-registry.test.ts:59-80` (ordering and floors), reassign boundary tests `:84-108` | **Docstring authoritative and correct.** No change. |
| `useChatEngine.ts:89-95` | stages are built from `planning_completed.tasks`; a task's failure marks only its own stage; stages are revealed as the plan becomes known; dependents listed before their failed dependency still skip | `stagesFromPlanEvents` | `tests/useChatEngine.test.tsx:114,435`; 19 tests pass this turn | **Docstring authoritative and correct.** No change. |
| `orchestrator.ts:54-62, 202` | `runAgents` rejects with `OrchestratorUnavailableError` on a failed run; `runTeam` rejects with `OrchestratorRunFailedError` carrying the result | `runAgents` throws the base class (`:120`); `runTeam` throws the subclass (`:286`) | `tests/orchestrator.test.ts` (runTeam stream tests); salvage path `useChatEngine.ts:736` | **Both docstrings match their own function.** No change. |

No documentation edit is justified: in all four cases the documentation and the
implementation agree, and the tests pin the documented behaviour.

---

## 3. Phase 6 carry-forward limitations

| # | Limitation | Status | Current impact |
|---|---|---|---|
| C1 | `reports/phase6-final-acceptance-audit.html` absent | **OPEN** | Documentation only. `reports/` contains `phase7-acceptance-report.html` only. Measurements live in `tests/d1-memory/evidence/memory-d1.json`; no doc claims the HTML exists. |
| C2 | D1 latency measured through local `wrangler dev`, not deployed D1 | **OPEN** | Evidence JSON `runtime` field: `"wrangler dev, real local D1 (SQLite-backed)"`; ADR 0079:73-74 and `phase6-acceptance-report.md:118,120` qualify it. Numbers cannot predict deployed RTT, cold start or per-query cost. No correctness impact. |
| C3 | Non-atomic tombstone → archive-revision pair | **OPEN** | `src/memory/fabric.ts:432-446`: tombstone append, then a separate `#write` for the `archived` revision. Deletion stays effective because the D1 port hides tombstoned ids in SQL (`src/memory/durable.ts:203-204`); a crash can only leave the audit chain without its archive revision. No resurrection, no exposure. |
| C4 | Legacy tombstones without a stored digest | **OPEN** | `src/memory/durable.ts:340-345`: a pre-migration 0002 row is verified field by field; new tombstones are digest-checked (`appendTombstone` uses one `db.batch`, `:267-300`). Impact: a tampered legacy tombstone payload is undetectable. Bounded to rows written before migration 0002. |

None of the four blocks current correctness. C2 is the only one that can mislead
future capacity decisions, C3/C4 are audit-integrity gaps, C1 is bookkeeping.

---

## 4. Cross-phase architecture findings

Ordered by severity. "Evidence" is a path/line or a quoted probe result.

### F1 — Stage contract is violated on two failure paths (HIGH) — **FIXED**
`src/integration/contracts.ts:22-23` promises one outcome per stage, in order,
never omitted. Pre-fix probe results (temporary test, reproduced 3/3 on the
current tree, then deleted):

```
DELEGATION_FAIL [... "delegation","collaboration", ...]        // 14 entries, 'execution' missing
NO_EVAL         [... "central_evaluation","learning_evaluation", ...] // 14 entries, 'memory_capture' missing
```

Cause: `skipTo()` was called with the index *after* the next stage —
`lifecycle.ts:280` (`skipTo(7, …)` after `delegation` = index 5, so index 6
`execution` was skipped) and `lifecycle.ts:325` (`skipTo(11, …)` after
`central_evaluation` = index 9, so index 10 `memory_capture` was skipped).
The happy path is the only place the full list was asserted
(`tests/phase7-integration.test.ts:72`), so the suite stayed green.

Fix: both calls now start at the first stage that did not run
(`skipTo(6, 'skipped', 'delegation failed')`,
`skipTo(10, 'skipped', 'central evaluation missing')`).
`tests/lifecycle-stage-integrity.test.ts` pins both paths.

### F2 — Cancellation after evaluation does not cancel (HIGH) — **FIXED**
`lifecycle.ts:352-356` recorded stages 11-14 as `cancelled` and then **fell
through** instead of returning: capture, validation and plasticity still ran,
and `status = promoting ? 'completed' : 'failed'` at `:523` never consulted the
cancellation. Pre-fix probe with a port that returns `true` on the third check:

```
PROBE_STATUS completed CHECK_COUNT 3
PROBE_STAGE_COUNT 19
LATE_CANCEL [... "plasticity_proposal","monitoring_adaptation",
             "memory_capture","learning_evaluation","knowledge_validation",
             "plasticity_proposal","monitoring_adaptation"]
```

So a cancelled mission could report `completed`, could still write memory, and
emitted four duplicated stages out of order. This contradicted the Phase 7
mandate §3 ("Ensure cancellation and terminal states cannot be accidentally
overwritten by late asynchronous results") and ADR 0080's cancellation claim.
The existing cancellation test cancels before execution and could not reach
this branch.

Fix: the branch now records `skipTo(10, 'cancelled', …)` and returns
immediately through `#finish` with `status: 'cancelled'` and
`error.code: 'cancelled'`; committed work from earlier stages is still carried
in the result. `tests/lifecycle-stage-integrity.test.ts` asserts the status,
the error code, the exact 15-stage order and a single
`monitoring_adaptation` record.

### F3 — `monitoring_adaptation` is a label without monitoring (MEDIUM)
`lifecycle.ts:519-523` derives the stage status from `promoting` alone; no
monitoring port exists in the lifecycle dependencies. A promoted mission records
`ok` for a stage that never observed anything. The stage name overstates the
evidence.

### F4 — Two mission lifecycles, no mapping (MEDIUM)
`LifecycleStatus` (`contracts.ts:185`) is `completed | rejected | cancelled | failed`;
`MissionState`/`LifecycleMachine` (`src/lifecycle/machine.ts`) is exported from
`src/index.ts:16` but used by neither the runtime nor the seam. Consumers must
hand-map two vocabularies, and `rejected` has no mission-state equivalent.

### F5 — Phase 6 → Phase 5 learning loop is open in the seam (MEDIUM)
`lifecycle.ts:177` calls `planning.plan` without validated lessons; the Phase 6
bridge exists and is tested outside the seam. The integrated path therefore
learns and stores, but never plans from what it learned. Acknowledged as a known
limitation in `phase7-acceptance-report.md`; still an open loop, not a defect in
either subsystem.

### F6 — Two mission engines across packages (LOW)
neuromesh `IntegratedMissionLifecycle` and the Cloudflare
`TeamOrchestrator`/`MissionSupervisor` both model mission lifecycle. No code path
connects them; Phase 7 is self-contained in `neuromesh/`. Acceptable today, but
the two lifecycles will diverge unless one is declared authoritative.

### F7 — Documentation drift (LOW)
The acceptance report's counts (4 files / 27 tests; 57 files / 568 tests) predate
the added final-verification suite. Current record: 5 suites / 33 tests, 67
files / 674 tests. `phase7-integration-test-matrix.md:3` says every row comes from
"the four Phase 7 test files" while rows B, F5 and S6 cite earlier-phase suites.

### F8 — Concrete error coupling in the seam (LOW)
`lifecycle.ts:23` imports `HierarchyError` to classify failures. Fine for an
in-repo seam; it prevents reusing the seam across packages without that class.

---

## 5. Verification performed in this review

```
neuromesh   npx tsc --noEmit                                   exit 0
agent-ui    npx vitest run src/hooks/useChatEngine.test.tsx \
                           src/api/orchestrator.test.ts        2 files, 19 tests passed
cloudflare  npx vitest run tests/agent-registry.test.ts \
                           tests/bridge-hub.test.ts             2 files, 13 tests passed
probe       npx vitest run tests/tmp-closure-probe.test.ts      3 failed (the F1/F2 findings)
```

Not re-run, by instruction, because the evidence is not stale: the five Phase 7
suites passed 2026-12-07 18:17 UTC and the full suite 2026-12-07 18:12 UTC, after
the last fixture change (2026-12-07 00:06). Full-suite counts above come from
that recorded run, not from this turn.

### 5.1 Reproduction of the F1/F2 probe

The probe is not left in the suite (it would make a passing suite red). To
reproduce, save this as `neuromesh/tests/tmp-closure-probe.test.ts`, run
`npx vitest run tests/tmp-closure-probe.test.ts --reporter=verbose`, then delete it.

```ts
import { describe, expect, it } from 'vitest';
import { IntegratedMissionLifecycle } from '../src/integration/lifecycle.js';
import { LIFECYCLE_STAGES, type CancellationPort } from '../src/integration/contracts.js';
import { CENTRAL, P7_NOW, p7Brief, p7MissionPlan, phase7Stack } from './phase7-fixtures.js';

const make = (stack: Awaited<ReturnType<typeof phase7Stack>>, hierarchy = stack.runtime) =>
  new IntegratedMissionLifecycle({
    planning: stack.planning,
    hierarchy,
    memory: stack.memory,
    central_brain_id: CENTRAL,
    now: () => P7_NOW,
  });

describe('closure probe', () => {
  it('delegation failure reports every stage once', async () => {
    const stack = await phase7Stack();
    const broken = { ...stack.runtime, run: async () => { throw new Error('denied'); } } as never;
    const r = await make(stack, broken).run({ brief: p7Brief(), mission_plan: p7MissionPlan() });
    expect(r.stages.map((s) => s.stage)).toEqual([...LIFECYCLE_STAGES]);
  });

  it('missing evaluation reports every stage once', async () => {
    const stack = await phase7Stack();
    const noEval = {
      ...stack.runtime,
      run: async () => ({ ...(await stack.runtime.run(p7MissionPlan())), evaluation: null }),
    } as never;
    const r = await make(stack, noEval).run({ brief: p7Brief(), mission_plan: p7MissionPlan() });
    expect(r.stages.map((s) => s.stage)).toEqual([...LIFECYCLE_STAGES]);
  });

  it('late cancellation stops, cancels and keeps stage order', async () => {
    const stack = await phase7Stack();
    let checks = 0;
    const cancellation: CancellationPort = {
      isCancelled: () => { checks += 1; return checks >= 3; },
      reason: () => 'operator cancelled late',
    };
    const r = await make(stack).run({
      brief: p7Brief(), mission_plan: p7MissionPlan(), cancellation, memory_candidates: [],
    });
    console.log('STATUS', r.status, 'STAGES', r.stages.length);
    expect(r.status).toBe('cancelled');
    expect(r.stages.map((s) => s.stage)).toEqual([...LIFECYCLE_STAGES]);
  });
});
```

Recorded result: 3 failed — `execution` missing, `memory_capture` missing, and
`STATUS completed STAGES 19` on the late-cancel case.

---

## 6. Recommendation for the next phase

Phase 7 is **accepted with two blocking defects**: the lifecycle reports and
stores outcomes it should refuse (F2) and loses stage records in two failure
paths (F1). Both are small, local fixes in one file plus contract tests per
failure path.

Recommended sequence, in this order:

1. **Phase 7.1 (closure, days):** fix F1/F2; add a test per failure path
   (delegation rejection, missing evaluation, cancellation after evaluation)
   asserting `LIFECYCLE_STAGES` exactly once and the correct terminal status.
   Fix F3's label or add a real monitoring port. Rollback: revert the one file.
2. **Then, the next architectural phase (evidence-based):** deployed-state
   validation — a remote-D1 qualification of the memory/learning path (read-only
   latency probe plus mission isolation test), because every Phase 7 guarantee is
   currently local-only. Gate it on Phase 7.1 being green.
3. Defer the learning-loop wiring (F5) until the deployed path is measured; it
   changes planning behaviour and needs its own acceptance criteria.

Do not start a new capability phase before 1 is green: the terminal-state defect
would be inherited by anything built on the seam.

---

## 5. Phase 7.1 addendum (2026-12-07)

Implementation landed against this review; see
`research/phase7.1-lifecycle-integrity-report.md` for the full record.

- **F1 — fixed.** `skipTo(6, …)` and `skipTo(10, …)`; both paths now report all
  15 stages. `tests/lifecycle-stage-integrity.test.ts` pins them.
- **F2 — fixed, extended.** The branch after evaluation returns
  `status: 'cancelled'`. Independent QA then found a second, unreached path: a
  cancellation observed at the terminal check still ended `completed`/`failed`.
  The terminal block now checks cancellation first and records
  `monitoring_adaptation` as `cancelled`. Covered by a fourth test.
- **F3 (monitoring label)** and **F5 (learning loop)** remain open by design;
  see R3/R4 in the risk register.
- **New finding, R12 (HIGH):** the live missions requested
  `freepi:glm-5.3-flash` and `freepi:deepseek-v4.1-flash`, but every attributed
  invocation records `model_id: "particle"`. Model-level assignment is not
  honoured by the CLI bridge; task/stage verification is unaffected. Reported
  as OPEN rather than claimed as met.
- Regression on the current tree: 72 files / 718 tests passed, 2 skipped; tsc
  clean; governance 8/8; UI 19/19; Cloudflare 13/13.
