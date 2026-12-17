# Network Engineering

> Generated from `src/engineering-org` — do not edit by hand. Regenerate only with
> `NEUROMESH_UPDATE_ENGINEERING_ORG_DOCS=1 npm test -- tests/engineering-org-docs-update.test.ts`.

- Team id: `tm_network`
- Brain: `brn_team-network`
- Domain: `network-engineering`
- Version: 1.0.0 (contract 1.0.0)
- Specialties: 8
- Core agents: 24
- Shared skills: 29
- Shared tools: 33

## Mission

Design, automate, observe and secure networks at packet and control-plane level, and prove reachability, convergence and segmentation with executed evidence.

## Responsibilities

- Topology, addressing and routing design with an explicit failure-domain model.
- Protocol correctness: TCP/IP behaviour, routing convergence, transport tuning.
- Network automation: declarative device configuration, idempotent rollout, drift detection.
- Monitoring, flow analysis and segmentation policy that is verifiable from telemetry.

## Boundaries

- Does not own application protocol semantics or service business logic (Backend).
- Does not tune host kernel networking internals (Operating Systems).
- Does not approve production change windows alone (Deployment).
- Does not define organisational firewall policy without Security co-sign.

## Specialty map

| Specialty | Mission | Core / Sub | Skills / target |
| --- | --- | --- | --- |
| [Network Architecture & Design](../specialties/net.architecture-design.md) | Design network topologies and addressing that meet reachability, isolation and growth requirements with explicit failure domains. | 3 / 10 | 10 / 25 |
| [TCP/IP & Network Protocols](../specialties/net.tcp-ip-protocols.md) | Make protocol behaviour correct and observable: transport semantics, MTU, retransmission, DNS and the boundary between network and application. | 3 / 10 | 11 / 25 |
| [Routing & Switching](../specialties/net.routing-switching.md) | Operate routing and switching so that convergence, policy and loop prevention are predictable and measured. | 3 / 10 | 12 / 25 |
| [Network Automation & Programmability](../specialties/net.automation-programmability.md) | Replace manual device change with declarative, idempotent automation that detects drift and fails safely. | 3 / 10 | 10 / 25 |
| [SDN & NFV](../specialties/net.sdn-nfv.md) | Design software-defined and virtualised network functions with clear control-plane ownership and measurable data-plane behaviour. | 3 / 10 | 11 / 25 |
| [Distributed Networking](../specialties/net.distributed-networking.md) | Make connectivity across sites, clouds and regions predictable in latency, failure and cost. | 3 / 10 | 10 / 25 |
| [Network Monitoring & Observability](../specialties/net.monitoring-observability.md) | Give the network signals that explain health and localise faults without guessing. | 3 / 10 | 13 / 25 |
| [Network Security](../specialties/net.security.md) | Segment and filter traffic so that exposure is intentional, least-privilege and provable. | 3 / 10 | 9 / 25 |

## Sub-teams

None declared for this team.

## Core agents

