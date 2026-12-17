# NeuroMesh — Remaining Risks (post-Phase 7)

**Date:** 2026-12-07 (updated for Phase 7.2)
**Basis:** `research/neuromesh-post-phase7-closure-review.md`,
`research/phase7.1-lifecycle-integrity-report.md`,
`research/phase7.2-execution-identity-report.md`,
`research/phase7.2-semantic-lifecycle-report.md`,
`research/phase7.2-live-invocations.json` and the checks run with them.
Phase 7.2 added no code change in this pass: the live missions and the reports
are the only new artifacts. Current tree (2026-12-07, after WP-04):

```
neuromesh   npx vitest run                     76 files passed | 1 skipped; 746 passed | 2 skipped
cloudflare  npx vitest run                     78 files passed; 781 passed | 10 skipped
neuromesh   npx tsc --noEmit                   exit 0
cloudflare  npx tsc --noEmit -p tsconfig.json  exit 0
baseline    tests/baseline.test.ts + tests/baseline-governance.test.ts  8/8
```
**Ranking:** severity reflects worst credible consequence × likelihood on the
current local-only usage. Evidence is a path/line or a quoted command result.

---

## Severity scale

- **HIGH** — wrong outcome or lost/misleading audit evidence in a path a caller
  can reach today.
- **MEDIUM** — capability gap, misleading metric or maintainability trap that
  will produce a wrong decision if ignored.
- **LOW** — bookkeeping, documentation or coupling with no immediate behaviour
  effect.

---

## Risk register

### R1 — RESOLVED 2026-12-07 — Cancellation after evaluation now cancels
**Was:** `src/integration/lifecycle.ts:352-356` fell through after recording
stages as `cancelled`; `:523` set `status = promoting ? 'completed' : 'failed'`
without consulting cancellation. Probe: `PROBE_STATUS completed CHECK_COUNT 3`,
19 stage records with four duplicated entries.
**Fix:** the branch records `skipTo(10, 'cancelled', …)` and returns through
`#finish` with `status: 'cancelled'` and `error.code: 'cancelled'`; the result
keeps the committed work of earlier stages.
**Verify:** `tests/lifecycle-stage-integrity.test.ts` —
`npx vitest run tests/lifecycle-stage-integrity.test.ts` → 3 passed. The same
three scenarios failed 3/3 before the fix.

### R2 — RESOLVED 2026-12-07 — Stage contract restored on both failure paths
**Was:** `contracts.ts:22-23` promised no omitted stage; the probe showed a
`delegation` failure omitted `execution` (14 entries) and a missing evaluation
omitted `memory_capture` (14 entries), because `skipTo(7)` at `:280` and
`skipTo(11)` at `:325` started one stage too late.
**Fix:** both calls start at the first stage that did not run — `skipTo(6, …)`
and `skipTo(10, …)`.
**Verify:** same test file; a full `npx vitest run --reporter=dot` gives
72 files passed | 1 skipped, 717 tests passed | 2 skipped.

### R3 — MEDIUM — Learning loop is open in the integrated path
**Evidence:** `lifecycle.ts:177` plans without validated lessons; the Phase 6
bridge is tested outside the seam. Acknowledged in `phase7-acceptance-report.md`.
**Impact:** the architecture stores and validates experience but never plans from
it; "adaptive" claims are only true for plasticity targets, not planning.
**Mitigation:** decide whether the seam must pass validated lessons to
`planning.plan`; if yes, add an acceptance test that a validated lesson changes a
later plan. Do not wire it inside Phase 7.1.

### R4 — MEDIUM — `monitoring_adaptation` records a status it did not observe
**Evidence:** `lifecycle.ts:519-523` derives the stage from `promoting`; the
lifecycle dependencies have no monitoring port.
**Impact:** misleading evidence for a stage named "monitoring".
**Mitigation:** rename to `adaptation_gate`, or add a real monitoring port that
reads the activated configuration after a bounded window.

### R5 — MEDIUM — Deployed D1 behaviour is unmeasured
**Evidence:** `tests/d1-memory/evidence/memory-d1.json` `runtime` =
`"wrangler dev, real local D1 (SQLite-backed)"`; `docs/adr/0079…:73-74`.
**Impact:** latency, throughput and failure modes on deployed D1 (network RTT,
cold start, per-query cost, throttling) are unknown. Capacity and timeout
decisions cannot be made from the current numbers.
**Mitigation:** a read-only latency probe against a deployed D1 in a preview
environment, same harness, reported with environment and p50/p95. Needs user
approval for any remote write; a read-only probe needs none.

