# Conventions

## Guards (added after a mistake repeated)
- Fix overflow, clipped text, overlap and low contrast that the browser check reports before calling UI work done.
- Before finishing, stop the servers and background commands you started; long-lived work goes in a job or the preview.
- Before calling UI work done, render it in the browser at 390px and 1280px and check overflow, clipped text, overlap and contrast.
- Report a test, build or fix as passing only after running it in the same task; quote the command and its result, and write "Not verified:" otherwise.

## Agent Pro runner contracts (fixed 2026-12-11, freellmapi/cloudflare/src/neuromesh/runner.ts)
- The engine's run result is `TeamRunResult.task_results` (`agent-core/team-orchestrator.ts`), never `tasks`. The runner's local `TeamRunResult` is `Partial<TeamRunResult>` derived from the authoritative type plus the two wire fields (`model_id`, `review`); never redeclare the engine's fields.
- `TaskResult` carries no `domain`: derive a task's domain from `routeDomainForSpecialist(agent_id)` and only when `agent_id` is a non-empty string.
- Completion is decided once, by `finalReportOf` → `outcomeOf`: `status === 'completed'` AND `verification.ok === true` AND every mandatory check `PASS`. The persisted status is downgraded to `failed` (report outcome `unverified`) whenever the report does not accept `completed`; never let `terminalStatus` alone persist `completed`.
- Reviewer gate: every task-bearing mission and every plan whose `mode` is not `direct_response` needs a valid verdict (`approved`→PASS, `requires_user_input`→BLOCKED, `needs_correction`/`failed`→FAIL, absent/malformed→NOT TESTED). The only exemption is an empty `direct_response`; an absent run result is never exempt.

## Event provenance and capacity admission (Phase 1, measured 2026-12-12)
- The engine attributes task events on the SSE envelope (`AgentEvent.task_id`); `data.task_id` appears only from older producers. `parseFrames` keeps the envelope id, `translate` reads envelope first and payload second (a conflicting payload id is kept as `payload_task_id`), and nothing is borrowed from a neighbouring event. `verificationFromEngineEvent(data, envelopeTaskId)` keeps a task-level verification at `level: 'task'`; a mission-level frame stays `task_id: null`, `level: 'mission'`, `attribution: 'unattributed'`.
- Evidence rows need a task id (`neuromesh_mission_evidence.task_id NOT NULL`), so mission-level verification lives in the event log, never as a fabricated task row. Task-level evidence is written only from an attributed `verification.completed` frame (and once more from the final result's `task_results`).
- A team run's specialist turns share one CLI conversation (`this.missionSession`), so its verified bridge capacity is one turn. `bridgeRunCapacity` (`providers/freepi-bridge.ts`) reports the hello's `max_concurrent` as `advertised_max_concurrent` but returns `max_concurrent: 1`, and the orchestrator clamps with `effectiveConcurrencyOf` only when `TeamRunOptions.capacity` is present (FreePi channel). No capacity option = HTTP / Agent Lite keeps its configured budget.
- Admission is the launch gate (`inFlight.size >= effectiveConcurrency`, before `executeTask`): a task that gets no slot starts no attempt, burns no model call and records no retry. `parallel_execution_started` reports `configured_max_concurrency`, `effective_concurrency`, `capacity_source` and `capacity_advertised`.
- Regression suites: `tests/neuromesh-event-provenance.test.ts` (envelope-only, payload-only, missing id, mission-level verification, artifact attribution) and `tests/team-capacity-scheduling.test.ts` (clamp, missing → 1, admission before attempts, unconstrained path).

## Execution route defaults
- FreePi is the default execution route on every model surface: `/v1/chat/completions` (chat.ts) and `/v1/team/run` (worker.ts `teamChannelUsesFreepi`) both send an absent or `auto` model to the CLI bridge; the HTTP provider poo
- Make the final message self-contained: what changed, how it was checked and what is open; do not point to earlier messages.
