# ADR 0070 — Phase 5 adaptive planning and model intelligence

- Status: accepted
- Date: 2026-12-06
- Scope: `neuromesh/src/planning/` (additive)

## Context

M2.5 already ships model profiles, evaluations, the suitability selector, the M2.5 plan contract and the durable
revision ledger, and it is accepted. Phase 5 needs mission understanding, strategy choice, hierarchical versioned
plans, plan comparison, explainability, multi-model collaboration and adaptive replanning — without a second
selector, planner or learning engine, and without changing accepted M2.5 semantics.

## Decision

1. `MissionBrief` keeps explicit requirements and inferred assumptions separate; uncertainty stays uncalibrated
   unless a gain is supplied.
2. `CognitivePlan` is a versioned hierarchical contract that converts down to the M2.5 `Plan` via `toLegacyPlan`.
3. Strategies are replaceable versioned contracts returning a clamped score, reason and directives; the engine owns
   decomposition, so extension needs no engine change.
4. Plan evaluation rejects on hard gates first, then scores ten named dimensions; selection uses a Pareto front
   with a documented lexicographic tie-break.
5. Model assignment always goes through M2.5 `selectModel`; hard requirements need measured evidence and unknown
   performance stays unknown.
6. Agreement across model outputs is independent only when brain, model and evidence all differ.
7. Revisions are versioned and frozen on committed nodes; new nodes require delegated actions; recovery restores
   the revision but never authority.
8. Decision traces record bounded summaries with secret redaction; only validated learning adaptations apply.

## Consequences

- Execution keeps using the accepted M2.5 plan and runtime; Phase 5 adds the planning layer above it.
- No opaque score exists: rejected alternatives and trade-offs remain visible.
- Caps bound nodes, revisions, candidates and strategies; no scheduling or network transport ships.
- No model benchmark, CPU, latency or throughput claim is made.

## Alternatives rejected

- Extending the M2.5 `Plan` in place (would change accepted semantics and execution).
- A weighted single score for plans (hides trade-offs, lets preferences beat gates).
- Majority agreement across model runs (correlated self-agreement is not validation).

Full log: `research/architecture-decisions.md` AD-70…AD-78. Acceptance: `research/phase5-acceptance-report.md`.
