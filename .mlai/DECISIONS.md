# Decisions

## Workspace IDE root = the projects container, never a single demo project (2026-11-29)
- File Explorer lists the directories of the bridge's `FREEPI_WORKSPACE_ROOT`; when that root was `/tmp/ws-ide-demo` every previous project disappeared. The IDE bridge job must run with `FREEPI_WORKSPACE_ROOT=/tmp/freepi-workspace` (the container of all projects).
- The tree walk at the workspace root uses depth 1 only (`useWorkspaceController.loadTree`): walking every project eight levels deep blocks first paint for seconds.
- Static preview served by the bridge must resolve URL paths relative to the previewed project (`inside()` strips leading `/`); otherwise every request is refused as outside-workspace.
- `dev_server_start` returns `starting` and boots in the background; callers poll `dev_server_status` until `ready`.

## Storm Connect lifecycle and capability evidence (Phase 3A, 2026-12-03)
- `connect_connections.status` stays the only persisted status (`pending|connected|expired|disabled|error`). Operational states (`unconfigured|discovering|auth_required|testing|degraded|recovering|ready`) are derived in `src/connect/lifecycle.ts` from that status plus `connect_health_state`; they are never stored, so there is no second source of truth.
- `store.updateStatus` is the only writer and enforces the transition table (failures and `disabled` reachable from anywhere; `disabled` leaves only through `pending`). A store-level test pins that an illegal write is rejected.
- Capability evidence ladder: `discovered < documented < configured < tested < verified`, plus `unavailable`. Static declarations are capped at `documented` and the Connector Registry rejects `tested`/`verified` declared statically; `tested`/`verified` come only from a real gateway execution, `verified` additionally requires an output-schema match, and a 404 from the provider marks the capability `unavailable`.
- Proactive expiry is claimed only from provider metadata: a connector must set `expiry_metadata: 'provider'`. No shipped connector does, so expiry stays reactive (401/403).
- Migrations stay additive `IF NOT EXISTS` companion tables (0006) because SQLite has no `ADD COLUMN IF NOT EXISTS`; no existing table is altered.

## Connection discovery is stateless (Phase 7, 2026-12-04)
- Discovery and method selection are computed on demand from the live Connector Registry (`src/connect/intent.ts`, `methods.ts`, routes in `src/connect/api.ts`): `POST /v1/connect/discovery`, `POST /v1/connect/discovery/select`, `GET /v1/connect/requests/:id/discovery`. Nothing is persisted, so no migration was added and there is no second source of truth for methods.
- Only methods the connector actually implements can be selected; anything else returns `invalid_request` naming the discovered methods. The agent tool `connect_methods` is read-only and cannot force a method.
- An ambiguous query returns one clarifying question (`needs_clarification: true`) instead of guessing; the UI holds the user's chosen method in localStorage until a connection row exists.

## Connection request driving a mission (Phase 4 close-out, 2026-12-04)
- A `connect_request` tool result parks the run wherever it happens: the first attempt (`executeTask`) and the reviewer correction cycle (`applyCorrections`). Both mark the task `blocked` / `not_executed_connection_required`, emit `connection_required`, set the supervisor to `waiting_for_connection` and reuse the same `resume_run_id`; a correction-cycle request must never end as a completed task.
- Settling a mission that the live run already parked is a no-op in `MissionSupervisor.settle`; the persisted `missions.status` vocabulary has no `waiting_for_connection` and stores the pre-park status.
- `connect_discover` matches a query by tokens (3+ chars) against connection id, connector id, name and capability ids — a whole-string match hid every connection for natural-language queries.
- `repo.list` on the connected account is the live acceptance check for a connector.

## NeuroMesh Phase 6 memory (2026-12-06)
- `neuromesh/src/memory/` is additive over accepted M2.6 `src/learning/`; it must not gain a second learning, reward or plasticity engine, and it exports only through `src/index.ts` as `memory`.
- `MemoryRecordV1` keeps two independent axes: `stage` (forward-only pipeline position) and `lifecycle` (observation…validated…archived). Only a non-owner validation grounded in the record's own evidence with ≥ `min_independent_sources` distinct sources sets `validated`; capture caps unvalidated confidence.
- Capture-time dedupe is limited to the same `memory_id` with identical content. Two brains observing the same thing stay two records; corroboration and merge belong to `Consolidator`, whose proposals are idempotent per token and resumable from a checkpoint, and whose derived records are always `candidate`.
- Removal is distinct: `supersede` keeps evidence and adds a forward link, `expire` is TTL-only and never reactivates, `archive`/`reject` keep audit records out of retrieval, `forget` needs an owner-or-central grant and writes a tombstone carrying the last revision and digest.
- `assertLearningTargetAllowed` refuses `evaluation_policy`, `reward_policy` and `evidence_policy` besides the M2.6 protected targets; `detectRewardManipulation` covers forged provenance, duplicate evidence digests, one-sided contradiction citation, confidence above evidence and task substitution.
- The Phase 5 bridge is `memory.ValidatedLessons` (synchronous, preloaded) and returns a lesson only when it is `validated`; candidates stay out of planning.

## NeuroMesh D2 invocation-level model attribution (2026-12-07)
- Model identity comes only from the provider reply's own `model` field (`source: 'assistant_message'`). A `freepi:<name>` route label is never a model id; `inferred` needs a valid pre-prompt `model_change` with no mid-window change, everything else is `unknown`. A call that never reached the provider is `unknown` with channel `unreached` and `provider_round_trips: 0`.
- Attribution travels the whole chain: bridge reply → provider `ModelCompletion` → `CallRecord.attribution` → `RouteUsage.models` → mission `route_evidence` → result `model_attribution` → checkpoint `position.model_attribution` → resume, where pre-pause entries come back verbatim in `restored_invocations` and are never re-counted in `route_evidence`.
- Live proof on the dev Worker (route label `freepi:particle` on every run): deepseek-v4.1-flash 8/8 attributed plus 1 unreached timeout recorded unknown; glm-5.3-flash 8/8; particle 8/8 on a completed mission. Concurrent turns get `concurrency: 'concurrent'` and stay unknown — the bridge serializes calls, so concurrent isolation is NOT exercised live.
- The four protected files (`agent-ui/src/hooks/useChatEngine.ts`, `agent-ui/src/api/orchestrator.ts`, `agent-registry.ts`, `bridge-hub.ts`) are guarded by recorded SHA-256 in `neuromesh/.baseline/`; their docstring-only diffs vs the old freellmapi commit predate D2 and describe the code accurately.

## NeuroMesh D3 upstream artifact propagation (2026-12-07)
- `src/neuromesh/upstream-artifacts.ts` derives one `PropagatedArtifact` per declared dependency edge from the committed artifact cache, evidence port and verdicts — no second store; ids are content-derived (`art_<task>_<digest12>`), so a revision is a new id.
- Nothing is upgraded: verification only from a verdict, acceptance only from the committed outcome; `verified_fact`, `unverified_claim`, `rejected_output`, `missing_input` stay distinct. A missing mandatory artifact blocks via the runner `precondition`; `optional_depends_on` enriches context but never gates the scheduler.
- Context is dependency-scoped and bounded (4000/artifact, 12000/task) and names truncation/drops by artifact id. Checkpoint `position.propagated_inputs`/`propagated_artifacts`; resume drift is `checkpoint_incompatible`. Result: `artifact_propagation` + per-task `depends_on`/`upstream_artifact_ids`.
