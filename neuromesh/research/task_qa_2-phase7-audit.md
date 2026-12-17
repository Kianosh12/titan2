# task_qa_2 — Independent audit of NeuroMesh Phase 7 acceptance claims

Tree audited: `/vercel/sandbox/repo`, 2026-12-07 18:31–18:40 UTC. Every verdict below comes from a
command I ran in this session. The `ACCEPT WITH RECORDED LIMITATIONS` label
(`research/phase7-acceptance-report.md:92`) is not used as evidence anywhere in this audit.

Three findings are new relative to my earlier pass (`research/task_qa_1-phase7-audit.md`): both
narrow documentation contradictions are now **proven by executed probe**, and criterion 5 has been
**exercised** rather than left as inference.

## 1. Commands run

| Command | Dir | Result |
|---|---|---|
| `npx tsc --noEmit` | `neuromesh/` | **exit 0** |
| 6 Phase 7 suites | `neuromesh/` | 6 files, **36 passed** |
| `npx vitest run` (full) | `neuromesh/` | **73 files (72 passed, 1 skipped), 719 tests (717 passed, 2 skipped)**, exit 0 |
| `useChatEngine.test.tsx`, `orchestrator.test.ts` | `agent-ui/` | **19 passed** |
| `agent-registry.test.ts`, `bridge-hub.test.ts` | `cloudflare/` | **13 passed** |
| 3 throwaway probes (written, run, **deleted**) | both | results in §4 and §6 |

The only suite skips are `tests/engineering-org-eval-run.test.ts` (2, unrelated). **No Phase 7 test
is skipped.** Not run: `tests/d1-spike/run-d1-spike.mjs` and the wrangler-dependent D1 suites.

## 2. Per-criterion verdicts

Criteria are the eleven Final Acceptance Criteria of the Phase 7 mandate as enumerated in
`research/neuromesh-post-phase7-closure-review.md:19-38`. **Finding:** the acceptance report states no
criteria list of its own (§1 is an artefact inventory, §5 a recommendation), so the ACCEPTED label
rests on a list recovered from a different document.

| # | Criterion | Verdict | Test file that proves it |
|---|---|---|---|
| 1 | End-to-end lifecycle demonstrated | **PASS** | `tests/phase7-integration.test.ts` — scenario 1 asserts 15 stages in order (`:72-73`) |
| 2 | Engines keep their responsibilities | **PASS (structural, not test-proven)** | `tests/phase7-integration.test.ts` exercises the seam; no assertion proves the *absence* of domain logic in `lifecycle.ts:92-125` |
| 3 | Parallel execution / dependency handling | **PASS (earlier-phase evidence)** | `tests/phase3-runtime.test.ts:125`, `tests/phase5-planning.test.ts:63,280`, `tests/mesh-collaboration.test.ts:165` — each opened and confirmed. None is a Phase 7 file |
| 4 | Partial failure/recovery safe | **PASS** | `tests/phase7-fault-injection.test.ts` (7) + `tests/lifecycle-stage-integrity.test.ts` (3) |
| 5 | Concurrent missions isolated | **PASS (audit probe only — no suite test)** | **No test in the repository.** My throwaway probe (§4c) ran two `IntegratedMissionLifecycle` instances concurrently over one shared stack: both `completed`, 15 stages each, `memory_ids` `["mry_a"]` / `["mry_b"]`, no duplicates, no cross-contamination. The property holds; the *claim is still unbacked in-tree* |
| 6 | Memory/Reward/Plasticity integrity | **PASS** | `tests/phase7-integration.test.ts`, `tests/phase7-security.test.ts`, `tests/learning-plasticity-guards.test.ts` |
| 7 | Reconstructable history | **PASS (narrow)** | `tests/phase7-integration.test.ts:266-278` + `tests/lifecycle-stage-integrity.test.ts` |
| 8 | Performance measured | **OPEN** | none; `phase7-acceptance-report.md:74-75` says so explicitly |
| 9 | Full regression passes | **PASS** | full suite above (counts in the reports are stale — §5) |
| 10 | Typecheck + governance | **PASS** | `tsc` exit 0; `baseline.test.ts`, `isolation.test.ts` in the full run |
| 11 | No guarantee weakened | **PASS (with caveats)** | no `.skip`/`.only`/`try`-wrapped assertions in Phase 7; two vacuity hazards (§3) |

**9 PASS (one of them probe-only), 1 OPEN, 0 FAIL.**

## 3. Tests that weaken their own assertion

No Phase 7 test skips, no assertion inside a conditional, no `try/catch` around an `expect`. Two
**vacuity hazards** remain, because `Array.prototype.every` is vacuously true on an empty array:

1. `tests/phase7-fault-injection.test.ts:163` —
   `expect(outcome.tasks.every((task) => task.status === 'succeeded')).toBe(true)` with **no
   `tasks.length > 0` assertion**; a runtime regression returning zero tasks stays green.
2. `tests/phase7-integration.test.ts:235` — `result.execution?.delegations.every(...)`, vacuous when
   `delegations` is empty. (`:231` is safe — `:230` asserts `toContain(TEAM_ALPHA)` first.)