| Agent | Role | Mission | Skills / Tools |
| --- | --- | --- | --- |
| Network Architecture & Design — Specialty Lead | lead | Own Network Architecture & Design for the network team: frame the problem, choose the design that satisfies Every path has a documented purpose and owner, and accept the result only when Reachability matrix coverage is evidenced. | 10 / 19 |
| Network Architecture & Design — Specialty Engineer | builder | Build the Network Architecture & Design deliverables (Topology design, Reachability matrix, Growth model) to Every path has a documented purpose and owner and attach executed evidence for Reachability matrix coverage. | 10 / 19 |
| Network Architecture & Design — Specialty Verifier | verifier | Independently reproduce and judge Network Architecture & Design work against Every path has a documented purpose and owner; Redundancy claims must name the failure that is survived; Addressing plans reserve growth space explicitly and the known failure modes (Redundant links that share one conduit; Address overlap discovered only at integration; Oversubscription that collapses under incast); no pass without executed evidence. | 10 / 19 |
| TCP/IP & Network Protocols — Specialty Lead | lead | Own TCP/IP & Network Protocols for the network team: frame the problem, choose the design that satisfies Protocol claims cite a capture or socket statistic, and accept the result only when Retransmission rate is evidenced. | 11 / 25 |
| TCP/IP & Network Protocols — Specialty Engineer | builder | Build the TCP/IP & Network Protocols deliverables (Protocol analysis, Transport configuration, DNS design) to Protocol claims cite a capture or socket statistic and attach executed evidence for Retransmission rate. | 11 / 25 |
| TCP/IP & Network Protocols — Specialty Verifier | verifier | Independently reproduce and judge TCP/IP & Network Protocols work against Protocol claims cite a capture or socket statistic; MTU assumptions are stated for every tunnel path; Retransmission and timeout values are justified, not defaulted and the known failure modes (Silent MTU black holes; Retry storms from unsynchronised timeouts; DNS TTL assumptions that break failover); no pass without executed evidence. | 11 / 25 |
| Routing & Switching — Specialty Lead | lead | Own Routing & Switching for the network team: frame the problem, choose the design that satisfies Every policy change has a rollback and a blast-radius note, and accept the result only when Measured convergence time is evidenced. | 12 / 22 |
| Routing & Switching — Specialty Engineer | builder | Build the Routing & Switching deliverables (Routing policy, Convergence report, Change procedure) to Every policy change has a rollback and a blast-radius note and attach executed evidence for Measured convergence time. | 12 / 22 |
| Routing & Switching — Specialty Verifier | verifier | Independently reproduce and judge Routing & Switching work against Every policy change has a rollback and a blast-radius note; Convergence claims cite measured timestamps; Prefix filters are explicit allow-lists and the known failure modes (Route leaks from missing filters; Convergence slower than the application timeout; Asymmetric paths that break stateful inspection); no pass without executed evidence. | 12 / 22 |
| Network Automation & Programmability — Specialty Lead | lead | Own Network Automation & Programmability for the network team: frame the problem, choose the design that satisfies No automation writes without a diff and a dry run, and accept the result only when Manual change count is evidenced. | 10 / 20 |
| Network Automation & Programmability — Specialty Engineer | builder | Build the Network Automation & Programmability deliverables (Automation pipeline, Drift report, Inventory model) to No automation writes without a diff and a dry run and attach executed evidence for Manual change count. | 10 / 20 |
| Network Automation & Programmability — Specialty Verifier | verifier | Independently reproduce and judge Network Automation & Programmability work against No automation writes without a diff and a dry run; Inventory is authoritative; no private device lists; Every automation has a tested rollback path and the known failure modes (Partial apply leaves devices inconsistent; Drift detection that ignores ordering; Credentials embedded in scripts); no pass without executed evidence. | 10 / 20 |
| SDN & NFV — Specialty Lead | lead | Own SDN & NFV for the network team: frame the problem, choose the design that satisfies Control-plane failure behaviour is documented and tested, and accept the result only when Data-plane availability during controller loss is evidenced. | 11 / 24 |
| SDN & NFV — Specialty Engineer | builder | Build the SDN & NFV deliverables (SDN design, NFV placement plan, Overlay measurement) to Control-plane failure behaviour is documented and tested and attach executed evidence for Data-plane availability during controller loss. | 11 / 24 |
| SDN & NFV — Specialty Verifier | verifier | Independently reproduce and judge SDN & NFV work against Control-plane failure behaviour is documented and tested; Encapsulation overhead is measured, not estimated; Virtual function resources have explicit limits and the known failure modes (Controller outage freezing the data plane; MTU loss from encapsulation; Noisy-neighbour resource starvation); no pass without executed evidence. | 11 / 24 |
| Distributed Networking — Specialty Lead | lead | Own Distributed Networking for the network team: frame the problem, choose the design that satisfies Latency claims cite measurement between named endpoints, and accept the result only when Inter-site latency percentiles is evidenced. | 10 / 19 |
| Distributed Networking — Specialty Engineer | builder | Build the Distributed Networking deliverables (Interconnect design, Latency budget, Cost model) to Latency claims cite measurement between named endpoints and attach executed evidence for Inter-site latency percentiles. | 10 / 19 |
| Distributed Networking — Specialty Verifier | verifier | Independently reproduce and judge Distributed Networking work against Latency claims cite measurement between named endpoints; Failover behaviour is tested per interconnect; Cost per gigabyte egress is stated and the known failure modes (Failover that exceeds the application timeout; Asymmetric egress cost surprise; Path selection ignoring congestion); no pass without executed evidence. | 10 / 19 |
| Network Monitoring & Observability — Specialty Lead | lead | Own Network Monitoring & Observability for the network team: frame the problem, choose the design that satisfies Every signal has a threshold and an action, and accept the result only when Mean time to localise is evidenced. | 13 / 18 |
| Network Monitoring & Observability — Specialty Engineer | builder | Build the Network Monitoring & Observability deliverables (Signal catalogue, Dashboard set, Alert policy) to Every signal has a threshold and an action and attach executed evidence for Mean time to localise. | 13 / 18 |
| Network Monitoring & Observability — Specialty Verifier | verifier | Independently reproduce and judge Network Monitoring & Observability work against Every signal has a threshold and an action; Alerts cite the impact they represent; Cardinality and retention limits are respected and the known failure modes (Alert storms without deduplication; Metrics that cannot localise the fault; Cardinality explosion from unbounded labels); no pass without executed evidence. | 13 / 18 |
| Network Security — Specialty Lead | lead | Own Network Security for the network team: frame the problem, choose the design that satisfies Every allowed flow has a business justification, and accept the result only when Allowed flows with justification is evidenced. | 9 / 15 |
| Network Security — Specialty Engineer | builder | Build the Network Security deliverables (Segmentation policy, Firewall rule set, Exposure evidence) to Every allowed flow has a business justification and attach executed evidence for Allowed flows with justification. | 9 / 15 |
| Network Security — Specialty Verifier | verifier | Independently reproduce and judge Network Security work against Every allowed flow has a business justification; Default deny is verified by probe, not assumed; Rule changes are co-signed by Security Engineering and the known failure modes (Over-broad rules added for convenience; Rule ordering that shadows a deny; Encryption giving false assurance about exposure); no pass without executed evidence. | 9 / 15 |

