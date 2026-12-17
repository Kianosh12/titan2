# Phase 6 — Acceptance report

- Date: 2026-12-06
- Scope: `neuromesh/` only
- Verdict: **ACCEPT Phase 6** on the evidence below, with the limits named in §7.

## 1. Implemented

New additive module `src/memory/` (8 files, exported as `memory` from `src/index.ts`):

| File | Content |
|---|---|
| `contracts.ts` | `MemoryRecordV1` (stage × lifecycle), five categories, twelve stages, scope/share, tombstone, policy, digest, validator |
| `fabric.ts` | `MemoryPort` + `InMemoryMemoryPort`, `MemoryFabric` (capture, evaluate, reconcile, link, supersede, expire, archive, reject, forget, touch, setShare) |
| `retrieval.ts` | seven versioned strategies, effective priority decay, contradiction groups, bounded search |
| `consolidation.ts` | four proposal kinds, idempotent apply, checkpoint/resume |
| `guards.ts` | five manipulation flags, versioned integrity policy, protected-target assertion |
| `sharing.ts` | owner-only publish, team/global policy, visibility, contradiction-preserving sync |
| `quality.ts` | retrieval precision/recall, before/after metric deltas, explicit synthetic label |
| `planning-bridge.ts` | `ValidatedLessons` implementing the Phase 5 `LearningSignalPort` |

Also: `docs/adr/0079-phase6-memory-neuroplasticity-neuroreward.md`, AD-79…AD-86 in
`research/architecture-decisions.md`, and `research/phase6-memory-neuroplasticity-neuroreward-architecture.md`.

Nothing in `src/learning/`, `src/durable/`, `src/planning/`, `src/hierarchy/`, `src/mesh/`, `src/collaboration/`
was modified; no historical report or baseline evidence was edited.

## 2. Tested (new Phase 6 suite)

`tests/phase6-memory.test.ts` — 33 tests, all passing, covering the required scenarios:

- **A** capture with provenance and digest; **B** storage/use never validates (confidence capped, 5 touches);
- **C** five categories, working memory hidden from other brains; **D** retrieval relevance vs truth before/after
  evaluation; **E** contradictions accessible and grouped;
- **F** consolidation derives a candidate with evidence union and source links; **G** duplicates neither bump
  confidence nor create revisions, merge supersedes with evidence kept;
- **H** superseded ≠ archived ≠ deleted; **I** expiry survives a fabric rebuilt over the same port; **J** priority
  decay reaches the floor while revisions keep evidence;
- **K** integrity policy replaceable and versioned; **L** self-reported success insufficient; **M** owner,
  under-powered and forged validation refused; **N** failure yields a hypothesis lesson outside planning;
  **O** evaluation/reward/evidence policy protected;
- **P** M2.6 plasticity proposal → experiment → validate → activate → rollback (no second engine);
- **Q** foreign publication refused; **R** brain-scoped memory invisible to another brain; **S** sharing keeps
  owner/provenance, global needs validation; **T** sync reports both sides and links them;
- **U** checkpoint resume does not duplicate commits (same token → `already_applied`); **V** stale revision
  conflicts; **W** lessons are domain-scoped; **X** a validated lesson changes the Phase 5 strategy decision and
  appears in the decision trace with its evidence; **Y** M2.6 still refuses producer self-validation;
- **Z** malformed memory, empty provenance, forged evidence, duplicate digests, one-sided citation;
- extras: precision/recall measurement, bounded results with strategy versions, governed deletion tombstone,
  stable digest.

## 3. Verified on the final tree

Commands run against the tree as it stands:

| Check | Result |
|---|---|
| `npx tsc --noEmit` | exit 0 |
| `npx vitest run` | 53 files, 541 tests passed (exit 0) |
| `node tests/d1-spike/run-d1-spike.mjs` | 68 passed, 0 failed (exit 0) |
| D1 suites inside the full run | durable-d1 (3), mesh-d1 (2), learning-d1 (6) all green |

