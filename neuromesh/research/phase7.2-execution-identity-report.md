# NeuroMesh — Phase 7.2 Execution Identity (WP-01 + WP-04)

**Date:** 2026-12-07
**Scope:** report only. No production code, test, baseline or governance file
was created or modified in this pass; the only new file is the evidence JSON
named below. No commit, push, deployment, migration, secret exposure or paid
provider route.

## Verdict

| Item | Status | Basis |
|---|---|---|
| WP-01 contract (required/requested/actual/provider/status) | **PASS** | 22 NeuroMesh + 9 Cloudflare tests, §2 |
| Enforcement is fail-closed for a critical role | **PASS (live)** | mission refused before any task ran, §3 M1 |
| No silent substitution | **PASS (live)** | mismatch recorded and reported, never reported as the required model, §3 M2 |
| Live invocation-level attribution is captured | **PASS (live)** | 25 invocations recorded with route, channel, model, status, source, timestamp, §3 |
| Requested model is actually executed | **FAIL** | every route label was answered by `particle`; R12 reproduced, §4 |
| Unattributed / mismatch / confirmed statuses exercised live | **PASS** | four distinct statuses observed, §3 |
| fallback / unavailable / not_required exercised live | **NOT RUN** | unit tests only, §5 |
| Capability probe is equivalent to a live mission | **NOT CLAIMED** | probe measures one route once; missions measure producers and verifiers |

**Central Brain model assignment is enforceable as a contract and is not
verified as an execution fact.** The mechanism refuses or reports correctly;
the identity it must check cannot be proven through the FreePi CLI.

## 1. What the contract does

`neuromesh/src/integration/model-assignment.ts`

- `providerOfRoute` (`:91`) and `evaluateRoleAssignment` (`:130-205`) map
  evidence to `confirmed | mismatch | fallback | unavailable | unattributed |
  not_required`. Only an invocation with `status: 'attributed'` whose
  `model_id` equals the required model confirms (`:179`); a route label never
  confirms.
- A route label alone yields `mismatch` (`:200`), and `assertAssignmentAllowed`
  (`:227-234`) throws only for `critical` roles whose policy is `refuse`.
  Everything else is recorded and the mission continues.
- The `provider` field of a record without attributed evidence falls back to
  the declared policy (`:126-138`) — it is a declaration, not an observation.

`freellmapi/cloudflare/src/neuromesh/host.ts`

- `judgeCentralAssignment` (`:597`) runs before delegation and fails the mission
  on a refused assignment (`:640-655`).
- The brain proof is a capability probe (`:704-714`), `fresh: true` only when a
  `central_brain` policy is critical.

## 2. Checks run on this tree

```
2026-12-07T19:23Z  cd neuromesh && npx vitest run tests/lifecycle-stage-identity.test.ts \
                     tests/model-assignment.test.ts tests/lifecycle-cancellation-provenance.test.ts
                   3 files passed, 22 tests passed

2026-12-07T19:23Z  cd freellmapi/cloudflare && npx vitest run \
                     tests/neuromesh-model-assignment.test.ts tests/neuromesh-probe-fresh.test.ts
                   2 files passed, 9 tests passed

2026-12-07T19:24Z  neuromesh: npx tsc --noEmit                 exit 0
2026-12-07T19:24Z  cloudflare: npx tsc --noEmit -p tsconfig.json  exit 0

2026-12-07T19:31Z  neuromesh: npx vitest run                  75 files passed | 1 skipped (76)
                                                              740 tests passed | 2 skipped (742)
2026-12-07T19:31Z  cloudflare: npx vitest run                 78 files passed (78)
                                                              781 tests passed | 10 skipped (791)
```

The 22 NeuroMesh tests cover: confirms only from evidence, mismatch from
evidence not from the label, refuse for a critical substitution, report policy,
non-critical mismatch recorded, inferred/unknown never confirms, unavailable
when nothing reached a provider, fallback only when declared (and labelled),
no-requirement records the answering model, only the refusing role blocks,
channel/case/`auto` normalisation.

## 3. Independent live missions

Command shape (runner kept outside the repository; evidence committed):

```
POST http://127.0.0.1:8787/v1/neuromesh/missions
  objective: one idempotency question with one acceptance criterion
  domains: ["analysis"], acceptance_criteria: [criterion]
  model_assignments: { <role>: { required_model, requested_route, critical, on_mismatch } }
GET  /v1/neuromesh/missions/:id          every 5 s until completed|failed|cancelled
GET  /v1/neuromesh/missions/:id/result   model_assignments + model_attribution.invocations
```

Worker/health: `wrangler dev` on `http://127.0.0.1:8787` (`/health` 200).
Bridge: `{"connected":true,"inflight":0,"runtimes":1}`. Bridge job log for the
window 19:20–19:29Z shows 38 `execute` and 37 `done` round trips, each with a
per-call latency (1.5–18.6 s), i.e. the missions really traversed the CLI.

