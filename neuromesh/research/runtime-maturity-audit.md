# Runtime maturity — capability reconciliation (2026-12-06)

Scope: what the runtime already owns, what the Worker host actually runs, and the
gaps closed in this mission. Evidence is from source inspection of
`neuromesh/src/**`, `freellmapi/cloudflare/src/neuromesh/**` and the suites named.

## Matrix

| Capability | Implementation | Behavioural tests | Used by Worker host | Proven in a real run |
| --- | --- | --- | --- | --- |
| Cognitive planner (`src/planning/engine.ts`, `understanding.ts`) | yes | `phase5-planning.test.ts` | **no** — host authored its own plan | no |
| Plan revision / recovery (`replan`, `checkpoint`, `recover`) | yes | `phase5-planning.test.ts` | no | no |
| Capability probe (`capability-probe.ts`) | yes | `neuromesh-host.test.ts` (build only) | no | no (until this mission) |
| Hierarchy runtime (`src/hierarchy/runtime.ts`) | yes | `hierarchy*.test.ts` | yes | yes (prior mission) |
| Central evaluation + independent claims | yes | `hierarchy` tests | yes (pass 2) | yes |
| Evaluation evidence port | in-memory only (`InMemoryEvaluationEvidence`) | yes | yes | evidence lost on restart |
| Collaboration fabric / shared knowledge (`src/collaboration/*`) | yes | `collaboration` tests | no | no |
| Integrated lifecycle (`src/integration/lifecycle.ts`) | yes | phase 7 suite | no | no |
| Durable checkpoint envelope + digest (`src/durable/checkpoint.ts`) | yes | `durable-core.test.ts` | no | no |
| Checkpoint persistence/restoration in the host | **no** — artifacts replayed from events; evidence and plan version not restored | n/a | n/a | no |
| Independent verifier (`verifier-adapter.ts`) | yes | yes | yes | yes |
| Telemetry counters | **wrong** — `route_evidence.calls = artifacts.size` (distinct producer tasks); verifier round trip uncounted | no | n/a | no |
| Pause / resume / cancel | gate before each model call | yes | yes | pause yes; cancel cannot abort an in-flight CLI turn |

## Gaps found (and why they mattered)

1. **Planning bypassed at runtime.** `buildMissionPlan` (host.ts) created one task per
   requested team; the Phase 5 planner, its brief interpreter, strategy choice,
   decomposition, model assignment and plan evaluation never ran in a mission.
   Requirement: missions must be decomposed by the existing cognitive planner.
2. **No replanning.** A failed pass simply failed the mission; `CognitivePlanningEngine.replan`
   and its `PlanRevision` history were unreachable from the Worker.
3. **No checkpoint restoration.** `runMission` replayed `artifact.produced` events into a
   memo (avoiding re-billing) but lost plan version, completed-task outcomes, evidence
   records and execution position; a resume restarted pass 1 with an empty evidence store.
4. **Telemetry mixed units.** `producer_calls` (distinct tasks) was also used as
   `route_evidence.calls`, so two real round trips (producer + verifier) reported as 1.
5. **Cross-team collaboration not exercised.** Teams ran in parallel but never received
   another team's findings, and no team reviewed another's work.
6. **Failure classification coarse.** Provider outage, verification refusal and
   execution failure were only partly distinguished; no bounded retry path.

## What this mission adds (no rebuild)

- `adaptive-plan.ts` — calls the accepted planner (probe → measured intelligence →
  brief → plan → plan evaluation) and maps its nodes onto the authored organization;
  replanning reuses `CognitivePlanningEngine.replan` for failed tasks.
- checkpoint table + restore path — plan version, committed task outcomes, artifacts,
  evidence and position are persisted and validated before resume; completed work is not
  repeated.
- telemetry records every real provider call by kind (probe/producer/verifier), memo
  hits, retries and failures; result counters are derived from those records.
- teams exchange findings as evidence ids, and verification nodes are executed by a
  different team than the producer.
- bounded retries via one replan revision and explicit failure classification.
