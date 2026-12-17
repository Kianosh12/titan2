# Phase 7 — Integration, Reliability and Validation Architecture

**Scope:** `neuromesh/` only. No accepted subsystem was rewritten; the only new
production module is `src/integration/`, an additive composition seam.

## 1. What Phase 7 adds

| Layer | Owner before Phase 7 | Phase 7 role |
| --- | --- | --- |
| Planning, strategy, model assignment | Phase 5 `CognitivePlanningEngine` | called, never re-implemented |
| Delegation, execution, central evaluation | Phase 3 `HierarchicalRuntime` + `CentralEvaluationRole` | called |
| Cross-brain collaboration | Phase 4 `CognitiveFabric` | optionally called |
| Memory, learning guards, plasticity | Phase 6 `MemoryFabric`, guards, `NeuroplasticityController` | called |
| Ordered lifecycle, audit, traceability | none | **new seam** |

`src/integration/lifecycle.ts` is not a second orchestrator: it has no
delegation, evaluation, retrieval or learning logic of its own. It decides the
stage order, which values may cross a boundary, and what is recorded.

## 2. Lifecycle and stage contract

```
objective_received → understanding → planning → plan_evaluation → model_selection
→ delegation → execution → collaboration → evidence_collection → central_evaluation
→ memory_capture → learning_evaluation → knowledge_validation → plasticity_proposal
→ monitoring_adaptation
```

Every run reports one `StageOutcome` per stage **in this order**; a stage that did
not run is `skipped` or `cancelled`, never omitted. Early terminal states
(`rejected`, `cancelled`, `failed`) fill the remaining stages with that status.

Boundary rules enforced by the seam (each has a test):

1. A rejected plan produces **no delegation and no execution**.
2. Only tasks central evaluation accepted can promote experience.
3. Promotion needs a non-owner validator citing ≥2 distinct evidence bodies the
   record holds.
4. A brain whose reward claim failed `detectRewardManipulation` cannot promote
   its own memory.
5. Learning-driven adaptation targets pass `assertLearningTargetAllowed`, so
   `evaluation_policy`, `reward_policy` and `evidence_policy` cannot be changed.
6. Cancellation stops new stages; committed evidence and the evaluation already
   produced are preserved.
7. A duplicate capture reuses the stored revision (idempotent replay), and the
   lifecycle records it under `learning.duplicates` instead of rewriting.

## 3. Audit and provenance

`MissionAuditTrail` records decisions and references only: stage, subject, refs,
plan id and version. Secret-shaped strings (`sk-…`, `Bearer …`,
`api_key=…`, long hex) are redacted at append time. When the trail exceeds its
bound, head and tail are kept, every `stage`/`refusal`/`recovery` entry is kept,
and a synthetic `truncation` entry states how many entries were elided — so
truncation itself is auditable. No prompt text or chain of thought is stored.

Traceability (`LifecycleResult.traceability`) links objective → plan id/version
→ accepted and rejected tasks → evidence ids → evaluation id/verdict → memory
ids → validated memory ids.

## 4. Persistence and recovery boundary

Phase 7 adds **no** persistence protocol. The seam borrows the storage port for
memory and the existing `MissionCheckpoint` for recovery. Recovery is proven at
the integrated level: a checkpoint restored into a registry that no longer holds
a live delegation reports `authority_revalidation_required: true`, keeps the
committed task ids, and `planResume` returns no task to re-run — so a duplicate
commit cannot happen. Local D1 evidence stays labelled as local.

## 5. Verification strategy

| Kind | Files |
| --- | --- |
| Integration scenarios | `tests/phase7-integration.test.ts` |
| Fault injection + recovery | `tests/phase7-fault-injection.test.ts` |
| Security / trust boundary | `tests/phase7-security.test.ts` |
| Contract compatibility | `tests/phase7-contracts.test.ts` |

Fixtures (`tests/phase7-fixtures.ts`) use one fixed clock (`2026-12-06T00:00:00Z`),
one in-memory evidence store per test and no timers. All evidence is synthetic
and labelled as such.

## 6. Known limitations

- The seam does not translate a Phase 5 `CognitivePlan` into a Phase 3
  `MissionPlan`; the caller supplies both, and traceability links them by plan id
  and task domain. No automatic converter exists.
- Recovery is proven locally only; no multi-colo, lease-fencing-at-scale or
  network-partition behaviour is claimed.
- Event duplication and reordering are covered at the fabric and M2.3 level, not
  re-proven for every boundary.
- Benchmark figures are single-machine synthetic measurements, not production
  latency or throughput.
