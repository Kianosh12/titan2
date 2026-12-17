# task_analysis_1 — Why an idempotency key makes a retried write safe

The key is recorded **with** the effect: the row carrying the client's idempotency key is committed in the
same atomic write that produces the change, under a uniqueness constraint on that key, so the key exists
if and only if the effect does. A retry re-presents the same key, its insert loses to the constraint, and
the handler returns the stored result of the first attempt instead of performing the write again —
provided the key is matched together with a fingerprint of the payload, so an identical retry replays
while a changed payload under the same key is refused rather than silently applied, and provided only a
committed attempt occupies the key, so a first attempt that failed leaves it free and its retry executes.
Hence the second request is answered from the first attempt's stored outcome rather than by doing the
work twice.

**The one observation that proves it: the number of committed writes for that key reads 1 across both
requests** — one stored row, or one authorisation call at the processor — with **2** as the falsifier.
The returned id is not that observation: "same id, one row" also holds for a buggy handler that did the
write twice and then returned the first result, so only the committed-write count separates
deduplication from re-execution. (A *rejected* insert is not a write: it increments attempts but leaves
the row count at 1.)

Evidence, measured on the closest analogue in this tree, `src/memory/fabric.ts:264-266` — content digest →
`#findByDigest` → `if (existing) return { status: 'duplicate', record: existing }` before any write — with
a write-counting port; probes were temporary and deleted, no repository test modified:

| case | observation |
|---|---|
| identical retry | `first=created retry=duplicate writes=1->1 sameId=true rev=1` |
| same key, changed body | `threw` (refused: "already exists at another revision"), `rev=1` — no second record |
| failed first attempt, then retry | `first=threw retry=created writes=1` — the key was not poisoned |

`tests/phase7-final-verification.test.ts` ("replays an identical capture without a new revision or a
rewrite") passes. The payment semantics above are mechanism-level: no charges endpoint exists in this
tree, so that part is argued from the analogue, not measured. Explanation verified at exactly 3 sentences.

NEUROMESH_STATUS: {"outcome":"success","confidence":0.88}
