# NeuroMesh Phase 2 — M2.3: Durable Cognitive Execution & Recovery

Scope: `neuromesh/` only. No commit, push, deploy, remote D1, Worker deployment, model provider or M2.4 work.
Every result below was produced by a check run in the same session as this report.

## 1. What the milestone adds

| Concern | Module | Guarantee |
|---|---|---|
| Persistence port | `src/durable/contracts.ts` | Async, structured results, `backend`/`durable` per adapter |
| Canonical identity | `src/durable/canonical.ts` | Sorted-key JSON; SHA-256 over `(mission_id, plan_version, unit_index, stage_id)` |
| Revision / CAS | `src/durable/revision.ts` | Monotonic revision, stale rejection, replay classification |
| Event journal | `src/durable/journal.ts` | Contiguous sequences, duplicate rejection, redaction, bounded pages |
| Checkpoint envelope | `src/durable/checkpoint.ts` | Versioned envelope, digest + previous-digest chain |
| Trust boundary | `src/durable/trust.ts` | 11-step revalidation; fresh enforcer run; no stored permission |
| Commit protocol | `src/durable/coordinator.ts` | Replay → revision → sequence → seal → one batch |
| Recovery | `src/durable/recovery.ts` | Explicit states, idempotent begin, bounded attempts |
| Leases | `contracts.ts` + adapters | Fencing tokens, expiry, bounded renewal |
| L1 adapter | `src/durable/adapters/memory.ts` | Same commit rules; injected before-write, storage and torn-write faults |
| L2 adapter | `src/durable/adapters/d1/adapter.ts` | Real D1, single `batch`, read-back verification |
| Migrations | `src/durable/adapters/d1/migrations.ts` | Versioned `0001_durable`, 9 statements, runtime-neutral |
| Runner | `src/durable/runner.ts` | start/commit and revalidate/resume over the real runtime |

## 2. L0 — contract guarantees

- Every persistence operation returns `DurableResult`; no exception crosses the port.
- A commit carries `expected_revision`, a lease fence and a commit token. No last-write-wins path exists for
  mission state; the L1 and L2 adapters both reject a stale revision.
- The checkpoint envelope stores mission id, brain id/type, cycle id, checkpoint id, schema/contract version,
  revision, stage, terminal-or-paused status, validated runtime state, plan and plan version, plan history,
  decision reference with its historical authority record, evidence references with digests, ownership,
  required capabilities, logical sequence, timestamps and integrity block. It stores no chain-of-thought,
  secret or unrestricted mission input; mission and brain are re-supplied from trusted state on load.
- Event kinds are separated: `command`, `domain_event`, `checkpoint`, `artifact`. A journal page is not a
  mission snapshot.
- Recovery states: `recoverable`, `recovery_pending`, `recovering`, `recovered`, `recovery_rejected`,
  `recovery_conflict`, `permanently_failed`; only the last six are persisted.

## 3. L1 — deterministic evidence

`npx vitest run tests/durable-core.test.ts` → **16 passed**.

Covered: revision at creation and after a commit; replay returns the stored receipt without a second
adapter commit; same key with different payload → `idempotency_conflict`; stale revision for a different
operation; commit refused after the lease holder was replaced (`fence_violation`); journal gap and duplicate
event detection; intact checkpoint accepted; tampered content rejected on digest; unregistered brain and moved
ownership rejected; revision/journal-head mismatch classified as conflict; digest-chain mismatch; recovery
request idempotency and the attempt cap; torn write leaves revision 1 with journal head 0 and recovery
`recovery_conflict`; scoped memory recall produces notes; foreign memory reference raises
`memory_reference_invalid`; a decision selecting another plan fails with `decision_plan_mismatch` before
execution.

L1 is explicitly **not durable** (`durable: false`) and is never presented as such.

## 4. L2 — local D1 evidence

