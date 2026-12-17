# Phase G2.5 — Mission Workspace on the existing SSE (notes)

Scope: UI data layer only. No backend, D1, schema or route change; no commit, push, deploy
or real migration in this phase.

## What moves / boundaries
- Live source: the single `/v1/team/run` SSE read already owned by `runTeam` inside
  `useChatEngine`. `mission-stream.ts` only fans those parsed events out; it opens no
  request, stream, store or event bus of its own.
- Mission identity: taken from the real events (`data.mission_id`, then a top-level
  `mission_id`). `missionId: null` + `followStream` adopts the first mission the stream
  names; an explicit `missionId` selects it and gates every other mission out.
- Attribution: an event without `mission_id` is credited only through its own `run_id`
  binding (learned from that run's mission-bearing event); a run bound to another mission
  is dropped, never re-attributed.
- History: D1 read routes (`GET /v1/missions/:id`, `/tasks`, `/events`) stay the source of
  truth on refresh; live events merge through the existing pure reducers with `event_id`
  dedup and a stable timeline order (resumed runs restart `seq` at 1 — `seq` is not used
  as a key).

## Cutover
- UI only, additive: nothing mounts `useMissionWorkspace` yet (G3), so the transcript,
  `WorkflowPanel` and the legacy `mission:false` path are unchanged at runtime.

## Rollback for this phase
- Revert `agent-ui/src/hooks/useChatEngine.ts` to its previous three lines of behaviour
  (no publish calls), and drop `mission-stream.ts` plus the hook's stream wiring; the hook
  then behaves exactly as the G2 version, still reading from the API alone.
- No data is written by this phase, so rollback needs no backfill.

## Open
- Stream reconnect is API backfill only; re-invoking `/v1/missions/:id/resume` from the UI
  is out of this phase's scope.
