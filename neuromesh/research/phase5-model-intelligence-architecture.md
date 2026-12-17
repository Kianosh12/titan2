# Phase 5 — Model Intelligence & Adaptive Cognitive Planning: Architecture

Status: implemented and tested inside `neuromesh/`. No commit, deploy, remote D1 or production resource was touched.

## 1. Reused from accepted milestones

| Capability | Source | Reused as |
| --- | --- | --- |
| Model profiles, evaluations, suitability policy, `selectModel` | `src/intelligence/*` (M2.5) | every Phase 5 assignment goes through the accepted selector |
| Plan / PlanStep and validation | `src/cognitive/contracts.ts` (M2.5) | downward conversion via `toLegacyPlan`; execution unchanged |
| Durable revisions / CAS | `src/durable/*` (M2.3) | unchanged; Phase 5 checkpoints are serialisable artifacts |
| Hierarchy, delegation, Central evaluation | `src/hierarchy/*` (Phase 3) | authority checks and final acceptance unchanged |
| Discovery, synthesis, correlation rules | `src/collaboration/*` (Phase 4) | model outputs convert into Phase 4 findings/evidence |
| Knowledge states, reward contracts | `src/learning/*` (M2.6) | validated adaptations only are consulted |

## 2. Gap classification

1. Verified already: model selection with hard constraints, revision ledger, durable recovery.
2. Partial: planning had no mission-understanding, strategy, comparison or explainability layer.
3. Missing: MissionBrief, hierarchical versioned plan, strategy registry, plan evaluation/Pareto, decision traces, model-agreement bridge, bounded replan/recovery in planning terms.
4. Under-validated: nothing above had tests.

## 3. Components (`src/planning/`)

- `contracts.ts` — `CognitivePlan`: versioned, hierarchical nodes (mission/team/specialist/subtask/verification) with assignments, capabilities, inputs/outputs, expected evidence, constraints, failure conditions, completion criteria, verification, recovery, delegation actions; conditional branches; revision record; cycle/depth/size validation; `toLegacyPlan`.
- `understanding.ts` — `MissionBrief`: explicit vs inferred requirements, uncertainties with optional calibrated information gain, hierarchy levels, bounded resource limits, deterministic complexity, missing-information list; `decideInformationGathering`.
- `strategies.ts` — versioned `PlanningStrategy` contract returning a score, reason and structural directives; 11 built-ins; registry (bounded, version-checked, duplicate-refusing); clamped ranking.
- `plan-evaluation.ts` — hard failures (capability, dependency, resource, risk, verification, evidence, irreversible action, authority, committed removal) then ten named dimensions; `comparePlans` Pareto front plus lexicographic tie-break — no opaque aggregate.
- `trace.ts` — bounded `DecisionTraceLog` with redaction of secret-shaped text; summaries and references only, never model reasoning.
- `collaboration.ts` — model identity bridge: same brain, same model or shared evidence is correlated, never independent; converts to Phase 4 synthesis inputs.
- `engine.ts` — `CognitivePlanningEngine`: strategy ranking (validated learning preferred), mission decomposition, model assignment, candidate comparison, acceptance, `replan`, `checkpoint`, `recover`, `history`.

## 4. Flow

```mermaid
graph TD
  B[MissionBrief<br/>explicit vs inferred] --> I{information<br/>gathering?}
  I -->|calibrated gain| G[gather-first plan]
  I -->|no| S[rank strategies]
  S --> D[decompose nodes]
  D --> M[selectModel per node]
  M --> E[evaluate: hard gates]
  E --> C[compare candidates]
  C --> A[accept + traces]
  A --> R[replan on evidence]
  R --> A
```

## 5. Model intelligence

- Requirements derive from node capabilities and plan risk: high risk raises the measured minimum; declared values never satisfy a hard constraint.
- Unknown performance stays unknown: a node without an eligible model is a `capability_unassigned` hard failure, never a guess.
- Assignments keep alternatives (top ranked and runner-ups) and the selector's explanation.

## 6. Adaptive planning

- Revisions are versioned (`PLAN_LIMITS.max_revisions`), carry a trigger (`new_evidence`, `model_failure`, `participant_loss`, `contradiction`, `resource_change`, `deadline_change`, `assumption_invalidated`, `recovery`), reason and evidence ids.
- Committed nodes cannot be removed or reassigned; their absence is a hard failure.
- Recovery restores the plan revision, drops assignments whose brain is inactive, and reports `restored_authority: false` with revalidation required.

## 7. Uncertainty

- Calibrated information gain is never fabricated; only a supplied value ≥ threshold triggers a gather-first plan.
- Uncalibrated uncertainty is reported, not converted into probability.
- Confidence and uncertainty are deliberately excluded from quality scores.

## 8. Learning integration

- Only adaptations with `status: 'validated'` are applied; candidates and hypotheses are ignored.
- A validated strategy adaptation is included in candidates even when outside the top three, and its evidence ids appear in the decision trace.
- Planning never rewrites governance or authority policy.

## 9. Threat model

| Threat | Control |
| --- | --- |
| Declared capability bypassing a hard gate | Hard requirements need measured evidence |
| Mixing a model's agreement with itself as validation | Identity-aware agreement; shared evidence is correlated |
| Reward/learning manipulation | Only validated adaptations apply; traces cite evidence |
| Authority escalation through replanning | New nodes require delegated actions; committed nodes frozen |
| Secret leakage in traces | Pattern redaction with recorded redacted fields |
| Unbounded planning | node/revision/candidate/strategy caps, bounded comparison |

## 10. Known limitations

- Strategies are heuristic; no measured benefit of one over another is claimed.
- Complexity and risk are deterministic estimates, not calibrated probabilities.
- Model fixtures are synthetic and labelled; no benchmark of any real model exists.
- Parallel width is planned but not scheduled on a real transport.
- Replanning does not yet re-run `selectModel` after a model failure report; it reassigns participants.

## 11. Non-goals

- No new model provider, vector database, learning engine or UI.
- No change to M2.5 selection semantics without a demonstrated defect.
- No Phase 6/7 work.
