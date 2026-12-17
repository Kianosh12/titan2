# task_review_2 — Review of the two review deliverables for the stage-accounting patch

Reviewed `art_task_implementation_1_3357d5ed44bb` and `art_task_implementation_2_c813569e7bbe`
against the mission's answer criteria. Their `acceptance` fields (`accepted`, `not_accepted`) were
**not** used as evidence; I re-checked the tree and suite myself at 18:43:57 (both files unchanged
since 18:42:10/18:42:15, `lifecycle-stage-integrity` → **4 passed**).

**Verdict: implementation_1 PARTIALLY meets; implementation_2 MEETS.** The difference is staleness,
not accuracy at the time of writing: implementation_1 was posted at 18:42:00 and the tree changed at
18:42:10, ten seconds later.

## 1. Criteria (from the mission)
| # | Criterion | impl_1 | impl_2 |
|---|---|---|---|
| C1 | (a), (b), (c) each judged minimal, with the restored contract clause named | **PASS** | **PASS** |
| C2 | Any path still omitting a stage flagged | **PASS but stale** — 8 exits; the terminal-cancel exit did not exist when it was written and is now the 9th | **PASS** — 9 exits, `missing=[]` on each |
| C3 | One line on whether the regression test pins behaviour or only the symptom | **PASS but stale** — "covers only 3 of the 8 exits"; it is now 4 tests over 9 exits | **PASS** — "5 of the 9 exits remain untested" |
| C4 | At most 10 lines | **PASS** (5 bullets) | **PASS** (6 bullets) |

## 2. Two claims in implementation_1 that the current tree contradicts
1. **"A guard at the old `:523` would have been unreachable"** — false now. A terminal guard exists at
   `lifecycle.ts:535-546` (records `monitoring_adaptation` as `cancelled`, sets `status='cancelled'`),
   and test 4 ("cancellation arrives during terminal evaluation") reaches it and passes. The claim was
   sound when the third edit was the only protection; it is no longer the state of the code.
2. **"3 of the 8 exits"** — the suite has 4 tests, and the exit set is 9 (the terminal-cancel path is a
   distinct exit). The counts are stale, not wrong-for-the-tree-at-the-time.

## 3. What implementation_2 adds, and whether it holds
- Corrects the stated observation ("4 passed, not 3") — I confirmed 4 passed and the 4th test name.
- Extends the exit sweep to nine and reports `missing=[]` for each — I re-ran the equivalent sweep on
  the current file and reproduced 15 ordered records on every exit, including the forced
  `decision:'rejected'` branch and the terminal-cancel branch.
- Reports a residual that neither earlier review had: the terminal guard relabels rather than
  prevents. I reproduced it independently — `status=cancelled` with `memory_ids=["mry_late"]`,
  `memory_capture=ok`, `learning_evaluation=ok` and the record stored. Accurate.
- Its test-sufficiency line ("pins behaviour, not side effects; 5 of 9 exits untested") matches the
  4 tests × 9 exits arithmetic and the assertions I read.

## 4. Residual limits of both reviews (neither is a failure)
- Neither exercised the audit trail (`result.audit` is the `view()` array), so "one outcome per stage"
  is verified for `stages` only, not for audit entries.
- Neither states that a cancelled run still writes memory as an *acceptance* concern for a consumer;
  implementation_2 records the measurement but does not recommend a fix.
- Both are snapshots of a tree under active modification; either could be stale within seconds again.

NEUROMESH_STATUS: {"outcome":"success","confidence":0.88}
