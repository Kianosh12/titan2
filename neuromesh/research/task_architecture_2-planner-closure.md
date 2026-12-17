# task_architecture_2 — Planner closure review of the lifecycle stage-accounting patch

Both upstream artifacts (`evd_task_architecture_1_1_self`, `evd_task_verification_1_1_self`) are
unverified, so every statement below was re-checked against the tree at 18:45: file unchanged at
18:42:10, `lifecycle-stage-integrity` **4 passed**.

- **Result shape: satisfied for every premature exit.** The three named exits are each pinned by a test asserting the full ordered list, and my nine-exit sweep on this file returned 15 records in `LIFECYCLE_STAGES` order with `missing=[]` throughout — both clauses ("one outcome per stage … in this order", "never omitted") hold.
- **Corrections to the brief:** the suite is **4 passed**, not 3; the contract text is at `contracts.ts:21-24`, not `:20-23`; and the patch is **four** edits, the terminal cancellation guard at `lifecycle.ts:535-546` having landed at 18:42:10.
- **Cancellation must still record committed work — yes, and it measurably does.** A late cancellation returns `status=cancelled` *with* `execution` (3 tasks), `evaluation=accepted` and 6 evidence ids attached (`collaboration=null` because no collaborative plan was supplied); dropping those to simplify the branch would break `lifecycle.ts:15`.
- **A skipped stage is not contract-equivalent to an omitted one.** `skipped` carries status, detail, timestamp and an audit entry, so the stage stays representable; omission is unrepresentable, which is exactly what the two off-by-one defects produced.
- **A regression gate should assert first** `result.stages.map(s => s.stage)` deep-equals `[...LIFECYCLE_STAGES]` on every exit — the single line that catches index drift — before per-stage statuses, then `status`/`error.code`; asserting the terminal status first would let an omitted stage pass.
- **Residual for closure:** the terminal guard fixes the label, not the effects — cancellation observed there yields `status=cancelled` while `memory_ids=["mry_late"]`, `memory_capture=ok` and the record is stored.

NEUROMESH_STATUS: {"outcome":"success","confidence":0.9}