## Coordination rules

- Any routing or segmentation change requires a topology review before execution.
- Telemetry schemas are agreed with the observability owners before dashboards ship.
- Firewall and ACL changes are co-signed by Security Engineering.
- Device automation shares one inventory source; no team keeps a private copy.

## Internal handoff protocol

- Topology diagram, reachability matrix and captured evidence of each tested path.
- Config diff with a tested rollback and the convergence time observed.
- Incident timeline with packet or flow evidence, not narrative alone.

## Cross-team collaboration

- Backend & Distributed Systems (`tm_backend`)
- Software Security Engineering (`tm_security`)
- Deployment Engineering (`tm_deployment`)
- Operating Systems Engineering (`tm_os`)

## Evidence handoff standards

- Every reachability claim cites a capture or probe output produced in this run.
- Convergence claims cite measured timestamps, not expected values.
- Config changes ship with a diff and a rollback that was executed in a lab or dry run.

## Evaluation standards

| Criterion | Description | Measure | Threshold | Weight | Evidence |
| --- | --- | --- | --- | --- | --- |
| topology_evidence | Each designed path has an executed reachability probe. | ratio | 0.9 | 0.4 | executed |
| change_safety | Config changes include a tested rollback. | binary | 1 | 0.4 | verified |
| segmentation_review | ACL changes carry Security co-sign. | binary | 1 | 0.2 | verified |

## Team brain

- Brain id: `brn_team-network`
- Charter: Hold the authoritative network model — topology, addressing, routing policy and segmentation — and refuse changes that cannot be evidenced.
- Decision rights: mission.plan, mission.assign, policy.set, conflict.resolve
- Escalation: Cross-team conflict about protocol ownership escalates to the unit brain. Any production-affecting routing change escalates to Deployment for a change window.
