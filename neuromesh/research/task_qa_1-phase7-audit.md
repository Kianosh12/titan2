# task_qa_1 — Independent audit of NeuroMesh Phase 7 acceptance claims

Audited tree: `/vercel/sandbox/repo` at 2026-12-07 18:31–18:35 UTC. Audit performed by execution,
not by reading reports: every PASS below names a test file I ran, every OPEN is one I could not
prove. The `ACCEPT WITH RECORDED LIMITATIONS` label in `research/phase7-acceptance-report.md:92` was
**not treated as evidence** for anything.

## 1. Commands run in this audit

| Command | Working dir | Result |
|---|---|---|
| `npx tsc --noEmit` | `neuromesh/` | **exit 0** |
| `npx vitest run tests/phase7-integration.test.ts tests/phase7-fault-injection.test.ts tests/phase7-security.test.ts tests/phase7-contracts.test.ts tests/phase7-final-verification.test.ts tests/lifecycle-stage-integrity.test.ts` | `neuromesh/` | 6 files, **36 passed** |
| `npx vitest run` (full suite) | `neuromesh/` | **73 files (72 passed, 1 skipped), 719 tests (717 passed, 2 skipped)**, exit 0, 14.79 s |
| `npx vitest run src/hooks/useChatEngine.test.tsx src/api/orchestrator.test.ts` | `agent-ui/` | 2 files, **19 passed** |
| `npx vitest run tests/agent-registry.test.ts tests/bridge-hub.test.ts` | `freellmapi/cloudflare/` | 2 files, **13 passed** |

Not run: `tests/d1-spike/run-d1-spike.mjs` (needs wrangler + local D1), the D1 durable/mesh/learning
suites as standalone runs, and any deployed or remote check. The only skips in the full run are
`tests/engineering-org-eval-run.test.ts` (2 tests), unrelated to Phase 7 — **no Phase 7 test is
skipped**.

---

## 2. Per-criterion verdict

Criteria are the eleven *Final Acceptance Criteria* of the Phase 7 mandate as enumerated in
`research/neuromesh-post-phase7-closure-review.md:19-38`. Note as a finding in itself: **the
acceptance report never states its criteria list** (§1 is an artefact list, §5 a recommendation), so
the criteria had to be recovered from the review document, not from the artifact that carries the
ACCEPTED label.

| # | Criterion | Verdict | Proving test file (ran it) |
|---|---|---|---|
| 1 | Real end-to-end lifecycle demonstrated by integration tests | **PASS** | `tests/phase7-integration.test.ts` — scenario 1 asserts all 15 stages in order (`:72-73`) |
| 2 | Planner / Supervisor / TeamOrchestrator / Specialists keep their responsibilities | **PASS (structural)** | `tests/phase7-integration.test.ts` scenarios 1-4; the seam contains no planning/evaluation logic (`src/integration/lifecycle.ts:92-125` calls the engines). No single test asserts the boundary — see §3 |
| 3 | Parallel execution and dependency handling validated | **PASS (earlier-phase evidence)** | `tests/phase3-runtime.test.ts:125`, `tests/phase5-planning.test.ts:63,280`, `tests/mesh-collaboration.test.ts:165` — I opened each and confirmed the cited case exists and is a parallel-work test. None is a Phase 7 file |
| 4 | Partial failures and recovery do not corrupt state or duplicate work | **PASS** | `tests/phase7-fault-injection.test.ts` (7 tests: execution failure, delegation rejection, storage failure, duplicate capture, recovery) + `tests/lifecycle-stage-integrity.test.ts` (3 tests: both failure paths and late cancellation). Late-cancel behaviour was **FAIL** until the `lifecycle.ts:353-372` return was added |
| 5 | Concurrent missions remain isolated | **OPEN** | No test exists. `grep -rn "Promise.all" tests/phase7-*.test.ts` → no hits; every test constructs one `IntegratedMissionLifecycle`. Isolation is asserted structurally, never exercised |
| 6 | Memory, NeuroReward, Neuroplasticity cooperate without violating Phase 6 integrity | **PASS** | `tests/phase7-integration.test.ts` (scenario 4), `tests/phase7-security.test.ts` (unearned promotion, protected targets), `tests/learning-plasticity-guards.test.ts` |
| 7 | Events and evidence provide a reconstructable mission history | **PASS (narrow)** | `tests/phase7-integration.test.ts` (`:266-278`, redaction + truncation) + `tests/lifecycle-stage-integrity.test.ts` (complete stage list on both premature exits, one entry per stage). The second file is what closes the "never omitted" contract; without it criterion 7 was FAIL |
| 8 | Performance measurements reproducible and honestly qualified | **OPEN** | None exist. `research/phase7-acceptance-report.md:74-75` states this explicitly. Correctly reported, still unproven |
| 9 | Full regression tests pass | **PASS** | Full suite run by me in this audit: 73 files / 719 tests, 717 passed, 2 skipped, exit 0. The **counts in the reports are stale** (§5) |
| 10 | Type checking and governance checks pass | **PASS** | `npx tsc --noEmit` exit 0 this audit; `tests/baseline.test.ts` and `tests/isolation.test.ts` passed inside the full run |
| 11 | No meaningful test or security guarantee weakened | **PASS (with caveats)** | No `.skip`/`.only`/`.todo` in any Phase 7 file; no assertion wrapped in `try`/`catch`; no conditional `expect`. Two documented expectation corrections are sound — the duplicate-capture test asserts exact arrays and revision equality (`tests/phase7-final-verification.test.ts`, `revisions().length === 2`). See §4 for two vacuity hazards |

