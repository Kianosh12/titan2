# Phase 7 — Final Verification (correlated evidence, duplicate capture, contradictory findings)

Scope: `neuromesh/` only. No production code was changed in this verification.
No commit, push, deploy or remote D1. Date: 2026-12-06.

## 1. Correlated evidence — PASS

**Where the coverage lives**

| Test | File |
| --- | --- |
| `flags correlated evidence and keeps the claim unvalidated` | `tests/phase7-integration.test.ts` (scenario 3) |
| `refuses validation backed by one evidence body counted twice` | `tests/phase7-security.test.ts` |

**Is it inside the 568-test run?** Yes. A verbose run lists the scenario 3 test
explicitly:

```
✓ tests/phase7-integration.test.ts > Phase 7 scenario 3: adversarial reward manipulation
  > flags correlated evidence and keeps the claim unvalidated 6ms
Test Files  57 passed (57)
     Tests  568 passed (568)
```

**Independent vs full run**

| Run | Command | Result |
| --- | --- | --- |
| Independent | `npx vitest run tests/phase7-integration.test.ts -t "flags correlated evidence"` | 1 passed, 7 skipped |
| Independent (validator side) | `npx vitest run tests/phase7-security.test.ts -t "refuses validation backed by one evidence body"` | 1 passed, 5 skipped |
| Full | `npx vitest run --reporter=verbose` | 57 files / 568 tests passed |

**Can correlated evidence validate an unsupported claim?** No, at two independent
layers:

- reward layer: `detectRewardManipulation` sees duplicate evidence digests and the
  self-claim, marks the claim unusable (`usable: false`, non-empty reasons), and
  the seam refuses promotion for the flagged owner;
- validation layer: `MemoryFabric.evaluate` counts *distinct* evidence ids, so one
  body cited twice (`distinct = 1 < independent_sources = 2`) is refused with
  `evaluation_insufficient`, and the record stays unvalidated.

## 2. Duplicate capture — EXPECTATION MISMATCH (resolved), PASS now

**Actual contract, from code and tests**

- `MemoryFabric.capture` (`src/memory/fabric.ts:177-198`): a record with the same
  `memory_id` **and** the same content digest returns
  `{ status: 'duplicate', record }` — no new revision, no confidence bump, no
  re-validation. A different content at the same revision fails `append` with
  `revision_conflict`.
- `evaluate` requires an exact `expected_revision`; on an already validated record
  it returns the record unchanged (`src/memory/fabric.ts:203-207`), so a historical
  revision is never rewritten.
- Phase 6 pins this: `phase6-memory.test.ts:193` — duplicate returns the record at
  `revision 1` and `revisions()` still has length 1.

**What the reported failure actually was.** Not an attempt to replace a valid
record. The second run of the same lifecycle re-captured identical content, so the
fabric returned `duplicate`. The Phase 7 seam mishandled that: it pushed the reused
record into `memory_ids` as if it had just written it. The defect was in the seam's
bookkeeping, not in the memory contract, and not in a stored revision.

**Correction applied (implementation, already in the tree under verification).**
The seam now records reused records under `learning.duplicates` and leaves
`memory_ids` / `validated_memory_ids` empty for that run. No stored record, revision
or tombstone was rewritten.

**Test expectation corrected once.** An intermediate assertion expected
`revision === 1` after validation; validation legitimately increments the revision,
so the assertion was changed to "unchanged by the replay" by comparing the revision
before and after the second run. The duplicate assertion now matches the documented
contract (`learning.duplicates` = the id, revision unchanged).

**Evidence**

```
✓ tests/phase6-memory.test.ts  > Phase 6 G > returns duplicate without a new revision or a confidence bump
✓ tests/phase7-fault-injection.test.ts > refuses a duplicate capture instead of overwriting a validated record
```

## 3. Contradictory findings — PASS (not flaky)

Test: `tests/phase7-integration.test.ts` → "Phase 7 scenario 2: contradictory
evidence is preserved".

**Ten independent runs**

```
run 01: Tests  1 passed | 7 skipped (8)     run 06: Tests  1 passed | 7 skipped (8)
run 02: Tests  1 passed | 7 skipped (8)     run 07: Tests  1 passed | 7 skipped (8)
run 03: Tests  1 passed | 7 skipped (8)     run 08: Tests  1 passed | 7 skipped (8)
run 04: Tests  1 passed | 7 skipped (8)     run 09: Tests  1 passed | 7 skipped (8)
run 05: Tests  1 passed | 7 skipped (8)     run 10: Tests  1 passed | 7 skipped (8)
```

**Order and shared state.** A shuffled run of all four Phase 7 files passed with a
new seed (`--sequence.shuffle`, seed `1796521331044`): 4 files / 27 tests passed.

Determinism check of the test body:

- the clock is fixed (`now = 2026-12-06T00:00:00.000Z`); no `Date.now()`, no timer,
  no sleep;
- each test calls `phase7Stack()`, which builds a fresh `OrganizationRegistry`,
  `InMemoryEvaluationEvidence`, `MemoryFabric` and `InMemoryLearningStore`; there is
  no module-level mutable state in the fixtures (the participant list is a constant);
- synthesis is a pure function of its input findings and evidence;
- the test does not read or depend on another test's records or ordering.

No race, no ordering dependency, no nondeterminism observed.

## 4. Automated regression tests added by this verification

`tests/phase7-final-verification.test.ts` (6 tests) pins the three verified
behaviours so a later change cannot regress them silently:

| Test | Pins |
| --- | --- |
| `flags one evidence body reused as two independent sources` | correlated claim rejected (`duplicate_evidence`) |
| `stores the experience but never validates it end to end` | flagged owner's memory stays unvalidated, `validation` null |
| `replays an identical capture without a new revision or a rewrite` | duplicate returns the stored revision, `revisions()` unchanged, `learning.duplicates` set |
| `produces an identical result across five independent runs` | synthesis determinism |
| `keeps both findings and refuses promotion of the contradicted claim` | contradiction preserved, refused promotion |
| `does not depend on run order or shared state` | two fresh stacks produce the same decisions, tasks, evidence and verdicts |

Three facts the tests settled, correcting earlier assumptions in this review:

1. `MemoryFabric.revisions(id)` returns **two** entries after validation
   (revision 1 = candidate, revision 2 = validated). A duplicate capture adds no
   third entry. My first assertion (`length === 1`) was an expectation mismatch.
2. A synthesis finding only counts as **independent** when the evidence producer
   differs from the finding's author brain
   (`src/collaboration/synthesis.ts:150-154`). Evidence produced by the author
   itself is `correlated_only`, so the determinism fixture now uses agent
   producers, as the integration test already did.
3. Identifier generators are **process-scoped counters** (`pln_23` vs `pln_28`),
   so two runs in one process are structurally identical but not byte-identical.
   The determinism assertion compares decisions, tasks, evidence and verdicts with
   generated ids normalised.

## 5. Effect on Phase 7 acceptance

None. The three items confirm the existing acceptance **ACCEPT WITH RECORDED
LIMITATIONS**: correlated evidence is refused at both layers, duplicate capture
follows the documented idempotent contract without touching history, and the
contradiction scenario is stable across ten runs and a shuffled order. No new
limitation was discovered; the previously recorded ones stand.

## 6. Validation run for this verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | exit 0 |
| `npx vitest run` | 58 files / 574 tests passed |
| `phase7-final-verification.test.ts` repeated 5x | 6 tests passed each run |

No production code changed in this verification; the only additions are this
report and the six regression tests above.
