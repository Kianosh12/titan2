# task_implementation_2 — Phase 7 seam defects: corrections, patches and per-defect regression evidence

Depends on `task_implementation_1`. That upstream artifact arrived as `art_task_implementation_1_1e48c7b5bfc0`,
marked **unverified / acceptance pending**, and its propagated content is a progress line
("All three tests fail on the reconstructed pre-fix tree…"), not a deliverable. I relied on it only
as provenance that the work exists [evidence: evd_task_implementation_1_1_self]; **every number and
test result below was re-observed by me in this session**, including a per-defect isolation matrix
that the upstream artifact does not contain.

File under change: `neuromesh/src/integration/lifecycle.ts` (636 lines pre-fix → 654 post-fix).
All tests were run in an isolated copy (`/tmp/before/neuromesh`, `rsync` of the repo with
`node_modules` symlinked), never on the shared tree.

---

## 1. Contract violated

`neuromesh/src/integration/contracts.ts:21-24`:

```ts
/**
 * The documented lifecycle order. A run reports one outcome per stage, always
 * in this order; a stage that did not run is reported `skipped`, never omitted.
 */
```

`neuromesh/src/integration/contracts.ts:185`:

```ts
export type LifecycleStatus = 'completed' | 'rejected' | 'cancelled' | 'failed';
```

Stage indices (0-based) that the fixes depend on:

```
5 delegation     6 execution      7 collaboration    9 central_evaluation
10 memory_capture      11 learning_evaluation       14 monitoring_adaptation
```

`skipTo(from, status, detail)` records `LIFECYCLE_STAGES[from … end]` (`lifecycle.ts:125-129`), so
`from` must be the index of the **first stage that did not run**. Both failure paths passed the
index *after* that stage.

---

## 2. Patch — defect 1: `execution` omitted on delegation failure

```diff
--- a/neuromesh/src/integration/lifecycle.ts
+++ b/neuromesh/src/integration/lifecycle.ts
@@ -277,7 +277,7 @@
       evidenceIds.push(...execution.evidence_ids);
     } catch (failure) {
       record('delegation', 'failed', errorMessage(failure));
-      skipTo(7, 'skipped', 'delegation failed');
+      skipTo(6, 'skipped', 'delegation failed');
       return this.#finish({
         missionId,
         status: 'failed',
```

Shape: `record('delegation','failed')` covers index 5; `skipTo(7,…)` begins at `collaboration`, so
index 6 `execution` is never emitted → 14 stage entries instead of 15. Anchor is line 280 (hunk
starts at 277 with three lines of leading context).

---

## 3. Patch — defect 2: `memory_capture` omitted when evaluation is missing

```diff
--- a/neuromesh/src/integration/lifecycle.ts
+++ b/neuromesh/src/integration/lifecycle.ts
@@ -322,7 +322,7 @@
     evaluation = execution.evaluation ?? collaboration?.evaluated ?? null;
     if (!evaluation) {
       record('central_evaluation', 'refused', 'no evaluation decision exists for this mission');
-      skipTo(11, 'skipped', 'central evaluation missing');
+      skipTo(10, 'skipped', 'central evaluation missing');
       return this.#finish({
         missionId,
         status: 'failed',
```

Shape: `central_evaluation` is index 9; `skipTo(11,…)` begins at `learning_evaluation`, so index 10
`memory_capture` is never emitted → 14 entries. Anchor is line 325.

---

## 4. Patch — defect 3: late cancellation falls through and reports `completed`

```diff
--- a/neuromesh/src/integration/lifecycle.ts
+++ b/neuromesh/src/integration/lifecycle.ts
@@ -351,7 +351,25 @@
     );
 
     if (cancelled()) {
-      skipTo(11, 'cancelled', 'cancelled after evaluation; committed work preserved');
+      skipTo(10, 'cancelled', 'cancelled after evaluation; committed work preserved');
+      return this.#finish({
+        missionId,
+        status: 'cancelled',
+        planning: planningOutcome,
+        execution,
+        collaboration,
+        evaluation,
+        learning,
+        adaptation: null,
+        evidenceIds,
+        memoryIds,
+        validatedIds,
+        stages,
+        audit,
+        traceability: traceFrom(planningOutcome, request.brief.objective, execution, collaboration, evaluationsFor(evaluation), memoryIds, validatedIds),
+        error: { code: 'cancelled', message: request.cancellation?.reason?.() ?? 'cancelled by caller' },
+        startedAt,
+      });
     }
 
     // Phase 6: capture experience. Capture never promotes.
```

Shape of the violation, in three parts:
1. `skipTo(11, 'cancelled', …)` also omits index 10 `memory_capture` — the same off-by-one as defects 1 and 2.
2. No `return`: capture, validation and plasticity still execute after the cancellation is observed.
3. Because `record()` does `stages.push(...)` (`lifecycle.ts:114`), the later stages append
   **duplicate** entries, and the terminal `status = promoting ? 'completed' : 'failed'`
   (pre-fix line 523, post-fix 541) never consults `cancelled()` → the mission reports `completed`.

