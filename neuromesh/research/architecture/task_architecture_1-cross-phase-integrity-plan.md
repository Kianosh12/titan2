# task_architecture_1 — Cross-phase integrity: implementation plan and task graph

**Scope.** Resolve the four documentation contracts, close the two seam defects and the
late-cancellation defect in `src/integration/lifecycle.ts`, and produce a Phase 7 regression
matrix. Every claim below was verified in this session by reading the source and running the
suites; nothing is quoted from a document without a command behind it.

**Repository.** `/vercel/sandbox/repo` — `neuromesh/` (seam + tests), `agent-ui/`,
`freellmapi/cloudflare/`. The mission writes `src/integration/lifecycle.ts`; the real path is
`neuromesh/src/integration/lifecycle.ts`.

---

## 0. State at authoring time — read before planning

Two facts change what the plan should do:

1. **The three defects are already remediated in the working tree.** During this session
   `neuromesh/src/integration/lifecycle.ts` was modified (mtime 18:27:07) by concurrent work in
   the same checkout, and a live mission process is running (`/tmp/live/run-missions.mjs`,
   PID 29569). The corrections the mission prescribes are present:
   `skipTo(6)` at `:280`, `skipTo(10)` at `:325`, and a `return this.#finish({status:'cancelled'})`
   after `:354`.
2. **The mission's line numbers refer to the pre-fix file.** After inserting the 18-line
   cancellation return, the terminal status assignment moved from `:523` to `:541`, so `:523` now
   falls inside the `plasticity.propose` arguments and is no longer the completion site.

Consequence for the plan: the defect tasks are **verification-and-pin** tasks, not rewrite tasks.
Applying the patch blindly would duplicate the `return` and make the file uncompilable.

Current verification (run in this session):

| Suite | Result |
|---|---|
| `tests/phase7-integration.test.ts` | 8 passed |
| `tests/phase7-fault-injection.test.ts` | 7 passed |
| `tests/phase7-contracts.test.ts` | 6 passed |
| `tests/phase7-security.test.ts` | 6 passed |
| `tests/phase7-final-verification.test.ts` | 6 passed |
| `tests/lifecycle.test.ts` | 5 passed |
| `tests/lifecycle-stage-integrity.test.ts` | **3 passed** |
| `agent-ui` `useChatEngine.test.tsx` + `orchestrator.test.ts` | 19 passed |
| `cloudflare` `agent-registry.test.ts` + `bridge-hub.test.ts` | 13 passed |

---

## 1. Four documentation contracts — which side is authoritative

Method: read the docstring, the implementation it describes, and the test that pins it; the
authoritative side is the one the *tests* enforce, because a test is the only artefact that fails
when the two diverge. All four were read in this session.

| # | Contract | Documented | Implementation | Test pinning it | Decision |
|---|---|---|---|---|---|
| D1 | `freellmapi/cloudflare/src/bridge-hub.ts:369` | `bridgeInflight` returns `-1` when the count cannot be read; callers must not treat it as idle | returns `-1` at `:372` when socket absent/not open; poll loop `:359-363` breaks only on `=== 0`; `released = inflight === 0` | `tests/bridge-hub.test.ts:71` — "reports inflight -1 and released:false when the bridge socket drops", asserts `inflight === -1` and `released === false` | **Documentation authoritative. No code change.** The test already encodes the `-1` semantics; making `-1` read as idle would be a regression. |
| D2 | `freellmapi/cloudflare/src/agent-core/agent-registry.ts` `select`/`best` | `select` applies a strict floor (`score > min`) and may return `[]`; `best` falls back to the first enabled specialist | `select` filters `s.score > (query.min_expertise_matches ?? 0)` (`:103`); `best` returns `select()[0]` else first enabled, throws when none (`:141-145`) | `tests/agent-registry.test.ts:41-79` — floor boundary at 4/6/8 including the empty case | **Documentation authoritative. No code change.** The `>` (not `>=`) boundary and the empty-set result are asserted. |
| D3 | `agent-ui/src/hooks/useChatEngine.ts:89-95` | stages built from `planning_completed.tasks`; a task failure marks only its own stage; stages appear as the plan becomes known; dependents listed before their failed dependency still skip; independent tasks keep real status | `stagesFromPlanEvents` (`:97`) | `tests/useChatEngine.test.tsx` (19 passed, incl. `:114`, `:435`) | **Documentation authoritative. No code change.** Progressive reveal and per-task scoping are the tested behaviour. |
| D4 | `agent-ui/src/api/orchestrator.ts:54-62`, `:198-206` | `runAgents` rejects with `OrchestratorUnavailableError` on a failed run; `runTeam` rejects with `OrchestratorRunFailedError` carrying the result; `blocked` is a real result and resolves | `runAgents` throws the base class when no `run_final` (`:283`); `runTeam` throws the subclass with the result (`:286`); `blocked` returns (`:290`) | `tests/orchestrator.test.ts` (runTeam stream + salvage path) | **Both docstrings match their own function. No code change.** |

