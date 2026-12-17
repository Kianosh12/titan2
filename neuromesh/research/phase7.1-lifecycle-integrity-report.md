# NeuroMesh — Phase 7.1 Lifecycle Integrity & Mission Closure

**Date:** 2026-12-07
**Scope:** verification and closure only. The three lifecycle corrections are
not rewritten; one additional genuine defect found by independent QA is fixed.
No snapshot refresh, no governance-ledger edit, no commit, no deployment.

## Verdict

| Item | Verdict |
|---|---|
| Final regression on the current tree | **PASS** (all suites, see §1) |
| Three corrections (delegation, missing evaluation, late cancellation) | **PASS** — confirmed by independent Particle QA and specialist review |
| Cross-task acceptance criterion | **RESOLVED** — was a specification error in the request, not an engine defect (§3) |
| Live mission evidence with invocation-level attribution | **PASS** — `tests/lifecycle/evidence/closure-live-missions.json` |
| Model-level assignment (DeepSeek brain, GLM specialist) | **OPEN** — the CLI recorded `particle` for every call regardless of route (§6) |
| Cancellation effects at the terminal check | **ACCEPTED LIMITATION** — label fixed, committed memory from earlier stages kept (§7) |

## 1. Final regression validation

All commands run against the current tree (after the terminal-cancellation
fix) unless marked otherwise.

```
2026-12-07T18:36:41Z  npx vitest run tests/lifecycle-stage-integrity.test.ts tests/lifecycle.test.ts \
                        tests/contracts.test.ts tests/cognitive-contracts.test.ts \
                        tests/intelligence-contracts.test.ts tests/mesh-contracts.test.ts
                      6 files passed, 72 tests passed

2026-12-07T18:36:42Z  npx vitest run tests/phase7-{contracts,fault-injection,final-verification,integration,security}.test.ts
                      5 files passed, 33 tests passed

2026-12-07T18:47:08Z  npx vitest run            (whole neuromesh suite, after the last edit)
                      72 files passed | 1 skipped (73); 718 tests passed | 2 skipped (720)

2026-12-07T18:47:32Z  npx tsc --noEmit          exit 0, no diagnostics

2026-12-07T18:37:21Z  npx vitest run tests/baseline.test.ts tests/baseline-governance.test.ts
                      2 files passed, 8 tests passed

2026-12-07T18:37:22Z  agent-ui: useChatEngine + orchestrator      2 files passed, 19 tests passed
2026-12-07T18:37:24Z  cloudflare: agent-registry + bridge-hub    2 files passed, 13 tests passed
```

`neuromesh/src` and `neuromesh/tests` are outside the pinned workspace
snapshot (`workspace-baseline.json` covers repo-root files only), so these
edits create no governance drift; the governance suite confirms 8/8.

## 2. The corrections

`src/integration/lifecycle.ts`:

- **(a)** delegation-failure branch: `skipTo(7, …)` → `skipTo(6, …)`.
  `delegation` is index 5, so the first unrun stage is `execution`.
- **(b)** missing-evaluation branch: `skipTo(11, …)` → `skipTo(10, …)`.
  `central_evaluation` is index 9, so the first unrun stage is `memory_capture`.
- **(c)** cancellation after evaluation: previously `skipTo(11, 'cancelled')`
  recorded the tail and then fell through to the terminal block; the run could
  end `completed` with 19 stage records (four duplicated, out of order). Now it
  records `skipTo(10, 'cancelled', …)` and returns through `#finish` with
  `status: 'cancelled'`, `error.code: 'cancelled'`, and the committed work of
  earlier stages preserved in the result.
- **(d)** terminal cancellation (found by QA, §5): a cancellation observed
  after capture previously still ended via
  `status = promoting ? 'completed' : 'failed'`. The terminal block now checks
  cancellation first, records `monitoring_adaptation` as `cancelled`, and sets
  `status: 'cancelled'` / `error.code: 'cancelled'`.

`tests/lifecycle-stage-integrity.test.ts` covers (a), (b), (c) and (d) —
4 tests, 4 passed. (d) is a new guard; it is not claimed to have failed before
the fix, since the pre-fix tree was not re-run for that specific check.

## 3. Cross-task criterion resolution

The first three missions ended `criteria_unassigned` / `verification_refused`:
`Mission plan is an ordered task graph whose dependency edges are honoured at
runtime` was declared `cross_task` against a single-domain mission.

`src/neuromesh/acceptance.ts:154-157` requires a cross-task criterion to be
owned by at least two producer tasks; a single team produces one. The engine was
right to refuse. The criterion was also a plan-graph property that no task
artifact can produce, so it was removed from the task criteria rather than
weakened. The Phase 7.1 missions declare one task-scoped criterion plus one
cross-task criterion over two domains, and `criterion_ownership` reports
`cross_task_covered=1` with no relaxation of the verification gate.

