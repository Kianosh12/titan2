# task_analysis_2 — Why a client-supplied idempotency key stops a retried POST /charges from creating a second charge

Upstream `task_analysis_1` [evidence: evd_task_analysis_1_1_self] is unverified; this version keeps its
mechanism and adds one case no earlier version tested — a first attempt that **fails** must not occupy
the key.

The server binds the key to the first attempt's outcome — charge id, status, response body — inside the
same atomic write that creates the charge, under a uniqueness constraint, so by the time a retry can
arrive the key is already occupied. The retry's insert loses to that constraint and the handler must
return the stored outcome without calling the processor, so the request replays a decision instead of
making one. Only a *committed* attempt occupies the key, so a first attempt that failed leaves it free
and the retry executes normally, while a committed one replays — provided the conflict is caught and the
stored response returned rather than surfaced as an error, and provided the binding also records a
fingerprint of the request body so an identical retry replays and a changed payload under the same key
is refused. Hence a genuine retry answers byte-identically with the original id instead of a fresh 201.

**The single observable fact: the processor sees exactly one authorisation attempt for that key** — its
request log or attempt counter reads **1** across both client calls, with **2** as the falsifier.
Returned-id equality alone is insufficient: "same charge id" plus one charge row proves the caller was
not *billed* twice, and would still hold if a buggy implementation had called the processor twice and
then returned the first id — only the downstream-side count proves deduplication rather than execution.

Evidence. The payment API itself is not in this tree, so that behaviour is mechanism-level and
unmeasured; the analogue is measured, with a counting `MemoryPort`, and every probe was temporary and
deleted. `src/memory/fabric.ts:264-266` computes a content digest, looks up by `(memory_id, digest)` and
returns `{ status: 'duplicate', record: existing }` **before** any write. Three measured cases:

| case | observed |
|---|---|
| sequential replay (identical body) | `first=created second=duplicate appends=1->1` — no additional mutation |
| two concurrent identical captures | `["created","rejected"] appends=2 revisions=1` — one record, but the loser gets a conflict, not the stored response |
| failed first attempt, then a valid retry | `firstAttempt=threw retry=created appends=1 revisions=1` — the key was not poisoned |

`tests/phase7-final-verification.test.ts` ("replays an identical capture without a new revision or a
rewrite") passes. No repository test was modified.

NEUROMESH_STATUS: {"outcome":"success","confidence":0.88}
