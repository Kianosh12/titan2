# NeuroMesh — Phase 7.2 Semantic Lifecycle (WP-02 + WP-03)

**Date:** 2026-12-07
**Scope:** report only. No production code, test, baseline or governance file
was modified in this pass. No commit, push, deployment, migration, secret
exposure or paid provider route.

## Verdict

| Item | Status | Basis |
|---|---|---|
| WP-02 stage identity — no positional `skipTo` | **PASS** | 7 call sites name a stage; `stageIndexOf`/`stagesFrom` resolve by identity, §1 |
| WP-02 reorder safety | **PASS** | 6 tests in `tests/lifecycle-stage-identity.test.ts`, §4 |
| WP-03 committed memory preserved on cancellation | **PASS** | retained record keeps `candidate` lifecycle, §2 |
| WP-03 every retained record carries mission identity + provenance | **PASS** | `missionProvenance` + `mission_id` on capture, asserted on disk, §2 |
| WP-03 cancelled/partial results never promoted as verified knowledge | **PASS** | promotion loop stops at the cancellation boundary, 0 promoted, §2 |
| WP-03 cancellation before / during / after capture and commit | **PASS** | 5 tests across capture, promotion, retry, concurrency, §4 |
| WP-03 idempotency and concurrent cancellation | **PASS** | no duplicate commit, no re-promotion, §4 |

## 1. WP-02 — stage identity replaces literal indices

`neuromesh/src/integration/contracts.ts:52-65`

```ts
export function stageIndexOf(stage: LifecycleStage, order = LIFECYCLE_STAGES): number {
  const index = order.indexOf(stage);
  if (index < 0) throw new IntegrationError('contract_mismatch', `unknown lifecycle stage '…'`, …);
  return index;
}
export function stagesFrom(stage, order = LIFECYCLE_STAGES) { return order.slice(stageIndexOf(stage, order)); }
```

An unknown stage is a contract error rather than a silent `-1` slice. All seven
skip points in `lifecycle.ts` now name the first stage that did not run:

```
:147  skipTo('planning',        'cancelled', 'cancelled before execution')
:183  skipTo('plan_evaluation', 'skipped',   'planning failed')
:224  skipTo('delegation',      'skipped',   'plan rejected before delegation')
:246  skipTo('delegation',      'cancelled', 'cancelled after planning')
:280  skipTo('execution',       'skipped',   'delegation failed')
:325  skipTo('memory_capture',  'skipped',   'central evaluation missing')
:354  skipTo('memory_capture',  'cancelled', 'cancelled after evaluation; committed work preserved')
```

Inserting or moving a stage in `LIFECYCLE_STAGES` therefore leaves every skip
boundary where it was; a removed stage fails loudly at the call site.

## 2. WP-03 — cancellation provenance and promotion boundary

`lifecycle.ts:76-90` — every captured record cites its source. Supplied
provenance is kept; otherwise an `internal-note` naming the mission is used, so
the memory contract never receives an empty source.

`lifecycle.ts:427-429` — the capture request carries `provenance` and
`mission_id`, so a retained record is attributable to the mission that produced
it, on its own row.

Cancellation checks sit at eight checkpoints (`:145` before planning, `:245`
after planning, `:353` after evaluation, `:407` and `:464` around capture,
`:493` per promotion, `:549` and `:583` in the learning tail). At the promotion boundary
(`:493-499`) the loop stops and records each remaining candidate in
`learning.cancelled` with reason `mission cancelled before promotion`.

A cancelled mission therefore keeps every committed record, marks
`memory_capture`/`learning_evaluation`/`knowledge_validation`/`plasticity_proposal`/
`monitoring_adaptation` as `cancelled`, promotes nothing, and returns
`status: 'cancelled'` with `error.code: 'cancelled'`.

## 3. Checks run on this tree

```
2026-12-07T19:23Z  cd neuromesh && npx vitest run tests/lifecycle-stage-identity.test.ts \
                     tests/model-assignment.test.ts tests/lifecycle-cancellation-provenance.test.ts
                   3 files passed, 22 tests passed   (6 + 11 + 5)

2026-12-07T19:31Z  cd neuromesh && npx vitest run
                   75 files passed | 1 skipped (76)
                   740 tests passed | 2 skipped (742)

2026-12-07T19:24Z  cd neuromesh && npx tsc --noEmit              exit 0
2026-12-07T19:24Z  cd freellmapi/cloudflare && npx tsc --noEmit -p tsconfig.json  exit 0
```

## 4. Test inventory for this work package

`tests/lifecycle-stage-identity.test.ts` (6) — resolves a stage tail by
identity in the documented order (`:27`); keeps the boundary on the named stage
when an earlier stage is inserted (`:34`); resolves the same stage when the
order is reversed (`:61`); refuses an unknown stage identifier instead of
falling back to a position (`:72`); skips exactly the semantic tail when
delegation fails (`:81`); cancels exactly the semantic tail after central
evaluation (`:91`).

`tests/lifecycle-cancellation-provenance.test.ts` (5) — cancellation during
memory capture keeps the record committed before the boundary and promotes
nothing (`memory_capture` and `learning_evaluation` both `cancelled`, retained
row is `candidate` with provenance); cancellation after every record is
committed still promotes nothing; cancellation during promotion stops at the
boundary (`:144`); retry of a cancelled mission neither duplicates nor
re-promotes (`:177`); two concurrent runs never double-commit one candidate
(`:215`).

## 5. Limitations kept explicit

- **Retained records are candidates, not knowledge.** They are deliberately kept
  with mission identity; treating a cancelled mission's records as verified
  knowledge remains impossible because promotion is the only path to
  `validated`.
- **No live cancellation mission was run in this pass.** The cancellation
  contract is exercised against the in-memory lifecycle stack (fast, deterministic
  gate port), not against a cancelled HTTP mission. Running one would require a
  mission long enough to cancel mid-flight; it is not required by WP-02/WP-03
  acceptance and was not done.
- **Cancellation does not abort in-flight provider calls.** It stops the next
  capture/promotion step; a call already issued still completes. That matches
  the documented supervisor limit and is unchanged by this work package.