## 4. Live mission evidence

Endpoint `POST http://127.0.0.1:8787/v1/neuromesh/missions`, zero-cost FreePI
CLI route (`cost_policy: zero_cost_cli`), local `wrangler dev` D1.

| Mission | Route | Status | Elapsed | Invocations attributed | Artifacts |
|---|---|---|---|---|---|
| `msn_phase71-qa2` | `freepi:particle` | failed / `verification_refused` | 169 s | 8 of 8 | 1752, 1742, 146, 3643 chars |
| `msn_phase71-specialist2` | `freepi:glm-5.3-flash` | failed / `verification_refused` | 217 s | 8 of 9 (1 unknown) | 1531, 2017, 2139, 0 chars |
| `msn_phase71-brain2` | `freepi:deepseek-v4.1-flash` | **completed** | 104 s | 9 of 9 | 1996, 1867, 1975, 2269 chars |
| `msn_closure-brain-v2` | `freepi:deepseek-v4.1-flash` | failed / `provider_unavailable` | 165 s | 0 of 3 | none |

The `verification_refused` outcomes are the engine refusing on a producer that
ended partial; the artifacts and verdicts they produced are still persisted and
quoted below. No artifact, attribution entry or test result in this report is
inferred: `tests/lifecycle/evidence/closure-live-missions.json` copies each
`model_attribution.invocations` entry as recorded and marks unobserved model
ids as `null`.

## 5. Independent QA result

The Particle mission executed a real review: it read the tree, ran the test
file, built a temporary probe and deleted it.

- (a) **PASS** — `skipTo(6)` yields 15 ordered records, `execution=skipped`,
  `delegation=failed`.
- (b) **PASS** — 15 ordered records, `memory_capture=skipped`.
- (c) **PASS** — the early return stops capture, validation and plasticity, and
  removes the 19-record duplicate symptom.
- Ordering risk: both indices are literals (`6`, `10`), not derived from
  `LIFECYCLE_STAGES`; reordering the list would silently mislabel stages. This
  is a maintainability hazard, not a behavioural defect: the test asserts the
  full ordered list, so such a change fails.
- Coverage: three tests are necessary, not sufficient — no cancellation after
  the `:353` check, no reordered stage list. The first gap is now test (d); the
  second is covered by the ordered-list assertion.
- Genuine defect found: a cancellation observed at the terminal check still
  ended `completed`/`failed`. Fixed as (d) and re-checked.

The specialist review ran its own eight-exit sweep (cancel-before,
planning-fail, plan-rejected, cancel-after-plan, delegation-fail,
no-evaluation, cancel-after-eval, happy path): each produced 15 records in
`LIFECYCLE_STAGES` order, zero missing.

## 6. Model assignment is not honoured by the CLI (OPEN)

Mission records show the requested route and the observed model disagree:

```
freepi:glm-5.3-flash    → particle:5, null:1     (msn_closure-specialist-v2)
freepi:glm-5.3-flash    → particle:8, null:1     (msn_phase71-specialist2)
freepi:deepseek-v4.1-flash → particle:9          (msn_phase71-brain2)
freepi:particle         → particle:8             (msn_phase71-qa2)
```

Every attributed invocation reports `model_id: "particle"`, sourced from the
CLI's own assistant message. So the records verify what ran, and what ran was
Particle on every route. This matches the documented session model in
`.mlai/ARCHITECTURE.md` — one signed-in CLI conversation, where `freepi:*`
values are routes, not separate sessions — but it means a claim that DeepSeek
or GLM performed a task would be false.

Consequence for closure: task and stage integrity is verified; **model-level
specialisation is not**. Recording it as OPEN, not as met.

## 7. Accepted limitation

At a cancellation observed during the terminal check, the result now reports
`status=cancelled`, but the memory written by the earlier `memory_capture`
stage stays committed (`memory_ids` non-empty, `memory_capture=ok`). That is
the documented "committed work preserved" behaviour; it is not an inconsistency
in the stage record, but the cancellation guarantee is only partly met at this
point. Both auditors measured it independently and agreed on the wording.

## 8. Evidence paths

- `tests/lifecycle/evidence/closure-live-missions.json` — seven missions,
  checkpoint sequences, plan teams and dependency edges, invocation-level
  attribution, artifact sizes.
- `tests/lifecycle-stage-integrity.test.ts` — the four regression guards.
- `research/neuromesh-post-phase7-closure-review.md` — F1/F2 findings and fixes.
- `research/neuromesh-remaining-risks.md` — risk register, updated.
