# ADR 0080 — Phase 7: integration seam, reliability and validation

Status: accepted (Phase 7)
Date: 2026-12-06

## Context

Phases 1-6 were accepted individually. Nothing in the tree owned the order in which
understanding, planning, delegation, execution, collaboration, evaluation, memory and
learning are composed, nor the rules that decide what may cross each boundary.

## Decision

1. Add `src/integration/` as an additive composition seam (AD-87). It calls the accepted
   engines and implements no planning, evaluation, retrieval or learning of its own.
2. Gate knowledge promotion on central evaluation plus a non-owner validator with two
   distinct, held evidence bodies, and on reward integrity (AD-88).
3. Keep a bounded, redacted, truncation-aware mission audit trail (AD-89).
4. Prove recovery at the integrated level: state restored, permissions revalidated, no
   duplicate commit (AD-90).

## Consequences

- Callers supply both the Phase 5 plan and the Phase 3 mission plan; no automatic
  converter exists (recorded limitation).
- The seam's contract version is `1.0.0`; Phase 1 exports stay unchanged.
- Tests: `tests/phase7-{integration,fault-injection,security,contracts}.test.ts`.

Full log: `research/architecture-decisions.md` AD-87…AD-90. Acceptance:
`research/phase7-acceptance-report.md`.
