# Phase 4 — Cognitive Mesh & Collaborative Intelligence: Architecture

Status: implemented and tested inside `neuromesh/`. No commit, deploy, remote D1 or production resource was touched.

## 1. What already existed (reused, not duplicated)

| Capability | Where | Reused as |
| --- | --- | --- |
| Mesh envelope, message types, claims, routes | `src/mesh/contracts.ts` (M2.4) | transport-neutral envelope for every Phase 4 event (`toMeshMessage`) |
| Durable execution, CAS, journal, fencing | `src/durable/*` (M2.3) | not modified; collaboration state is checkpoint-able and reversible |
| Authority, decision binding, delegation validation | `src/authority/*`, `src/hierarchy/delegation.ts` (Phase 2–3) | recovery revalidates; no new authority path |
| Central evaluation role, self-approval refusal | `src/hierarchy/evaluation.ts` (Phase 3) | final evaluation is delegated to it, never re-implemented |
| Knowledge states, reward contracts | `src/learning/contracts.ts` (M2.6) | exchange stages map onto `raw…deprecated`; reward observations use `RewardObservation` |
| Adaptivity, plasticity proposals | `src/learning/plasticity.ts` (M2.6) | organizational/topology changes stay proposals |

## 2. Gap classification (Phase 4)

1. Already implemented and verified: M2.4 envelope, durable delivery records, Central evaluation role, authority checks, knowledge states, reward contract.
2. Partially implemented: event schemas had no collaboration vocabulary; mesh had no subscription router or discovery.
3. Missing: sparse subscription routing with backpressure, collaboration matching, multi-Brain synthesis that keeps contradictions, scoped knowledge exchange, contribution attribution, reversible topology proposals, collaborative execution fabric over Phase 3 governance.
4. Implemented but under-validated: none of the above had tests before this phase; all are now covered (see acceptance report).

## 3. Components

All new code lives in `src/collaboration/` and is exported additively as the `collaboration` namespace from `src/index.ts`.

- `events.ts` — 16 versioned cognitive event kinds on top of the M2.4 envelope; stable ids, schema `1.x`, producer, mission/task, scope, correlation/causation, depth, sequence, topic, evidence refs, claims, idempotency key, digest, provenance.
- `router.ts` — `SparseEventRouter`: bounded subscriptions, per-recipient dedupe, per-brain queues, backpressure counter, temporary links, expiry pruning, replaceable `RecipientSelector`, versioned topology proposals with apply/rollback.
- `discovery.ts` — deterministic collaboration matching over declared capabilities, scope containment, workload, reliability, collaboration history and uncertainty; explicit rejection reasons and capability gaps.
- `synthesis.ts` — evidence-first multi-Brain synthesis: independent vs correlated support, contradictions, minority findings, uncertainty, unsupported/outdated findings, "insufficient evidence"; contribution attribution and collaborative reward observation.
- `knowledge.ts` — scoped knowledge exchange over the M2.6 lifecycle (raw → hypothesis → candidate → validated → deprecated), Central-only validation, conflict-aware sync with no winner.
- `fabric.ts` — collaborative execution: dependency-ordered bounded waves, per-unit evidence, failure isolation, duplicate skip, checkpoint/recovery, Central handoff.

### C4 container view (Phase 4 additions inside the dashed box)

```mermaid
graph TD
  CB[Central Brain<br/>governance + evaluation role]
  TB1[Team Brain A]
  TB2[Team Brain B]
  AG[Specialist Agents / Units]
  subgraph Mesh[Cognitive Mesh - Phase 4]
    R[SparseEventRouter<br/>subscriptions · dedupe · backpressure]
    F[CognitiveFabric<br/>bounded waves · checkpoint]
    S[Synthesis<br/>evidence-first]
    K[KnowledgeExchange<br/>scoped lifecycle]
    D[Discovery<br/>capability matching]
  end
  EV[Phase 3 Evaluation Role]
  DUR[(M2.3 durable store)]
  LEARN[(M2.6 knowledge / reward)]
  CB --> TB1
  CB --> TB2
  TB1 --> AG
  TB2 --> AG
  TB1 <--> R
  TB2 <--> R
  AG <--> R
  F --> R
  F --> DUR
  S --> EV
  K --> LEARN
  CB --> EV
```

## 4. Event protocol

- Every event carries `event_id` (`cev_*`), `schema_version` (major 1 required), producer brain and type, mission/task, finite scope, correlation and causation ids, `depth` 0–8, sequence, topic, payload (`topic`, `summary`, `refs`, `data`), evidence refs, claims, `created_at`, optional `expires_at`, `idempotency_key`, SHA-256 `digest` and provenance.
- `validateCognitiveEvent` rejects unknown kinds, wrong major versions, claims without evidence at high confidence, empty topics and malformed ids.
- Delivery rides the M2.4 `MeshMessage` via `toMeshMessage`, so D1 delivery records, claim exchange and idempotency stay in the existing mesh.

