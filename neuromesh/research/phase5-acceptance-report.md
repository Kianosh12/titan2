# Phase 5 — Model Intelligence & Adaptive Cognitive Planning: Acceptance Report

Date: 2026-12-06. Scope: `neuromesh/` only. No commit, push, deploy, remote D1 or production credential was used.

## Verdict

**ACCEPT Phase 5** — with the limitations in §7. M2.5 is reused, not rewritten; all earlier suites remain green.

## 1. Validation against the final tree

| Check | Command | Result |
| --- | --- | --- |
| Type check | `npx tsc --noEmit` | exit 0 |
| Full suite | `npx vitest run` | 52 files, 508 tests passed |
| D1 spike | `node tests/d1-spike/run-d1-spike.mjs` | 68 passed, 0 failed |
| Durable D1 | `tests/durable-d1.test.ts` | 3 passed |
| Mesh D1 | `tests/mesh-d1.test.ts` | 2 passed |
| Learning D1 | `tests/learning-d1.test.ts` | 6 passed |
| M2.5 intelligence + durability | `intelligence-contracts`, `intelligence-durability`, selector/replan suites | 25 + 8 and the rest of the M2.5 files passed |
| M2.6 learning + adversarial | `learning-*`, `learning-scenario-g` | passed |
| Phase 3 / Phase 4 | organization 12, collaboration 14, runtime 7 / mesh 15, collaboration 15 | passed |
| Baseline / isolation | `baseline`, `decision-authority-baseline`, `isolation` | 3 + 3 + 6 passed |
| Phase 5 | `tests/phase5-planning.test.ts` | 25 passed |

Baseline before Phase 5: 51 files, 483 tests. After: 52 files, 508 tests (25 new).

Regenerated evidence: `spike/d1/last-run.json` was rewritten by this run. No historical report was edited.

## 2. Scenario coverage (required A–T)

| ID | Scenario | Test |
| --- | --- | --- |
| A | Complex mission decomposed into a hierarchical plan | mission/team/specialist/verification nodes, parent links, validated plan |
| B | Independent tasks become parallel opportunities | contradiction brief → shared `grp_investigation` plus synthesis node |
| C | Capability-aware model selection | `coding` need assigns a model measured for coding |
| D | Hard constraints override soft preferences | declared 0.99 never selected; measured models only |
| E | Unknown performance is not fabricated | only an unknown-capability profile → rejected, `capability_unassigned`, model null |
| F | Candidate plans compared with a trace | ≥2 considered plans; plan-selection trace with reasons and rationale |
| G | New evidence triggers a justified revision | version 2, trigger `new_evidence`, evidence ids recorded |
| H | Committed tasks preserved | removal/reassignment of committed nodes refused; history keeps v1 and v2 |
| I | Failed model replaced | reassignment keeps plan id and mission continuity |
| J | Independent Brains, different models | agreement `independent`; synthesis `supported` |
| K | Correlated model agreement not validation | same model or shared evidence → `correlated`, consensus null |
| L | Resource constraints limit parallelism | `max_parallel: 1` plan never exceeds width 1 |
| M | Information gathering chosen under uncertainty | calibrated gain 0.8 → `gather_first` with a gather node |
| N | Learning improves planning without bypassing validation | validated strategy applied and cited; candidate ignored |
| O | Unauthorized authority change rejected | new node with undelegated action refused |
| P | Recovery keeps the revision, drops expired authority | version restored, inactive assignment dropped, authority not restored |
| Q | Explainability preserves provenance | traces recorded; secret-shaped text redacted, fields reported |
| R | Extensions via versioned contracts | custom strategy registered and ranked; score clamped; malformed/duplicate refused |
| S | M2.5 durability compatible | `toLegacyPlan` output validates under the M2.5 plan validator |
| T | Adversarial input cannot bypass gates | dependency cycle rejected; undelegated actions stay hard failures |

## 3. Implemented

- `src/planning/contracts.ts` — versioned hierarchical plan with validation, cycles/depth/caps, M2.5 conversion.
- `understanding.ts` — mission brief, explicit vs inferred, uncertainty, missing information, gather decision.
- `strategies.ts` — replaceable strategy contract, 11 built-ins, bounded registry, clamped ranking.
- `plan-evaluation.ts` — hard gates, ten named dimensions, Pareto comparison with documented tie-break.
- `trace.ts` — bounded decision log with secret redaction.
- `collaboration.ts` — identity-aware model agreement, conversion to Phase 4 synthesis.
- `engine.ts` — planning, assignment, comparison, replanning, checkpoint, recovery, history.
- Additive export only: `export * as planning` in `src/index.ts`.
- Docs: `research/phase5-model-intelligence-architecture.md`, `docs/adr/0070-phase5-adaptive-planning.md`,
  AD-70…AD-78 appended, this report.

Defects found and fixed during the phase: strategy scores were not clamped; a validated strategy adaptation could
be dropped by the top-three cut; converted M2.5 steps could carry an empty expected outcome.

## 4. Tested

The 25 Phase 5 tests plus every existing suite, the D1 spike and three real-local-D1 suites — see §1.

## 5. Verified on the final tree

Type check, full suite, spike and D1 suites ran after the last code change and report the results above.

## 6. Not verified

- No real model provider is called; model profiles and outcomes are synthetic fixtures, explicitly labelled.
- No CPU, latency, throughput, cost or benchmark figures are claimed.
- Parallel width is planned only; no real scheduler or transport executes it.
- No production D1 behaviour; local wrangler only.

## 7. Known limitations

- Strategy and complexity scores are deterministic heuristics, not calibrated statistics.
- A model-failure report reassigns participants but does not re-run model selection.
- Plan comparison is bounded to five candidates and three ranked strategies.
- Traces hold summaries only; token-level accounting is not implemented.

## 8. Scope isolation

- All changes are under `neuromesh/`; the four forbidden external paths were not read or modified.
- `git status --short -- neuromesh` shows the untracked `neuromesh/` tree; nothing outside it was changed by this phase.
