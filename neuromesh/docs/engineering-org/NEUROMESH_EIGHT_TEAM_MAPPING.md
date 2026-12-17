# NeuroMesh — Eight-Team Mapping Audit

Read-only audit, 2026-12-08. Every row below is read from `neuromesh/src/engineering-org/specialties/*.ts`; skill and tool counts are the bindings `compose.ts` computes (family union plus skill dependencies, `skills.ts:598`). Classes are defined in §4.

## 1. Team-level mapping

| Reference team | Source team key | Source team name | Specialties | Mapping quality |
| --- | --- | --- | --- | --- |
| Network Engineering | `network` | Network Engineering | 8 | 1:1 |
| Operating Systems Engineering | `os` | Operating Systems Engineering | 10 | 1:1 |
| AI Engineering | `ai` | AI Engineering | 8 | 1:1 |
| Backend & Distributed Systems | `backend` | Backend & Distributed Systems | 12 | 1:1 |
| Frontend & Application Engineering | `frontend` | Frontend & UI Engineering | 8 | 1:1 (scope matches, title says "UI") |
| Software Security Engineering | `security` | Software Security Engineering | 10 | 1:1 |
| QA & Software Quality Engineering | `test` + `quality` | Test Engineering + Software Quality Engineering | 18 + 8 = 26 | **1:2 split** |
| Software Architecture Engineering | `architecture` | Architecture Engineering | 23 | 1:1 |
| *(no reference counterpart)* | `deployment` | Deployment Engineering | 10 | **outside the eight-team structure** |

Totals: 10 source teams, 115 specialties, 8 of 8 reference teams represented, 7 1:1 mappings, 1 split mapping, 1 extra team.

## 2. All 115 specialties

Columns: team · id · name · bound skills · bound tools · class. Roles: every row is a **primary specialty**; its sub-agents are the 10 generic scopes, not specialty-specific agents (see `NEUROMESH_AGENT_HIERARCHY.md`).

### network (8)

| id | name | skills | tools | class |
| --- | --- | --- | --- | --- |
| net.architecture-design | Network Architecture & Design | 10 | 19 | D |
| net.tcp-ip-protocols | TCP/IP & Network Protocols | 11 | 25 | A |
| net.routing-switching | Routing & Switching | 12 | 22 | A |
| net.automation-programmability | Network Automation & Programmability | 10 | 20 | A |
| net.sdn-nfv | SDN & NFV | 11 | 24 | A |
| net.distributed-networking | Distributed Networking | 10 | 19 | A |
| net.monitoring-observability | Network Monitoring & Observability | 13 | 18 | A |
| net.security | Network Security | 9 | 15 | A |

### os (10)

| id | name | skills | tools | class |
| --- | --- | --- | --- | --- |
| os.linux | Linux Engineering | 12 | 22 | A |
| os.windows | Windows Engineering | 13 | 20 | A |
| os.kernel-internals | Kernel & System Internals | 12 | 26 | A |
| os.system-programming | System Programming | 13 | 25 | A |
| os.process-memory | Process & Memory Management | 14 | 22 | A |
| os.drivers-hardware | Drivers & Hardware Interfaces | 13 | 20 | A |
| os.filesystems | Filesystem Engineering | 11 | 25 | A |
| os.shell-tooling | Shell & Command-line Tooling | 13 | 20 | A |
| os.admin-automation | System Administration & Automation | 11 | 12 | A |
| os.virtualization | Virtualization | 12 | 20 | A |

### ai (8)

| id | name | skills | tools | class |
| --- | --- | --- | --- | --- |
| ai.rag-knowledge | RAG & Knowledge Engineering | 13 | 25 | A |
| ai.transformer-architecture | Transformer & Model Architecture | 10 | 19 | A |
| ai.fine-tuning-training | Fine-tuning & Model Training | 13 | 25 | A |
| ai.agentic-cognitive | Agentic AI & Cognitive Systems | 12 | 20 | D |
| ai.inference-infrastructure | AI Infrastructure & Inference | 11 | 17 | A |
| ai.evaluation-alignment | AI Evaluation & Alignment | 10 | 25 | A |
| ai.vision-multimodal | Computer Vision & Multimodal AI | 13 | 25 | A |
| ai.data-engineering | AI Data Engineering | 11 | 23 | A |

