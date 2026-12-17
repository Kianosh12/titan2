# ADR 0062 — Phase 4 cognitive mesh on the M2.4 envelope

- Status: accepted
- Date: 2026-12-06
- Scope: `neuromesh/src/collaboration/` (additive)

## Context

M2.4 already ships a mesh message envelope, D1 delivery records, durable execution, the Phase 3 Central
evaluation role, Phase 3 hierarchy/authority and the M2.6 knowledge and reward contracts. Phase 4 needs
sparse collaboration (routing, discovery, synthesis, knowledge exchange, contribution reward, recovery,
reversible topology) without duplicating any of that infrastructure, and Central Brain must stay the final
evaluator without becoming a bottleneck for routine work.

## Decision

1. Cognitive events extend the M2.4 envelope (`toMeshMessage`); no second bus or store.
2. Recipients come from bounded subscriptions through a replaceable selector; producer is never a recipient.
3. Discovery ranks declared capability, scope containment, workload, reliability and history; it grants no authority.
4. Synthesis is evidence-first: independent support needs verified evidence from another Brain; contradictions
   keep every value, minority and uncertainty are listed, and the result may declare insufficient evidence.
5. Knowledge keeps the M2.6 lifecycle; only the Central Brain validates, with original evidence, as a new revision.
6. Contribution reward counts unique verified evidence; duplicate citations are counted once; shared
   non-independent evidence is flagged as collusion and earns zero units.
7. Fabric checkpoints store completed units, attempts and subscription ids; recovery restores only active,
   unexpired subscriptions and always revalidates authority.
8. Topology proposals are versioned, evidence-backed and reversible; rollback compares selectors by identity.

## Consequences

- Event schemas evolve by compatible 1.x versions; a 2.x major is refused until the adapter changes.
- Buckets are capped (256 subscriptions, 8 recipients/event, 32 queued/brain); overflow returns backpressure.
- Routine events never route to the Central Brain; evaluation is a separate Phase 3 context.
- Delivery semantics are in-process plus M2.3/M2.4 persistence; no network transport or performance figures ship.

## Alternatives rejected

- A standalone event store or second orchestrator (duplicates persistence and recovery).
- Broadcast routing or a hardcoded team topology (unbounded fan-out, not replaceable).
- Majority-vote synthesis or automatic knowledge promotion (correlated repetition is not proof).

Full decision log: `research/architecture-decisions.md` AD-62…AD-69. Acceptance: `research/phase4-acceptance-report.md`.