| # | Mission id | Requirement | Required | Routed label | Proven by invocation | Status | Mission |
|---|---|---|---|---|---|---|---|
| M1 | `msn_wp04r2-brain-deepseek-1796671369804` | central_brain, critical, refuse | deepseek-v4.1-flash | freepi:deepseek-v4.1-flash | `particle` (probe, 1/1 attributed) | `mismatch` | `failed` in 5.1 s — stages `mission_created:succeeded`, `model_assignment:failed`, `mission_failed:failed`, 0 producers |
| M2 | `msn_wp04r2-engineering-glm-1796671374912` | specialist, report | glm-5.3-flash | freepi:glm-5.3-flash | `particle` (4/4 producers) | `mismatch` | `completed` in 115.3 s — 4 tasks, 4 verifications |
| M3 | `msn_wp04r2-qa-particle-1796671490269` | verifier, report | particle | freepi:particle | `particle` (4/4 producers) | `confirmed` | `completed` in 130.3 s |
| M4 | `msn_wp04r2-brain-deepseek-report-1796671620600` | central_brain, report | deepseek-v4.1-flash | freepi:particle (role default; non-critical brain is not routed by the assignment) | none — cached measurement, no probe call; 8 producers/verifiers ran on `freepi:particle` | `unattributed` | `completed` in 155.4 s |

M1 reason, verbatim:
`required deepseek-v4.1-flash; invocation evidence proves particle answered`
M2 reason, verbatim:
`required glm-5.3-flash; invocation evidence proves particle answered`
M3 reason, verbatim:
`4 attributed invocation(s) answered on particle`
M4 reason, verbatim:
`required deepseek-v4.1-flash but 1 invocation(s) carry no invocation-level model identity`

Invocation record shape (M2, first producer):

```json
{"kind":"producer","route":"freepi:glm-5.3-flash","channel":"cli-bridge",
 "model_id":"particle","status":"attributed","source":"assistant_message",
 "at":"2026-12-07T19:23:13.174Z"}
```

Machine-readable evidence: `research/phase7.2-live-invocations.json`
(missions, per-invocation rows, route evidence, stages, bridge counters).

## 4. Findings

**F1 — FAIL (blocking acceptance of the identity goal).** Across four missions
and 25 invocations, every FreePi route label — `freepi:deepseek-v4.1-flash`,
`freepi:glm-5.3-flash`, `freepi:particle` — was answered with the CLI-reported
`model_id: particle`. The route label is not an identity. This is R12
reproduced live, not inferred from configuration. Consequence: an
Engineering-on-GLM or Brain-on-DeepSeek assignment can be *detected* as wrong
but can never be *confirmed* through this channel.

**F2 — Correct by design, worth stating.** Enforcement fails closed: M1 refused
before a single producer call, so no work ran under a model the owner forbade.
No substitution was presented as the required model in any record.

**F3 — OPEN (design limitation).** A non-critical brain requirement is judged
against a cached capability measurement because `fresh` requires a critical
`central_brain` policy (`host.ts:714`). A cached measurement carries no model
identity, so the status is always `unattributed` once the profile cache is warm
— M4 is that case, not a provider failure. A cached probe also records no
route evidence, so `summary.probe_calls` is 0 while the assignment reports one
invocation.

**F4 — OPEN (reporting).** Two fields overstate observation:
`host.ts:721` records `ok: true` for every probe telemetry row, and
`model-assignment.ts:126-138` fills `provider` from the declared policy when no
evidence exists (M4 shows `provider: "freepi"` with `model_id: null`). Both
should be `null`/`declared` rather than a value that reads as measured.

**F5 — Observation, not a defect.** The mission-level `model_route` stayed
`freepi:particle` in all four runs even when a role route was requested; role
routes are honoured at invocation (producer rows carry
`route: freepi:glm-5.3-flash`), so the field is a default channel, not a
summary of what ran.

## 5. Not exercised live

| Status | Why not | Where it is covered |
|---|---|---|
| `fallback` | no `fallback_models` were declared in these missions | `tests/model-assignment.test.ts:99` |
| `unavailable` | would require taking the shared bridge/worker down; the attribution goal does not depend on it | `tests/model-assignment.test.ts:92`, `tests/neuromesh-model-assignment.test.ts` |
| `not_required` | every mission declared one requirement | `tests/model-assignment.test.ts:111`, `tests/neuromesh-model-assignment.test.ts:266` |

A capability probe is **not** presented here as a live mission: it is one call
on one route. M1–M4 are full missions with producer/verifier round trips.

## 6. What would close the identity gap

The CLI must report, per turn, the provider's own model id (or the bridge must
record it server-side). Until then:

1. treat `confirmed` for `particle` only as agreement between label and
   requirement — not as proof of an upstream model;
2. keep `refuse` on critical roles (fail-closed is the only safe default);
3. if per-role models matter, the assignment must name a non-FreePi provider
   route, which the current policy does not permit for these roles.

## 7. Automated coverage for this evidence

`tests/phase7.2-live-evidence.test.ts` (6 tests, added with this report) reads
`research/phase7.2-live-invocations.json` and fails if the artifact ever claims
more than the invocations support:

- four missions and the four recorded statuses are present;
- a role is `confirmed` only when an attributed invocation of that role's call
  kind names the required model;
- a role call that proves another model yields `mismatch`, never `confirmed`;
- the critical brain requirement was refused before any task (`tasks` empty,
  `producer_calls: 0`);
- the cached non-critical brain measurement stays `unattributed`, with no probe
  row and `probe_calls: 0`;
- machine-side bridge counters are present and the mission ids are real.

```
cd neuromesh && npx vitest run tests/phase7.2-live-evidence.test.ts
 1 file passed, 6 tests passed
cd neuromesh && npx tsc --noEmit          exit 0
```

**F6 — OPEN (artifact shape).** Invocation rows carry `kind`
(`probe`/`producer`/`verifier`) but no `role`, so the test scopes evidence with
an explicit role→kind map and a persisted record cannot, on its own, say which
role made a call. Adding `role` to the invocation row would make role-scoped
verification possible from the artifact alone.