**Decision.** In all four cases the documentation is authoritative and the code is correct. There
is nothing to fix; what is missing is a *record* that says so, so a future reader does not
"correct" the code toward a misreading of the docstring. That is task **A2**.

---

## 2. Seam defects — `scan`/`skipTo` off-by-one (mission items 2)

`LIFECYCLE_STAGES` (`contracts.ts:25-41`) is 0-based: `… 5 delegation, 6 execution,
7 collaboration, 8 evidence_collection, 9 central_evaluation, 10 memory_capture, 11
learning_evaluation …`. `skipTo(from, …)` records `from … end`, so `from` must be the index of the
first stage that did **not** run. Both sites passed the index *after* it.

### L1 — delegation failure leaves `execution` unreported

- **File:** `neuromesh/src/integration/lifecycle.ts`
- **Site:** catch block, `:279-280` (pre-fix `:280`)
- **Exact change:** `skipTo(7, 'skipped', 'delegation failed')` → `skipTo(6, 'skipped', 'delegation failed')`

```diff
       record('delegation', 'failed', errorMessage(failure));
-      skipTo(7, 'skipped', 'delegation failed');
+      skipTo(6, 'skipped', 'delegation failed');
```

Effect: `execution` (index 6) is recorded `skipped`; the result carries all 15 stages. Status stays
`failed` with error code `authority_rejected`.

### L2 — missing evaluation leaves `memory_capture` unreported

- **File:** same, `:325` (pre-fix line)
- **Exact change:** `skipTo(11, 'skipped', 'central evaluation missing')` → `skipTo(10, …)`

```diff
       record('central_evaluation', 'refused', 'no evaluation decision exists for this mission');
-      skipTo(11, 'skipped', 'central evaluation missing');
+      skipTo(10, 'skipped', 'central evaluation missing');
```

Effect: `memory_capture` (index 10) is recorded `skipped` instead of vanishing.

Both are **already present** in the tree; the task is to prove it (see §5) rather than re-apply.

---

## 3. Late cancellation — falls through and reports completed (mission item 3)

- **File:** `neuromesh/src/integration/lifecycle.ts`
- **Sites:** `:353-355` (pre-fix `:354`) and the terminal status assignment (pre-fix `:523`, now `:541`)
- **Defect:** the third `cancelled()` check recorded stages 10-14 as `cancelled` and then continued.
  Memory capture, validation and plasticity still ran; the later `record()` calls appended
  **duplicate** stage entries (`stages` is an append-only array, `:114`), and the terminal
  `status = promoting ? 'completed' : 'failed'` never consulted the cancellation. Net effect: a
  cancelled mission reported `completed`, wrote memory, and emitted stages out of order.
- **Exact change:** return immediately, mirroring the two earlier cancellation sites (`:145-166`,
  `:245-265`), preserving committed work:

```diff
     if (cancelled()) {
-      skipTo(11, 'cancelled', 'cancelled after evaluation; committed work preserved');
+      skipTo(10, 'cancelled', 'cancelled after evaluation; committed work preserved');
+      return this.#finish({
+        missionId, status: 'cancelled',
+        planning: planningOutcome, execution, collaboration, evaluation,
+        learning, adaptation: null, evidenceIds, memoryIds, validatedIds,
+        stages, audit,
+        traceability: traceFrom(planningOutcome, request.brief.objective, execution,
+                                collaboration, evaluationsFor(evaluation), memoryIds, validatedIds),
+        error: { code: 'cancelled', message: request.cancellation?.reason?.() ?? 'cancelled by caller' },
+        startedAt,
+      });
     }
```

