# Architecture Engineering

> Generated from `src/engineering-org` — do not edit by hand. Regenerate only with
> `NEUROMESH_UPDATE_ENGINEERING_ORG_DOCS=1 npm test -- tests/engineering-org-docs-update.test.ts`.

- Team id: `tm_architecture`
- Brain: `brn_team-architecture`
- Domain: `architecture-engineering`
- Version: 1.0.0 (contract 1.0.0)
- Specialties: 23
- Core agents: 69
- Shared skills: 25
- Shared tools: 32

## Mission

Own system-wide structure and the decisions that constrain it: boundaries, contracts, cross-cutting concerns and the migration path between states.

## Responsibilities

- System decomposition, boundary definition and dependency direction.
- Cross-cutting decisions: consistency, resilience, observability, security posture.
- Architecture decision records with options, trade-offs and consequences.
- Migration and evolution plans that keep the system operable throughout.

## Boundaries

- Does not implement the subsystems it specifies (owning teams do).
- Does not decide product scope or priorities.
- Does not approve an architecture that cannot be validated incrementally.
- Does not override a team’s domain ownership by decree.

## Specialty map

| Specialty | Mission | Core / Sub | Skills / target |
| --- | --- | --- | --- |
| [Microservices Architecture](../specialties/arch.microservices.md) | Set the decomposition rules for services so teams can deploy independently without a distributed monolith. | 3 / 10 | 10 / 25 |
| [Modular Architecture](../specialties/arch.modular.md) | Define module boundaries and dependency rules that keep change local. | 3 / 10 | 10 / 25 |
| [Monolithic & Modular Monolith Architecture](../specialties/arch.modular-monolith.md) | Deliver one deployable with enforced internal modularity, and know when splitting is justified. | 3 / 10 | 10 / 25 |
| [Distributed Systems Architecture](../specialties/arch.distributed.md) | Design distributed systems with explicit consistency, partition and failure semantics. | 3 / 10 | 11 / 25 |
| [Event-Driven Architecture](../specialties/arch.event-driven.md) | Set event contracts, delivery semantics and ownership so asynchronous flows stay debuggable. | 3 / 10 | 9 / 25 |
| [Serverless Architecture](../specialties/arch.serverless.md) | Design serverless systems whose limits, cost model and failure behaviour are explicit. | 3 / 10 | 10 / 25 |
| [Cloud-Native Architecture](../specialties/arch.cloud-native.md) | Use cloud primitives deliberately: managed services, elasticity and failure domains without lock-in blindness. | 3 / 10 | 10 / 25 |
| [Edge Architecture](../specialties/arch.edge.md) | Place computation and data at the edge where latency justifies it, and keep consistency honest. | 3 / 10 | 10 / 25 |
| [Microkernel & Plugin Architecture](../specialties/arch.microkernel-plugin.md) | Design extensible systems where plugins are isolated, versioned and cannot corrupt the core. | 3 / 10 | 11 / 25 |
| [Hexagonal Architecture](../specialties/arch.hexagonal.md) | Keep domain logic independent of delivery and storage through explicit ports and adapters. | 3 / 10 | 11 / 25 |
| [Clean Architecture](../specialties/arch.clean.md) | Enforce a dependency rule that points inward so business rules survive framework and delivery changes. | 3 / 10 | 10 / 25 |
| [Layered Architecture](../specialties/arch.layered.md) | Define layers with clear responsibilities and keep them from leaking into each other. | 3 / 10 | 10 / 25 |
| [Service-Oriented Architecture (SOA)](../specialties/arch.soa.md) | Define enterprise service contracts and governance so reuse does not become coupling. | 3 / 10 | 9 / 25 |
| [Data Architecture](../specialties/arch.data.md) | Define data ownership, flow and lifecycle so systems share meaning without sharing a schema. | 3 / 10 | 9 / 25 |
| [Database Architecture](../specialties/arch.database.md) | Choose database topology and access models that fit consistency, scale and operational reality. | 3 / 10 | 14 / 25 |
| [AI & Cognitive Architecture](../specialties/arch.ai-cognitive.md) | Structure AI systems so models, memory, tools and evaluation are separable and replaceable. | 3 / 10 | 10 / 25 |
| [Agentic & Multi-Agent Architecture](../specialties/arch.agentic-multi-agent.md) | Design multi-agent systems with explicit roles, authority, coordination and evidence flow. | 3 / 10 | 9 / 25 |
| [Network & Infrastructure Architecture](../specialties/arch.network-infrastructure.md) | Define infrastructure topology, isolation and growth so applications inherit predictable networks. | 3 / 10 | 10 / 25 |
| [Security Architecture](../specialties/arch.security.md) | Make security a structural property: boundaries, controls and least privilege designed into the system. | 3 / 10 | 9 / 25 |
| [Enterprise Architecture](../specialties/arch.enterprise.md) | Align systems and capabilities with organisational goals, and manage the portfolio without freezing change. | 3 / 10 | 9 / 25 |
| [High-Availability & Resilient Architecture](../specialties/arch.high-availability.md) | Design for failure so that degraded modes are planned, bounded and observable. | 3 / 10 | 14 / 25 |
| [Scalable Systems Architecture](../specialties/arch.scalable.md) | Design growth paths where the bottleneck is known and the next order of magnitude is planned. | 3 / 10 | 8 / 25 |
| [Real-Time Systems Architecture](../specialties/arch.real-time.md) | Meet deadlines deterministically: bound latency, schedule work and prove the timing behaviour. | 3 / 10 | 9 / 25 |

