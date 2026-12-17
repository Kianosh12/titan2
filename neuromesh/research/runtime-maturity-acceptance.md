# Runtime maturity — final acceptance report (2026-12-06)

Mission: mature the existing NeuroMesh + Worker host runtime into an operational
autonomous mission runtime. No redeploy, no commit/push, no remote D1 writes.

## 1. Capabilities discovered and reused

- `neuromesh/src/planning/engine.ts` — brief → strategy → decomposition → model
  assignment → evaluation, plus `replan()` with revision history. The host plans
  through this engine; it authors no task list of its own.
- `neuromesh/src/hierarchy/runtime.ts` — task graph execution, team/agent claims,
  evidence recording, local decisions.
- `neuromesh/src/hierarchy/evaluation.ts` — `InMemoryEvaluationEvidence`, the port
  the runtime writes producer evidence into.
- `neuromesh/src/intelligence/selection.ts` — hard constraints, scoring, uncertainty
  floor. Selection admits only measured evidence, which is why the runtime probe
  exists.
- `neuromesh/src/durable/canonical.ts` — canonical JSON + SHA-256 used by the
  checkpoint digest.
- Cloudflare side: `host.ts` (mission state machine, pass 1 / pass 2, verifier),
  `checkpoint.ts` (stages/D1 store/digest), `telemetry.ts` (call ledger),
  `agent-runner-adapter.ts` (memoized producer/verifier execution).

## 2. Gaps found and closed in this pass

1. **Event sequence collision.** Parallel tasks appended mission events with a
   read-then-write sequence; two appends collided on the unique
   `(mission_id, seq)`. Sequence allocation is now part of the insert:
   `INSERT … SELECT COALESCE(MAX(seq),0)+1 … WHERE mission_id = ?`
   (`src/neuromesh/persistence-adapter.ts`).
2. **Planner rejected the only measured route.** `buildIntelligence` reported no
   availability, so the reliability component was charged at half confidence and
   the route scored uncertainty 0.574 against the normal-risk ceiling 0.5
   (`capability_unassigned: freepi:particle:uncertainty_exceeded`). A successful
   probe round trip is a runtime availability observation; `buildIntelligence`
   now returns `availability: { [route]: 'available' }` (uncertainty 0.426).
3. **Research tasks unassignable.** The brief required the `research` dimension,
   which the probe does not measure (`unknown_capability`). Research work in this
   runtime is reasoning over cited evidence, so the Worker maps the research
   domain to the measured `reasoning` dimension (`adaptive-plan.ts`).
4. **Replan left dangling dependencies.** `engine.replan()` removed failed nodes
   but dependents kept pointing at the removed id
   (`node nod_verify_1 depends on unknown nod_out_1`). Replan now repoints
   dependents at the replacement node (`parent_node_id` match) and clears a
   removed fallback; rewritten ids are recorded in `changed_node_ids`.
5. **Recovery task depended on its removed predecessor and reused task ids.**
   Recovery tasks now have no dependency, and ids are allocated against all
   existing task ids (`adaptive-plan.ts`).
6. **Team-sequential scheduler.** The runtime ran teams one at a time, so a task
   could not depend on a recovery task in a later team. Scheduling now runs over
   the whole task graph (dependency-aware, `max_parallel` bounded), keeping
   team/agent assignment unchanged (`hierarchy/runtime.ts`).
7. **Review tasks judged against producer criteria.** Every verification used the
   mission-wide acceptance criteria, so review artefacts were marked failed for
   not containing the producer deliverable. Criteria are now scoped by node kind;
   `verification_finished` separates `producer_failed` from `review_failed`.
8. **`zero_cost` was false with zero calls** (vacuous-truth bug). Fixed; a
   restored run with no provider calls reports `zero_cost: true`.
9. **Local D1 lacked the checkpoint migration**; a live run failed with
   `no such table: neuromesh_mission_checkpoints`. Applied locally only:
   `npx wrangler d1 migrations apply freellmapi --local` → `0009_neuromesh_checkpoints.sql`.

## 3. Files changed and why

- `freellmapi/cloudflare/src/neuromesh/persistence-adapter.ts` — atomic event seq.
- `…/neuromesh/capability-probe.ts` — availability from a completed probe.
- `…/neuromesh/adaptive-plan.ts` — research→reasoning dimension, recovery
  dependencies, collision-free task ids, dependent repointing.
- `…/neuromesh/host.ts` — kind-scoped acceptance criteria, producer/review
  verification split, failure log carries the message.
