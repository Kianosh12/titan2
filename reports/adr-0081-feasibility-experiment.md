# ADR 0081 Feasibility Experiment — Two-Team Independent Contradiction

**Mission:** `msn_adr0081-feasibility-2026-12-06`
**Date:** 2026-12-06, 22:09:11Z → 22:12:01Z (170 s)
**Route:** `freepi:particle` on channel `cli-bridge`; `allow_paid: false`; host-resolved `cost_policy: zero_cost_cli`; `zero_cost: true`
**Environment:** existing local Worker + local D1 (`.wrangler/state/v3/d1`), no deploy, no commit, no remote database.
**Status:** mission `failed`; **experiment verdict: assumption UNPROVEN**, with one previously reported structural blocker **retracted as a methodology error**.

---

## 1. What was asked

Run one real, zero-cost mission to establish whether the existing NeuroMesh runtime can produce, inside a single mission:

1. at least two distinct Team Brain contributors;
2. independently verified evidence from both sides;
3. a genuinely contradictory synthesis topic;
4. evidence independence established by the existing Core implementation.

No implementation of ADR 0081; no source, test, migration, baseline or ADR changes; the four protected files untouched; no Bridge process stopped or reconfigured.

---

## 2. What the runtime actually did

Objective: whether a mandatory four-day (32-hour) work week raises or lowers output per employee in small professional-services firms.

```
stages:      planned → pass1_finished(failed) → replanned → pass2_finished(failed) → mission_failed
checkpoints: chk_…_1_1 planned | chk_…_1_2 pass1_finished | chk_…_2_3 replanned
```

| task | agent | outcome |
|---|---|---|
| `task_analysis_1` | `agt_analysis-1` (brn_team-analysis) | succeeded, accepted by verifier |
| `task_research_1` | `agt_research-1` (brn_team-research) | failed — "FreePi bridge: bridge execution timed out" |
| `task_research_2` | `agt_research-2` | dependency_blocked |
| `task_research_3` | `agt_research-1` | dependency_blocked |
| `task_research_4` | `agt_research-2` (brn_team-research) | succeeded, accepted by verifier (after replan) |

Both accepted artifacts were verified `success` by `agt_core-verifier` against all three acceptance criteria (`task_analysis_1` 4658 ms, `task_research_4` ~4 s).

Telemetry (from the persisted mission result): 4 successful provider round trips + 1 call that never reached the model, 3 producer calls, 2 verifier calls, 4 retries, 6 memo hits, 1 replan, 0 paid calls.

---

## 3. Criterion-by-criterion

| # | Criterion | Result | Evidence |
|---|---|---|---|
| 1 | Two distinct Team Brain contributors | **PASS** | `brn_team-analysis` produced `task_analysis_1`; `brn_team-research` produced `task_research_4`. Distinct brains, distinct artifacts, one mission. |
| 2 | Independently verified evidence from both sides | **PASS (record level)** | `evd_task_analysis_1-independent`, `evd_task_research_4-independent`: `producer_kind: independent`, `evidence_level: verified`, `observed_outcome: success`, digest present and matching. |
| 3 | A genuinely contradictory synthesis topic | **FAIL** | Both teams converged: analysis "about 7–8% centrally lower"; research "It does not raise it." Same `value`, so `synthesizeFindings` returns `supported`, never `contradictory`. Two findings in, one value out. |
| 4 | Independence established by Core | **NOMINAL** | `checkEvidence` returns `independent: true`, `rank: 2` for both — but both records carry `producer_brain_id: brn_core`, and `independent` short-circuits to `true` for `producer_kind === 'independent'` (`neuromesh/src/hierarchy/evaluation.ts:287-293`). Independence is asserted by label, not by distinct producers. |

Measured, from the persisted `completed` checkpoint:

```
evd_task_analysis_1-independent  producer_kind: independent  producer_brain: brn_core  level: verified  digest: 9072…4acb
evd_task_research_4-independent  producer_kind: independent  producer_brain: brn_core  level: verified  digest: present
```

---

## 4. Correction to the previous report

The earlier pass of this experiment concluded that the host's evidence carries no digest, that `checkEvidence` therefore always fails `digestValid`, and that `contradictory` is structurally unreachable without a code change. **That conclusion was wrong, and it was my error, not a runtime defect.**

Cause: I called `checkEvidence` directly over records taken from the host's in-memory list, which is typed `Omit<OriginalEvidence,'digest'>` (`freellmapi/cloudflare/src/neuromesh/host.ts:316`). The real path pushes those records through the Core evidence port, whose `putEvidence` computes the digest when it is absent:

