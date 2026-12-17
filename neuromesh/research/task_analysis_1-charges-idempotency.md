# task_analysis_1 — Why a client-supplied idempotency key stops a retried POST /charges from double-charging

The server records the key in the same atomic step as the charge, under a uniqueness constraint, so
the first request's key and its outcome (charge id, status, response body) are bound together before
the client can ever retry. When the retry arrives with that key, the insert loses to the constraint
already satisfied, and the handler returns the *stored* outcome instead of invoking the payment
processor again — so the second request replays a decision rather than making one. The safety lasts
only as long as the key's binding is written transactionally with the charge and scoped to the
account: a key stored after the charge, or a key compared without its request fingerprint, leaves a
window where two requests both proceed and the retry becomes a real second charge. This is why the
response to a replay is byte-identical to the original (same charge id, same status) rather than a
fresh 201 with a new id.

**The single observable fact:** exactly one charge exists for that key — the retry returns the
**same charge id** as the first call — and for any key where a second charge appears, the returned id
differs, which is the falsifier.

No repository artefact or test was used for this item: the payment API described is not in this tree,
so the analysis is mechanism-level and the observation above is what to log, not something I measured
here. The analogous, measured in-tree case is the duplicate-capture path
(`src/memory/fabric.ts:266` returns `{ status: 'duplicate', record: existing }`, revision unchanged),
which shows the same shape: replay returns the stored record and the stored version does not advance.

NEUROMESH_STATUS: {"outcome":"success","confidence":0.8}