`npx vitest run tests/durable-d1.test.ts` → **3 passed** against real local D1 through `wrangler dev`
(state under `neuromesh/tests/d1/.wrangler`). Evidence: `tests/d1/evidence/durable-d1-last-run.json`.

End-to-end scenario executed: migrate 9 statements → start a mission → run the cycle to a pause before
`execution` → commit checkpoint at revision 1 → kill the worker process → start a fresh worker on the same
state → read mission (`revision 1`), journal (`[1]`), checkpoint → re-derive authority and ownership →
`recovery.assess = recoverable` → `RecoveryManager.begin` → resume with a fresh runtime instance → complete →
commit revision 2 with recovery metadata `recovered` → observe journal `[1,2]`, two checkpoints whose digests
chain, mission `completed`, then a repeated resume that changes nothing.

Alternatively verified in the same file: foreign key enforcement on a real insert, and the maximum bound
parameter count across every commit statement (observed 17, limit 100).

Per scenario classification:

| # | Scenario | Expected outcome | Retry safe | Execution continues |
|---|---|---|---|---|
| 1 | Normal pause and resume | `recoverable` → `recovered` | yes | yes |
| 2 | Interruption after commit | checkpoint + revision intact | yes | yes, from checkpoint |
| 3 | Interruption before commit | `recovery_pending` | yes | new cycle |
| 4 | Duplicate resume request | stored metadata returned | yes | no duplicate |
| 5 | Concurrent resume | `lease_conflict` / `recovery_conflict` | yes, later | no |
| 6 | Stale revision | `stale_revision` | yes | no |
| 7 | Expired lease | `lease_expired`, re-acquire | yes | after re-acquire |
| 8 | Authority revoked after checkpoint | `recovery_rejected` | no | needs new decision |
| 9 | Ownership changed | `recovery_rejected` | no | needs new decision |
| 10 | Plan changed | rejected (plan/decision binding) | no | needs new decision |
| 11 | Same key, same payload | `replayed` | yes | no duplicate |
| 12 | Same key, different payload | `idempotency_conflict` | no | no |
| 13 | Missing journal sequence | conflict, no resume | yes after repair | no |
| 14 | Corrupt checkpoint | `recovery_rejected` on digest | no | no |
| 15 | Partial persistence failure | `storage_failure`, then `recovery_conflict` | yes | no |
| 16 | Repeated recovery after failure | attempts capped → `permanently_failed` | until cap | no |

## 5. Verification run in this session

- `npx tsc --noEmit` → exit 0.
- `npx vitest run` → **30 files, 260 tests, 0 failed**.
- `npx vitest run tests/durable-core.test.ts` → 16 passed.
- `npx vitest run tests/durable-d1.test.ts` → 3 passed.
- `node tests/d1-spike/run-d1-spike.mjs` (M2.0 compatibility) → `68 passed, 0 failed`.
- `npx vitest run tests/baseline.test.ts tests/isolation.test.ts` → 9 passed (3 baseline, 6 isolation).
- Scope: every M2.3 source, test, migration and evidence file is under `neuromesh/`; no file outside it was
  edited by M2.3. Generated `agent-ui/dist` artifacts refreshed by an unrelated build during the session are
  left untouched.

## 6. Unimplemented, unmeasured and known limitations

- CPU time is **unmeasured**: no deployment exists, so no claim is made about the 10 ms free-tier or the
  6 ms provisional target. Local timings include process startup and are not Worker CPU measurements.
- Durability is proven only for a single local D1 instance on one machine. Multi-colo replication,
  production D1 and Worker restarts are out of scope and untested.
- The runtime assumes one coordinator commit per settle; a crash between runtime completion and commit
  leaves the mission resumable from its last checkpoint, and no execution side effect is replayed because
  execution is in-process and bounded to the cycle.
- Checkpoints are stored as JSON in one row; very large missions can exceed comfortable D1 row sizes. The
  event payload limit (8 KiB) and 16-event commit cap are enforced, but checkpoint growth is not yet capped.