```ts
// neuromesh/src/hierarchy/evaluation.ts:202-206
const record: OriginalEvidence = { ...input, digest: input.digest ?? (await digestOf(input.payload)) };
```

Re-run through that path (`InMemoryEvaluationEvidence.putEvidence`, as `neuromesh/src/hierarchy/runtime.ts:461-464` does):

```
CHECK evd_task_analysis_1-independent  digestValid: true  independent: true  rank: 2  producer: brn_core  kind: independent
CHECK evd_task_research_4-independent  digestValid: true  independent: true  rank: 2  producer: brn_core  kind: independent
SYNTH (digest recomputed)   [{"status":"supported"}]
SYNTH (digest hardcoded)    [{"status":"supported"}]
```

So the digest gate is satisfied on the real path. Nothing in the runtime blocked the evidence; the blocker was my test harness.

---

## 5. What the corrected reading does show

Two defects in the arbitration-relevant plumbing, both found by reading the code after the run:

**5.1 The synthesis adapter fabricates evidence quality.** `evidenceForOutputs` (`neuromesh/src/planning/collaboration.ts:121-133`) builds the synthesis evidence record with `independent: true`, `digest_valid: true` and `level` defaulting to `'verified'`, with `producer_brain_id` set to the producing output's own brain. Every input to a synthesis decision therefore arrives already "verified, independent, intact" regardless of what the runtime actually checked. This is the opposite failure from the one I reported before: the arbitration gate can be too permissive, not too strict.

**5.2 Mission-level error code hides provider outages whenever one task succeeds.** `providerFailureCode` (`freellmapi/cloudflare/src/neuromesh/host.ts:279-288`) returns `null` if *any* first-pass task succeeded (`:282`). Here `task_analysis_1` succeeded while `task_research_1` timed out, so the mission was stamped:

```
status: failed
error_code: verification_refused
error_message: at least one task was not accepted by independent evaluation
```

Both verifications returned `success`; no task was rejected by evaluation. The true cause — `provider_unavailable` on `task_research_1`, plus two `dependency_blocked` dependants — is recorded correctly in `result.failure`, but the mission row and the docstring at `host.ts:271` ("a generic `verification_refused` would hide a provider outage behind an evidence verdict") say otherwise. The guard only fires when *no* task succeeded.

---

## 6. Verdict

**UNPROVEN for ADR 0081's riskiest assumption**, on one ground only: criterion 3. The runtime can produce two distinct team brains and two independently verified records in one zero-cost mission, and the evidence path validates digests properly. It did not produce a contradiction, because the two teams independently reached the same conclusion — which is a property of the question, not of the engine.

The structural blocker reported in the previous pass **does not exist** and is withdrawn from the ADR's risk register.

To settle criterion 3, the next run needs a question with a defensible split, not a code change. Two candidates that divide verified evidence rather than opinion: (a) a question whose answer differs between published field experiments and operational arithmetic (the two teams' methods differed here but not their conclusions); (b) a question whose two teams are deliberately given non-overlapping evidence populations.

Recommendation for ADR 0081 before implementation: treat 5.1 as a blocking prerequisite. A binding arbitration decision built on `digest_valid: true` injected by the adapter would be evidence-free by construction, and the ADR's own gate ("binding only on sufficient independent verified evidence") cannot hold on top of it.

---

## 7. Reproducibility notes

- Mission, stages, checkpoints, evidence and result are persisted in local D1 (`neuromesh_missions`, `neuromesh_mission_checkpoints`, `neuromesh_mission_stages`, `neuromesh_mission_events`) under mission id `msn_adr0081-feasibility-2026-12-06`.
- The digest/independence re-check was run as a throwaway probe outside the repository (`vitest` with root `/tmp/nmprobe` importing `neuromesh/src` directly); no test file was added to the project and no source file was touched.
- Protected files: nothing was written to `agent-ui/src/hooks/useChatEngine.ts`, `agent-ui/src/api/orchestrator.ts`, `freellmapi/cloudflare/src/agent-core/agent-registry.ts`, `freellmapi/cloudflare/src/bridge-hub.ts`.
- FreePi and Bridge processes were used as they were; none was stopped, restarted or reconfigured.

**Assumed:** finding confidence values 0.78 (analysis) and 0.74 (research) are the producers' declared figures from their `NEUROMESH_STATUS` lines; uncertainty 0.20 was assumed for the synthesis re-check, since the artifacts do not declare one.
