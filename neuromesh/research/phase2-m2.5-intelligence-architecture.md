# NeuroMesh Phase 2 — M2.5 Model Intelligence & Adaptive Cognitive Planning

Milestone: **M2.5 — Model Intelligence & Adaptive Cognitive Planning**
Scope: `neuromesh/` only. Additive exports only through `src/index.ts` (`export * as intelligence`).
Contracts from M2.0–M2.4 are unchanged; `npx tsc --noEmit` and the full suite prove no breakage.

This document states what the layer *is*, what it computes and what it does not do. It is not a
model benchmark: no live model was invoked to produce any result in this milestone.

## 1. Boundaries

| Module | Owns | Not its job |
|---|---|---|
| `contracts.ts` | Capability vocabulary, profiles, evaluation records, task requirements, policy and result shapes, validators | Calling providers, storing anything |
| `registry.ts` | Append-only model profile + evaluation registry with controlled updates | Deciding which model is eligible |
| `evidence.ts` | Turning profile declarations and evaluation records into one resolved value per capability | Weighting dimensions across models |
| `selection.ts` | Hard gates, weighted scoring, exclusions, deterministic ranking | Executing the chosen model |
| `policy.ts` | Versioned `SuitabilityPolicy` (weights, floors, references, tie-break order) | Being tuned per call — a caller passes a policy, the engine never mutates the default |
| `resources.ts` | Uncertainty-aware budget evaluation (`within`/`constrained`/`blocked`/`unbounded`) and the execution gate | Estimating token usage on its own — estimates are inputs |
| `replanning.ts` | Bounded plan revision, minimal diff, completed-task preservation, CAS revision ledger | Scheduling, re-running tasks, granting authority |
| `plan-authority.ts` | Proving a revision does not expand scope, domains, units or teams | Being the authority source (M2.1 `AuthorityEnforcer` is) |
| `governance.ts` | Routing a model recommendation through `AuthorityEnforcer` | Letting a recommendation grant anything |
| `runtime.ts` | One traced invocation against a `ModelExecutionAdapter`, with separate selected/available/invoked/responded/validated states | Shipping a provider adapter |

Enforced boundary rules:

1. The engine never calls a provider. `ModelExecutionAdapter` is the only execution seam, and the
   layer ships no implementation of it.
2. Selection is a pure function of profiles, evaluations, policy, availability and `now`.
3. A revision is accepted only when it leaves completed work byte-identical and does not expand authority.
4. Nothing in the layer grants authority. `RecommendationAuthorization.grants_authority` is the literal `false`.

## 2. Evidence model

Every capability value carries `kind` (`measured` | `inferred` | `declared` | `unknown`), a confidence,
provenance and the evidence ids behind it. `resolveCapabilityEvidence` applies, in order:

- **Age**: an evaluation older than `max_evidence_age_ms` (default 180 days) is excluded as `evidence_expired`.
- **Confidence floor**: records below `min_evidence_confidence` (default 0.5) are excluded.
- **Conflict**: two accepted values further apart than `conflict_gap` (default 0.2) are a conflict, not an
  average; the capability resolves to the higher-confidence record and reports the conflict, and selection
  refuses the candidate with `evidence_conflict`.
- **Kind**: `declared` evidence is capped below `measured`; a value with no record stays `unknown` with a
  `null` value. **An unknown value never satisfies a constraint**: numeric floors and ceilings require
  `kind: 'measured'`, otherwise the candidate is excluded as `unknown_capability` or `insufficient_evidence`.
- **Synthetic labelling**: fixtures and non-live records are flagged `synthetic` and reported as such; they
  cannot be mistaken for live measurements.

## 3. Selection (deterministic scoring)

1. **Hard gates** (`evaluateHardConstraints`), in order: availability (`model_unavailable`,
   `degraded_below_floor`), required capabilities (`unknown_capability`, `insufficient_evidence`,
   `hard_constraint_violation`), numeric floors/ceilings (`min_context_tokens`, `max_cost_per_mtok_usd`).
2. **Scoring**. Each component contributes `weight × raw × confidence × kindWeight`; the score is the sum of
   contributions divided by the sum of weights (weights normalised by their own sum):
   - capability dimension: `raw` = resolved value clamped to 0…1, weight = `capability_weights[d]`
     (× `preference_boost` = 1.25 when the task prefers it);
   - cost: `raw = 1 − cost / cost_reference_usd` (default $15/Mtok);
   - latency: `raw = 1 − latency / latency_reference_ms` (default 4 s);
   - reliability: available 1, degraded 0.5, unknown evidence confidence 0.5.
   - `evidenceQuality = Σ(weight × confidence) / Σweight`, `uncertainty = 1 − evidenceQuality`.
3. **Uncertainty gate**: `uncertainty` must not exceed `min(hard.max_uncertainty, riskCeiling)` where the
   risk ceiling is `low 0.25`, `normal 0.5`, `high 1` — otherwise `uncertainty_exceeded`.