### R6 — MEDIUM — Two mission-lifecycle vocabularies
**Evidence:** `LifecycleStatus` (`contracts.ts:185`) vs `MissionState` +
`LifecycleMachine` (`src/lifecycle/machine.ts`), the latter exported (`src/index.ts:16`)
and used by neither the runtime nor the seam.
**Impact:** consumers hand-map states; `rejected` has no mission-state peer; a
future integration will pick one and silently break the other.
**Mitigation:** publish one mapping table and assert it in a test, or declare the
seam's status derivable from the machine.

### R7 — LOW — Deletion audit pair is not atomic
**Evidence:** `src/memory/fabric.ts:432-446` (tombstone append, then archived
revision). Reads hide tombstoned ids in SQL (`durable.ts:203-204`), so deletion
itself is safe.
**Impact:** a crash between the two calls leaves the audit chain without its
archive revision (undercount, not exposure).
**Mitigation:** write the archive revision first, or reconcile on startup from
tombstones without a paired archived revision.

### R8 — LOW — Legacy tombstones cannot be digest-verified
**Evidence:** `src/memory/durable.ts:340-345` (pre-0002 rows verified field by
field); new tombstones are digest-checked through one `db.batch` (`:267-300`).
**Impact:** a tampered pre-migration tombstone payload is undetectable.
**Mitigation:** a one-off backfill that digests legacy tombstones; no schema
change needed.

### R9 — LOW — Phase 6 acceptance report artifact missing
**Evidence:** `reports/` contains only `phase7-acceptance-report.html`; no
document references the missing file.
**Impact:** an external reviewer cannot see the Phase 6 acceptance in the same
format as Phase 7. Evidence itself exists (`tests/d1-memory/evidence/memory-d1.json`,
`research/phase6-acceptance-report.md`).
**Mitigation:** generate it, or retire the deliverable in ADR 0079 so the gap is
intentional.

### R10 — LOW — Two mission engines across packages
**Evidence:** neuromesh `IntegratedMissionLifecycle` vs Cloudflare
`TeamOrchestrator`/`MissionSupervisor`; no code path connects them.
**Impact:** divergence in lifecycle rules; duplicated maintenance.
**Mitigation:** declare which engine owns mission state before adding a third
consumer.

### R11 — LOW — Phase 7 documents drifted from the tree
**Evidence:** acceptance report counts 4 files / 27 tests and 57 files / 568 tests;
Phase 7.1 record 5 suites / 33 tests and 72 files / 718 tests (720 collected).
Test matrix line 3 says "four Phase 7 test files" while rows cite earlier-phase
suites.
**Impact:** reviewers may believe coverage that has moved.
**Mitigation:** regenerate the counts when Phase 7.1 lands; do not rewrite history.
The current counts are recorded in the header of this file (Phase 7.2 update).

### R12 — HIGH / OPEN — Model-level assignment is not honoured by the CLI bridge
**Evidence (Phase 7.2 live runs, 2026-12-07):** four independent missions, 25
invocations, recorded in `research/phase7.2-live-invocations.json`. Every route
label — `freepi:deepseek-v4.1-flash`, `freepi:glm-5.3-flash`, `freepi:particle` —
was answered with CLI-reported `model_id: "particle"`:

```
M1 brain   required deepseek-v4.1-flash  routed freepi:deepseek-v4.1-flash  proven particle  -> mismatch (refused)
M2 eng     required glm-5.3-flash        routed freepi:glm-5.3-flash        proven particle  -> mismatch (reported)
M3 qa      required particle             routed freepi:particle             proven particle  -> confirmed
M4 brain   required deepseek-v4.1-flash  cached measurement                 no identity      -> unattributed
```

**Impact:** a mission routed to DeepSeek or GLM is executed by Particle. Task
and stage verification is unaffected; only the identity claim is unsupported.
**Partial mitigation (Phase 7.2, `src/integration/model-assignment.ts`):** the
mismatch is now detected from invocation evidence alone and a critical role with
`refuse` stops the mission before any task runs (M1 did). `confirmed` for
`particle` is only label agreement, not upstream identity.
**Mitigation:** make the CLI or bridge report the provider's own model id per
turn; until then treat `route` as advisory and keep `refuse` on critical roles.

