# task_analysis_1 — Why a client-supplied idempotency key stops a retried POST /charges from creating a second charge

The server binds the key to the first attempt's outcome — charge id, status, response body — inside the
same atomic write that creates the charge, under a uniqueness constraint, so by the time a retry can
arrive the key is already occupied. The retry's insert loses to that constraint and the handler must
return the stored outcome without calling the processor, so the request replays a decision instead of
making one. That replay only happens if the conflict is caught and the stored response returned —
otherwise the retry is refused with an error, which still creates no second charge but is not
idempotent from the caller's point of view — and the binding must additionally include a fingerprint of
the request body, so an identical retry replays while a changed payload under the same key is rejected
rather than silently written. Hence a genuine retry answers byte-identically with the original id
instead of a fresh 201.

**The single observable fact: the processor sees exactly one authorisation attempt for that key** — its
request log or attempt counter reads **1** across both client calls, with **2** as the falsifier.
Returned-id equality alone is insufficient: "same charge id" plus one charge row proves the caller was
not *billed* twice, and would still hold if a buggy implementation had called the processor twice and
then returned the first id — only the downstream-side count proves deduplication rather than execution.

Evidence. No charges endpoint exists in this tree, so the payment behaviour above is mechanism-level and
unmeasured; the analogue is measured. `src/memory/fabric.ts:264-266` computes a content digest, looks
the record up by `(memory_id, digest)` and returns `{ status: 'duplicate', record: existing }` **before**
any write. Re-run for this task with a counting port: sequential replay gave
`first=created second=duplicate appends=1->1` (no additional mutation), while two **concurrent**
identical captures gave `["created","rejected"] appends=2 revisions=1` — one record either way, but the
loser receives a conflict rather than the stored response, exactly the caveat in sentence three.
`tests/phase7-final-verification.test.ts` ("replays an identical capture without a new revision or a
rewrite") passes. Probes were temporary and deleted; no repository test was modified.

NEUROMESH_STATUS: {"outcome":"success","confidence":0.88}