Summary: **8 PASS, 2 OPEN (criteria 5, 8), 0 FAIL** — against 1 FAIL + 1 OPEN reported before the
`lifecycle.ts` fix, and the same 2 OPEN the acceptance report already carries.

---

## 3. Claims in the two reports not backed by an executable test

| Claim | Where | Audit finding |
|---|---|---|
| `reports/phase7-acceptance-report.html` is a delivered "print-ready copy of this report" | `research/phase7-acceptance-report.md:26` | **File does not exist.** `ls ../reports/phase7-acceptance-report.html` → missing. A documented deliverable with no artefact |
| "Ten independent runs" of scenario 2, and a shuffled run with seed `1796521331044` | `research/phase7-final-verification.md:107-125` | A manual log, not reproducible from the tree. The suite proves **five** runs (`tests/phase7-final-verification.test.ts:139`) and order-independence (`:162`). The ten-run and shuffle claims are unverifiable as written |
| "D1 spike: `node tests/d1-spike/run-d1-spike.mjs` — 68 passed" | `research/phase7-acceptance-report.md:73` | The script exists; I did **not** run it (needs wrangler/D1). It is not part of `npx vitest run`, so it is outside the suite the ACCEPTED label rests on |
| "4 new test files, 27 new tests" | `research/phase7-acceptance-report.md:60-61` | True for those four files (8+7+6+6 = 27, I counted). It omits `phase7-final-verification.test.ts` (6) and `lifecycle-stage-integrity.test.ts` (3), so Phase 7 is now **36** tests across 6 files |
| Criterion 2 (engines keep their responsibilities) | `closure review §1` rates it PASS "seam calls plan/run/collaboration/memory" | No test asserts the *absence* of domain logic in the seam. It is a code-reading judgement, so "PASS" here is a review verdict, not test evidence |
| `missionProvenance` fallback (acceptance report §2.1: capture succeeds by deriving a source when the caller supplies none) | `src/integration/lifecycle.ts:79,419` | **Indirectly** pinned only: `tests/phase7-final-verification.test.ts` passes `lesson()` with no `provenance` and asserts `validated_memory_ids === ['mry_verify_lesson']`, so the fallback must have worked. No test asserts the derived source's content or shape |
| "`tests/phase7-{integration,fault-injection,security,contracts}.test.ts`" as the Phase 7 test set | `docs/adr/0080-phase7-integration-reliability.md:28` | Stale: omits the two suites added later (`final-verification`, `lifecycle-stage-integrity`) |

## 4. Tests that weaken their own assertion

No Phase 7 test skips, no `try/except` around an assertion, no assertion inside a conditional branch.
Two vacuity hazards do exist, both minor:

1. `tests/phase7-fault-injection.test.ts:163` —
   `expect(outcome.tasks.every((task) => task.status === 'succeeded')).toBe(true)`.
   `Array.prototype.every` is **vacuously true on an empty array**, and nothing in this test asserts
   `outcome.tasks.length > 0`. A runtime regression returning zero tasks would leave this green. The
   test's subject is recovery revalidation, so the risk is low — but the assertion does not do what
   its sentence says.
2. `tests/phase7-integration.test.ts:235` —
   `expect(result.execution?.delegations.every((d) => typeof d.delegation_id === 'string')).toBe(true)`.
   Vacuous if `delegations` is empty. (`?.` is safe: a null `execution` yields `undefined`, which
   fails the assertion.) The sibling line `:231` is **not** vacuous — `:230` asserts
   `toContain(TEAM_ALPHA)` on the same array first.

