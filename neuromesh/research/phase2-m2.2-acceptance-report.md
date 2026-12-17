# NeuroMesh Phase 2 / M2.2 — Cognitive Engine Contracts & Cognitive Cycle Runtime

Status: implemented and tested. Scope: `neuromesh/` only. No commit, push, deployment, remote D1,
provider connection or M2.3 work.

## 1. What shipped

- `src/cognitive/contracts.ts` — ten versioned engine contracts with typed input/output, capability
  declarations, structured `CognitiveError`s, input/output validators and the stage→engine table.
- `src/cognitive/registry.ts` — engine registry with explicit replacement, version selection and
  capability gates (deterministic, no model inference, no external side effects by default).
- `src/cognitive/cycle.ts` — validated transition table, immutable cycle state, stage-sequence and
  completion-coverage guards.
- `src/cognitive/trace.ts` — structured cycle trace, bounded redacted summaries, raw-reasoning omission,
  trace validation.
- `src/cognitive/authority-gate.ts` — the only path from a proposed decision to execution: trusted brain
  lookup, mission identity, ownership containment, `AuthorityEnforcer.check` + `verifyDecisionAuthority`.
- `src/cognitive/memory.ts` — working/durable memory contract, scoped writes, provenance requirement,
  process-local adapter.
- `src/cognitive/runtime.ts` — the orchestrator: retries, cancellation, declarative pause/resume
  checkpoints, critique-driven revision, evaluation-driven replanning, trace assembly.
- `src/cognitive/index.ts` and an additive export from `src/index.ts`.
- Tests: `tests/cognitive-contracts.test.ts` (12), `tests/cognitive-cycle.test.ts` (7),
  `tests/cognitive-runtime.e2e.test.ts` (16), fixtures in `tests/cognitive-fixtures.ts`.

## 2. Implemented and tested capabilities

| Requirement | Evidence |
| --- | --- |
| Ten explicit engine contracts with typed IO, versions, capabilities, structured errors | `cognitive-contracts.test.ts` — all ten validate; empty payloads rejected for input and output |
| Engine substitution without touching the runtime | `substitutes an engine…`, `supports an always-accepting critic…` |
| Correct stage ordering / invalid transitions rejected | `cognitive-cycle.test.ts` transition table and `assertStageSequence` |
| Full multi-stage cycle over real fixtures | end-to-end test: 16 trace entries, all ten stages |
| Critique causes a plan revision | plan v1 rejected (`invalid_plan`), plan v2 accepted |
| Evaluation failure triggers replanning | injected failure at `stp_2` → evaluation `fail` → plan v3 with remediation step |
| Authority denial blocks execution | wrong area → `authority_denied`, no execution stage run |
| Local Brain ownership enforcement | plan scope `finance` against `core` ownership → `ownership_violation`; missing ownership fails closed |
| Cancellation and bounded retries | cancelled-before-stage test; retryable failure retried twice; 3-attempt exhaustion test |
| Pause/resume checkpoint | pause before `decision`, resume completes the same cycle id |
| Trace completeness and redaction | trace validation tests, secret/reasoning redaction tests, decision refs asserted |
| Determinism | two identical runs produce equal plans, traces and transitions |
| Missing evidence / contradictory evidence | critic findings (`missing_evidence`, `contradiction`) covered by fixture rules and validators |

## 3. Mock-only behavior

The ten engines in `tests/cognitive-fixtures.ts` are deterministic fixtures, not model inference. Their
outputs are pure functions of the typed input (the executive additionally counts one injected failure).
No provider is called anywhere in M2.2; nothing in the report claims model quality.

## 4. Deferred capabilities

- Any engine backed by a real model. The registry can register one with `allowModelInference`, but the
  runtime refuses to execute it (`model_inference_unavailable`), so no fake inference is shipped.
- Durable checkpoint persistence. `CycleCheckpoint` is plain data and resume works across runtime
  instances, but no D1/KV adapter is wired; the in-memory memory adapter is process-local and labelled so.
- Tool execution / external side effects. The executive engine coordinates approved cognitive steps only;
  `side_effects` is `none` for every accepted engine.
- Distributed/P2P execution, arbitration, and the full cognitive cycle across multiple brains.
- Relevance of plans/hypotheses cannot be measured yet: there is no judged task set, so no quality metric
  is claimed.

## 5. Known limitations

- The runtime requires the `memory` engine to be registered for the registry to be "complete", but the
  cycle itself writes through the memory store, not through the memory engine. The engine contract exists
  and is validated; routing writes through it is future work.
- `validateEngineInput` is a boundary check for adapters, not a full schema of every nested field; the
  critical outputs (plan, critique, evaluation, execution report, knowledge, decision) are fully validated.
- A decision that the gate denies is retried up to `max_attempts_per_stage` only if its error is marked
  retryable; denial is non-retryable by design, so the cycle fails immediately.
- Ownership containment is checked per plan step against the registered ownership; it does not re-validate
  the ownership record's parent-child relationship (M2.1 keeps that as an explicit call).
- The trace keeps summaries (96 chars per string, 3 items per array, depth 3), so it is an audit index, not
  a replay log; plan and evaluation history is separate and complete.
- `completed` requires every stage except `replanning`; a cycle that never fails evaluation legitimately
  never enters replanning, and the trace says so.

## 6. Unmeasured performance claims

No CPU, latency or memory figure is claimed. The 10 ms Free Tier CPU budget and the 6 ms provisional
target from M1 remain **unmeasured targets**, not results. Nothing in M2.2 was profiled on a Worker.

## 7. Verification run in this milestone

```
$ npx tsc --noEmit
(exit 0)

$ npx vitest run
Test Files  28 passed (28)
     Tests  241 passed (241)

$ node tests/d1-spike/run-d1-spike.mjs --json /tmp/m22-d1-run.json
summary: 68 passed, 0 failed — raw JSON: /tmp/m22-d1-run.json
```

The M2.0 evidence in `spike/d1/evidence/` and `spike/d1/last-run.json` was not modified: this run wrote
its JSON to `/tmp` instead of the default path. The protected-workspace baseline test
(`tests/baseline.test.ts`) ran as part of the 28-file suite and passed, so no protected file changed.

## 8. Scope

Every changed file is under `neuromesh/` (`src/cognitive/*`, `tests/cognitive-*`, this report and the ADR
append). The only edit to a pre-existing source file is an additive `export * from './cognitive/index.js'`
line in `src/index.ts`; no Phase 1 contract was changed.

## 9. Architecture decisions

AD-22 … AD-27 in `research/architecture-decisions.md` record the engine/registry gate, the transition
table and conditional replanning, the separate authority gate, monotonic plan revisions, scoped
non-durable memory, and summary-only traces.

M2.3 has not been started.
