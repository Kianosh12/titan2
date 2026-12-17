# NeuroMesh Phase 2 — M2.4: Cognitive Mesh Architecture

Scope: `neuromesh/` only. No commit, push, deploy, remote D1, production credentials, external network transport
or M2.5 work. Everything below describes the code in `src/mesh/` as it exists in the current tree; the
verification status of each claim is stated in the acceptance report (`phase2-m2.4-acceptance-report.md`).

## 1. Position of the mesh

M2.4 adds a collaboration layer above the existing layers and reuses them instead of duplicating them:

| Layer | Owner | What the mesh uses it for |
|---|---|---|
| Brain identity, ownership, type | Phase 1 registries + `contracts/local-brain.ts` | membership registration and discovery |
| Decision authority | `src/authority/decision-binding.ts` (M2.1) | execution-time authorization of every work unit |
| Cognitive runtime | `src/cognitive/runtime.ts` (M2.2) | unchanged; the mesh never runs a cycle itself |
| Durable execution | `src/durable/` (M2.3) | lease fencing, CAS, commit tokens, revision discipline |
| Evidence and traces | `contracts/evidence.ts`, `src/mesh/trace.ts` | references only, never payload copies |

The mesh is framework-independent: no D1, Hono, Worker or model dependency is imported by `src/mesh/contracts.ts`,
`membership.ts`, `routing.ts`, `transport.ts` or `trace.ts`. Only `durable.ts` names D1, and only behind the
`MeshPersistence` port.

## 2. Module map and responsibility boundaries

| Module | Responsibility | Explicitly not its job |
|---|---|---|
| `contracts.ts` | message schema, limits, rejection codes, membership record, `validateMeshMessage`, capability advertisements | routing decisions, delivery, persistence |
| `messages.ts` | authoring envelopes with real SHA-256 payload digests | accepting them — authoring is a claim |
| `membership.ts` | trusted registry of brain records; ads may only narrow ownership | widening ownership, self-registration |
| `routing.ts` | resolve one route to eligible recipients (direct or capability) | broadcast, retries |
| `transport.ts` | `MeshTransport` port + `LocalMeshTransport` deterministic adapter | validation policy |
| `runtime.ts` | accept/reject, dedupe, ordering buffer, retry/quarantine, backpressure, circuit breaker, trace | deciding whether an action is authorized |
| `collaboration.ts` | bounded parallel dispatch, deterministic aggregation, conflict detection, central-only arbitration, partial failure | inventing authority or voting |
| `durable.ts` | `MeshPersistence` port, `InMemoryMeshStore` (non-durable), `D1MeshStore`, `DurableCollaboration` | the M2.3 mission journal |

Boundary rules enforced by tests:

- `runtime.ts` re-derives every trusted fact (sender record, scope containment, capability advertisement,
  sequence, correlation, expiry) from the registry and the store. `validateMeshMessage` never reads
  `message.claims` as permission.
- `collaboration.ts` calls `authorizeMeshExecution` per unit through the M2.1 enforcer; a peer request,
  including an accepted `request` message, authorizes nothing by itself.
- `durable.ts` writes only `mesh_messages` and `mesh_checkpoints`; it never writes mission, journal or
  idempotency rows owned by M2.3, and the checkpoint fence (`lease_id` + `fencing_token`) comes from the M2.3
  lease, so a stale collaborator cannot checkpoint.

## 3. Message protocol (version `1.0.0`)

Seven message types: `request`, `proposal`, `evidence`, `result`, `critique`, `escalation`, `notification`
(`src/mesh/contracts.ts:39`).

Every envelope carries `message_id`, `schema_version`, `protocol_version`, `type`, `mission_id`,
`sender_brain_id`, `sender_brain_type`, route, `correlation_id`, optional `causation_id`, `depth`, `sequence`,
`scope` (the four finite scope dimensions), optional capability/action context, optional `unit_id`, payload
(kind + ref + optional summary), evidence refs, claims, `created_at`, `expires_at`, `idempotency_key` and
provenance.

Rights attached to the message types that ask for work (`MESH_MESSAGE_RIGHTS`): `request` requires
`mission.assign`; `proposal` requires `mission.plan`. Other types are accepted only from registered, active
brains whose scope contains the message scope; they grant no rights.

Rejections are typed (`MESH_REJECTION_CODES`, 30 codes) covering invalid/foreign-version messages, unknown,
inactive or mismatched senders/recipients, cross-mission and cross-scope messages, unadvertised capabilities,
fan-out, payload size, depth, authority claims, secret material, expiry, staleness, duplicates, out-of-order
sequences, correlation mismatch, unknown causation, loops, backpressure, budget/retry exhaustion, unauthorized
escalation, no eligible recipient, delivery failure and an open circuit.

There is no broadcast route: `MESH_ROUTE_KINDS` is `direct | capability` only, and a non-matching value is
rejected with the message "there is no broadcast route".

## 4. Membership, discovery and routing

- Registration accepts a registered brain identity and its advertised capabilities; an advertisement may only
  narrow the ownership the registry already grants, never widen it (`validateCapabilityAdvertisement`).
  Duplicate registration and mismatched ownership are refused.
- Discovery (`MeshMembership.discover`) returns only `active` brains whose advertised capability and ownership
  scope cover the request, sorted deterministically, bounded by `max_fan_out`.
- `resolveRoute` resolves a direct route to that one recipient and a capability route to the eligible subset;
  cross-scope collaboration is permitted only where a governing (`central`) brain is on one end of the route.

## 5. Delivery semantics