**No guard is added at the terminal assignment.** The `return` makes it unreachable after a
cancellation; a second `if (cancelled())` there would be dead code with no test able to reach it.
The invariant is pinned by test instead (§5, T3).

**Residual, explicitly out of scope:** a cancellation arriving *after* `:353` (during memory
capture) is still not honoured, because capture is awaited. Fixing that needs a cancellation port
checked between capture batches, not a guard at the status line. Recorded as a limitation (§7).

---

## 4. Phase 7 regression matrix (mission item 4)

Criteria are the eleven Final Acceptance Criteria of the Phase 7 mandate, as enumerated in
`research/neuromesh-post-phase7-closure-review.md` §1. "Now" is this session's verified state.

| # | Phase 7 acceptance criterion | Test evidence | Before | Now |
|---|---|---|---|---|
| 1 | Real end-to-end lifecycle demonstrated by integration tests | `tests/phase7-integration.test.ts` scenario 1, asserts `stages.map(s=>s.stage)` equals `LIFECYCLE_STAGES` at `:72` | PASS | **PASS** |
| 2 | Planner / Supervisor / TeamOrchestrator / Specialists keep their responsibilities | `lifecycle.ts:92-125` delegates only; `tests/phase7-integration.test.ts` scenarios 1-4 | PASS | **PASS** |
| 3 | Parallel execution and dependency handling validated | `tests/phase3-runtime.test.ts:125`, `tests/phase5-planning.test.ts:63,280`, `tests/mesh-collaboration.test.ts:165` | PASS | **PASS** (validated, not measured — task R3) |
| 4 | Partial failures and recovery do not corrupt state or duplicate work | `tests/phase7-fault-injection.test.ts` (recovery, duplicate capture) **+ `tests/lifecycle-stage-integrity.test.ts:37-62`** (late cancel → `cancelled`, 15 stages, no duplicate) | **FAIL** | **PASS** |
| 5 | Concurrent missions remain isolated | none — no test runs two `IntegratedMissionLifecycle` instances concurrently | OPEN | **OPEN** (task R2) |
| 6 | Memory, NeuroReward, Neuroplasticity cooperate without violating integrity | `tests/phase7-integration.test.ts` scenario 4; `tests/learning-plasticity-guards.test.ts`; `lifecycle.ts:399-470` | PASS | **PASS** |
| 7 | Events and evidence provide a reconstructable history | `tests/phase7-integration.test.ts` (redaction, truncation); **+ `lifecycle-stage-integrity.test.ts:23,34`** (complete stage list on both failure paths, one entry per stage) | **FAIL (narrow)** | **PASS** |
| 8 | Performance measurements reproducible and honestly qualified | none — `research/phase7-acceptance-report.md` records no benchmark | OPEN | **OPEN** (task R3) |
| 9 | Full regression tests pass | full-suite run recorded in the closure review (67 files / 674 tests); must be re-run at closure | PASS | **PENDING re-run** (task X1) |
| 10 | Type checking and governance checks pass | `npx tsc --noEmit`; `tests/baseline.test.ts`; `tests/isolation.test.ts` | PASS | **PENDING re-run** (task X1) |
| 11 | No meaningful test or security guarantee weakened | no test/baseline file modified by the fix; `tests/phase7-security.test.ts` (6) still green | PASS | **PASS** |

Scenario coverage, carrying the closure review's open rows: pause/resume/cancel races now PASS via
criterion 4 evidence; *provider timeout / rate limits*, *D1 temporary unavailability* and *missing
or delayed events at the seam* remain **OPEN** and are out of Phase 7 scope.

---

## 5. Task graph

`depends on` is a hard ordering because of file contention or evidence reuse, not a preference.