4. **Score floor**: below `minimum_score` (default 0.35) → `below_minimum_score`.
5. **Ranking**: descending score, then `evidence_quality`, then lower cost, lower latency, then `model_id`
   ascending — total, so the same inputs always give the same winner.
6. **No eligible candidate** is an explicit result (`status: 'none'`) with every exclusion and its
   constraint failures; it is never silently replaced by a default model.

Default capability weights: reasoning .30, coding .25, mathematics .15, research .15, tool_use .10,
structured_output .10, multimodal .05; cost/latency/reliability .10 each.
Evidence-kind multipliers: measured 1, inferred 0.5, declared 0.25, unknown 0.

The policy is explicit and versioned; weights are an opinion, not a measurement, and the report says so.

## 4. Resource budgeting

Eight resources: `tokens`, `context_tokens`, `cost_usd`, `latency_ms`, `retries`, `replans`,
`model_switches`, `parallel`. For each limited resource the evaluator projects
`upper = value` (measured) or `value × (1 + uncertainty)` (estimated), or the measured usage if larger.

- `projected > limit` → **blocked**; a count resource whose projection is not an integer is blocked.
- within the limit but an estimated value with uncertainty > 0.5 → **constrained**.
- a limit with no estimate → **unbounded** (the budget cannot be verified).
- otherwise **within**.

`assertBudgetAllowsExecution` permits execution only on `within`. Uncertainty is never rounded down to make
a plan look affordable.

## 5. Adaptive replanning policy

Triggers: `model_unavailable`, `capability_failure`, `dependency_failure`, `evidence_invalidated`,
`budget_exceeded`, `collaboration_conflict`, `quality_below_threshold`. Every revision needs a reason,
at least one evidence id and an ISO timestamp; the revision itself cites them.

Bounded by `RevisionPolicy` (defaults `max_revisions` 5, `max_identical_revisions` 2, `max_model_switches` 2):

| Refusal | Code |
|---|---|
| revision budget exhausted | `revision_limit` |
| model switches exhausted | `switch_limit` |
| the same (trigger, evidence, changed ids) signature already applied to the limit | `replan_loop` |
| unknown/duplicate/removed-while-changed step | `invalid_step` |
| "changed" step identical to the parent | `no_change` |
| completed step removed or altered (compared on a stable projection of the step) | `completed_task_modified` |
| revision adds scope, domain, unit, team or a new dependency direction | `authority_expansion` |
| malformed request | `invalid_evidence` |

The child plan keeps `plan_id` and `brain_id`, increments `version` by the M2.3 `nextRevision` rule, and is
`origin: 'revision'`. The accepted `PlanRevisionRecord` lists changed/added/removed tasks, preserved completed
tasks, the model switch, resource impact, risk and validation results.

`PlanRevisionLedger` persists revisions behind a CAS (`expected_revision`) and reuses the durable error
vocabulary: stale writes fail with `stale_revision`, a second `open` for the same mission with
`idempotency_conflict`, and a record whose versions do not match its plan with `invalid_input`.

## 6. Recommendations and authority

`authorizeModelRecommendation` refuses any recommendation that expands scope, names another brain, targets
another mission or names an unknown authority area *before* evaluation; anything else is handed to the M2.1
`AuthorityEnforcer.check` and returns its `AuthorityDecisionRecord` verbatim. The recommendation carries
`grants_authority: false` in every outcome. Availability, selection, invocation, response and validation are
five separate recorded states in `ModelInvocationTrace`; a trace that stopped after `responded` can never read
as `validated`.

## 7. Durability and recovery

Revisions ride on M2.3 primitives: the same revision CAS, the same lease fence and the same idempotency error
codes (`tests/intelligence-durability.test.ts`, 8/8: a revised plan is committed at the next revision, survives
a coordinator restart, replays idempotently with the same key and is refused with a stale lease).
No new table and no new store were added.

## 8. Limits

- **No live model inference was performed.** Every profile and evaluation in tests and fixtures is declared
  or synthetic, and is labelled as such; the layer proves contracts and decisions, not model quality.
- **Weights and reference points are policy choices** (cost $15/Mtok, latency 4 s, minimum score 0.35). They
  are explicit, versioned and inspectable, not derived from measured fleet behaviour.
- **Synthetic-flagged evidence still participates in scoring**; it is weighted by its declared kind, never
  promoted to `measured`.
- **The ledger is in-memory** in this milestone; durable revision storage is the mission journal through
  M2.3 (`PlanRevisionLedger` is the CAS contract, not a database adapter).
- **No evidence for cross-mission/cross-brain planning**: the layer refuses it rather than extrapolating.
- **Discovery of model capability is not automated**: profiles enter the registry through controlled updates
  with provenance.
