# task_analysis_1 — Why an idempotency key makes a retried write safe

An idempotency key lets the receiver recognise a retry as the *same* logical write rather than a new
one, so re-delivery is collapsed onto the original outcome instead of applied a second time. Because
the key is stored together with the result of the first attempt, a retry returns that stored result
(the same record id and version) rather than performing the mutation again, which makes the operation
safe to repeat any number of times. This is why the key must be supplied by the caller and persisted
atomically with the effect: if the key were generated at the server per request, or recorded after the
write rather than with it, the retry would still be a second, unkeyed write.

**The one observation that proves the retry did not duplicate the write:** the stored revision (or row
count) is *unchanged* across the retry and the second response carries the original identifier — no
new revision, no second id. In this tree, `src/memory/fabric.ts:266` returns
`{ status: 'duplicate', record: existing }` for a replayed identical capture, and
`tests/phase7-final-verification.test.ts` ("replays an identical capture without a new revision or a
rewrite") asserts exactly that: `memory_ids` empty on the second run, `learning.duplicates` set, and
`revisions()` still two entries with the same revision — I ran that test to confirm it passes.

NEUROMESH_STATUS: {"outcome":"success","confidence":0.85}
