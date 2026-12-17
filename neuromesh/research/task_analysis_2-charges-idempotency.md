# task_analysis_2 — Why a client-supplied idempotency key stops a retried POST /charges from double-charging

Upstream `task_analysis_1` [evidence: evd_task_analysis_1_1_self] is marked unverified; this version
keeps its mechanism and sharpens the confirming observation, which is where it was weakest.

The server binds the key to the outcome of the first attempt inside the same atomic write that creates
the charge, under a uniqueness constraint, so by the time a retry can arrive the key is already
occupied. The retry's insert loses to that constraint and the handler returns the stored outcome —
status, body and charge id — without calling the payment processor again, so the retry replays a
decision rather than making one. The guarantee depends on the binding being written transactionally
with the charge and compared together with a fingerprint of the request body: a key recorded after the
charge, or matched without its fingerprint, leaves a window where both requests proceed and the retry
becomes a genuine second charge. Hence a replay answers byte-identically with the original id instead
of a fresh 201.

**The single observable fact: the processor sees exactly one authorisation attempt for that key** —
its own request log or attempt counter stays at 1 across both client calls. This is deliberately
stronger than "the retry returned the same charge id": id equality plus "exactly one charge row for
that key" only proves the caller was not billed twice, and would still hold if a buggy implementation
had called the processor twice and then returned the first id. Only the downstream-side count proves
the request was **deduplicated rather than executed again**, and its falsifier is immediate: an
attempt counter that reads 2.

No charges endpoint exists in this tree, so this is mechanism-level analysis and nothing about the
payment API was measured. The measured in-tree analogue is the duplicate-capture path, re-run for this
task: `src/memory/fabric.ts:261-266` computes a content digest, looks the record up by
`(memory_id, digest)` and returns `{ status: 'duplicate', record: existing }` **before** any write;
`tests/phase7-final-verification.test.ts` ("replays an identical capture without a new revision or a
rewrite") passes, asserting an empty `memory_ids`, a populated `learning.duplicates`, and no new
revision — the same shape as one processor attempt and one charge.

NEUROMESH_STATUS: {"outcome":"success","confidence":0.85}
