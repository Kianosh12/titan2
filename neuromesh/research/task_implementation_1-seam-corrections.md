# task_implementation_1 — Phase 7 seam defects: minimal corrections and regression evidence

Repository: `/vercel/sandbox/repo`. File under change: `neuromesh/src/integration/lifecycle.ts`
(636 lines pre-fix, 654 post-fix). Patches are against the **pre-fix** file.

Every test result below was observed in this session in an isolated copy
(`/tmp/before/neuromesh`, an `rsync` of the repo with `node_modules` symlinked), never on the
shared tree. Nothing here is an assumed result; §6 states exactly what was and was not run.

---

## 1. Contracts violated

`neuromesh/src/integration/contracts.ts:21-24`:

```ts
/**
 * The documented lifecycle order. A run reports one outcome per stage, always
 * in this order; a stage that did not run is reported `skipped`, never omitted.
 */
export const LIFECYCLE_STAGES = [ … ] as const;   // 15 entries, 0-based
```

`neuromesh/src/integration/contracts.ts:185`:

```ts
export type LifecycleStatus = 'completed' | 'rejected' | 'cancelled' | 'failed';
```

The index base matters and is the whole of defects 1 and 2:

```
0 objective_received   1 understanding      2 planning     3 plan_evaluation
4 model_selection      5 delegation         6 execution    7 collaboration
8 evidence_collection  9 central_evaluation 10 memory_capture
11 learning_evaluation 12 knowledge_validation 13 plasticity_proposal
14 monitoring_adaptation
```

`skipTo(from, status, detail)` records `LIFECYCLE_STAGES[from … end]`
(`lifecycle.ts:125-129`), so `from` must be the index of the **first stage that did not run**.
Both failure paths passed the index *after* that stage.

| Defect | Violated clause | Shape |
|---|---|---|
| 1 — delegation failure at `:280` | "one outcome per stage … never omitted" | `record('delegation','failed')` (index 5) then `skipTo(7, …)` → index 6 `execution` never recorded: 14 entries |
| 2 — missing evaluation at `:325` | same | `record('central_evaluation','refused')` (index 9) then `skipTo(11, …)` → index 10 `memory_capture` never recorded: 14 entries |
| 3 — late cancellation at `:354` | terminal state must be honest (`LifecycleStatus`) and the stage list must not repeat | `skipTo(11,'cancelled')` then **falls through**: capture/validation/plasticity still run, later `record()` calls append **duplicate** entries (`stages.push` at `:114`), and `status = promoting ? 'completed' : 'failed'` (pre-fix `:523`) never consults the cancellation → `completed` |

---

## 2. Patch — defect 1 (`execution` omitted on delegation failure)

`neuromesh/src/integration/lifecycle.ts`, hunk anchored at line 280 (pre-fix):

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

---

## 3. Patch — defect 2 (`memory_capture` omitted when evaluation is missing)

`neuromesh/src/integration/lifecycle.ts`, hunk anchored at line 325 (pre-fix):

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

---

## 4. Patch — defect 3 (late cancellation falls through)

`neuromesh/src/integration/lifecycle.ts`, hunk anchored at line 354 (pre-fix):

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

Two points of intent:

- `skipTo(10, 'cancelled', …)` rather than `11`: `memory_capture` is index 10 and has not run at
  this point, so it must appear once, as `cancelled`, like the rest of the unrun tail.
- **No guard is added at the terminal assignment (pre-fix `:523`, post-fix `:541`).** Once the
  `return` exists that line is unreachable after a cancellation; a second `if (cancelled())` there
  would be dead code no test can reach. The invariant is pinned by test instead.
- The return mirrors the two earlier cancellation sites (`:145-166`, `:245-265`) and preserves
  committed work: `execution`, `collaboration`, `evaluation`, `evidenceIds` are passed through,
  `adaptation` is `null` because no adaptation activated.

---

## 5. Regression test outline

File: `neuromesh/tests/lifecycle-stage-integrity.test.ts` (3 cases; fixtures from
`tests/phase7-fixtures.ts`, fixed clock `P7_NOW`, deterministic per-test evidence store).