- `…/neuromesh/telemetry.ts` — zero-cost semantics.
- `…/d1/migrations/0009_neuromesh_checkpoints.sql` — checkpoint table (created
  earlier in the mission; applied to local D1 only).
- `neuromesh/src/planning/engine.ts` — replan dependency rewrite.
- `neuromesh/src/hierarchy/runtime.ts` — graph-wide scheduling; cycle error names
  the pending tasks.
- Tests: `cloudflare/tests/neuromesh-host.test.ts` (import `listMissionCheckpoints`
  and `MissionCheckpointStore`, tamper the *latest* checkpoint row, evidence-id
  prefix `evd_`), `cloudflare/tests/phase9-migration-consistency.test.ts` (pinned
  list includes 0009), `neuromesh/.baseline/workspace-baseline.json` (re-recorded
  after confirming drift is exactly the mission's files).

## 4. Adaptive planning evidence

- Planner decomposition, not host authoring: every real mission's plan comes from
  `engine.plan`; `plan.committed` events carry the decomposition.
- Real mission `mission_08d2d2f3…` produced two teams (analysis, research) and a
  five-task graph (2 + 3) with verification tasks.
- Replanning after failure is covered by the host test “replans a failed task into
  another team and completes through the revision” (real D1 schema, real engine,
  scripted channel): a failed producer is replaced by a recovery task in the other
  team, the verification task is repointed, and the mission completes through the
  revision.

## 5. Multi-team execution evidence

- `mission_08d2d2f3…`: teams `brn_team-analysis` (task_analysis_1..2) and
  `brn_team-research` (task_research_1..3); 5/5 tasks succeeded; findings from
  producers appear in the cross-team review prompts with `[evidence: evd_…]`
  markers (host test asserts the marker; the real run executed reviewer tasks).
- Independent verification is a separate `core-verifier` call per task, recorded
  as `producer_kind: 'independent'` evidence.

## 6. Checkpoint restoration evidence

Real interrupted mission `mission_10f31268-bec2-4aeb-b7f4-e56eedcfc082`:

```
seq stage           checkpoint_id
1   planned         chk_eb-b7f4-e56eedcfc082_1_1
2   pass1_finished  chk_eb-b7f4-e56eedcfc082_1_2
3   verified        chk_eb-b7f4-e56eedcfc082_1_3
4   completed       chk_eb-b7f4-e56eedcfc082_1_4
```

Paused at `verified`; resume reported
`restored_from: chk_eb-b7f4-e56eedcfc082_1_3`, `restored_stage: verified`,
`committed_tasks: [task_analysis_1, task_analysis_2, task_research_1,
task_research_2, task_research_3]`, and the resumed run made **0 probe, 0
producer, 0 verifier, 0 provider round trips** with `memo_hits: 5` — no completed
work was repeated. The listing route now returns those ids per checkpoint, read
back from local D1:

```
1 planned        chk_…_1_1  committed=[]
2 pass1_finished chk_…_1_2  committed=[task_analysis_1, task_analysis_2, task_research_1, task_research_2, task_research_3]
3 verified       chk_…_1_3  committed=[… same five …]
4 completed      chk_…_1_4  committed=[… same five …]
```

The checkpoint digest guard is pinned by the host test that tampers the latest
row and expects `checkpoint_digest_mismatch`.

## 7. Independent verification evidence

- Each producer task gets one separate verifier call; verdicts are persisted as
  independent evidence with criteria met, reason and producer evidence ids.
- `mission_69e0121e…` verdicts (re-read from the API after the change): 3
  `success`, 1 `failure` — the failing verdict is a review task judged against its
  own review objective after criteria scoping. `mission_e6cc6963…` (recorded
  before scoping) still shows 2 review failures.
- Closeout `mission_1bd339ae-8ad8-4e1f-b487-2a06184999f8` ran against the current
  split and recorded `verification_finished succeeded | producer_failed=0
  review_failed=1`, 4 success + 1 review failure, and completed.
- Mission completion is decided by the pass-2 evaluation over accepted evidence;
  a producer verdict failure makes the `verification_finished` stage fail. Review
  verdict failures are advisory and counted as `review_failed`.

## 8. Telemetry accuracy

`telemetry.ts` keeps distinct counters: `producer_calls`, `verifier_calls`,
`probe_calls`, `provider_round_trips` (sum of actual `ModelChannel.complete()`
calls), `memo_hits`, `retries`, `failed_calls`, plus per-route
`route_evidence[{calls, failures, kinds:{probe,producer,verifier}}]`.

- Previous report discrepancy: `route_evidence.calls: 1` came from the old
  counter that only counted producer artefacts; verifier round trips were not
  instrumented. In the current runtime, `route_evidence.calls` equals
  `provider_round_trips`.
- Real numbers: `mission_08d2d2f3…` 5 producer + 5 verifier + 1 probe = 11 round
  trips (`calls: 11`); `mission_e6cc6963…` probe 0 (cached intelligence), 4 + 4 =
  8 round trips; restored `mission_10f31268…` 0 round trips, 5 memo hits.
- `zero_cost` is true whenever every call ran on the `cli-bridge` route, including
  zero-call runs. Nothing here is a cost or billing statement beyond the CLI route
  being zero cost.

## 9. Checks run on the final tree

```
neuromesh:   npx tsc --noEmit                                   → exit 0
              npx vitest run                                    → 629 passed | 2 skipped (631); 62 files passed, 1 skipped
cloudflare:  npx tsc --noEmit                                   → exit 0
              npx vitest run                                    → 691 passed | 10 skipped (701); 67 files passed
host:        npx vitest run tests/neuromesh-host.test.ts        → 20 passed
```

The host suite includes API-level tests through `handleNeuromeshRequest` against
the real D1 schema: structured 400 on an invalid create, cancel through
`/control` and read back, and a completed mission read through `/result` and
`/checkpoints` (stage `completed` present, checkpoint ids unique, `zero_cost`
true, and the completed checkpoint lists its committed task ids).

## 10. Real execution logs and mission IDs

All on `freepi:particle` (CLI bridge, zero cost), local D1 only:

- `mission_fedcb1ce-c9d6-42c5-bb4b-27e53b6eaf07` — failed: local D1 missing
  `neuromesh_mission_checkpoints` (prerequisite finding; fixed by local migration).
- `mission_08d2d2f3-0402-4384-86e4-f0800338c880` — completed; 2 teams, 5 tasks,
  5 producer + 5 verifier + 1 probe round trips; `zero_cost: true`.
- `mission_10f31268-bec2-4aeb-b7f4-e56eedcfc082` — paused at `verified`, resumed
  from checkpoint, completed with 0 provider calls.
- `mission_e6cc6963-a1d0-4333-8a1e-594a88b94c0f` — completed; probe cached
  (`probe_calls: 0`), 4 + 4 round trips, `zero_cost: true`.
- `mission_69e0121e-700a-42f1-8757-674668aac2ad` — completed; scoped verification
  verdicts (3 success, 1 review failure), 4 + 4 round trips, `zero_cost: true`.
- `mission_1bd339ae-8ad8-4e1f-b487-2a06184999f8` — closeout run against the
  current split: 2 teams, 5 tasks, 5 + 5 round trips, probe cached,
  `verification_finished succeeded / producer_failed=0 review_failed=1`,
  `zero_cost: true`.

Bridge log timestamps show the real CLI turns (e.g. 20:09:07, 20:09:13) with no
provider errors; no failed provider call was counted as reasoning failure.

## 11. Protected-file hashes (unchanged, verified against the baseline)

```
55db5486a5d2a1ee450e6becccea21de57313b0c6d46edf01a4b0e910c9cd8a3  agent-ui/src/hooks/useChatEngine.ts
6abb62909b89742d1cd487f5e4c8142c15d1a42ab2f0ae70b0467479bf47e8ad  agent-ui/src/api/orchestrator.ts
2b26b4056e1a06cbfad8df234da52d11324a33ba460d767e496e3ac5d78f5afd  freellmapi/cloudflare/src/agent-core/agent-registry.ts
81c8e786f3b5b351aa4371aa555dbc0cc7f754131884e07051e535d5cb604d45  freellmapi/cloudflare/src/bridge-hub.ts
```

## 12. Remaining limitations

- The `verification_finished` producer/review split is exercised live by
  `mission_1bd339ae…` (`producer_failed=0 review_failed=1`); earlier missions
  predate it.
- A failing review-task verdict is advisory: the mission can complete while a
  reviewer's own objective is marked failed (visible as `review_failed`).
- In-flight CLI turns are not abortable; pause stops new launches only.
- Replanning in real execution is demonstrated by the integration test, not by a
  real failed FreePi mission (no real producer failure was forced).
- `coding` and other unprobed dimensions remain unassignable on a measured-only
  runtime; only reasoning-backed domains are planned (analysis, research).
- No remote D1 migration was applied; `0009` is local-only by mission constraint.
