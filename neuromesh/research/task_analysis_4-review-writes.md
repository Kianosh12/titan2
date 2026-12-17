# task_analysis_4 — Review of the idempotency analysis (`task_analysis_1`, three-sentence version)

Reviewed `art_task_analysis_1_f8b291a34337` [evidence: evd_task_analysis_1_1_self], marked unverified.
This pass tests a claim earlier reviews took on trust — what the "fingerprint of the payload" actually
covers — and finds it narrower than the artifact says.

**Verdict: MEETS the acceptance criteria**, with one supporting claim that needs narrowing.

## 1. Criteria
| # | Criterion | Result |
|---|---|---|
| C1 | Explanation **≤3 sentences** | **PASS** — counted programmatically: exactly 3 |
| C2 | Names the idempotency key | **PASS** — "the row carrying the client's idempotency key … uniqueness constraint on that key" |
| C3 | States the first response is replayed | **PASS** — "returns the stored result of the first attempt instead of performing the write again" |
| C4 | Names the one observation proving no duplicate | **PASS** — committed writes for the key at 1, falsifier 2, returned-id proxy rejected |
| C5 | No invented sources | **PASS** — `fabric.ts:264-266` and `:275-278` reproduce verbatim |

## 2. New measurement — the fingerprint is partial, and it normalises
`memoryContentDigest` (`contracts.ts:156-166`) hashes exactly four fields,
`category|normalizeStatement(subject)|normalizeStatement(statement)|sorted·deduped evidence_ids`, and
`normalizeStatement` collapses whitespace. Measured consequences:

| payload change under the same key | observed |
|---|---|
| `evidence_ids` reordered | `duplicate` — replay, one record |
| trailing space in `statement` | `duplicate` — replay, one record |
| **`confidence` 0.7→0.95 and different provenance** | `duplicate`, `rev=1`, stored `confidence` unchanged at the first attempt's value |

So the analogue's own behaviour is narrower and wider than the artifact's sentence two: narrower, because
only those four fields constitute "the payload" — a change to confidence, uncertainty or provenance is
**silently swallowed** (the retry replays the first result, the client's new values vanish) rather than
"refused"; wider, because benign client-side variation still replays correctly instead of erroring.

## 3. What still holds
"Retried write is safe" is unaffected — every case above ends with `rev=1`, one stored record, one
committed write; the observation in C4 remains the correct proof, and the race case
(`["created","rejected"] attempts=2 created=1 conflict=1 rev=1`) confirms that attempts, not committed
writes, are the wrong metric.

## 4. Residual gaps
- The **in-flight window** is still not shown: at `:275-278` a lost race throws `revision_conflict`, so
  the retry gets an error — no duplicate, but not a replay.
- The three quoted rows are sequential; none exercises the conflict path that the caveats depend on.

## 5. Judgement
Accept on the criteria as written. Recommended correction, not a blocker: say the binding fingerprints the
*content* fields only, so a retry differing in confidence or provenance is treated as a duplicate rather
than a conflict.

NEUROMESH_STATUS: {"outcome":"success","confidence":0.88}