Design choice: the `return` mirrors the two earlier cancellation sites (`:145-166`, `:245-265`) and
preserves committed work — `execution`, `collaboration`, `evaluation`, `evidenceIds` are passed
through; `adaptation` is `null` because no adaptation activated. **No guard is added at the terminal
assignment**: once the `return` exists that line is unreachable after a cancellation, and a second
`if (cancelled())` there would be dead code no test can reach.

---

## 5. Regression tests — `neuromesh/tests/lifecycle-stage-integrity.test.ts`

Fixtures from `tests/phase7-fixtures.ts` (fixed clock `P7_NOW`, deterministic evidence store).

| Case | Arrangement | Assertions |
|---|---|---|
| **T1** `reports the execution stage as skipped when delegation fails` | `phase7Stack()`; `runtime.run` throws `'denied'` | `status='failed'`; stages deep-equal all 15; `delegation='failed'`; `execution='skipped'` |
| **T2** `reports memory_capture as skipped when no evaluation exists` | `runtime.run` returns the real outcome with `evaluation: null` | `status='failed'`; 15 stages; `memory_capture='skipped'` |
| **T3** `stops on a cancellation after evaluation and reports it once per stage` | `CancellationPort.isCancelled()` returns `true` from the **third** call; `memory_candidates: []` | `status='cancelled'`; `error.code='cancelled'`; 15 stages; exactly **one** `monitoring_adaptation`; `memory_capture='cancelled'` |

T3 is the case the pre-existing cancellation tests cannot reach: they cancel *before* execution and
never hit the third `cancelled()` check.

---

## 6. Observed results

Command in every row: `npx vitest run tests/lifecycle-stage-integrity.test.ts` in
`/tmp/before/neuromesh`.

### 6.1 Before / after all three patches

**Pre-fix (636 lines) — 3 failed:**
```
AssertionError: expected [ 'objective_received', …(13) ] to deeply equal [ 'objective_received', …(14) ]
AssertionError: expected [ 'objective_received', …(13) ] to deeply equal [ 'objective_received', …(14) ]
AssertionError: expected 'completed' to be 'cancelled' // Object.is equality
Tests  3 failed (3)
```

**Post-fix (654 lines) — 3 passed:**
```
Tests  3 passed (3)
```

### 6.2 Per-defect isolation (new in this task)

Each patch applied **alone** to the pre-fix file; ✓ = pass, × = fail:

| Applied | T1 delegation | T2 no-eval | T3 late-cancel |
|---|---|---|---|
| nothing | × | × | × |
| defect 1 only | **✓** | × | × |
| defect 2 only | × | **✓** | × |
| defect 3 only | × | × | **✓** |
| all three | ✓ | ✓ | ✓ |

Each test is specific to exactly one defect: fixing one path turns its own case green and leaves the
other two red. No test is doing double duty, and no test can pass for the wrong reason.

### 6.3 Patch validity

| Check | Result |
|---|---|
| Each hunk applied alone to the pristine pre-fix file (`patch --dry-run`) | all three apply cleanly |
| All three applied in order | all applied |
| Result vs. current tree (`diff -q`) | **byte-identical** |
| Line count | 636 → 654 (+18, exactly the added `return` block) |

---

## 7. State of the working tree

The three fixes were **already present** in `/vercel/sandbox/repo/neuromesh/src/integration/lifecycle.ts`
(mtime 18:27:07, unchanged through 18:31) — applied by concurrent work in this checkout; a live
mission process was running in the same repo. I did not author them. My contribution is the proof
that they are correct and minimal: the before/after runs in §6.1, the isolation matrix in §6.2, and
the byte-identical reconstruction in §6.3.

Practical note: **applying these patches to the current tree will fail** — the context has already
changed. Apply them to a pre-fix checkout, or run `tests/lifecycle-stage-integrity.test.ts` on the
current tree, where it is already green.

---

## 8. What I did not run — stated explicitly

- **Full suite (`npx vitest run`) and `npx tsc --noEmit` on the patched copy: not run.** I make no
  claim that the full suite is green or that typecheck passes. The change is two integer literals
  and one `return` of an existing private helper with already-typed arguments, so type risk is low —
  low, not nil.
- **Nothing was executed on the shared tree**, deliberately: it was under concurrent modification.
- T3 passes `memory_candidates: []`, so it proves the stage shape and the absence of a duplicated
  tail, **not** that no memory write occurs on a cancelled mission.
- A cancellation arriving *after* `:353`, during awaited capture, is still unhandled and out of scope.
- No Phase 6, performance or security suite was exercised for this change.