### backend (12)

| id | name | skills | tools | class |
| --- | --- | --- | --- | --- |
| be.system-design | Backend Architecture & System Design | 10 | 9 | A |
| be.api-engineering | API Engineering | 12 | 20 | A |
| be.microservices | Microservices Architecture | 14 | 20 | D |
| be.distributed-event-driven | Distributed Systems & Event-driven Architecture | 14 | 15 | D |
| be.database-engineering | Database Engineering | 11 | 21 | A |
| be.database-optimization | Database Optimization & Query Engineering | 9 | 23 | A |
| be.cloud-serverless | Cloud Backend & Serverless | 13 | 23 | D |
| be.edge-computing | Edge Computing | 13 | 21 | D |
| be.caching-concurrency | Caching & Concurrency | 11 | 24 | A |
| be.storage-persistence | Storage & Data Persistence | 14 | 20 | A |
| be.message-brokers | Message Brokers & Streaming | 15 | 21 | A |
| be.performance-engineering | Backend Performance Engineering | 9 | 23 | A |

### frontend (8)

| id | name | skills | tools | class |
| --- | --- | --- | --- | --- |
| fe.web-frontend | Web Frontend Engineering | 12 | 20 | A |
| fe.mobile-application | Mobile Application Engineering | 13 | 21 | A |
| fe.ui-ux-engineering | UI/UX & Interaction Engineering | 10 | 18 | A |
| fe.design-systems | Design Systems & Component Engineering | 11 | 19 | A |
| fe.frontend-performance | Frontend Performance Engineering | 9 | 23 | A |
| fe.javascript-web-platform | JavaScript & Web Platform Engineering | 13 | 25 | A |
| fe.3d-immersive-web | 3D & Immersive Web Engineering | 11 | 15 | A |
| fe.frontend-quality-accessibility | Frontend Quality & Accessibility | 10 | 18 | A |

### security (10)

| id | name | skills | tools | class |
| --- | --- | --- | --- | --- |
| sec.application-security | Application Security | 9 | 15 | A |
| sec.secure-architecture | Secure Software Architecture | 11 | 18 | D |
| sec.identity-access | Identity & Access Management | 10 | 19 | A |
| sec.authentication-authorization | Authentication & Authorization | 11 | 20 | A |
| sec.vulnerability-research | Vulnerability Research | 6 | 21 | A |
| sec.secure-coding-review | Secure Coding & Code Review | 8 | 7 | A |
| sec.cloud-infrastructure-security | Cloud & Infrastructure Security | 8 | 17 | A |
| sec.cryptography-engineering | Cryptography Engineering | 9 | 18 | A |
| sec.security-testing | Security Testing | 9 | 23 | D |
| sec.supply-chain-security | Supply Chain Security | 8 | 17 | A |

### deployment (10) — outside the eight-team structure

| id | name | skills | tools | class |
| --- | --- | --- | --- | --- |
| dep.workers-pages-deployment | Workers & Pages Edge Deployment | 9 | 18 | E |
| dep.vps | VPS Engineering | 15 | 16 | E |
| dep.server-deployment | Linux & Windows Server Deployment | 16 | 22 | E |
| dep.docker-containers | Docker & Container Engineering | 6 | 16 | E |
| dep.kubernetes | Kubernetes Engineering | 11 | 12 | E |
| dep.serverless | Serverless Deployment | 11 | 12 | E/D |
| dep.hosting-platforms | Hosting Platforms Engineering | 9 | 13 | E |
| dep.cicd-release | CI/CD & Release Engineering | 8 | 14 | E |
| dep.deployment-verification | Deployment Verification | 14 | 21 | E |
| dep.rollback-recovery | Rollback & Recovery Engineering | 14 | 21 | E |

### test (18)

