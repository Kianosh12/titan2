# ADR 0082 — One mission lifecycle contract and a resumable approval gate

Status: accepted (Stage 6, 2026-12-11)
Scope: the NeuroMesh mission host (`freellmapi/cloudflare/src/neuromesh`) and Agent Pro.

## Context

A run that parks on a sensitive-tool approval was reported four different ways. The
persisted `neuromesh_missions.status` column has a six-value CHECK (`0008_neuromesh.sql`:
`queued|running|paused|completed|failed|cancelled`) with no `approval_required`, so the
host wrote `failed` when the engine returned `approval_required`. Reading the row then
made the mission terminal: the UI showed failure, `runner_run_id` was never captured
(`runner.ts:266-291` reads the run id from the event envelope, not from `data.run_id`
alone), and resume could not continue the parked run.

The existing pieces were kept: `TeamOrchestrator`/`runMission` as the only scheduler and
executor, `MissionStore` as the only D1 writer, and the persona allowlist plus the
sensitive-tool gate in the Worker.

## Decision

1. `freellmapi/cloudflare/src/neuromesh/lifecycle.ts` is the single authoritative
   lifecycle: statuses `queued|running|approval_required|paused|completed|failed|
   cancelled`, with `approval_required`, `paused`, `completed`, `failed`, `cancelled`
   terminal except that a parked approval stays resumable. `lifecycleStatusOf()` derives
   the status from the stored row, the latest run result and the parked approval record.
2. The stored column stays unchanged (its CHECK cannot be relaxed without a table
   rebuild); it is treated as a projection. A parked approval is stored as `paused` with
   the pending approval record, never as `failed`.
3. The run id is captured from run events into `neuromesh_missions.runner_run_id`
   (`runner.ts:844`, `:960`) and a resume reuses it (`:674`) instead of starting a second
   run.
4. `POST /v1/neuromesh/missions/:id/approval` is the only exit from `approval_required`:
   it matches `approval_id`, refuses stale, already-decided or widened requests with a
   typed 409, records the decision, and resumes the same run. `POST .../control` keeps
   pause/resume/cancel and never fabricates a resume for a parked approval.
5. Reads expose both `status` (persisted) and `lifecycle_status` (derived) plus
   `pending_approval` and `terminal`, so every reader (API, SSE frames, Agent Pro, tests)
   uses one mapping. `agent-ui` renders the park as its own status, never as failure.

## Consequences

- Existing databases need no migration: no stored vocabulary changes and no new table.
- `failed` now means failure; an approval park is visible, refreshable and resumable.
- Any new status must be derived in `lifecycle.ts`, never added to the persisted CHECK
  without a migration; the OpenAPI document names both vocabularies.
- The approval grant is a human-decision record, not an authorization to activate an
  organization; activation remains behind its own independent grant.

## Alternatives considered

- **Widen the CHECK to include `approval_required`.** Rejected: SQLite cannot alter a
  CHECK in place, a table rebuild of the mission table is a risky migration for a
  presentation concern, and the derived status is readable by every consumer.
- **Store the approval decision in the event log only.** Rejected: a refresh, a reconnect
  or a different reader would have to replay events to know the mission is parked, and a
  grant needs a row that the control route can refuse as stale.
- **Resume by relaunching a new run.** Rejected: it loses the parked run's context,
  duplicates side effects and breaks the "same run" evidence the mission gate expects.