### R13 — RESOLVED 2026-12-07 (WP-02) — Stage indices are now identities
**Was:** `src/integration/lifecycle.ts` called `skipTo(6, …)` / `skipTo(10, …)`;
a stage-list edit would silently mislabel the audit trail.
**Fix:** `stageIndexOf`/`stagesFrom` (`contracts.ts:52-65`) resolve by name and
raise `contract_mismatch` for an unknown stage; all seven skip points name the
first stage that did not run (`lifecycle.ts:147,183,224,246,280,325,354`).
**Verify:** `npx vitest run tests/lifecycle-stage-identity.test.ts` → 6 passed
(including "keeps the boundary on the named stage when an earlier stage is
inserted" and "refuses an unknown stage identifier").

### R14 — RESOLVED 2026-12-07 (WP-03) — Cancelled missions keep attributable, unpromoted memory
**Was:** committed memory survived a terminal cancellation with no identity on
the row and no stated promotion boundary.
**Fix:** every captured record carries `mission_id` and non-empty provenance
(`lifecycle.ts:76-90, 427-429`); promotion stops at the cancellation boundary
(`lifecycle.ts:493-499`) and the record stays `candidate`. The guarantee is now
"committed work is preserved with provenance; nothing is promoted as verified
knowledge".
**Verify:** `npx vitest run tests/lifecycle-cancellation-provenance.test.ts` →
5 passed (before / during / after capture, during promotion, retry and two-run
concurrency).

### R15 — LOW / OPEN — Probe telemetry records success it did not observe
**Evidence:** `freellmapi/cloudflare/src/neuromesh/host.ts:721` writes
`ok: true` for every probe row, including a probe whose measurement carries no
model identity (M4). `error_code` is always `null`.
**Impact:** probe health in the telemetry summary overstates reality; a run of
unattributed probes looks healthy.
**Mitigation:** set `ok` from the measurement status and pass the probe's error
code through.

### R16 — MEDIUM / OPEN — A non-critical brain requirement can never be confirmed
**Evidence:** `host.ts:714` requests a fresh probe only when a `central_brain`
policy is critical. A non-critical brain requirement is judged on a cached
measurement, which carries no `model_id`, so the status is always
`unattributed` once the profile cache is warm (M4: "1 invocation(s) carry no
invocation-level model identity", `probe_calls: 0`).
**Impact:** `report` policy on the brain is a permanent mismatch report that
says nothing about the model; operators cannot tell "wrong model" from "no
measurement".
**Mitigation:** run a fresh probe for any brain requirement that names a model,
or map a cached measurement to a distinct `unmeasured` status instead of
`unattributed`.

### R17 — LOW / OPEN — Declared fields read as measured fields
**Evidence:** an unattributed assignment echoes `provider` from the declared
policy (`model-assignment.ts:126-138`; M4 shows `provider: "freepi"` with
`model_id: null`). The mission-level `model_route` stayed `freepi:particle` in
all four runs even when a role route was requested, while producer invocations
did carry the role route.
**Impact:** a reader may take `provider` and `model_route` as observations of
what ran.
**Mitigation:** emit `null` (or `provider_source: "declared"`) when no evidence
exists, and label the mission route as a default channel.

---

## What is not a risk (checked, found sound)

- **Protected governance files:** hashes match the pinned baseline; no ledger or
  snapshot change is needed or made.
- **Docstring drift:** the four reviewed files are byte-identical to the baseline
  and their docstrings match code and tests (19 + 13 tests pass this turn).
- **Memory digest integrity:** every read recomputes the digest; corruption is
  refused (`durable.ts` read path; `tests/memory-d1.test.ts`).
- **Pagination:** keyset by `memory_id`, explicit cursor, 150-record test present.
- **Reward manipulation:** central evaluation and integrity flags gate promotion;
  a failed integrity claim cannot promote.
- **Duplicate capture:** refused without a new revision or confidence bump.

---

## Recommended next engineering priorities

1. R12 — decide whether model assignment is a guarantee or advisory. It is the
   only HIGH item left, Phase 7.2 now *detects* the substitution live, and the
   decision changes what the mission record may claim.
2. R16 — decide whether a non-critical brain requirement should be measured
   fresh (otherwise `confirmed` is unreachable and `unattributed` is permanent).
3. R5 — deployed-D1 qualification before any capacity claim (read-only probe).
4. R3 — decide and wire the learning loop only after 1 and 2 are green.
5. R4, R6, R11, R15, R17 — contract, vocabulary and reporting cleanup.
6. R7–R10 — scheduled maintenance, not release blockers.

## Open user decisions (Phase 7.2 close-out)

1. **R12:** is a role's model assignment a guarantee (then the CLI/bridge must
   report a real identity and non-FreePi routes must be allowed) or advisory
   (then the mission record must say "requested", never "confirmed")?
2. **Baseline:** accept the Phase 7.2 `reviewed_changes` entry as the review of
   record for the protected-path edits, or restore the pre-7.2 pin and accept two
   red governance guards until a review is signed off.
3. **R16:** fresh probe for every named brain requirement, or a separate
   `unmeasured` status for cached measurements?

## Assumptions

- The Phase 7 fan-out is meant to stay local for now (no deployed D1 was
  authorized). If deployed-state validation is in scope, R5 moves to the top.
- "Phase 8" is not scoped here; the recommendation names a candidate axis
  (deployed-state validation), not a feature set.