`MeshRuntime.publish` / `receive` implement, in order: envelope validation against the registry and store,
idempotent dedupe by `(sender_brain_id, idempotency_key)`, per-correlation sequence control, retry through the
transport, quarantine after retry exhaustion, backpressure at `max_pending`, a mission message budget, a
consecutive-rejection circuit breaker with an explicit `resetCircuit`, and a redacted, bounded trace.

In-order semantics: a message whose sequence leaves a gap is buffered (`buffered`), applied once when the gap
fills, and a regression or replay is rejected. Out-of-order buffering is bounded by `max_pending`.

The `LocalMeshTransport` adapter injects partitioning, expiry and delivery failure deterministically for tests.
It is an adapter, not a network: no production transport, multi-colo behaviour or latency is claimed.

## 6. Parallel collaboration and aggregation

`runMeshCollaboration` validates the plan against `max_execution_units`, `max_depth` and `max_fan_out`, then
dispatches units in parallel under `max_concurrent_tasks`. Each unit is authorized immediately before execution
by `authorizeMeshExecution`, which requires the executing brain to hold the unit's action right in the unit's
scope through the M2.1 decision enforcer.

Aggregation is a pure function of the contributions, so the same input produces byte-identical output
(pinned by a determinism test). Contradictions are never resolved by aggregation: `detectConflicts` reports
them, a `critique` may be attached, and only a brain holding `conflict.resolve` in the conflicting scope may
arbitrate (`arbitrateConflict`); anything else is refused. A failed worker yields an explicit partial-success
result with that unit's error; it does not fail the run. Failure isolation and partial success are separate,
typed fields — nothing is silently dropped.

## 7. Security and trust boundaries (threat model)

| Threat | Control | Evidence |
|---|---|---|
| Authority laundering via peer message | claims are data; execution re-authorizes through M2.1 | `mesh-contracts` "claimed authority is a rejection"; `mesh-collaboration` "peer request without the right" |
| Self-granted ownership | advertisements can only narrow registry ownership | "advertisement that widens ownership" |
| Cross-mission/cross-scope leakage | mission and scope containment checked at acceptance and at execution | "another mission", "unrelated brain", "unit scope" tests |
| Replay / duplicate effect | idempotency key at publish and at store level; unique constraint in D1 | idempotency tests, D1 duplicate test |
| Reordering attacks | per-correlation sequence, bounded buffer, regression rejection | out-of-order and replay tests |
| Message loops | causal depth bound and repeated-type detection | loop test |
| Expiry / stale data | `expires_at` + `max_message_age_ms` + clock skew bound | expiry/stale test |
| Secret leakage | `containsSecretMaterial` at acceptance; trace stores metadata only (`isRedacted`) | secret rejection, redacted trace test |
| Stale writer | M2.3 lease fence + revision CAS on mesh checkpoints | D1 fence test |
| Consensus-as-authority | arbitration only with `conflict.resolve`; no majority vote exists | arbitration refusal test |

Trust boundary summary: the sender controls only what it claims. The registry, the store and the M2.1 enforcer
own identity, history and permission respectively.

## 8. Durability and recovery

`D1MeshStore` applies `MESH_MIGRATIONS` (`0001_mesh`): `mesh_messages` (primary key `(mission_id, message_id)`,
unique `(mission_id, idempotency_key)`, correlation index) and `mesh_checkpoints` (primary key
`checkpoint_id`, unique `(mission_id, revision)`, `lease_id` + `fencing_token` columns).

`DurableCollaboration` records each accepted message, then checkpoints `(mission_id, revision)` under the
current lease fence with compare-and-swap; a duplicate message, a revision conflict, a lost lease and a storage
failure are distinct result codes (`duplicate`, `revision_conflict`, `lease_lost`, `storage_failure`).
Recovery reads the last checkpoint, computes pending units from the dispatch report (`pendingUnits`,
`runCompletedUnits`) and redispatches only those. Replay is idempotent: recording a message twice applies once.

`InMemoryMeshStore` runs the same rules and is declared **non-durable** — it proves protocol behaviour, not
persistence.

## 9. Configuration and bounded resources

`DEFAULT_MESH_LIMITS` (`src/mesh/contracts.ts:115`), validated by `validateMeshLimits` and overridable per
runtime:

| Limit | Default |
|---|---|
| `max_fan_out` | 4 |
| `max_concurrent_tasks` | 3 |
| `max_messages_per_mission` | 200 |
| `max_retries` | 2 |
| `max_payload_bytes` | 4096 |
| `max_depth` | 4 |
| `max_execution_units` | 16 |
| `max_trace_entries` | 256 |
| `max_pending` | 32 |
| `max_message_age_ms` | 300000 |
| `max_clock_skew_ms` | 60000 |
| `max_consecutive_rejections` | 3 |

Over-budget collaboration is refused with the corresponding rejection code (`fan_out_exceeded`,
`budget_exhausted`, `payload_too_large`, `depth_exceeded`, `backpressure`, `retry_exhausted`), never truncated
silently.

## 10. Known limitations

- Transport is the deterministic local adapter only. No production transport, network partition model,
  multi-colo behaviour, latency or Cloudflare CPU profile is implemented or measured.
- `InMemoryMeshStore` is non-durable by construction.
- Replication is one recipient per unit, so conflicts are detected across units sharing a topic/correlation,
  not inside a single replicated unit.
- Conflict arbitration exists as a function over typed inputs with an authority check; it is not wired into an
  autonomous governance service.
- The mesh does not perform online learning, model selection, plasticity or reward (M2.5 and later).
- D1 rows and checkpoint size are uncapped beyond the payload limit; a very large `state_json` is bounded only
  by D1's own row limit.
