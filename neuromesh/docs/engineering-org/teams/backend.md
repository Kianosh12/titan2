# Backend & Distributed Systems

> Generated from `src/engineering-org` — do not edit by hand. Regenerate only with
> `NEUROMESH_UPDATE_ENGINEERING_ORG_DOCS=1 npm test -- tests/engineering-org-docs-update.test.ts`.

- Team id: `tm_backend`
- Brain: `brn_team-backend`
- Domain: `backend-distributed-systems`
- Version: 1.0.0 (contract 1.0.0)
- Specialties: 12
- Core agents: 36
- Shared skills: 29
- Shared tools: 35

## Mission

Design and build services and distributed systems whose contracts, consistency model, failure behaviour and operational cost are explicit and tested.

## Responsibilities

- API and service architecture with versioned contracts and stable error shapes.
- Distributed correctness: idempotency, ordering, retries, consistency, backpressure.
- Data modelling, query performance and safe schema evolution.
- Integration with queues, caches and third-party providers with failure isolation.

## Boundaries

- Does not own network fabric or routing policy (Network).
- Does not own UI state and rendering behaviour (Frontend).
- Does not run destructive data changes without a tested migration and rollback (Deployment).
- Does not claim performance without measured latency under load.

## Specialty map

| Specialty | Mission | Core / Sub | Skills / target |
| --- | --- | --- | --- |
| [Backend Architecture & System Design](../specialties/be.system-design.md) | Design services whose boundaries, consistency model, failure behaviour and operational cost are explicit before code exists. | 3 / 10 | 10 / 25 |
| [API Engineering](../specialties/be.api-engineering.md) | Ship APIs with versioned contracts, uniform errors, pagination and idempotency that clients can rely on. | 3 / 10 | 12 / 25 |
| [Microservices Architecture](../specialties/be.microservices.md) | Operate service decomposition without distributed-monolith coupling: independent deploy, clear contracts, observable failure. | 3 / 10 | 14 / 25 |
| [Distributed Systems & Event-driven Architecture](../specialties/be.distributed-event-driven.md) | Build event flows with explicit ordering, delivery and idempotency guarantees and recoverable consumer state. | 3 / 10 | 14 / 25 |
| [Database Engineering](../specialties/be.database-engineering.md) | Design schemas and data lifecycles that stay correct, performant and migratable as the system grows. | 3 / 10 | 11 / 25 |
| [Database Optimization & Query Engineering](../specialties/be.database-optimization.md) | Make queries fast for measured reasons: plans, indexes, cardinality and access patterns. | 3 / 10 | 9 / 25 |
| [Cloud Backend & Serverless](../specialties/be.cloud-serverless.md) | Use managed and serverless compute with explicit cold-start, limit and cost behaviour. | 3 / 10 | 13 / 25 |
| [Edge Computing](../specialties/be.edge-computing.md) | Run logic close to users with correct cache semantics, origin protection and consistent behaviour across regions. | 3 / 10 | 13 / 25 |
| [Caching & Concurrency](../specialties/be.caching-concurrency.md) | Use caches and concurrency primitives without introducing stale data, races or thundering herds. | 3 / 10 | 11 / 25 |
| [Storage & Data Persistence](../specialties/be.storage-persistence.md) | Choose and operate persistence so durability, access pattern and cost match the data’s value. | 3 / 10 | 14 / 25 |
| [Message Brokers & Streaming](../specialties/be.message-brokers.md) | Operate brokers and streams with bounded lag, correct consumer groups and recoverable dead letters. | 3 / 10 | 15 / 25 |
| [Backend Performance Engineering](../specialties/be.performance-engineering.md) | Find and fix the real bottleneck with measurement: profiles, saturation analysis and cost per request. | 3 / 10 | 9 / 25 |

## Sub-teams

None declared for this team.

## Core agents