## 5. Sparse routing

- Recipients are computed from subscriptions only: topic, mission, domain, capability and direct links; the default selector never returns the producer.
- Limits: 256 subscriptions, 16 per brain, 8 recipients per event, 32 queued events per brain, 512 retained events. Overflow returns `backpressure`, never grows the queue.
- Dedupe key is `recipient:event_id`; repeated delivery returns `duplicate` and is not queued twice.
- The selector is replaceable (`setSelector`); topology proposals record previous and current selector and roll back by identity, so two selectors sharing a strategy id still revert correctly.

## 6. Discovery and collaboration matching

- A query names mission, capability, action, domain and scope. Matching requires capability, action, scope containment, availability, workload under the ratio and reliability above the floor.
- Score is deterministic: 0.45 reliability, 0.20 availability, 0.15 collaboration history, 0.10 inverse uncertainty, 0.05 domain match, 0.05 mission match.
- Rejections carry reasons (`scope_conflict`, `capability_not_advertised`, `unavailable`, …) and capability gaps are returned; nothing about a match grants authority.

## 7. Collaborative reasoning and synthesis

- Findings are grouped per topic. Independent support requires verified, digest-valid evidence produced by a brain other than the claiming one; everything else is correlated.
- Contradictory values produce `status: contradictory`, `agreement: null`, `consensus_value: null`, and every conflicting value stays in `values`; minority and uncertain findings are listed by id.
- `requires_central` is true for contradictions; `decision_basis: insufficient_evidence` when nothing independent supports a value.
- Majority count never decides: one independent finding outweighs repeated correlated claims (tested).

## 8. Knowledge exchange

- Publish stages: raw, hypothesis, candidate. A publisher must be active and the entry scope must be contained in its trusted scope.
- Only the Central Brain may validate; validation needs original evidence and creates a new revision with `validator_kind: evaluator`.
- Deprecation by the owner or the Central Brain; retrieval filters by requester scope and hides deprecated entries.
- `sync` reports conflicting statements without choosing a winner; nothing is auto-promoted to trusted knowledge.

## 9. Central Brain integration

- Routine task events never target the Central Brain (tested for every fabric event).
- Final evaluation is handed to the Phase 3 `CentralEvaluationRole` with the execution contexts listed separately; the role refuses when an evaluation context is also an executing context, when a claim is self-produced at high confidence, or when evidence is missing (Phase 3 rules).
- Execution and evaluation contexts stay distinct; the fabric cannot approve itself and never writes evaluation results.

## 10. Reliability, recovery and delivery

- The fabric runs dependency-ordered bounded waves (max 8 in parallel, 32 units), isolates unit failure, blocks dependents and records failures.
- Duplicate units in one run are skipped; a repeated run over already committed units reports `skipped_duplicate`.
- Checkpoint carries mission id, completed units, attempts, subscription ids and sequence. Recovery restores only subscriptions whose brain is active and which are not expired; dropped ids are reported; authority is always revalidated; no authority is restored from the checkpoint.

## 11. Adaptive topology

- Proposals are versioned (`TopologyProposal`) with mission, changes, evidence ids, rationale, risk and reversibility. Changes: direct link, topic subscription, remove subscription, team group, selector switch.
- Apply returns a record of added ids, removed subscriptions, previous and current selector; rollback reverses all of it and reports `reverted` entries.

## 12. Threat model

| Threat | Control |
| --- | --- |
| Brain self-approving | Phase 3 role refuses evaluation context that executed; self claims never satisfy support |
| Collusion / correlated claims | attribution flags `collusion` when brains cite the same non-independent evidence; units zeroed |
| Evidence inflation by volume | scores count unique verified evidence only; message/claim counts are not inputs |
| Fabricated evidence | digest validation and producer/level checks in synthesis; unsupported success claims are rejected |
| Knowledge poisoning | scope-bound publish, Central-only validation, stages, conflict-preserving sync |
| Broadcast storms / unbounded fan-out | subscription ceilings, recipients cap, queue cap, backpressure |
| Stale topology | proposals carry versions and rollback; selector swap reverts by identity |
| Replay / duplicate delivery | idempotency key plus recipient:event dedupe |

## 13. Known limitations

- The router and fabric are in-process: durability comes from the M2.3 store; no network transport ships in this phase, and at-least-once semantics over a real transport are not demonstrated.
- Routing cost is O(subscriptions) per event; no index or measurement for large meshes exists.
- No CPU, latency, throughput or multi-colo figures are claimed.
- Discovery scores are heuristic and evidence-derived, not learned.
- Knowledge sync reports conflicts but has no automatic merge policy.
- Test evidence is synthetic and labelled as such in the fixtures.

## 14. Non-goals

- No new persistence engine, vector database, model provider or UI.
- No second Central Brain or external mandatory evaluator.
- No Phase 5+ work; no change to M2.4 behavior beyond the demonstrated rollback defect fix.
