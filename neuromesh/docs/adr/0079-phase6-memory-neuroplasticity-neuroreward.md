# ADR 0079 — Phase 6 unified memory, guarded learning and reversible plasticity

- Status: accepted
- Date: 2026-12-06
- Scope: `neuromesh/src/memory/` (additive over accepted M2.6 `src/learning/`)

## Context

M2.6 already ships knowledge tiers, validation, retrieval, reward aggregation, the
anti-manipulation flags, the plasticity controller and the durable learning store, and it is accepted. Phase 6
needs a coherent memory lifecycle (five categories, twelve stages), retrieval that separates relevance from
truth, bounded consolidation, forgetting/archival/expiry with distinct semantics, wider adversarial guards,
scoped cross-brain sharing and a bridge that feeds only validated lessons into the accepted Phase 5 planner —
without a second memory engine, reward engine or learning engine.

## Decision

1. `MemoryRecordV1` keeps two independent axes: `stage` (pipeline position, forward-only among the twelve
   documented stages) and `lifecycle` (what the record is: observation, hypothesis, candidate, validated,
   superseded, rejected, archived). `validated` requires a validation record; storage, retrieval and usage never
   set it.
2. Capture is a revisioned append with CAS. Only the same record id with identical content is a capture-time
   duplicate; two brains observing the same thing stay two records, because corroboration and merge are
   consolidation decisions.
3. Validation is promotion: a non-owner validator, citing evidence that is a subset of the record's own evidence,
   with at least the policy minimum of independent sources. Confidence is capped for unvalidated records.
4. Removal has three different meanings, all auditable: `supersede` (forward link, evidence kept), `archive`
   (retained, out of retrieval), `expire` (TTL only, evidence kept, never reactivated by recovery). `forget` is
   governed deletion by the owner or the central brain and writes a tombstone carrying the last revision and
   content digest.
5. Retrieval rank is relevance times an effective priority that decays with age; priority never moves a record's
   lifecycle, validation or confidence. Strategies are replaceable versioned scorers with bounded output.
6. Consolidation only proposes (`derive_knowledge`, `merge_duplicates`, `conflict`, `outdated`). Derived records
   are born `candidate` with source links and capped confidence; apply is idempotent per token and resumable from
   a checkpoint.
7. The integrity guard extends M2.6: forged provenance, duplicate evidence digests, one-sided citation of a known
   contradiction, confidence above the evidence and task substitution are flagged and the claim is unusable.
   Evaluation, reward and evidence policy join the protected adaptation targets.
8. Sharing is scope-first: owner-only publication, team scope needs team ids, global scope needs `validated`.
   Synchronization reports both sides of every conflict and links them; nothing is merged or overwritten.
9. Learning quality is measured only where measurable (retrieval precision/recall over a labelled set,
   before/after metric deltas). Comparisons are labelled synthetic unless the caller supplies real measurements,
   and no intelligence or performance claim is derived from a score.
10. `ValidatedLessons` implements the Phase 5 synchronous `LearningSignalPort` over preloaded records and returns
    only `validated` lessons; candidates stay inspectable but out of planning.

## Consequences

- One memory store, one reward engine, one plasticity controller, one learning engine: Phase 6 adds a layer, not
  a parallel stack.
- Durable recovery restores the persisted revision as-is; expired or superseded records stay so.
- Known limits: the local port is in-process; the D1-backed learning store is the only durable adapter exercised;
  consolidation is a bounded scan, not a background worker; no CPU, latency or capacity figure is claimed.

## Alternatives rejected

- A second memory engine keyed on M2.6 `KnowledgeRecord` (duplicate lifecycle, divergent trust rules).
- Dedupe at capture across owners (suppresses corroboration evidence and makes merges invisible).
- Majority voting across brains in sync (treats correlated agreement as validation).
- Archiving merged duplicates on top of superseding them (two removal semantics for one event, hides audit trail).
- Treating retrieval rank or usage count as confidence (rewards popularity, lets repetition manufacture trust).

Full log: `research/architecture-decisions.md` AD-79…AD-86. Acceptance: `research/phase6-acceptance-report.md`.

## Addendum (2026-12-07)

- Durable memory is no longer in-process only: `src/memory/durable.ts` implements `MemoryPort` on D1 (append-only
  revisions with compare-and-swap, per-row canonical digest verified on read, fail-closed `recovery_rejected` on
  mismatch, tombstone-aware listing).
- Plasticity experiments are guard-aware: a guard dimension whose mean drops beyond the tolerance frozen at
  experiment start forces `verdict = 'regressed'`, so a target gain can no longer activate a change that harms
  reliability or safety. The tolerance mirrors the reward policy's `guard_tolerance`.
- Retrieval and capture cost are measured (not claimed) at 100 and 1000 records (0.05/0.04 ms mean capture,
  1.6/5.2 ms retrieval); D1 round-trip, multi-colo and consolidation scheduling remain unmeasured.