| Case | Arrangement | Assertions |
|---|---|---|
| T1 — delegation failure | `phase7Stack()`, override `runtime.run` to `throw new Error('denied')` | `status === 'failed'`; `stages.map(s=>s.stage)` deep-equals `[...LIFECYCLE_STAGES]` (15); `delegation === 'failed'`; `execution === 'skipped'` |
| T2 — no evaluation | override `runtime.run` to return the real outcome with `evaluation: null` | `status === 'failed'`; stage list equals all 15; `memory_capture === 'skipped'` |
| T3 — late cancellation | `CancellationPort.isCancelled` returns `true` from the **third** call (before execution, after planning, after evaluation); `memory_candidates: []` | `status === 'cancelled'`; `error.code === 'cancelled'`; stage list equals all 15; `stages.filter(s=>s.stage==='monitoring_adaptation').length === 1` (no duplicate tail); `memory_capture === 'cancelled'` |

T3 is the one that catches defect 3: the pre-existing cancellation tests cancel *before* execution
and never reach the third check.

---

## 6. Observed results

Same isolated tree, before and after the three patches. Command in both cases:
`npx vitest run tests/lifecycle-stage-integrity.test.ts`.

**Before** (fixes reverted; file = 636 lines, matching the pre-fix file length):

```
FAIL  tests/lifecycle-stage-integrity.test.ts > … > reports the execution stage as skipped when delegation fails
      AssertionError: expected [ 'objective_received', …(13) ] to deeply equal [ 'objective_received', …(14) ]
FAIL  tests/lifecycle-stage-integrity.test.ts > … > reports memory_capture as skipped when no evaluation exists
      AssertionError: expected [ 'objective_received', …(13) ] to deeply equal [ 'objective_received', …(14) ]
FAIL  tests/lifecycle-stage-integrity.test.ts > … > stops on a cancellation after evaluation and reports it once per stage
      AssertionError: expected 'completed' to be 'cancelled'
Test Files 1 failed (1) · Tests 3 failed (3)
```

**After** (all three patches applied):

```
✓ reports the execution stage as skipped when delegation fails
✓ reports memory_capture as skipped when no evaluation exists
✓ stops on a cancellation after evaluation and reports it once per stage
Test Files 1 passed (1) · Tests 3 passed (3)
```

Patches verified mechanically:

| Check | Result |
|---|---|
| Apply defect1/defect2/defect3 in order to the pristine pre-fix file | all three applied |
| Result compared to the current tree's file (`diff -q`) | **identical** |
| Each hunk applied alone to the pristine file (`patch --dry-run`) | all three apply cleanly |

### What the tests do not prove

- They assert the **shape** (`stage` names, count, status, `error.code`) and the absence of a
  duplicated tail. They do not assert that memory capture performed no writes on the cancelled
  path; T3 passes `memory_candidates: []`, so the write path is not exercised there.
- Nothing here covers a cancellation that arrives *after* `:353` (during awaited capture); that
  remains open and out of scope.

---

## 7. State of the working tree at the time of writing

The three fixes were **already present** in `/vercel/sandbox/repo/neuromesh/src/integration/lifecycle.ts`
(mtime 18:27:07), applied by concurrent work in this checkout — a live mission process was running
in the same repo. I did not author them. My contribution is the proof they are correct: the isolated
before/after run in §6, the standalone applicability of each hunk, and the byte-identical
reproduction of the current file from the patches.

Practical consequence for whoever applies this: **applying the patches to the current tree will
fail** (the context is already changed). Apply them to a pre-fix checkout, or simply run
`tests/lifecycle-stage-integrity.test.ts` on the current tree, where it is already green.

---

## 8. What I did not run

- The full suite (`npx vitest run`) and `npx tsc --noEmit` on the patched copy — not run. The
  patches are two integer literals and one `return` of an existing helper with existing types, so
  type risk is low, but I am not claiming a clean typecheck or a green full suite.
- Any test on the shared tree, deliberately: it was being edited concurrently.
- No performance, security or Phase 6 regression suite was exercised for this change.
