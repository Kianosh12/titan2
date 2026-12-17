# NeuroMesh Master Completion — Nineteen-Scenario Matrix

Source: NEUROMESH-MASTER-COMPLETION-001 §10 (Phase 8). Compiled 2026-12-07 against the current
tree, then re-scoped on 2026-12-07 to the provider infrastructure that actually exists: the FreePi
CLI bridge is the only connected route, and it serves three zero-cost models. Every row states the
execution kind, so a deterministic test result is never presented as a live observation.

## 1. Provider infrastructure as observed (not taken from documentation)

- **Connected route.** The Local Execution Bridge is the only provider path in use
  (`/v1/freepi/bridge/status` → `connected: true, runtimes: 1`). Worker and mission host run
  locally on :8787 against local D1; nothing was deployed.
- **Model catalog, read from the signed-in CLI's own picker** (`/model` in the live session, 32
  entries, tagged by the CLI itself — not from the repo's static provider list):
  - **Free Unlimited (zero-cost, the three usable models):** Particle-1, DeepSeek V4.1 Flash,
    GLM 5.3 Flash.
  - **Free but credit-metered (~0.2–0.9x):** GPT-OSS 20B, Hy4 Flash, Ling 3.0 Flash, Ling 3.1
    Flash, Qwen 3.7 Flash, Solar Mini 4. Reachable on the same route, but they bill the credit
    balance, so they are outside a zero-cost validation scope.
  - **Premium Credits Only (paid):** the remaining 23 entries, including DeepSeek V4 Pro,
    DeepSeek V4.1 Flash 600tps, DeepSeek V4.1 Flash Abliterated. Classified **NOT_CONNECTED /
    OUT_OF_CURRENT_SCOPE** for this pass — not as failed providers.
- **Routing reality.** `freellmapi/cloudflare/src/providers/freepi-bridge.ts:105` sends only the
  prompt, timeout and task id to the bridge; `freellmapi/bridge/bridge.mjs` has no model switch.
  A `freepi:<name>` string is a label on the request, not a model pin: the model that answers is
  whichever one the CLI session selected. The host therefore records `route_evidence.model_id:
  null` for every mission (observed on all four runs below).
- **How the model is attributed here.** The CLI writes each model switch to its session transcript
  (`~/.free-pi/agent/sessions/--tmp-freepi-workspace--/*.jsonl`): `deepseek-v4.1-flash` at
  00:41:52Z, `glm-5.3-flash` at 00:45:40Z, `particle` at 00:59:23Z. Each mission below falls
  wholly inside one such window, which is what ties the mission to its model.
- **Cost.** All runs used the free tier / bonus credits (day allowance had been spent);
  `cost_policy: zero_cost_cli`, `allow_paid: false`, no paid model was selected.

## 2. Live validation of scenarios 1–4 on the connected route

All four missions ran on 2026-12-07 against the local Worker, local D1 and the real FreePi bridge.
Provider round trips are counted from `route_evidence`; verification verdicts from the persisted
mission result.

| # | Route | Model (attributed from the CLI transcript) | Mission id | Provider round-trip evidence | Verifier result | Acceptance result | Synthesis result | Cost | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1 | `freepi:particle` | particle (switch 00:59:23Z) | `msn_nm-live-s12d-particle-2026-12-07` (00:59:30–01:01:41Z) | 8 calls — 4 producer + 4 verifier, 0 failed, `model_id: null` | 4 verdicts, all `success`, `agt_core-verifier-1..4` | `completed`; one team, one criterion | `supported`, 1 topic, 4 findings, 0 skipped | zero-cost CLI, bonus credits | **PASS** |
| 1 (multi-team form) | `freepi:deepseek-v4.1-flash`, `freepi:glm-5.3-flash` | deepseek-v4.1-flash (00:41:52Z) / glm-5.3-flash (00:45:40Z) | `msn_nm-live-s12-deepseek-2026-12-07` (00:42:00–00:44:42Z); `msn_nm-live-s12c-glm-2026-12-07` (00:52:52–00:58:53Z) | 11 calls (1 probe, 5 producer, 5 verifier), 0 failed; 7 calls (4 producer, 3 verifier) + 3 failed attempts on the retry pass | 5 verdicts: 2 success, 3 failure; 4 verdicts: 1 success, 3 failure | `failed` — `verification_refused` | `supported`, 1 topic; 1 finding with 4 skipped (DeepSeek), 1 finding with 4 skipped (GLM) | zero-cost CLI | **FAIL** — see §5, defect D1 |
| 2 | same two missions | deepseek-v4.1-flash | `msn_nm-live-s12-deepseek-2026-12-07` | per-team producer and verifier calls counted separately (analysis and research tasks) | per-task verdicts, distinct evidence id per artifact | refused by the mission-wide criterion gate, not by missing team findings | 1 finding retained from 1 verified artifact, 4 skipped | zero-cost CLI | **PASS** (separate per-team findings produced and independently judged; refusal recorded under scenario 1) |
| 3 | — | — | — | no live run produced a dependency edge spanning two teams | — | — | — | — | **BLOCKED** — plan shape, not provider: both multi-team plans (`s12`, `s12c`) contained review nodes over their own producers only, and the graph edges are not exposed in the mission result or snapshot, so the edge cannot be proven from live data |
| 4 | all four missions | particle, deepseek-v4.1-flash, glm-5.3-flash | ids above | 4–5 verifier calls per mission, counted apart from producer calls in `route_evidence.kinds` | evaluator ids `agt_core-verifier-1..N` distinct from every producer agent; digest-checked evidence per invocation | consumed by the acceptance gate; independent verdicts recorded even when refused | — | zero-cost CLI | **PASS** |