| id | name | skills | tools | class |
| --- | --- | --- | --- | --- |
| test.uat | User Acceptance Testing (UAT) | 10 | 17 | A |
| test.functional | Functional Testing | 11 | 25 | A |
| test.ui-ux | UI & UX Testing | 10 | 23 | A |
| test.api | API Testing | 13 | 25 | A |
| test.integration | Integration Testing | 13 | 25 | A |
| test.e2e | End-to-End Testing | 11 | 17 | A |
| test.unit-component | Unit & Component Testing | 13 | 25 | A |
| test.regression | Regression Testing | 7 | 18 | A |
| test.performance-load | Performance & Load Testing | 9 | 23 | A |
| test.stress | Stress Testing | 14 | 19 | A |
| test.compatibility | Compatibility Testing | 10 | 18 | A |
| test.security | Security Testing | 9 | 23 | D |
| test.reliability-resilience | Reliability & Resilience Testing | 13 | 19 | A |
| test.accessibility | Accessibility Testing | 10 | 18 | A |
| test.automation-framework | Automation & Test Framework Engineering | 12 | 15 | A |
| test.test-data | Test Data & Scenario Engineering | 11 | 23 | A |
| test.exploratory | Exploratory Testing | 11 | 16 | A |
| test.release-validation | Acceptance & Release Validation | 10 | 17 | A |

### quality (8)

| id | name | skills | tools | class |
| --- | --- | --- | --- | --- |
| qual.standards | Quality Standards | 9 | 8 | A |
| qual.code-quality | Code Quality Analysis | 11 | 25 | A |
| qual.static-analysis | Static Analysis | 7 | 18 | A |
| qual.technical-debt | Technical Debt Assessment | 9 | 21 | A |
| qual.maintainability | Maintainability Assessment | 11 | 25 | A |
| qual.metrics | Quality Metrics | 8 | 20 | A |
| qual.architecture-review | Architecture Quality Review | 10 | 19 | A |
| qual.governance | Software Quality Governance | 9 | 8 | A |

### architecture (23)

| id | name | skills | tools | class |
| --- | --- | --- | --- | --- |
| arch.microservices | Microservices Architecture | 10 | 9 | D |
| arch.modular | Modular Architecture | 10 | 19 | A |
| arch.modular-monolith | Monolithic & Modular Monolith Architecture | 10 | 19 | A |
| arch.distributed | Distributed Systems Architecture | 11 | 18 | D |
| arch.event-driven | Event-Driven Architecture | 9 | 10 | D |
| arch.serverless | Serverless Architecture | 10 | 19 | D |
| arch.cloud-native | Cloud-Native Architecture | 10 | 9 | A |
| arch.edge | Edge Architecture | 10 | 10 | D |
| arch.microkernel-plugin | Microkernel & Plugin Architecture | 11 | 18 | A |
| arch.hexagonal | Hexagonal Architecture | 11 | 19 | A |
| arch.clean | Clean Architecture | 10 | 19 | A |
| arch.layered | Layered Architecture | 10 | 19 | A |
| arch.soa | Service-Oriented Architecture (SOA) | 9 | 10 | A |
| arch.data | Data Architecture | 9 | 10 | A |
| arch.database | Database Architecture | 14 | 20 | A |
| arch.ai-cognitive | AI & Cognitive Architecture | 10 | 9 | D |
| arch.agentic-multi-agent | Agentic & Multi-Agent Architecture | 9 | 10 | D |
| arch.network-infrastructure | Network & Infrastructure Architecture | 10 | 9 | D |
| arch.security | Security Architecture | 9 | 10 | D |
| arch.enterprise | Enterprise Architecture | 9 | 10 | A |
| arch.high-availability | High-Availability & Resilient Architecture | 14 | 20 | A |
| arch.scalable | Scalable Systems Architecture | 8 | 19 | A |
| arch.real-time | Real-Time Systems Architecture | 9 | 23 | A |

## 3. Counts

