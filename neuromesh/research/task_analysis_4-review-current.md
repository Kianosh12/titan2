# task_analysis_4 — Review of the idempotency analysis (`task_analysis_1`, current version)

Reviewed `art_task_analysis_1_ba944ed03966` [evidence: evd_task_analysis_1_1_self], marked unverified.
This pass adds a case none of the earlier reviews ran: a replay **after** the stored record was
validated to a new revision.

**Verdict: MEETS the acceptance criteria.** Every required element is present, and each measurement it
quotes reproduces; the deduction survives one more state change than the artifact claims to have tested.

## 1. Criteria
| # | Criterion | Result |
|---|---|---|
| C1 | Explanation **≤4 sentences** | **PASS** — re-counted programmatically: exactly 4 |
| C2 | Names the single observable fact proving deduplicated rather than executed again | **PASS** — processor authorisation count for the key at 1, falsifier 2, with the returned-id counterexample spelled out |
| C3 | Names the key and states the first response is replayed | **PASS** — key bound to id/status/body in the same atomic write; "replays a decision instead of making one" |
| C4 | No invented sources | **PASS** — `fabric.ts:264-266` reproduce verbatim; `phase7-final-verification.test.ts` name-filtered run passes (1 passed, 5 skipped) |

## 2. Coverage of the cited measurements, plus one new case
| Case | Observed |
|---|---|
| sequential replay (artifact quotes `appends=1->1`) | reproduces — zero additional mutations |
| concurrent identical captures (artifact quotes `["created","rejected"] appends=2 revisions=1`) | reproduces — one record; loser gets a conflict, not the stored response |
| **new:** replay after the record was validated to revision 2 | `first=created revAfterValidate=2 replayAfterValidation=duplicate appends=2 revisions=2` — the digest lookup still matches the original content, so deduplication survives a revision bump; the replay adds no write |

That last case matters because the artifact's sentence three implies the replay depends on the stored
outcome still being the original; the analogue shows it holds even when the record has since moved to a
validated revision.

## 3. Residual gaps (not acceptance failures)
- The **failed-first-attempt** case is still not discussed. The analogue is correct — an attempt that
  throws before committing leaves the key free (`firstAttempt=threw retry=created appends=1
  revisions=1`) — but as written the explanation can be read as "the key blocks any second attempt",
  which would be wrong for a charge that failed.
- The changed-payload rejection is asserted in prose without a quoted observation, so it remains the one
  evidence claim a reader cannot verify from the artifact alone.

## 4. Judgement
Accept on the criteria as written. The two residual gaps are completeness issues for a production
reader, not defects in what the artifact claims.

NEUROMESH_STATUS: {"outcome":"success","confidence":0.88}