Model-attribution note: `model=` is empty in the per-task stage lines (`model=unknown`) for all
four missions, because the bridge reply carries no model id (see §1). The model column above comes
from the CLI transcript switch timestamps, which is the only live source that names the model.

## 3. Fallback test (requirement: only where a real alternative exists)

Not testable, and not simulated. There is no per-request model selection inside the route
(`freepi-bridge.ts:105`) and no failover path in `src/neuromesh/` — recovery is replan
(`retry` / `revise_deliverable`), not provider substitution. One real provider failure occurred
during the GLM run `msn_nm-live-s12b-glm-2026-12-07` (00:45:46–00:49:59Z): the bridge refused with
`provider_unavailable` — "free-pi CLI is busy" — 3 unreached calls recorded as failures with 0
round trips. No failover happened and none was reported; the mission replanned with
`revise_deliverable` and still failed. That is the honest observation: fallback capability is
absent, so it is classified **NOT TESTABLE**, not FAILED.

## 4. Completion classification

- **ENGINEERING COMPLETE** — pipeline stages exist and run end to end on the real route:
  planning, per-team execution, per-invocation independent verification, evidence provenance,
  collective synthesis, checkpoint/resume, telemetry. Proven by `msn_nm-live-s12d-particle-2026-12-07`
  reaching `completed` with 8 real round trips, 4 distinct verifier identities and synthesis
  `supported`.
- **VALIDATED AGAINST CURRENT FREEPI INFRASTRUCTURE** — scenarios 1, 2 and 4 above, on Particle-1,
  DeepSeek V4.1 Flash and GLM 5.3 Flash, zero-cost, local Worker and local D1. Multi-team missions
  run fully on that infrastructure but are refused by defect D1, so multi-team **completion** is
  not validated.
- **UNCONNECTED PROVIDER INTEGRATIONS** — 6 credit-metered free models and 23 premium models in
  the CLI catalog, plus every non-FreePi provider in the Worker's HTTP pool. NOT_CONNECTED /
  OUT_OF_CURRENT_SCOPE; they are neither required for engineering completion nor reported as
  failed.
- **FUTURE EXPANSION WORK** — per-request model selection and model attribution in telemetry
  (D2), task-to-criterion assignment (D1), cross-team dependency plans and edge export (scenario
  3), and in-route failover (fallback).

## 5. Open engineering items found by the live runs

- **D1 — mission-wide criteria applied to every producer artifact.**
  `freellmapi/cloudflare/src/neuromesh/host.ts:809-811` runs `enforceAcceptance(reported,
  acceptanceCriteria)` with the mission's whole criteria list for each producer, and there is no
  task-to-criterion assignment anywhere in the plan. A mission whose criteria are distributed
  across teams therefore cannot be accepted: both multi-team runs were refused with
  `acceptance criteria not evidenced: research reports a measured cause | the cross-team review
  cites both teams and names the decisive finding`. Single-team, single-criterion missions pass.
  Not fixed in this pass: it is a behaviour change in the acceptance contract, outside a
  documentation/validation scope.
- **D2 — model identity is not propagated.** `route_evidence.model_id` is `null` and per-task stage
  lines read `model=unknown`, because the bridge does not return the model and the transcript only
  records it on a switch. Provenance of "which model answered" currently rests on the CLI
  transcript, not the mission record.

## 6. Deterministic scenario results (unchanged, re-stated for completeness)

These rows are in-repo integration tests with a scripted `ModelChannel`: no provider round trip.
They were re-run after the report edits in this pass (2026-12-07, 01:08Z) and are green:
`freellmapi/cloudflare` — typecheck and `tsc --noEmit` exit 0, vitest 718 passed / 10 skipped across 70 files;
`neuromesh` — `tsc --noEmit` exit 0, vitest 645 passed / 2 skipped across 64 files; the workspace drift guard
`neuromesh/tests/baseline.test.ts` 3/3.

