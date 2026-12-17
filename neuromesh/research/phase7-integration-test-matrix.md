# Phase 7 — Integration Test Traceability Matrix

Source of every row: the four Phase 7 test files. "Actual" records what the
suite asserts today. Fixtures are deterministic (`now = 2026-12-06T00:00:00Z`),
evidence is synthetic.

| # | Requirement | Component under test | Test file › case | Expected | Actual (synthetic) | Limitation |
| --- | --- | --- | --- | --- | --- | --- |
| A | Phase 1 contracts consumed by later phases | `contracts/*`, `validation` | contracts › public entry point | Phase 1 exports intact beside Phase 7 | pass | — |
| B | Phase 2 runtime invokes hierarchy/runtime | `cognitive/runtime`, `hierarchy/runtime` | existing `cognitive-runtime.e2e` + integration scenario 1 | cycle completes, tasks run | pass | Phase 2 cycle not re-driven by the seam |
| C | Phase 3 delegation respects Phase 2 authority | `Delegation` + `HierarchicalRuntime` | integration › scenario 1; security › authority | scope-checked delegations | pass | — |
| D | Discovery finds capability, grants no authority | `collaboration/discovery` | integration › boundary D | match found, no grant field, execution needs delegation | pass | — |
| E | Synthesis preserves contradictions and minority | `collaboration/synthesis` | integration › scenario 2 | both values kept, consensus null | pass | — |
| F | Planner consumes Phase 3/4 capability facts | `planning/engine` | integration › scenario 1 | accepted plan, eligible models | pass | — |
| G | Planning uses validated lessons only | `memory/planning-bridge` | existing `phase6` bridge tests | unvalidated memory excluded | pass (Phase 6) | seam does not call the bridge directly |
| H | Memory keeps Phase 4 provenance | `memory/fabric` | integration › boundary H/N | evidence ids preserved | pass | — |
| I | NeuroReward does not override Central Brain | guards + evaluation | security › unearned promotion | verdict not accepted ⇒ no promotion | pass | — |
| J | Plasticity cannot bypass validation | `learning/plasticity` | security › no-evidence proposal, protected targets | error raised | pass | — |
| K | Recovery restores state, not permissions | `hierarchy/recovery` | fault › recovery revalidation | `authority_revalidation_required`, no re-run | pass | single-process recovery |
| L | Versioned contract compatibility | `version`, envelopes | contracts › versions, checkpoints | parse, bump rules, tamper refused | pass | — |
| M | Cancellation/pause propagate | lifecycle + runtime | integration › scenario 8; fault › mid-mission | later stages cancelled | pass | pause covered by M2.2 tests |
| N | Cross-brain sharing keeps scope/ownership | `memory/sharing` | integration › boundary H/N | other brain cannot see | pass | — |
| O | Outcome traceable objective→evidence | lifecycle traceability | integration › scenario 1 | plan, tasks, evidence, evaluation, memory linked | pass | — |
| S1 | Successful collaborative mission | whole seam | integration › scenario 1 | completed, promoted, stored `validated` | pass | synthetic only |
| S2 | Contradictory evidence | synthesis + lifecycle | integration › scenario 2 | contradiction kept, failed task not promoted | pass | — |
| S3 | Adversarial reward manipulation | guards + lifecycle | integration › scenario 3 | claim unusable, nothing promoted | pass | — |
| S4 | Mid-mission failure and recovery | runtime + recovery | fault › recovery | committed work kept, no duplicate commit | pass | — |
| S5 | Adaptive planning | planner + lifecycle | integration › rejected plan; Phase 5 suites | rejected plan reaches no execution | pass | seam does not replan mid-run |
| S6 | Cross-brain sharing | memory sharing | integration › boundary H/N | scope enforced | pass | — |
| S7 | Cognitive adaptation | plasticity | security › proposal rules; Phase 6 suites | protected targets refused | pass | activation/rollback proven in Phase 6 |
| S8 | Cancellation | lifecycle | integration › scenario 8; fault › mid-mission | cancelled, no execution | pass | — |
| F1 | Execution failure | runtime | fault › execution failure | failed, evidence kept, no promotion | pass | — |
| F2 | Authority rejection | runtime | fault › delegation rejection | `authority_rejected`, nothing executed | pass | — |
| F3 | Storage failure | `MemoryFabric` | fault › storage failure | refused, no claimed write | pass | in-memory port only |
| F4 | Duplicate capture / idempotency | `MemoryFabric` | fault › duplicate capture | revision reused, no rewrite | pass | — |
| F5 | Duplicate/reordered events | `collaboration/router` | Phase 4 suites | dedupe, bounded | pass (Phase 4) | not re-proven here |

Coverage of the critical journeys: nine of nine Phase 7 scenarios have at least
one passing test; five integration boundaries (A, D, E, H/N, O) are asserted
through the seam rather than through a subsystem unit test.