| ID | Task | Files | Exact change | Depends on | Done when |
|---|---|---|---|---|---|
| **C1** | **Ownership lock on `lifecycle.ts`** — serialise all edits; the file is under concurrent modification | — | no code | — | tree clean before L1 starts; one owner at a time |
| **A1** | Re-verify the four doc contracts against implementation + tests | `bridge-hub.ts`, `agent-registry.ts`, `useChatEngine.ts`, `orchestrator.ts` | none (decision: docs authoritative) | — | four suites green (19 + 13 tests) |
| **A2** | Record the four decisions so they are not "fixed" later | `docs/adr/0080-phase7-integration-reliability.md` (appendix) | add a 4-row table: file › documented behaviour › pinning test › *documentation authoritative, no change* | A1 | ADR appendix merged; matrix cites the tests |
| **L1** | Verify seam fix 1 (`execution` reported) | `src/integration/lifecycle.ts:280` | `skipTo(7→6)` — **already applied**; verify, do not re-apply | C1 | `lifecycle-stage-integrity.test.ts` case 1 green; `stages` = 15 |
| **L2** | Verify seam fix 2 (`memory_capture` reported) | same `:325` | `skipTo(11→10)` — **already applied**; verify | C1, L1 | case 2 green; `memory_capture` = `skipped` |
| **L3** | Verify late-cancel return | same `:353-355` | insert `return this.#finish({status:'cancelled', …})` — **already applied**; verify | C1, L2 | case 3 green: `status='cancelled'`, `error.code='cancelled'`, one `monitoring_adaptation` |
| **R1** | Build the regression matrix from §4 into the repo's traceability doc | `research/phase7-integration-test-matrix.md` | add rows 1-11 with the *evidence* column pointing at suite › case, and mark 5 and 8 OPEN | L1, L2, L3, A2 | every criterion has a named test or an explicit OPEN |
| **R2** | Close criterion 5: concurrency isolation test | new `tests/phase7-concurrency.test.ts` | two `IntegratedMissionLifecycle` instances over one shared memory fabric, overlapping `run()` calls; assert no stage/evidence/memory cross-contamination and per-mission revision CAS | L3 | new test green; matrix row 5 → PASS |
| **R3** | Close criterion 8: measure, or qualify it in one place | `research/phase7-acceptance-report.md` | either a deterministic seam benchmark (p50/p95 over the fixture stack, 3 runs) or an explicit "not measured, and why" — no silent omission | R1 | row 8 is PASS or explicitly OPEN with a reason |
| **X1** | Closure gate | — | `npx tsc --noEmit`; `npx vitest run` (full, in `neuromesh/`); record counts | R1, R2, R3 | tsc exit 0; full suite green; counts recorded with timestamp |

### Dependency shape

```
C1 ──► L1 ──► L2 ──► L3 ──┬──► R1 ──► R3 ──┐
                          │                 ├──► X1
                          └──► R2 ──────────┘
A1 ──► A2 ─────────────► R1
```

- `L1 → L2 → L3` is strictly serial: same file, and each stage-list assertion depends on the
  previous index being right.
- `A1/A2` run in parallel with the `L` chain (different packages, no shared file).
- `R1` needs both chains because the matrix cites the doc decisions *and* the lifecycle evidence.
- `R2` and `R3` are independent of each other and may run in parallel after `L3` / `R1`.

---

## 6. Architecture decisions recorded by this plan

1. **Fix the index, not the stage contract.** `skipTo` callers were wrong, not
   `LIFECYCLE_STAGES`. Rejected alternative: append a synthetic `execution` record at the failure
   site — it would produce a second write for a stage that never ran, re-introducing the duplicate
   problem F2 has.
2. **Return, do not guard.** A cancellation must terminate the flow at the first point it is
   observed; a second check at the terminal assignment is unreachable dead code once the return
   exists. Rejected alternative: guard `status = promoting ? …` — it would leave memory writes
   happening on a cancelled mission.
3. **No documentation edits.** All four contracts are correct and test-pinned; editing a docstring
   that a test enforces would make the doc match the misreading rather than the code.
4. **One owner for `lifecycle.ts`.** The file changed under this session (§0); parallel edit tasks
   would overwrite each other's `return` block.

---

## 7. Limitations

- The defect fixes were already in the working tree when I read it; I verified them by reading the
  source and running the suites, and I did **not** author them. Who applied them, and whether they
  are committed, is not established by this plan (`git status` shows `neuromesh/` as untracked, so
  there is no history to diff against).
- Cancellation is honoured at three points (`:145`, `:245`, `:353`) and not during awaited memory
  capture; a cancel arriving after `:353` can still complete. Not fixed here, by scope.
- Criteria 5 and 8 are unproven, not proven-good; `R2`/`R3` are the tasks that change that.
- Full-suite and typecheck results are re-run obligations (`X1`), not evidence produced by this
  plan.
- Criterion 3 asks for *measurement*; the existing evidence is behavioural validation.