The full run includes baseline, isolation, authority, hierarchy, collaboration, planning, learning and
adversarial suites from Phases 1–5 and M2.0–M2.6; none regressed.

**Regenerated evidence:** `spike/d1/last-run.json` is rewritten by the D1 spike on every run; it is current-evidence
output, not archived baseline. No historical evidence file was edited.

## 4. Real operational evidence

None. Every measurement in this phase is deterministic and synthetic; §3 checks are local process/D1-worker runs.

## 5. Synthetic evidence (explicit)

- All Phase 6 fixtures are synthetic (`tests/phase6-fixtures.ts`, `tests/learning-fixtures.ts`,
  `tests/phase5-fixtures.ts`); provenance is labelled `generated`.
- `compareLearningOutcomes` labels its output `synthetic: true` and states that a single sample is not evidence
  of durable improvement.

## 6. Scope isolation

- `git status` at the repository root was inspected only for the `neuromesh/` boundary; `neuromesh/` is untracked
  at the root, so per-file ownership was checked by path and modification time.
- No file under `agent-ui/` or `freellmapi/` was opened, run or modified; the four forbidden paths were not
  touched, not even read.
- Only additive exports were added to `src/index.ts` (`export * as memory`).

## 7. Unverified and known limitations

- **Durability of memory records:** the D1 learning adapter is exercised, but no D1 memory table exists; the
  Phase 6 port ships in process memory only. A D1 `MemoryPort` is not implemented.
- **Performance:** no CPU, latency, throughput, memory-capacity or multi-colo measurement was made; none is
  claimed.
- **Consolidation scheduling:** bounded on-demand scan only; no background worker, no retention job.
- **Capacity:** `max_records` is a hard stop (`limit_exceeded`), not an eviction policy.
- **Reward measurement:** no operational outcome dataset; quality figures are fixture-based.
- **Intelligence claim:** none. Retrieval precision and lesson reuse are measured; general improvement is not
  established.

### 7.1 Addendum (2026-12-07 — durable port, guard-aware experiments, measured performance)

Three limitations above are now closed, with the checks named:

- **Durability:** `src/memory/durable.ts` adds `D1MemoryPort` over two append-only tables
  (`phase6_memory_records`, `phase6_memory_tombstones`). Revisions are a compare-and-swap on the current maximum
  revision, every row stores a SHA-256 digest over the canonical record, and a row whose digest no longer matches
  is refused with `recovery_rejected` rather than served. `tests/memory-d1.test.ts` runs the real local D1 binding
  (`tests/d1-memory/`): capture persistence, idempotent re-capture, stale-revision refusal, worker-restart
  recovery, tombstone hiding and digest-corruption refusal — 7 passed.
- **Guard regressions:** experiments now accept per-sample guard readings (`ExperimentSample.guards`). The
  tolerance is frozen at `startExperiment` (`LOCAL_EXPERIMENT_DESIGN.guard_tolerance`, mirroring the reward
  policy's 0.1). A guard mean that falls more than the tolerance below baseline forces the verdict `regressed`
  even when the target improved, so the adaptation is rejected and cannot activate. `tests/learning-plasticity-guards.test.ts`
  covers collapse, tolerance edge, absent guards and one-sided readings — 5 passed.
- **Performance:** `tests/phase6-memory-performance.test.ts` measures the in-memory port at 100 and 1000 records
  and fails if capture exceeds 10 ms/record mean, retrieval 500 ms, listing 250 ms, or growth is worse than
  linear. Measured on this machine: 0.05 ms and 0.04 ms mean capture; retrieval 1.6 ms and 5.2 ms. These are
  single-machine in-process numbers, not colo or D1 round-trip figures.

Still unmeasured: D1 round-trip latency under load, multi-colo behaviour, consolidation scheduling, eviction
policy.

## 8. Recommendation

**ACCEPT Phase 6.** All acceptance criteria in the mission are met on the final tree, with the limitations above
recorded rather than hidden. Phase 7 was not started; no commit, push, deployment, remote D1 or production
credential was used.