| # | Scenario | Executing test(s) | Kind | Result |
|---|---|---|---|---|
| 1 | Normal multi-team mission | `neuromesh-host.test.ts > runs one mission across two teams, with cross-team review and findings exchange` | deterministic integration | passed |
| 2 | Research and analysis teams produce separate findings | same test (`document.passes`, per-team tasks) + `cognitive-runtime.e2e.test.ts > runs a real mission through critique, authority, execution failure and replanning` | deterministic integration | passed |
| 3 | Cross-team dependency scheduling | `neuromesh-host.test.ts > runs one mission across two teams…` (review task depends on both teams) + `phase-e-supervisor.test.ts > marks dependents of a failed task blocked and counts failures` | deterministic integration | passed |
| 4 | Successful independent verification | `neuromesh-host.test.ts` two-pass test (verdict per producer, evaluator ids distinct) | deterministic integration | passed |
| 5 | Missing acceptance criterion rejection | `neuromesh-host.test.ts > refuses completion when the verifier claims success without evidencing every criterion`; `neuromesh-acceptance.test.ts` | deterministic integration | passed |
| 6 | Producer failure and adaptive replanning | `neuromesh-host.test.ts > replans a failed task into another team and completes through the revision`; `classifies an empty deliverable … replans` | deterministic integration | passed |
| 7 | Provider outage classification | `neuromesh-host.test.ts > persisting a provider failure` (`provider_unavailable`, not a substantive rejection) | deterministic integration | passed |
| 8 | Correlated evidence rejection | `phase7-final-verification.test.ts > flags one evidence body reused as two independent sources` | deterministic integration | passed |
| 9 | Genuine contradictory findings | `neuromesh-synthesis.test.ts > reports a contradiction between two independently verified teams on the same topic` | deterministic integration | passed |
| 10 | Central Brain arbitration | `hierarchy-negotiation-replay.test.ts > replays a committed outcome without renegotiating and still arbitrates centrally`; `mesh-collaboration.test.ts > resolves it only through central arbitration` | deterministic integration | passed |
| 11 | Unresolved material disagreement | `neuromesh-synthesis.test.ts > returns insufficient evidence when nothing was verified`; `phase3-organization.test.ts > scenario P` (unresolved authority routed up) | deterministic integration | passed |
| 12 | Pause and checkpoint restoration | `neuromesh-host.test.ts > restores a paused mission from its pass1 checkpoint without repeating one producer call` | deterministic integration | passed |
| 13 | Resume without repeating completed provider calls | same test (exact producer-call count) | deterministic integration | passed |
| 14 | Corrupted evidence rejection | `hierarchy-evidence-provenance.test.ts` (identity/payload tamper, legacy digest, label-only independence); `neuromesh-synthesis.test.ts > never counts evidence whose digest does not match its identity` | deterministic integration | passed |
| 15 | Corrupted checkpoint rejection | `neuromesh-host.test.ts > refuses a checkpoint whose stored plan was tampered with` | deterministic integration | passed |
| 16 | Arbitration interruption and recovery | composed: `hierarchy-negotiation-replay.test.ts` (committed outcome replays, no renegotiation) + host checkpoint restore. No single test interrupts a process mid-arbitration. | deterministic integration (composed) | passed, with noted gap |
| 17 | Zero-cost telemetry accuracy | `neuromesh-host.test.ts` mission telemetry suite (`counts an unreached attempt as a failed call, not a provider round trip`; `defaults to the zero-cost FreePI channel`). The live GLM run reproduces the unreached-attempt case: 3 failed calls, 0 round trips. | deterministic integration + one live observation | passed |
| 18 | Mission completion with advisory review failure | `neuromesh-host.test.ts > completes when an advisory review fails its own objective` | deterministic integration | passed |
| 19 | Mission rejection with mandatory criteria failure | `neuromesh-host.test.ts > refuses completion when the verifier claims success without evidencing every criterion`; `phase-e-supervisor.test.ts > refuses completion when a test criterion has no execution evidence` | deterministic integration | passed |

## 7. Vocabulary

- **passed / passed (deterministic)** — the mapped test ran in this workspace and asserted the
  scenario's outcome.
- **PASS** — a live mission on the connected route produced the scenario's observable outcome;
  the mission id and the evidence behind it are in §2.
- **FAIL** — a live mission ran and the scenario's outcome did not hold. Recorded, not softened:
  both multi-team completions fail on defect D1.
- **BLOCKED** — the scenario needs a capability that does not exist yet (scenario 3: no
  cross-team edge in the plan, and edges are not exported). Reason named, never a provider excuse.
- **NOT RUN** — no executing test and no live attempt (none).
- **NOT TESTABLE** — the capability is absent, so a test would have to be simulated (§3).

## 8. Notable findings

- Scenario 18 was **failing** before the 2026-12-07 pass: any failed verdict failed the mission.
  Review nodes now carry `advisory: true` from the plan origin; a failed review verdict stays in
  `verification` and `advisory_review_failures` but no longer rejects satisfied producers.
- A review node is judged against **its own objective** (`origin.objective`), not the reviewed
  task's criteria.
- Synthesis reports `insufficient_evidence` when nothing was verified, and findings carry
  `verification_status` with `confidence`/`uncertainty` left null instead of an invented 1/0. All
  three live missions that reached synthesis reported `supported` with 1 topic.
- The live runs added two findings the deterministic suite could not: D1 (multi-team criteria
  scoping) and D2 (model identity not propagated).