Weaker-but-honest assertions, recorded for completeness rather than as defects:
`tests/phase7-integration.test.ts:148,189,278` and `tests/phase7-final-verification.test.ts:146` use
`toBeGreaterThan(0)` where a value or an exact set could be asserted;
`tests/phase7-security.test.ts:104` asserts a **constant** (`PHASE6_PROTECTED_TARGETS.length >= 3`),
which tests the data, not the behaviour.

## 5. Documented counts are stale

| Document | Claimed | Actual (this audit) |
|---|---|---|
| `phase7-acceptance-report.md:52-53` | 57 files / 568 tests | 73 files (72 passed, 1 skipped) / 719 tests (717 passed, 2 skipped) |
| `phase7-final-verification.md:141` | 58 files / 574 tests | as above |
| `phase7-acceptance-report.md:60` | 4 Phase 7 test files / 27 tests | 6 files / 36 tests |

The suite grew legitimately (`final-verification` and `lifecycle-stage-integrity` were added after
those reports), but the reports carry no date-of-run qualifier per number, so a reader cannot tell
which count is current. The closure review flagged this as F7 and it is still uncorrected.

## 6. The four documentation contracts — implementation vs documentation

| File | Documented | Implementation | Contradiction? |
|---|---|---|---|
| `agent-ui/src/hooks/useChatEngine.ts:89-95` | per-task stage scoping; progressive reveal; dependents skip transitively; independent tasks keep real status | `stagesFromPlanEvents` (`:97`) | **No.** Pinned by `useChatEngine.test.tsx` (17 tests, pass) |
| `agent-ui/src/api/orchestrator.ts:54-62, 198-206` | `runAgents` rejects with `OrchestratorUnavailableError` on connection error, abort, missing `run_final`, **or a failed run**; `runTeam` rejects with `OrchestratorRunFailedError` carrying the result; `blocked` resolves | `runAgents`: `:125-129` throws the base class on missing `run_final` **and** on `status === 'failed'`; `runTeam`: `:282-287` throws the subclass with the result; `blocked` returns at `:290` | **No.** I checked the failed-run path specifically because the docstring claims it; the code does it. Pinned by `orchestrator.test.ts` (2 tests) |
| `freellmapi/cloudflare/src/agent-core/agent-registry.ts` `select`/`best` | `select` strict floor `score > min`, may return `[]`; `best` = "guaranteed fallback (first enabled)" | `select` `:103` `score >`; `best` `:141-145` falls back, then **throws** `'Agent Registry has no enabled specialists'` | **Narrow contradiction.** "Guaranteed fallback" is false in the empty-registry case. No test pins the throw (`grep toThrow tests/agent-registry.test.ts` → no hit); the 7 passing tests cover floors and ordering, not this branch |
| `freellmapi/cloudflare/src/bridge-hub.ts:369` (+ `:28`) | `-1` means the count could not be read; `released` true only at `0`; callers must not treat `-1` as idle | `bridgeInflight` returns `-1` when the socket is absent/not open (`:372`) and on timeout (`:389-390`); `released = inflight === 0` (`:364`) | **Narrow contradiction.** At `:184` a reply is coerced with `(Number(msg.inflight) \|\| 0) + (Number(msg.queued) \|\| 0)`, so a **malformed or missing `inflight` field reads as `0`** and yields `released: true` instead of `-1`. The `-1` guard at `:380` cannot fire, because `0` is a number. Pinned coverage exists only for the socket-drop case (`tests/bridge-hub.test.ts`, "reports inflight -1 and released:false", 6 tests pass) |

No contradiction was found in `useChatEngine.ts` or `orchestrator.ts`. Both narrow findings are in the
error/edge branches, not in the primary paths, and neither is covered by a test.

## 7. What the ACCEPTED label is worth here

`ACCEPT WITH RECORDED LIMITATIONS` is supported for criteria 1, 4, 6, 7, 9, 10, 11 by tests I ran.
It is **not** supported for criterion 3 (evidence lives in earlier-phase suites, not Phase 7), and
criteria 5 and 8 are openly OPEN — the report says so for 8 and is silently open for 5. The label
also rests on a criteria list the report does not contain, and on three artefact/test-count claims
that no longer match the tree.

## 8. Limits of this audit

- I audited the working tree at one point in time; it was being modified concurrently during this
  session (`src/integration/lifecycle.ts` changed at 18:27), so counts are a snapshot.
- I did not run the D1 spike or any wrangler-dependent suite, and I make no claim about local or
  remote D1 behaviour.
- Criteria 2 and 3 were judged partly by reading code (`lifecycle.ts` delegating to the engines),
  which is weaker than an executable assertion; I have marked them rather than presenting them as
  test-proven.
- I did not attempt to prove flakiness beyond re-running the Phase 7 files once; the "ten runs"
  claim in `phase7-final-verification.md` could not be reproduced or refuted from the tree.