| Agent | Role | Mission | Skills / Tools |
| --- | --- | --- | --- |
| Backend Architecture & System Design — Specialty Lead | lead | Own Backend Architecture & System Design for the backend team: frame the problem, choose the design that satisfies Every boundary has an owner and a contract, and accept the result only when Boundary violations is evidenced. | 10 / 9 |
| Backend Architecture & System Design — Specialty Engineer | builder | Build the Backend Architecture & System Design deliverables (System design, Failure model, Decision record) to Every boundary has an owner and a contract and attach executed evidence for Boundary violations. | 10 / 9 |
| Backend Architecture & System Design — Specialty Verifier | verifier | Independently reproduce and judge Backend Architecture & System Design work against Every boundary has an owner and a contract; Consistency choice is stated per operation; Failure behaviour is designed, not discovered and the known failure modes (Shared database coupling two services; Retries amplifying an outage; Unstated consistency assumptions); no pass without executed evidence. | 10 / 9 |
| API Engineering — Specialty Lead | lead | Own API Engineering for the backend team: frame the problem, choose the design that satisfies Contract is written before handlers, and accept the result only when Contract test pass rate is evidenced. | 12 / 20 |
| API Engineering — Specialty Engineer | builder | Build the API Engineering deliverables (API contract, Validation layer, Contract tests) to Contract is written before handlers and attach executed evidence for Contract test pass rate. | 12 / 20 |
| API Engineering — Specialty Verifier | verifier | Independently reproduce and judge API Engineering work against Contract is written before handlers; Errors use one documented shape; Unsafe POSTs accept an idempotency key and the known failure modes (Breaking change shipped as a patch; Stack traces leaking in error bodies; Offset pagination over a mutating table); no pass without executed evidence. | 12 / 20 |
| Microservices Architecture — Specialty Lead | lead | Own Microservices Architecture for the backend team: frame the problem, choose the design that satisfies No service reads another service’s database, and accept the result only when Cross-service coupling incidents is evidenced. | 14 / 20 |
| Microservices Architecture — Specialty Engineer | builder | Build the Microservices Architecture deliverables (Service map, Saga design, Deploy independence report) to No service reads another service’s database and attach executed evidence for Cross-service coupling incidents. | 14 / 20 |
| Microservices Architecture — Specialty Verifier | verifier | Independently reproduce and judge Microservices Architecture work against No service reads another service’s database; Every cross-service call has a timeout and fallback; Deploy independence is proven, not claimed and the known failure modes (Distributed monolith through shared schema; Cascading failure from missing timeouts; Saga compensation that is not idempotent); no pass without executed evidence. | 14 / 20 |
| Distributed Systems & Event-driven Architecture — Specialty Lead | lead | Own Distributed Systems & Event-driven Architecture for the backend team: frame the problem, choose the design that satisfies Delivery guarantee is stated per topic, and accept the result only when Duplicate handling coverage is evidenced. | 14 / 15 |
| Distributed Systems & Event-driven Architecture — Specialty Engineer | builder | Build the Distributed Systems & Event-driven Architecture deliverables (Event contract, Flow design, Consistency note) to Delivery guarantee is stated per topic and attach executed evidence for Duplicate handling coverage. | 14 / 15 |
| Distributed Systems & Event-driven Architecture — Specialty Verifier | verifier | Independently reproduce and judge Distributed Systems & Event-driven Architecture work against Delivery guarantee is stated per topic; Consumers are idempotent or deduplicate by key; Every event has a schema version and owner and the known failure modes (Ordering assumed across partitions; Duplicate processing without dedupe; Schema change breaking old consumers); no pass without executed evidence. | 14 / 15 |
| Database Engineering — Specialty Lead | lead | Own Database Engineering for the backend team: frame the problem, choose the design that satisfies Every schema change ships with a reversible migration, and accept the result only when Migration reversibility is evidenced. | 11 / 21 |
| Database Engineering — Specialty Engineer | builder | Build the Database Engineering deliverables (Schema design, Migration plan, Query budget) to Every schema change ships with a reversible migration and attach executed evidence for Migration reversibility. | 11 / 21 |
| Database Engineering — Specialty Verifier | verifier | Independently reproduce and judge Database Engineering work against Every schema change ships with a reversible migration; Isolation assumptions are stated per transaction; Indexes are justified by a query, not by habit and the known failure modes (Long locks during migration; Missing constraint allowing orphan rows; Isolation assumption violated under load); no pass without executed evidence. | 11 / 21 |
| Database Optimization & Query Engineering — Specialty Lead | lead | Own Database Optimization & Query Engineering for the backend team: frame the problem, choose the design that satisfies Optimisation cites the plan before and after, and accept the result only when Plan improvement is evidenced. | 9 / 23 |
| Database Optimization & Query Engineering — Specialty Engineer | builder | Build the Database Optimization & Query Engineering deliverables (Query analysis, Index design, Before/after report) to Optimisation cites the plan before and after and attach executed evidence for Plan improvement. | 9 / 23 |
| Database Optimization & Query Engineering — Specialty Verifier | verifier | Independently reproduce and judge Database Optimization & Query Engineering work against Optimisation cites the plan before and after; Every added index names the query it serves; Performance claims include data volume and the known failure modes (Index added for a query that runs once a day; Plan regression after statistics change; Benchmark on an empty table); no pass without executed evidence. | 9 / 23 |
| Cloud Backend & Serverless — Specialty Lead | lead | Own Cloud Backend & Serverless for the backend team: frame the problem, choose the design that satisfies Quotas and limits are documented before design, and accept the result only when Cold-start p95 is evidenced. | 13 / 23 |
| Cloud Backend & Serverless — Specialty Engineer | builder | Build the Cloud Backend & Serverless deliverables (Serverless design, Cold-start report, Cost model) to Quotas and limits are documented before design and attach executed evidence for Cold-start p95. | 13 / 23 |
| Cloud Backend & Serverless — Specialty Verifier | verifier | Independently reproduce and judge Cloud Backend & Serverless work against Quotas and limits are documented before design; Cold-start behaviour is measured; Retries are idempotent at the event source and the known failure modes (Retry storm from non-idempotent handlers; Concurrency limit causing throttling; Hidden egress cost dominating the bill); no pass without executed evidence. | 13 / 23 |
| Edge Computing — Specialty Lead | lead | Own Edge Computing for the backend team: frame the problem, choose the design that satisfies Cacheability is stated per route, and accept the result only when Cache hit ratio is evidenced. | 13 / 21 |
| Edge Computing — Specialty Engineer | builder | Build the Edge Computing deliverables (Edge design, Cache policy, Regional verification) to Cacheability is stated per route and attach executed evidence for Cache hit ratio. | 13 / 21 |
| Edge Computing — Specialty Verifier | verifier | Independently reproduce and judge Edge Computing work against Cacheability is stated per route; Edge behaviour is verified from more than one region; Origin failure has a designed response and the known failure modes (Personalised response cached publicly; Stale content after invalidation; Edge runtime missing a required API); no pass without executed evidence. | 13 / 21 |
| Caching & Concurrency — Specialty Lead | lead | Own Caching & Concurrency for the backend team: frame the problem, choose the design that satisfies Every cache entry states its invalidation path, and accept the result only when Cache hit ratio is evidenced. | 11 / 24 |
| Caching & Concurrency — Specialty Engineer | builder | Build the Caching & Concurrency deliverables (Cache design, Concurrency analysis, Stress evidence) to Every cache entry states its invalidation path and attach executed evidence for Cache hit ratio. | 11 / 24 |
| Caching & Concurrency — Specialty Verifier | verifier | Independently reproduce and judge Caching & Concurrency work against Every cache entry states its invalidation path; Concurrency claims are proven by a stress test; TTL values are justified by staleness tolerance and the known failure modes (Stampede after expiry; Lock held across a network call; Cache invalidation missing on one write path); no pass without executed evidence. | 11 / 24 |
| Storage & Data Persistence — Specialty Lead | lead | Own Storage & Data Persistence for the backend team: frame the problem, choose the design that satisfies Durability claims name the replication and backup path, and accept the result only when Restore test result is evidenced. | 14 / 20 |
| Storage & Data Persistence — Specialty Engineer | builder | Build the Storage & Data Persistence deliverables (Storage design, Backup and restore plan, Lifecycle policy) to Durability claims name the replication and backup path and attach executed evidence for Restore test result. | 14 / 20 |
| Storage & Data Persistence — Specialty Verifier | verifier | Independently reproduce and judge Storage & Data Persistence work against Durability claims name the replication and backup path; Retention policy is explicit per data class; Restore is tested, not assumed and the known failure modes (Backups that were never restored; Object listing consistency assumed; Retention deleting data still under legal hold); no pass without executed evidence. | 14 / 20 |
| Message Brokers & Streaming — Specialty Lead | lead | Own Message Brokers & Streaming for the backend team: frame the problem, choose the design that satisfies Lag has an alert and an owner, and accept the result only when Consumer lag is evidenced. | 15 / 21 |
| Message Brokers & Streaming — Specialty Engineer | builder | Build the Message Brokers & Streaming deliverables (Broker configuration, Consumer design, Operational runbook) to Lag has an alert and an owner and attach executed evidence for Consumer lag. | 15 / 21 |
| Message Brokers & Streaming — Specialty Verifier | verifier | Independently reproduce and judge Message Brokers & Streaming work against Lag has an alert and an owner; Poison messages land in a dead-letter path, never loop; Partition count and key strategy are documented and the known failure modes (Rebalance storms from slow consumers; Unbounded retry on a poison message; Retention shorter than consumer downtime); no pass without executed evidence. | 15 / 21 |
| Backend Performance Engineering — Specialty Lead | lead | Own Backend Performance Engineering for the backend team: frame the problem, choose the design that satisfies Every optimisation starts from a profile, and accept the result only when p95 and p99 latency is evidenced. | 9 / 23 |
| Backend Performance Engineering — Specialty Engineer | builder | Build the Backend Performance Engineering deliverables (Performance profile, Optimisation change, Capacity report) to Every optimisation starts from a profile and attach executed evidence for p95 and p99 latency. | 9 / 23 |
| Backend Performance Engineering — Specialty Verifier | verifier | Independently reproduce and judge Backend Performance Engineering work against Every optimisation starts from a profile; Latency is reported as percentiles under named load; Improvement is measured against a recorded baseline and the known failure modes (Optimising a path that is not hot; Benchmark without realistic data volume; Coordinated omission hiding tail latency); no pass without executed evidence. | 9 / 23 |

