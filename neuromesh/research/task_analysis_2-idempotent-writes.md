# task_analysis_2 — Why an idempotency key makes a retried write safe

Upstream `task_analysis_1` [evidence: evd_task_analysis_1_1_self] is unverified; this version keeps its
mechanism and corrects one metric in its evidence: an *attempted* append is not a *committed* write, and
the in-flight case shows the two differ.

The key is committed **with** the effect — the row carrying the client's idempotency key lands in the
same atomic write that produces the change, under a uniqueness constraint, so the key exists if and only
if the effect does. A retry re-presents that key, its insert loses to the constraint, and the handler
returns the stored result of the first attempt instead of doing the work again — which needs three things
to hold: the key must be matched together with a fingerprint of the payload (else a changed payload
diverges from the stored result), only a committed attempt may occupy the key (else a failed first
attempt blocks its own retry), and the conflict must be caught and turned into the stored response (else
the retry is refused with an error — still no duplicate, but not a replay). Hence the second request is
answered from the first attempt's stored outcome rather than by performing the write twice.

**The one observation that proves it: the count of committed writes for that key reads 1 across both
requests** — one stored row, or one authorisation call at the processor — with **2** as the falsifier.
Attempts are *not* the metric: a rejected insert increments the attempt count while leaving the row count
at 1, which is exactly what happens when the retry is genuinely in flight. Nor is the returned id: "same
id, one row" also holds for a handler that did the write twice and then returned the first result.

Evidence, measured on the closest analogue — `src/memory/fabric.ts:264-266` (digest → `#findByDigest` →
`if (existing) return { status: 'duplicate', record: existing }`, before any write) and `:275` plus
`InMemoryMemoryPort.append` `:100-106`, which returns `'revision_conflict'` **without storing** when the
expected revision does not match. Probes were temporary and deleted; no repository test was modified.

| case | observation |
|---|---|
| identical retry | `first=created retry=duplicate writes=1->1 sameId=true rev=1` |
| same key, changed body | refused ("already exists at another revision"), `rev=1` — no second record |
| failed first attempt, then retry | `first=threw retry=created writes=1` — the key was not poisoned |
| **in-flight retry** (two concurrent identical writes) | `["created","rejected"] attempts=2 created=1 conflict=1 rev=1` — one stored row, and the loser surfaces the conflict instead of the stored result |

The last row is why the metric matters: counting appends would have reported 2 writes and looked like a
duplication failure, whereas the committed count is 1 and the store holds one revision.

`tests/phase7-final-verification.test.ts` ("replays an identical capture without a new revision or a
rewrite") passes. Payment-facing semantics are mechanism-level only: no charges endpoint exists in this
tree, so that part is argued from the analogue, not measured. Explanation verified at exactly 3 sentences.

NEUROMESH_STATUS: {"outcome":"success","confidence":0.88}
