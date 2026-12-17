# Phase 4 — Cognitive Mesh & Collaborative Intelligence: Acceptance Report

Date: 2026-12-06. Scope: `neuromesh/` only. No commit, push, deploy, remote D1 or production credential was used.

## Verdict

**ACCEPT Phase 4** — with the limitations listed in §7. Existing M2.4 infrastructure is reused, not duplicated; all Phase 1–3 and M2.5/M2.6 suites remain green.

## 1. Validation run against the final tree

| Check | Command | Result |
| --- | --- | --- |
| Type check | `npx tsc --noEmit` | exit 0 |
| Full suite | `npx vitest run` | 51 files, 483 tests passed |
| D1 compatibility spike | `node tests/d1-spike/run-d1-spike.mjs` | 68 passed, 0 failed |
| Durable D1 | `tests/durable-d1.test.ts` | 3 passed (incl. real process restart + resume from D1) |
| Mesh D1 | `tests/mesh-d1.test.ts` | 2 passed |
| Learning D1 | `tests/learning-d1.test.ts` | 6 passed |
| M2.5 intelligence / durability | in full suite | passed |
| M2.6 learning, reward, adversarial | `learning-*.test.ts`, `learning-scenario-g.test.ts` | passed |
| Phase 3 hierarchy | `phase3-organization`, `phase3-collaboration`, `phase3-runtime` | 12 + 14 + 7 passed |
| Baseline / isolation | `baseline.test.ts`, `decision-authority-baseline.test.ts`, `isolation.test.ts` | 3 + 3 + 6 passed |
| Phase 4 | `phase4-mesh.test.ts`, `phase4-collaboration.test.ts` | 15 + 15 passed |

Baseline before Phase 4: 49 files, 453 tests. After: 51 files, 483 tests (30 new).

Regenerated evidence: `spike/d1/last-run.json` was rewritten by this validation run. Earlier historical evidence and all prior acceptance reports were left untouched.

## 2. Scenario coverage (required A–T)

| ID | Scenario | Test |
| --- | --- | --- |
| A | Multiple independent Brains collaborate on one mission | `phase4-mesh` — dependency-ordered run across two teams, both completed |
| B | Teams exchange evidence through sparse routing | `phase4-mesh` — only the research subscriber receives the research event |
| C | Capability discovery identifies collaborators | `phase4-mesh` — best match by policy; out-of-scope Brain rejected with reason |
| D | Brain joins and leaves a temporary group | `phase4-mesh` — temporary link routes, then prunes after expiry |
| E | Multiple Brains investigate independently | `phase4-mesh` — agreement classified `independent` with per-brain verified evidence |
| F | Contradiction escalates to the Central Brain | `phase4-collaboration` — both values kept, `agreement: null`, `requires_central` |
| G | Central Brain resolves a global conflict from original evidence | `phase4-collaboration` — Phase 3 role decides with both evidence ids and execution contexts |
| H | Routine collaboration needs no Central Brain | `phase4-mesh` — no fabric event routes to `brn_core` |
| I | Colluding evaluators detected | `phase4-collaboration` — shared non-independent evidence flags `collusion`, zero units, reward `independent: false` |
| J | Self-approval rejected | `phase4-collaboration` — evaluation context that executed is refused; a `self` claim cannot carry acceptance |
| K | Duplicate events do not duplicate outcomes | `phase4-mesh` — dedupe per recipient; repeated run reports `skipped_duplicate` |
| L | Participant failure does not invalidate unrelated work | `phase4-mesh` — failed unit, blocked dependent, unrelated unit succeeded |
| M | Interrupted collaboration recovers without expired authority | `phase4-mesh` — expiring subscription dropped, committed unit kept, `authority_revalidated: true` |
| N | New implementations plug in without core changes | `phase4-collaboration` — replacement matching policy changes selection; `phase4-mesh` — replacement selector |
| O | Contradictory findings both remain available | `phase4-collaboration` — both values in `values`, minority ids listed |
| P | Adaptive topology proposals are reversible | `phase4-mesh` — apply adds subscription and swaps selector; rollback restores both |
| Q | Backpressure and budgets prevent unbounded execution | `phase4-mesh` — oversized plan refused; queue returns `backpressure` at the cap |
| R | New routing implementations without core rewrite | `phase4-mesh` — custom selector honoured, default restored |
| S | Existing M2.4 D1 behaviour compatible | `toMeshMessage` test plus the real M2.4 D1 suites (see §1) |
| T | Negotiation preserves minority findings and uncertainty | `phase4-collaboration` — minority kept; uncertain finding flagged; result can declare insufficient evidence |

Negative/adversarial: schema major 2.0 refused while 1.x accepted; malformed/expired subscriptions pruned; scope-violating knowledge publish refused; hypothesis cannot self-validate; duplicate evidence counted once; self claims rejected.

## 3. Implemented

- `src/collaboration/events.ts` — 16 versioned cognitive event kinds over the M2.4 envelope, validation, topic matching, mesh conversion.
- `src/collaboration/router.ts` — bounded sparse router, dedupe, backpressure, temporary links, replaceable selector, versioned reversible topology proposals.
- `src/collaboration/discovery.ts` — deterministic capability/scope/workload/reliability matching, rejection reasons, capability gaps.
- `src/collaboration/synthesis.ts` — evidence-first synthesis, independent vs correlated support, contradictions, minority and uncertainty preservation, contribution attribution, collaborative reward observation.
- `src/collaboration/knowledge.ts` — scoped knowledge exchange on the M2.6 lifecycle with Central-only validation and conflict-preserving sync.
- `src/collaboration/fabric.ts` — collaborative execution, failure isolation, duplicate skip, checkpoint/recovery, Central evaluation handoff.
- Additive export only: `export * as collaboration` in `src/index.ts`; barrel `src/collaboration/index.ts`.
- Docs: `research/phase4-cognitive-mesh-architecture.md`; AD-62…AD-69 appended to `research/architecture-decisions.md`; this report.

Defects found and fixed during the phase:
- Knowledge revisions no longer set `supersedes` to their own record (self-supersede violation); optional explicit `supersedes` is validated.
- Topology rollback compared selectors by strategy id, so two selectors with the same strategy could not revert; it now compares identity (real defect, fixed in `router.ts`).
- Recovery now computes resumable units against the plan instead of returning an empty list.
- Dead no-op guard removed from the fabric run loop.

## 4. Tested

All 30 new tests plus the full existing suite, D1 spike and three real-local-D1 suites — see §1.

## 5. Verified on the final tree

Type check, full suite, spike, D1 suites and Phase 4 suites were run after the last code and doc change; every command above reports the stated result on the current tree.

## 6. Not verified

- No real network transport: delivery semantics are in-process plus the M2.3/M2.4 persistence; at-least-once over a real transport is not demonstrated.
- No sustained load, fan-out or large-subscription measurements; no CPU, latency, throughput or multi-colo figures.
- No production D1 behaviour was exercised; only local wrangler D1.
- Knowledge sync has no automatic merge policy, so conflict resolution remains a Central Brain decision.

## 7. Known limitations

- Router and fabric are single-process; horizontal scaling is untested.
- Discovery scoring is heuristic, not learned.
- Synthetic fixtures use labelled synthetic evidence.
- Collaboration reward attribution is per-claim and per-evidence, not a full game-theoretic model.

## 8. Scope isolation

- All changes are under `neuromesh/`. The four forbidden external paths were not read or modified.
- `git status --short -- neuromesh` shows the untracked `neuromesh/` tree; no file outside `neuromesh/` was created or modified by this phase.