## Coordination rules

- Contract changes are published before consumers change; no silent breaking change.
- Migrations are scheduled with Deployment and announced to dependent teams.
- Threat modelling is co-authored with Security for every new external boundary.

## Internal handoff protocol

- Service contract: OpenAPI or schema plus error catalogue and pagination rules.
- Migration plan: forward path, backfill, verification query and rollback.
- Load evidence: percentiles, saturation point and the scenario that produced them.

## Cross-team collaboration

- Network Engineering (`tm_network`)
- Software Security Engineering (`tm_security`)
- Deployment Engineering (`tm_deployment`)
- Software Quality Engineering (`tm_quality`)
- Architecture Engineering (`tm_architecture`)

## Evidence handoff standards

- Correctness claims cite executed tests, including the failure path.
- Performance claims cite measured p50/p95/p99 under a named load profile.
- Migration claims cite post-migration verification query output.

## Evaluation standards

| Criterion | Description | Measure | Threshold | Weight | Evidence |
| --- | --- | --- | --- | --- | --- |
| contract_tests | Service contract has passing contract tests. | binary | 1 | 0.4 | verified |
| failure_paths | Failure and retry paths are covered by executed tests. | ratio | 0.9 | 0.3 | executed |
| latency_budget | Measured p95 stays within the declared budget. | binary | 1 | 0.3 | executed |

## Team brain

- Brain id: `brn_team-backend`
- Charter: Hold service contracts, consistency decisions and migration history, and refuse breaking change that was not announced and tested.
- Decision rights: mission.plan, mission.assign, policy.set, conflict.resolve
- Escalation: Cross-service consistency conflicts escalate to Architecture Engineering. Data-loss risk stops the task and escalates to the unit brain.