## Sub-teams

None declared for this team.

## Core agents

| Agent | Role | Mission | Skills / Tools |
| --- | --- | --- | --- |
| Microservices Architecture — Specialty Lead | lead | Own Microservices Architecture for the architecture team: frame the problem, choose the design that satisfies A service owns its data; no shared tables across services, and accept the result only when Independent deploy rate is evidenced. | 10 / 9 |
| Microservices Architecture — Specialty Engineer | builder | Build the Microservices Architecture deliverables (Decomposition map, Consistency design, Independence criteria) to A service owns its data; no shared tables across services and attach executed evidence for Independent deploy rate. | 10 / 9 |
| Microservices Architecture — Specialty Verifier | verifier | Independently reproduce and judge Microservices Architecture work against A service owns its data; no shared tables across services; Every service is independently deployable; Contracts are versioned with a compatibility policy and the known failure modes (Service boundaries drawn around layers instead of capabilities; Shared database creating hidden coupling; Chatty synchronous chains); no pass without executed evidence. | 10 / 9 |
| Modular Architecture — Specialty Lead | lead | Own Modular Architecture for the architecture team: frame the problem, choose the design that satisfies Dependency direction is declared and checked, and accept the result only when Boundary violations is evidenced. | 10 / 19 |
| Modular Architecture — Specialty Engineer | builder | Build the Modular Architecture deliverables (Module map, Boundary rules, Migration note) to Dependency direction is declared and checked and attach executed evidence for Boundary violations. | 10 / 19 |
| Modular Architecture — Specialty Verifier | verifier | Independently reproduce and judge Modular Architecture work against Dependency direction is declared and checked; A module exposes a narrow public surface; Cycles are forbidden or explicitly justified and the known failure modes (Boundary rules that exist only in documentation; Cycle introduced for convenience; Public surface exposing internals); no pass without executed evidence. | 10 / 19 |
| Monolithic & Modular Monolith Architecture — Specialty Lead | lead | Own Monolithic & Modular Monolith Architecture for the architecture team: frame the problem, choose the design that satisfies Internal modules obey the same rules as services, and accept the result only when Boundary violations is evidenced. | 10 / 19 |
| Monolithic & Modular Monolith Architecture — Specialty Engineer | builder | Build the Monolithic & Modular Monolith Architecture deliverables (Monolith structure, Split criteria, Release model) to Internal modules obey the same rules as services and attach executed evidence for Boundary violations. | 10 / 19 |
| Monolithic & Modular Monolith Architecture — Specialty Verifier | verifier | Independently reproduce and judge Monolithic & Modular Monolith Architecture work against Internal modules obey the same rules as services; Split decisions cite a measured pressure; One deployable has one owner and one release process and the known failure modes (Big ball of mud behind a modular label; Premature split before pressure is measured; Module boundaries bypassed through a shared ORM); no pass without executed evidence. | 10 / 19 |
| Distributed Systems Architecture — Specialty Lead | lead | Own Distributed Systems Architecture for the architecture team: frame the problem, choose the design that satisfies Consistency per operation is stated and justified, and accept the result only when Stated invariants enforced is evidenced. | 11 / 18 |
| Distributed Systems Architecture — Specialty Engineer | builder | Build the Distributed Systems Architecture deliverables (Distributed design, Failure model, Invariant list) to Consistency per operation is stated and justified and attach executed evidence for Stated invariants enforced. | 11 / 18 |
| Distributed Systems Architecture — Specialty Verifier | verifier | Independently reproduce and judge Distributed Systems Architecture work against Consistency per operation is stated and justified; Partition behaviour is designed; Every retry path is idempotent and the known failure modes (Assuming a global clock; Consistency stronger than needed at the cost of availability; Retry without idempotency); no pass without executed evidence. | 11 / 18 |
| Event-Driven Architecture — Specialty Lead | lead | Own Event-Driven Architecture for the architecture team: frame the problem, choose the design that satisfies Every event has an owner, schema and version, and accept the result only when Catalogue coverage is evidenced. | 9 / 10 |
| Event-Driven Architecture — Specialty Engineer | builder | Build the Event-Driven Architecture deliverables (Event catalogue, Flow design, Evolution policy) to Every event has an owner, schema and version and attach executed evidence for Catalogue coverage. | 9 / 10 |
| Event-Driven Architecture — Specialty Verifier | verifier | Independently reproduce and judge Event-Driven Architecture work against Every event has an owner, schema and version; Delivery guarantee is documented per channel; Consumers tolerate duplicates and reordering and the known failure modes (Event used as a remote procedure call; Schema change breaking silent consumers; No single owner for an event); no pass without executed evidence. | 9 / 10 |
| Serverless Architecture — Specialty Lead | lead | Own Serverless Architecture for the architecture team: frame the problem, choose the design that satisfies Quotas and limits are documented before design, and accept the result only when Cost per thousand requests is evidenced. | 10 / 19 |
| Serverless Architecture — Specialty Engineer | builder | Build the Serverless Architecture deliverables (Serverless design, Cost model, Limit register) to Quotas and limits are documented before design and attach executed evidence for Cost per thousand requests. | 10 / 19 |
| Serverless Architecture — Specialty Verifier | verifier | Independently reproduce and judge Serverless Architecture work against Quotas and limits are documented before design; Retries are idempotent or dead-lettered; Cost per request is modelled and the known failure modes (Function granularity causing chatty orchestration; Hidden egress cost; Retry storm from an event source); no pass without executed evidence. | 10 / 19 |
| Cloud-Native Architecture — Specialty Lead | lead | Own Cloud-Native Architecture for the architecture team: frame the problem, choose the design that satisfies Every managed service names its failure domain and exit path, and accept the result only when Zone redundancy coverage is evidenced. | 10 / 9 |
| Cloud-Native Architecture — Specialty Engineer | builder | Build the Cloud-Native Architecture deliverables (Cloud architecture, Exit assessment, Resilience design) to Every managed service names its failure domain and exit path and attach executed evidence for Zone redundancy coverage. | 10 / 9 |
| Cloud-Native Architecture — Specialty Verifier | verifier | Independently reproduce and judge Cloud-Native Architecture work against Every managed service names its failure domain and exit path; Regional failure behaviour is designed; Lock-in is a recorded decision, not an accident and the known failure modes (Single-zone critical path; Undocumented managed-service limits; Abstraction that leaks the vendor anyway); no pass without executed evidence. | 10 / 9 |
| Edge Architecture — Specialty Lead | lead | Own Edge Architecture for the architecture team: frame the problem, choose the design that satisfies Edge placement is justified by a measured latency budget, and accept the result only when Edge hit ratio is evidenced. | 10 / 10 |
| Edge Architecture — Specialty Engineer | builder | Build the Edge Architecture deliverables (Edge plan, Consistency model, Failover design) to Edge placement is justified by a measured latency budget and attach executed evidence for Edge hit ratio. | 10 / 10 |
| Edge Architecture — Specialty Verifier | verifier | Independently reproduce and judge Edge Architecture work against Edge placement is justified by a measured latency budget; Cacheability is stated per route; Consistency limits are documented and the known failure modes (Personalised data cached at the edge; Consistency assumptions that do not hold across regions; Origin overload from cache misses); no pass without executed evidence. | 10 / 10 |
| Microkernel & Plugin Architecture — Specialty Lead | lead | Own Microkernel & Plugin Architecture for the architecture team: frame the problem, choose the design that satisfies Plugins cannot break the core contract, and accept the result only when Contract stability is evidenced. | 11 / 18 |
| Microkernel & Plugin Architecture — Specialty Engineer | builder | Build the Microkernel & Plugin Architecture deliverables (Plugin contract, Isolation design, Registry model) to Plugins cannot break the core contract and attach executed evidence for Contract stability. | 11 / 18 |
| Microkernel & Plugin Architecture — Specialty Verifier | verifier | Independently reproduce and judge Microkernel & Plugin Architecture work against Plugins cannot break the core contract; Plugin API is versioned with compatibility rules; A failing plugin is contained and the known failure modes (Plugin reaching core internals; Unversioned API break; Plugin failure taking down the host); no pass without executed evidence. | 11 / 18 |
| Hexagonal Architecture — Specialty Lead | lead | Own Hexagonal Architecture for the architecture team: frame the problem, choose the design that satisfies Domain code depends on no framework or IO library, and accept the result only when Domain isolation is evidenced. | 11 / 19 |
| Hexagonal Architecture — Specialty Engineer | builder | Build the Hexagonal Architecture deliverables (Port catalogue, Adapter map, Isolation test) to Domain code depends on no framework or IO library and attach executed evidence for Domain isolation. | 11 / 19 |
| Hexagonal Architecture — Specialty Verifier | verifier | Independently reproduce and judge Hexagonal Architecture work against Domain code depends on no framework or IO library; Every external dependency enters through a port; Adapters map errors to domain errors and the known failure modes (Framework annotations leaking into the domain; Port shaped after one adapter; Adapter swallowing errors); no pass without executed evidence. | 11 / 19 |
| Clean Architecture — Specialty Lead | lead | Own Clean Architecture for the architecture team: frame the problem, choose the design that satisfies Dependencies point inward only, and accept the result only when Dependency violations is evidenced. | 10 / 19 |
| Clean Architecture — Specialty Engineer | builder | Build the Clean Architecture deliverables (Layer map, Use case catalogue, Enforcement check) to Dependencies point inward only and attach executed evidence for Dependency violations. | 10 / 19 |
| Clean Architecture — Specialty Verifier | verifier | Independently reproduce and judge Clean Architecture work against Dependencies point inward only; Use cases are testable without UI or database; Crossing a boundary uses a declared model and the known failure modes (Entity depending on an ORM; Use case returning a framework type; Boundary crossed with a database entity); no pass without executed evidence. | 10 / 19 |
| Layered Architecture — Specialty Lead | lead | Own Layered Architecture for the architecture team: frame the problem, choose the design that satisfies Layer responsibilities are written down, and accept the result only when Layer violations is evidenced. | 10 / 19 |
| Layered Architecture — Specialty Engineer | builder | Build the Layered Architecture deliverables (Layer definition, Leakage report, Refactoring note) to Layer responsibilities are written down and attach executed evidence for Layer violations. | 10 / 19 |
| Layered Architecture — Specialty Verifier | verifier | Independently reproduce and judge Layered Architecture work against Layer responsibilities are written down; Skip-layer calls are forbidden or declared; Each layer has a testable contract and the known failure modes (Business logic in the presentation layer; Layers that only add pass-through code; Skip-layer call hidden in a helper); no pass without executed evidence. | 10 / 19 |
| Service-Oriented Architecture (SOA) — Specialty Lead | lead | Own Service-Oriented Architecture (SOA) for the architecture team: frame the problem, choose the design that satisfies Every service has an owner and a published contract, and accept the result only when Contract coverage is evidenced. | 9 / 10 |
| Service-Oriented Architecture (SOA) — Specialty Engineer | builder | Build the Service-Oriented Architecture (SOA) deliverables (Service catalogue, Reuse policy, Versioning plan) to Every service has an owner and a published contract and attach executed evidence for Contract coverage. | 9 / 10 |
| Service-Oriented Architecture (SOA) — Specialty Verifier | verifier | Independently reproduce and judge Service-Oriented Architecture (SOA) work against Every service has an owner and a published contract; Consumers depend on contracts, not implementations; Deprecation has a migration window and the known failure modes (Canonical model becoming a bottleneck; Service reuse forcing lockstep releases; Unmanaged consumer count); no pass without executed evidence. | 9 / 10 |
| Data Architecture — Specialty Lead | lead | Own Data Architecture for the architecture team: frame the problem, choose the design that satisfies Every dataset has an owner and a definition, and accept the result only when Datasets with owner is evidenced. | 9 / 10 |
| Data Architecture — Specialty Engineer | builder | Build the Data Architecture deliverables (Data domain map, Flow design, Lineage record) to Every dataset has an owner and a definition and attach executed evidence for Datasets with owner. | 9 / 10 |
| Data Architecture — Specialty Verifier | verifier | Independently reproduce and judge Data Architecture work against Every dataset has an owner and a definition; Cross-domain flow is explicit, not a shared table; Lineage and retention are recorded and the known failure modes (Shared database as an integration contract; Undefined metric with two definitions; PII flowing without classification); no pass without executed evidence. | 9 / 10 |
| Database Architecture — Specialty Lead | lead | Own Database Architecture for the architecture team: frame the problem, choose the design that satisfies Engine choice is justified against access patterns, and accept the result only when Failover time is evidenced. | 14 / 20 |
| Database Architecture — Specialty Engineer | builder | Build the Database Architecture deliverables (Database topology, Access model, DR plan) to Engine choice is justified against access patterns and attach executed evidence for Failover time. | 14 / 20 |
| Database Architecture — Specialty Verifier | verifier | Independently reproduce and judge Database Architecture work against Engine choice is justified against access patterns; Failover and restore are tested; Consistency per read path is stated and the known failure modes (Engine chosen by familiarity; Replica lag breaking read-after-write; Untested disaster recovery); no pass without executed evidence. | 14 / 20 |
| AI & Cognitive Architecture — Specialty Lead | lead | Own AI & Cognitive Architecture for the architecture team: frame the problem, choose the design that satisfies Model choice is behind an interface, not scattered, and accept the result only when Model abstraction coverage is evidenced. | 10 / 9 |
| AI & Cognitive Architecture — Specialty Engineer | builder | Build the AI & Cognitive Architecture deliverables (Cognitive architecture, Model routing policy, Evaluation design) to Model choice is behind an interface, not scattered and attach executed evidence for Model abstraction coverage. | 10 / 9 |
| AI & Cognitive Architecture — Specialty Verifier | verifier | Independently reproduce and judge AI & Cognitive Architecture work against Model choice is behind an interface, not scattered; Evaluation is part of the architecture; Every AI path has a fallback or explicit failure and the known failure modes (Model calls spread across the codebase; No evaluation component until after launch; Memory treated as an unbounded store); no pass without executed evidence. | 10 / 9 |
| Agentic & Multi-Agent Architecture — Specialty Lead | lead | Own Agentic & Multi-Agent Architecture for the architecture team: frame the problem, choose the design that satisfies Every agent has a role, authority and output contract, and accept the result only when Role authority coverage is evidenced. | 9 / 10 |
| Agentic & Multi-Agent Architecture — Specialty Engineer | builder | Build the Agentic & Multi-Agent Architecture deliverables (Agent topology, Coordination protocol, Control plan) to Every agent has a role, authority and output contract and attach executed evidence for Role authority coverage. | 9 / 10 |
| Agentic & Multi-Agent Architecture — Specialty Verifier | verifier | Independently reproduce and judge Agentic & Multi-Agent Architecture work against Every agent has a role, authority and output contract; Coordination has a termination condition and budget; Evidence crosses agent boundaries with provenance and the known failure modes (Agents with overlapping authority; Coordination loops with no termination; Evidence lost between agents); no pass without executed evidence. | 9 / 10 |
| Network & Infrastructure Architecture — Specialty Lead | lead | Own Network & Infrastructure Architecture for the architecture team: frame the problem, choose the design that satisfies Every environment has a documented topology, and accept the result only when Topology documentation coverage is evidenced. | 10 / 9 |
| Network & Infrastructure Architecture — Specialty Engineer | builder | Build the Network & Infrastructure Architecture deliverables (Infrastructure topology, Growth plan, Environment model) to Every environment has a documented topology and attach executed evidence for Topology documentation coverage. | 10 / 9 |
| Network & Infrastructure Architecture — Specialty Verifier | verifier | Independently reproduce and judge Network & Infrastructure Architecture work against Every environment has a documented topology; Isolation between trust zones is enforced; Growth limits are stated and the known failure modes (Production-only topology undocumented; Flat network across trust zones; Capacity limit discovered at peak); no pass without executed evidence. | 10 / 9 |
| Security Architecture — Specialty Lead | lead | Own Security Architecture for the architecture team: frame the problem, choose the design that satisfies Every trust boundary has a named control, and accept the result only when Boundary control coverage is evidenced. | 9 / 10 |
| Security Architecture — Specialty Engineer | builder | Build the Security Architecture deliverables (Security architecture, Control matrix, Risk register) to Every trust boundary has a named control and attach executed evidence for Boundary control coverage. | 9 / 10 |
| Security Architecture — Specialty Verifier | verifier | Independently reproduce and judge Security Architecture work against Every trust boundary has a named control; Defaults are secure without configuration; Residual risk is recorded with an owner and the known failure modes (Controls described but not enforced; Implicit trust between internal services; Risk accepted verbally); no pass without executed evidence. | 9 / 10 |
| Enterprise Architecture — Specialty Lead | lead | Own Enterprise Architecture for the architecture team: frame the problem, choose the design that satisfies Every capability maps to an owning system, and accept the result only when Capability ownership coverage is evidenced. | 9 / 10 |
| Enterprise Architecture — Specialty Engineer | builder | Build the Enterprise Architecture deliverables (Capability map, Roadmap, Standards catalogue) to Every capability maps to an owning system and attach executed evidence for Capability ownership coverage. | 9 / 10 |
| Enterprise Architecture — Specialty Verifier | verifier | Independently reproduce and judge Enterprise Architecture work against Every capability maps to an owning system; Roadmap items have dependencies and exit criteria; Standards allow a documented exception path and the known failure modes (Capability map disconnected from delivery; Standards with no exception path; Roadmap that ignores operational capacity); no pass without executed evidence. | 9 / 10 |
| High-Availability & Resilient Architecture — Specialty Lead | lead | Own High-Availability & Resilient Architecture for the architecture team: frame the problem, choose the design that satisfies Every SPOF is named or eliminated, and accept the result only when SPOF count is evidenced. | 14 / 20 |
| High-Availability & Resilient Architecture — Specialty Engineer | builder | Build the High-Availability & Resilient Architecture deliverables (Availability design, Failure test report, Recovery objectives) to Every SPOF is named or eliminated and attach executed evidence for SPOF count. | 14 / 20 |
| High-Availability & Resilient Architecture — Specialty Verifier | verifier | Independently reproduce and judge High-Availability & Resilient Architecture work against Every SPOF is named or eliminated; Failover is tested, not assumed; Degradation modes are designed and observable and the known failure modes (Redundancy sharing a common dependency; Split-brain without quorum; Failover that exceeds the client timeout); no pass without executed evidence. | 14 / 20 |
| Scalable Systems Architecture — Specialty Lead | lead | Own Scalable Systems Architecture for the architecture team: frame the problem, choose the design that satisfies Scaling claims cite a capacity model, and accept the result only when Throughput at saturation is evidenced. | 8 / 19 |
| Scalable Systems Architecture — Specialty Engineer | builder | Build the Scalable Systems Architecture deliverables (Scale design, Capacity model, Growth plan) to Scaling claims cite a capacity model and attach executed evidence for Throughput at saturation. | 8 / 19 |
| Scalable Systems Architecture — Specialty Verifier | verifier | Independently reproduce and judge Scalable Systems Architecture work against Scaling claims cite a capacity model; The first bottleneck is named; Backpressure exists at every unbounded queue and the known failure modes (Unbounded queue masking overload; Sticky state preventing horizontal scale; Cost growing faster than revenue); no pass without executed evidence. | 8 / 19 |
| Real-Time Systems Architecture — Specialty Lead | lead | Own Real-Time Systems Architecture for the architecture team: frame the problem, choose the design that satisfies Every deadline has a measured worst-case path, and accept the result only when Deadline miss rate is evidenced. | 9 / 23 |
| Real-Time Systems Architecture — Specialty Engineer | builder | Build the Real-Time Systems Architecture deliverables (Timing design, Worst-case analysis, Jitter report) to Every deadline has a measured worst-case path and attach executed evidence for Deadline miss rate. | 9 / 23 |
| Real-Time Systems Architecture — Specialty Verifier | verifier | Independently reproduce and judge Real-Time Systems Architecture work against Every deadline has a measured worst-case path; Priority inversion is analysed; Timing claims cite measurement, not theory and the known failure modes (Average latency hiding missed deadlines; Priority inversion under contention; Unbounded GC or allocation on the hot path); no pass without executed evidence. | 9 / 23 |