Weaker-but-honest, listed for completeness: `toBeGreaterThan(0)` at
`phase7-integration.test.ts:148,189,278` and `phase7-final-verification.test.ts:146`; and
`phase7-security.test.ts:104` asserts a **constant** (`PHASE6_PROTECTED_TARGETS.length >= 3`), which
checks data rather than behaviour.

## 4. Claims not backed by an executable test

| Claim | Source | Finding |
|---|---|---|
| `reports/phase7-acceptance-report.html` delivered as "print-ready copy" | `phase7-acceptance-report.md:24` | **Absent.** `ls ../reports/` has no such file |
| "Ten independent runs" of scenario 2; shuffled run seed `1796521331044` | `phase7-final-verification.md:107-125` | Manual log. The tree proves **five** runs (`phase7-final-verification.test.ts:139`) and order-independence (`:162`) only |
| "D1 spike 68/68" | `phase7-acceptance-report.md:73` | Script exists, outside `npx vitest run`; **not run by me** |
| "4 new test files, 27 new tests" | `phase7-acceptance-report.md:60` | True for those four, but Phase 7 is now **6 files / 36 tests** (adds `final-verification` 6, `lifecycle-stage-integrity` 3) |
| Criteria list itself | — | The acceptance report contains none; the eleven criteria live only in the closure review |
| `missionProvenance` fallback | `lifecycle.ts:79,419` | Pinned only **indirectly**: `phase7-final-verification.test.ts` passes a candidate with no `provenance` and asserts `validated_memory_ids === ['mry_verify_lesson']`, so the fallback must hold. Nothing asserts the derived source's content or shape |
| ADR 0080 test set | `docs/adr/0080-...md:28` | Names only the four original suites; omits the two added later |

## 5. Documented counts are stale

| Document | Claimed | Measured now |
|---|---|---|
| `phase7-acceptance-report.md:52-53` | 57 files / 568 tests | 73 files / 719 tests |
| `phase7-final-verification.md:141` | 58 files / 574 tests | 73 files / 719 tests |
| `phase7-acceptance-report.md:60` | 4 files / 27 tests | 6 files / 36 tests |

Growth is legitimate, but no number carries its run date, so a reader cannot tell which is current
(the closure review's F7, still uncorrected).

## 6. Documentation vs implementation — two contradictions **proven by probe**

Both probes were written as temporary test files, executed, and **deleted**; the tree is unchanged
(`git status` shows no `tmp-qa` files, and the Phase 7 suites still pass 18/18).

**(a) `freellmapi/cloudflare/src/bridge-hub.ts` — `-1` "unreadable" contract is bypassed for a
malformed reply.** Documented at `:369` ("`-1` when it cannot be read") and `:28` ("`-1` means the
count could not be read"; `released` true only at 0). Implementation `:184` coerces with
`(Number(msg.inflight) || 0) + (Number(msg.queued) || 0)`, so a reply lacking a numeric `inflight`
becomes `0`, and the `-1` guard at `:380` cannot fire because `0` is a number.

Probe: hub with a fake socket that answers `query_inflight` with `{type:'inflight', id}` (no
`inflight` field), then `POST /cancel`.

```
BRIDGE_RESULT {"released":true,"inflight":0,"dropped":[]}
AssertionError: expected +0 to be -1
```

The documented contract requires `-1` / `released:false`; the code reports idle. The existing test
covers only the socket-drop path, so the suite stays green.

**(b) `freellmapi/cloudflare/src/agent-core/agent-registry.ts` — "guaranteed fallback" is not
guaranteed.** `:139` documents `best()` as "Highest-scoring specialist with a guaranteed fallback
(first enabled)"; `:143-145` throws when nothing is enabled.

Probe: registry with one disabled specialist, `best({ text: 'database migration' })`:

```
BEST_RESULT threw: Agent Registry has no enabled specialists
```

No test pins that branch (`grep toThrow tests/agent-registry.test.ts` → no hit).

**No contradiction found** in `agent-ui/src/hooks/useChatEngine.ts` (17 tests pass) or
`agent-ui/src/api/orchestrator.ts` — I specifically checked the failed-run path its docstring claims,
and `runAgents` does throw `OrchestratorUnavailableError` at `:128-129`, `runTeam` throws
`OrchestratorRunFailedError` with the result at `:286`, and `blocked` resolves at `:290` (2 tests).

## 7. What the ACCEPTED label is worth

Supported by tests for criteria 1, 4, 6, 7, 9, 10, 11. Criterion 3 rests on earlier-phase suites, not
Phase 7. Criterion 5 has no test at all (my probe says the property holds). Criterion 8 is openly
OPEN. Two documented behaviours in the Cloudflare package contradict their implementations. One
claimed artefact (the HTML report) does not exist, and every suite count in both reports is stale.

## 8. Limits

- Snapshot of a tree being modified concurrently (`src/integration/lifecycle.ts` changed at 18:27
  during an earlier pass); counts are point-in-time.
- Criteria 2 and 3 were judged partly by reading code; marked as such rather than presented as
  test-proven.
- The concurrency probe used the fixture's single mission id, so it shows per-mission *state*
  isolation on a shared fabric, not isolation between two genuinely distinct missions.
- D1 spike, wrangler suites and any remote/deployed behaviour were not exercised. The "ten runs"
  determinism claim was neither reproduced nor refuted.