- `RecoveryManager.begin` is idempotent per request id; two different request ids racing are serialised by
  the lease, not by an additional recovery-row CAS.
- The memory gateway is scope-safe for the shipped adapter; a future store must preserve the same contract.
- API/service code: this milestone is an internal runtime and persistence library inside `neuromesh/`; the
  request defined no HTTP surface, so no endpoint was added.

## 7. Scope and evidence integrity

- All new source, migrations, tests and evidence live under `neuromesh/`. The only touch outside the new
  subtree is the existing additive barrel export in `src/index.ts` and this report.
- M2.0 evidence (`spike/d1/evidence/…`, `spike/d1/last-run.json`) is not modified by M2.3; the spike is re-run,
  which rewrites only its own `last-run.json` as it always does.
- M2.1 and M2.2 acceptance reports are unchanged.

## 8. Decisions recorded

AD-28 durable port is additive; AD-29 replay before revision; AD-30 checkpoint is evidence, not permission;
AD-31 one batch and read-back; AD-32 memory is recall-only behind one gateway; AD-33 terminal cycles record
one non-resumable checkpoint.

## 9. Final acceptance closure (2026-12-05T22:30Z, current final tree)

No implementation, test or evidence file was changed for this closure; only this section was added. Every
result below was produced by a command run against the current tree in this closure.

| Check | Command | Result |
|---|---|---|
| Type check | `npx tsc --noEmit` | exit 0 |
| Full suite | `npx vitest run` | 30 files, 260 tests, 0 failed |
| Baseline + isolation | `npx vitest run tests/baseline.test.ts tests/isolation.test.ts` | 9 passed (3 baseline, 6 isolation) |
| Durable D1 (L2) | `npx vitest run tests/durable-d1.test.ts` (inside the full suite) | 3 passed; evidence rewritten `tests/d1/evidence/durable-d1-last-run.json` at 22:30:22Z |
| M2.0 D1 compatibility spike | `node tests/d1-spike/run-d1-spike.mjs` | **68 passed, 0 failed**; 68 `PASS` lines; raw JSON `spike/d1/last-run.json` (22:30:38Z) |

The report keeps the six distinctions separate and none is overstated:

1. Current-tree TypeScript and full-suite results — §9 table above, superseding nothing in §5.
2. Current-tree durable D1 results — 3/3 with the regenerated evidence file; the earlier §5 figure says the
   same and the evidence file carries the new timestamp.
3. The newly rerun M2.0 spike — 68/0 at 22:30:38Z; its archived evidence file
   `spike/d1/evidence/m2.0-d1-spike-2026-12-05T205444Z.json` (21:09) was not modified; only the spike's own
   `last-run.json` was rewritten, as it always is.
4. CPU time — still **unmeasured** (§6); no deployment exists and no measurement is claimed.
5. Multi-colo / production D1 — **untested** (§6); local single-instance D1 only.
6. Uncapped checkpoint row size — still an open limitation (§6), not fixed by this closure.
7. Lease-based concurrent recovery serialisation — still the stated behaviour (§6): different request ids
   racing are serialised by the lease, not by a recovery-row CAS.

Scope and evidence integrity: the protected baseline (`.baseline/`) is validated by `tests/baseline.test.ts`
and scope isolation by `tests/isolation.test.ts`, both green. All M2.3 work remains under `neuromesh/`.
M2.1 (`research/phase2-m2.1-acceptance-report.md`) and M2.2 (`research/phase2-m2.2-acceptance-report.md`)
reports keep their original timestamps (21:12 and 21:33) and M2.0 archived evidence is untouched.

No remote D1, no Worker deployment, no commit, push or external subsystem access was performed: both
`wrangler.jsonc` files bind placeholder database ids (`…-000000000000` / `…-000000000001`), the spike runner
records `--remote` as never passed, and the repository still holds only its starting commit with every
project file untracked.

**Recommendation: ACCEPT M2.3.** M2.4 not started.