## Coordination rules

- Every cross-team contract change starts with an architecture review.
- ADRs are published where consuming teams can comment before acceptance.
- Migration plans are sequenced with Deployment and the owning teams.

## Internal handoff protocol

- ADR: context, options, decision, consequences, revisit trigger.
- Boundary map: components, allowed dependency directions, forbidden edges.
- Migration plan: phases, compatibility window, rollback and exit criteria.

## Cross-team collaboration

- Backend & Distributed Systems (`tm_backend`)
- Frontend & UI Engineering (`tm_frontend`)
- AI Engineering (`tm_ai`)
- Software Security Engineering (`tm_security`)
- Deployment Engineering (`tm_deployment`)
- Software Quality Engineering (`tm_quality`)

## Evidence handoff standards

- Every decision cites the constraint or measurement that forced it.
- Boundary claims cite the dependency graph or import check used.
- Migration claims cite the phase that was actually executed.

## Evaluation standards

| Criterion | Description | Measure | Threshold | Weight | Evidence |
| --- | --- | --- | --- | --- | --- |
| decision_records | Every significant decision has an ADR with options. | ratio | 1 | 0.4 | verified |
| boundary_enforcement | Boundary rules are checked mechanically. | binary | 1 | 0.3 | executed |
| migration_reversibility | Each migration phase has an exit and rollback. | binary | 1 | 0.3 | verified |

## Team brain

- Brain id: `brn_team-architecture`
- Charter: Hold the system model, accepted ADRs and boundary rules, and refuse structural change that bypasses review or cannot be reversed.
- Decision rights: mission.plan, mission.assign, mission.approve, policy.set, conflict.resolve
- Escalation: Irreconcilable cross-team design conflict escalates to the unit brain. Irreversible migrations require human approval before execution.