| Measure | Value |
| --- | --- |
| Specialties (unique ids) | 115 |
| Assigned to one of the eight reference teams | 105 (21/23 of the catalog) |
| Outside the eight-team structure | 10 (`deployment`, 2/23) |
| Mapped to the wrong reference team | 0 |
| Missing an organizational parent (team/brain) | 0 |
| Participating in a cross-team subject collision | 19 |
| Definition-only, no executable implementation | 115 (all) |
| Classes A / B / C / D / E | 87 / 0 / 0 / 18 / 9, plus 1 row classed E and D (`dep.serverless`) |
| Secondary cross-links declared | 345 references, 102 distinct specialties, 0 dangling |
| Bound skills per specialty | min 6, median 11, max 16 (target 25, `validate.ts:22`) |
| Bound tools per specialty | min 7, median 19, max 26 |

A 87 + D 18 + E 9 + (E/D) 1 = 115. The single `E/D` row counts in both the duplicate and the outside-structure findings: 19 specialties participate in a cross-team collision, of which 18 sit in one of the eight reference teams and 1 (`dep.serverless`) sits in `deployment`. Class F is orthogonal: it applies to every specialty because none is registered at runtime, so it is reported separately rather than as a fourth bucket.

## 4. Class definitions used

- **A — correctly mapped:** subject and scope fit exactly one reference team.
- **B — mapped to the wrong team:** the team contradicts the specialty's own mission/standards. **0 findings.**
- **C — missing organizational parent:** no team or brain contract. **0 findings.**
- **D — duplicate or overlapping:** the same subject is claimed by two or more specialties, at least one of them in another team.
- **E — outside the eight-team structure:** the team has no reference counterpart (`deployment`).
- **F — definition only:** contract exists, no executable implementation (all 115).

## 5. Cross-team collisions (evidence for D)

| Subject | Colliding specialties | Evidence |
| --- | --- | --- |
| Microservices | `arch.microservices`, `be.microservices` | identical name "Microservices Architecture" |
| Distributed systems | `arch.distributed`, `be.distributed-event-driven` | "Distributed Systems Architecture" vs "Distributed Systems & Event-driven Architecture" |
| Event-driven | `arch.event-driven`, `be.distributed-event-driven` | subset relationship |
| Serverless | `arch.serverless`, `be.cloud-serverless`, `dep.serverless` | "Serverless Architecture" / "Cloud Backend & Serverless" / "Serverless Deployment" |
| Edge | `arch.edge`, `be.edge-computing` | "Edge Architecture" vs "Edge Computing" |
| Security architecture | `arch.security`, `sec.secure-architecture` | "Security Architecture" vs "Secure Software Architecture" |
| Network architecture | `arch.network-infrastructure`, `net.architecture-design` | "Network & Infrastructure Architecture" vs "Network Architecture & Design" |
| Security testing | `test.security`, `sec.security-testing` | identical name "Security Testing" |
| Agentic / cognitive AI | `arch.ai-cognitive`, `arch.agentic-multi-agent`, `ai.agentic-cognitive` | two architecture specialties plus the AI-team specialty |

19 distinct specialties in 8 collisions (the Serverless and Agentic rows contribute three each).

## 6. Intra-team overlaps (noted, not counted as D)

`arch.modular` / `arch.modular-monolith`; `os.kernel-internals` / `os.process-memory`; `qual.code-quality` / `qual.maintainability`; `qual.standards` / `qual.governance`; `sec.identity-access` / `sec.authentication-authorization`; `test.performance-load` / `test.stress`; `arch.clean` / `arch.hexagonal` / `arch.layered` (three named styles, defensible as separate).

## 7. Ambiguous cases for review

1. `arch.*` duplicates (microservices, distributed, event-driven, serverless, edge, security, network) may be intentional: architecture *design* versus backend *construction*. The mission text does not settle it, so they are marked D, not B.
2. `quality` holds `qual.architecture-review` (review of architecture) while the `architecture` team designs it. Review vs design is a defensible split; left as A.
3. `frontend` is titled "Frontend & UI Engineering" where the reference says "Frontend & Application Engineering". Scope (web, mobile, desktop sub-teams) matches the reference; only the title differs.
4. `dep.*` work is engineering work, but the reference architecture has no Deployment team. Marked E, not B.
