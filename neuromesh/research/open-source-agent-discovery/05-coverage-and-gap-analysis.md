# 05 — Coverage & Gap Analysis

Coverage of every one of the **115 specialties** against the architecture target of 3 Core Agents + 10 Sub-Agents + 25 Skills + 10 Tools per specialty.

`core` = matched agent definitions scoring ≥24/35; `sub` = matched definitions scoring 15–23; `skill` = matched SKILL.md files; `tool` = matched tool entries. `gap%` is the shortfall against the 49-asset-per-specialty target.

**Reading rule:** a zero is a recorded finding, not a missing row. Nothing was padded to reach a quota.

| # | Team | Specialty | core /3 | sub /10 | skills /25 | tools /10 | total /49 | cover% | mentions | status |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Network Engineering | Network Architecture & Design | 0 | 3 | 0 | 0 | 3 | 6% | 26 | THIN |
| 2 | Network Engineering | TCP/IP & Network Protocols | 0 | 1 | 1 | 0 | 2 | 4% | 47 | THIN |
| 3 | Network Engineering | Routing & Switching | 1 | 1 | 1 | 0 | 3 | 6% | 35 | THIN |
| 4 | Network Engineering | Network Automation & Programmability | 0 | 2 | 0 | 0 | 2 | 4% | 2 | THIN |
| 5 | Network Engineering | SDN & NFV | 0 | 0 | 0 | 0 | 0 | 0% | 0 | NOT FOUND |
| 6 | Network Engineering | Distributed Networking | 0 | 6 | 3 | 0 | 9 | 18% | 56 | PARTIAL |
| 7 | Network Engineering | Network Monitoring & Observability | 0 | 0 | 1 | 0 | 1 | 2% | 26 | THIN |
| 8 | Network Engineering | Network Security | 0 | 0 | 1 | 0 | 1 | 2% | 51 | THIN |
| 9 | Operating Systems Engineering | Linux Engineering | 0 | 0 | 0 | 0 | 0 | 0% | 6 | MENTION ONLY |
| 10 | Operating Systems Engineering | Windows Engineering | 0 | 2 | 0 | 0 | 2 | 4% | 11 | THIN |
| 11 | Operating Systems Engineering | Kernel & System Internals | 0 | 0 | 0 | 0 | 0 | 0% | 14 | MENTION ONLY |
| 12 | Operating Systems Engineering | System Programming | 0 | 2 | 0 | 1 | 3 | 6% | 18 | THIN |
| 13 | Operating Systems Engineering | Process & Memory Management | 0 | 1 | 0 | 0 | 1 | 2% | 53 | THIN |
| 14 | Operating Systems Engineering | Drivers & Hardware Interfaces | 0 | 1 | 0 | 0 | 1 | 2% | 50 | THIN |
| 15 | Operating Systems Engineering | Filesystem Engineering | 0 | 0 | 0 | 1 | 1 | 2% | 14 | THIN |
| 16 | Operating Systems Engineering | Shell & Command-line Tooling | 2 | 16 | 3 | 3 | 24 | 49% | 192 | GOOD |
| 17 | Operating Systems Engineering | System Administration & Automation | 2 | 6 | 1 | 0 | 9 | 18% | 67 | PARTIAL |
| 18 | Operating Systems Engineering | Virtualization | 0 | 1 | 0 | 0 | 1 | 2% | 20 | THIN |
| 19 | AI Engineering | RAG & Knowledge Engineering | 2 | 4 | 6 | 26 | 38 | 78% | 106 | GOOD |
| 20 | AI Engineering | Transformer & Model Architecture | 0 | 0 | 0 | 1 | 1 | 2% | 15 | THIN |
| 21 | AI Engineering | Fine-tuning & Model Training | 0 | 3 | 6 | 1 | 10 | 20% | 38 | PARTIAL |
| 22 | AI Engineering | Agentic AI & Cognitive Systems | 2 | 10 | 3 | 10 | 25 | 51% | 60 | GOOD |
| 23 | AI Engineering | AI Infrastructure & Inference | 0 | 3 | 3 | 4 | 10 | 20% | 33 | PARTIAL |
| 24 | AI Engineering | AI Evaluation & Alignment | 3 | 7 | 1 | 9 | 20 | 41% | 186 | GOOD |
| 25 | AI Engineering | Computer Vision & Multimodal AI | 0 | 2 | 0 | 1 | 3 | 6% | 17 | THIN |
| 26 | AI Engineering | AI Data Engineering | 0 | 1 | 2 | 2 | 5 | 10% | 44 | PARTIAL |
| 27 | Backend & Distributed Systems | Backend Architecture & System Design | 3 | 5 | 0 | 1 | 9 | 18% | 45 | PARTIAL |
| 28 | Backend & Distributed Systems | API Engineering | 2 | 13 | 4 | 6 | 25 | 51% | 148 | GOOD |
| 29 | Backend & Distributed Systems | Microservices Architecture | 1 | 21 | 9 | 0 | 31 | 63% | 116 | GOOD |
| 30 | Backend & Distributed Systems | Distributed Systems & Event-driven Architecture | 0 | 11 | 6 | 0 | 17 | 35% | 137 | PARTIAL |
| 31 | Backend & Distributed Systems | Database Engineering | 0 | 9 | 0 | 0 | 9 | 18% | 96 | PARTIAL |
| 32 | Backend & Distributed Systems | Database Optimization & Query Engineering | 0 | 5 | 2 | 0 | 7 | 14% | 86 | PARTIAL |
| 33 | Backend & Distributed Systems | Cloud Backend & Serverless | 1 | 8 | 1 | 0 | 10 | 20% | 93 | PARTIAL |
| 34 | Backend & Distributed Systems | Edge Computing | 0 | 1 | 0 | 0 | 1 | 2% | 34 | THIN |
| 35 | Backend & Distributed Systems | Caching & Concurrency | 2 | 15 | 6 | 1 | 24 | 49% | 208 | GOOD |
| 36 | Backend & Distributed Systems | Storage & Data Persistence | 0 | 0 | 0 | 0 | 0 | 0% | 52 | MENTION ONLY |
| 37 | Backend & Distributed Systems | Message Brokers & Streaming | 0 | 0 | 0 | 0 | 0 | 0% | 118 | MENTION ONLY |
| 38 | Backend & Distributed Systems | Backend Performance Engineering | 1 | 0 | 2 | 0 | 3 | 6% | 221 | THIN |
| 39 | Frontend & UI Engineering | Web Frontend Engineering | 13 | 15 | 6 | 2 | 36 | 73% | 218 | GOOD |
| 40 | Frontend & UI Engineering | Mobile Application Engineering | 9 | 9 | 4 | 2 | 24 | 49% | 76 | GOOD |
| 41 | Frontend & UI Engineering | UI/UX & Interaction Engineering | 4 | 3 | 1 | 0 | 8 | 16% | 115 | PARTIAL |
| 42 | Frontend & UI Engineering | Design Systems & Component Engineering | 2 | 3 | 3 | 0 | 8 | 16% | 51 | PARTIAL |
| 43 | Frontend & UI Engineering | Frontend Performance Engineering | 2 | 4 | 0 | 0 | 6 | 12% | 59 | PARTIAL |
| 44 | Frontend & UI Engineering | JavaScript & Web Platform Engineering | 0 | 1 | 2 | 3 | 6 | 12% | 96 | PARTIAL |
| 45 | Frontend & UI Engineering | 3D & Immersive Web Engineering | 2 | 5 | 0 | 1 | 8 | 16% | 26 | PARTIAL |
| 46 | Frontend & UI Engineering | Frontend Quality & Accessibility | 3 | 9 | 4 | 0 | 16 | 33% | 115 | PARTIAL |
| 47 | Software Security Engineering | Application Security | 5 | 13 | 3 | 0 | 21 | 43% | 193 | GOOD |
| 48 | Software Security Engineering | Secure Software Architecture | 0 | 1 | 0 | 0 | 1 | 2% | 42 | THIN |
| 49 | Software Security Engineering | Identity & Access Management | 1 | 6 | 2 | 1 | 10 | 20% | 89 | PARTIAL |
| 50 | Software Security Engineering | Authentication & Authorization | 4 | 7 | 2 | 0 | 13 | 27% | 224 | PARTIAL |
| 51 | Software Security Engineering | Vulnerability Research | 1 | 2 | 2 | 0 | 5 | 10% | 33 | PARTIAL |
| 52 | Software Security Engineering | Secure Coding & Code Review | 2 | 4 | 1 | 0 | 7 | 14% | 86 | PARTIAL |
| 53 | Software Security Engineering | Cloud & Infrastructure Security | 1 | 9 | 1 | 0 | 11 | 22% | 42 | PARTIAL |
| 54 | Software Security Engineering | Cryptography Engineering | 0 | 1 | 0 | 0 | 1 | 2% | 94 | THIN |
| 55 | Software Security Engineering | Security Testing | 2 | 0 | 1 | 0 | 3 | 6% | 53 | THIN |
| 56 | Software Security Engineering | Supply Chain Security | 0 | 1 | 3 | 0 | 4 | 8% | 65 | THIN |
| 57 | Deployment Engineering | Cloudflare Workers & Pages | 0 | 3 | 1 | 6 | 10 | 20% | 74 | PARTIAL |
| 58 | Deployment Engineering | VPS Engineering | 0 | 0 | 0 | 1 | 1 | 2% | 4 | THIN |
| 59 | Deployment Engineering | Linux & Windows Server Deployment | 0 | 0 | 0 | 0 | 0 | 0% | 0 | NOT FOUND |
| 60 | Deployment Engineering | Docker & Container Engineering | 1 | 1 | 0 | 15 | 17 | 35% | 105 | PARTIAL |
| 61 | Deployment Engineering | Kubernetes Engineering | 0 | 7 | 4 | 1 | 12 | 24% | 169 | PARTIAL |
| 62 | Deployment Engineering | Serverless Deployment | 0 | 0 | 0 | 0 | 0 | 0% | 13 | MENTION ONLY |
| 63 | Deployment Engineering | Hosting Platforms Engineering | 3 | 2 | 0 | 14 | 19 | 39% | 101 | PARTIAL |
| 64 | Deployment Engineering | CI/CD & Release Engineering | 4 | 20 | 10 | 8 | 42 | 86% | 407 | GOOD |
| 65 | Deployment Engineering | Deployment Verification | 0 | 1 | 1 | 0 | 2 | 4% | 19 | THIN |
| 66 | Deployment Engineering | Rollback & Recovery Engineering | 3 | 19 | 4 | 0 | 26 | 53% | 292 | GOOD |
| 67 | Test Engineering | User Acceptance Testing (UAT) | 0 | 0 | 0 | 0 | 0 | 0% | 3 | MENTION ONLY |
| 68 | Test Engineering | Functional Testing | 0 | 1 | 0 | 0 | 1 | 2% | 5 | THIN |
| 69 | Test Engineering | UI & UX Testing | 1 | 1 | 0 | 0 | 2 | 4% | 20 | THIN |
| 70 | Test Engineering | API Testing | 1 | 1 | 0 | 0 | 2 | 4% | 39 | THIN |
| 71 | Test Engineering | Integration Testing | 0 | 0 | 1 | 1 | 2 | 4% | 53 | THIN |
| 72 | Test Engineering | End-to-End Testing | 3 | 10 | 3 | 12 | 28 | 57% | 112 | GOOD |
| 73 | Test Engineering | Unit & Component Testing | 0 | 2 | 3 | 2 | 7 | 14% | 123 | PARTIAL |
| 74 | Test Engineering | Regression Testing | 0 | 1 | 0 | 0 | 1 | 2% | 30 | THIN |
| 75 | Test Engineering | Performance & Load Testing | 2 | 5 | 0 | 0 | 7 | 14% | 56 | PARTIAL |
| 76 | Test Engineering | Stress Testing | 0 | 0 | 0 | 0 | 0 | 0% | 28 | MENTION ONLY |
| 77 | Test Engineering | Compatibility Testing | 0 | 1 | 0 | 0 | 1 | 2% | 26 | THIN |
| 78 | Test Engineering | Security Testing | 2 | 0 | 2 | 0 | 4 | 8% | 6 | THIN |
| 79 | Test Engineering | Reliability & Resilience Testing | 0 | 1 | 0 | 0 | 1 | 2% | 48 | THIN |
| 80 | Test Engineering | Accessibility Testing | 1 | 0 | 1 | 0 | 2 | 4% | 23 | THIN |
| 81 | Test Engineering | Automation & Test Framework Engineering | 1 | 6 | 1 | 0 | 8 | 16% | 30 | PARTIAL |
| 82 | Test Engineering | Test Data & Scenario Engineering | 1 | 0 | 0 | 1 | 2 | 4% | 59 | THIN |
| 83 | Test Engineering | Exploratory Testing | 0 | 0 | 0 | 0 | 0 | 0% | 4 | MENTION ONLY |
| 84 | Test Engineering | Acceptance & Release Validation | 0 | 0 | 0 | 0 | 0 | 0% | 24 | MENTION ONLY |
| 85 | Software Quality Engineering | Quality Standards | 0 | 0 | 0 | 0 | 0 | 0% | 5 | MENTION ONLY |
| 86 | Software Quality Engineering | Code Quality Analysis | 9 | 11 | 3 | 8 | 31 | 63% | 296 | GOOD |
| 87 | Software Quality Engineering | Static Analysis | 6 | 0 | 3 | 0 | 9 | 18% | 51 | PARTIAL |
| 88 | Software Quality Engineering | Technical Debt Assessment | 0 | 3 | 0 | 0 | 3 | 6% | 32 | THIN |
| 89 | Software Quality Engineering | Maintainability Assessment | 0 | 6 | 1 | 0 | 7 | 14% | 103 | PARTIAL |
| 90 | Software Quality Engineering | Quality Metrics | 1 | 1 | 0 | 1 | 3 | 6% | 72 | THIN |
| 91 | Software Quality Engineering | Architecture Quality Review | 0 | 3 | 0 | 0 | 3 | 6% | 23 | THIN |
| 92 | Software Quality Engineering | Software Quality Governance | 1 | 1 | 1 | 0 | 3 | 6% | 85 | THIN |
| 93 | Architecture Engineering | Microservices Architecture | 1 | 17 | 4 | 0 | 22 | 45% | 81 | GOOD |
| 94 | Architecture Engineering | Modular Architecture | 0 | 0 | 1 | 0 | 1 | 2% | 27 | THIN |
| 95 | Architecture Engineering | Monolithic & Modular Monolith Architecture | 0 | 0 | 2 | 0 | 2 | 4% | 29 | THIN |
| 96 | Architecture Engineering | Distributed Systems Architecture | 2 | 2 | 1 | 0 | 5 | 10% | 53 | PARTIAL |
| 97 | Architecture Engineering | Event-Driven Architecture | 0 | 2 | 1 | 0 | 3 | 6% | 38 | THIN |
| 98 | Architecture Engineering | Serverless Architecture | 0 | 0 | 0 | 0 | 0 | 0% | 2 | MENTION ONLY |
| 99 | Architecture Engineering | Cloud-Native Architecture | 2 | 17 | 1 | 0 | 20 | 41% | 76 | GOOD |
| 100 | Architecture Engineering | Edge Architecture | 0 | 0 | 0 | 0 | 0 | 0% | 0 | NOT FOUND |
| 101 | Architecture Engineering | Microkernel & Plugin Architecture | 0 | 1 | 0 | 0 | 1 | 2% | 3 | THIN |
| 102 | Architecture Engineering | Hexagonal Architecture | 0 | 0 | 1 | 0 | 1 | 2% | 8 | THIN |
| 103 | Architecture Engineering | Clean Architecture | 0 | 2 | 1 | 0 | 3 | 6% | 22 | THIN |
| 104 | Architecture Engineering | Layered Architecture | 0 | 0 | 0 | 0 | 0 | 0% | 15 | MENTION ONLY |
| 105 | Architecture Engineering | Service-Oriented Architecture (SOA) | 0 | 0 | 0 | 0 | 0 | 0% | 1 | MENTION ONLY |
| 106 | Architecture Engineering | Data Architecture | 1 | 0 | 0 | 0 | 1 | 2% | 23 | THIN |
| 107 | Architecture Engineering | Database Architecture | 1 | 2 | 0 | 0 | 3 | 6% | 30 | THIN |
| 108 | Architecture Engineering | AI & Cognitive Architecture | 0 | 0 | 0 | 0 | 0 | 0% | 1 | MENTION ONLY |
| 109 | Architecture Engineering | Agentic & Multi-Agent Architecture | 0 | 0 | 0 | 0 | 0 | 0% | 6 | MENTION ONLY |
| 110 | Architecture Engineering | Network & Infrastructure Architecture | 0 | 2 | 0 | 0 | 2 | 4% | 7 | THIN |
| 111 | Architecture Engineering | Security Architecture | 0 | 1 | 0 | 0 | 1 | 2% | 24 | THIN |
| 112 | Architecture Engineering | Enterprise Architecture | 0 | 0 | 0 | 0 | 0 | 0% | 4 | MENTION ONLY |
| 113 | Architecture Engineering | High-Availability & Resilient Architecture | 1 | 1 | 0 | 0 | 2 | 4% | 22 | THIN |
| 114 | Architecture Engineering | Scalable Systems Architecture | 1 | 0 | 0 | 0 | 1 | 2% | 52 | THIN |
| 115 | Architecture Engineering | Real-Time Systems Architecture | 1 | 1 | 0 | 0 | 2 | 4% | 152 | THIN |

**Specialties with at least one source: 96 / 115.** Specialties with none: 19.

## Team roll-up

| Team | Specialties | Covered | Coverage % | Core assets | Sub assets | Skills | Tools |
|---|---|---|---|---|---|---|---|
| Network Engineering | 8 | 7 | 88% | 1 | 13 | 7 | 0 |
| Operating Systems Engineering | 10 | 8 | 80% | 4 | 29 | 4 | 5 |
| AI Engineering | 8 | 8 | 100% | 7 | 30 | 21 | 54 |
| Backend & Distributed Systems | 12 | 10 | 83% | 10 | 88 | 30 | 8 |
| Frontend & UI Engineering | 8 | 8 | 100% | 35 | 49 | 20 | 8 |
| Software Security Engineering | 10 | 10 | 100% | 16 | 44 | 15 | 1 |
| Deployment Engineering | 10 | 8 | 80% | 11 | 53 | 20 | 45 |
| Test Engineering | 18 | 14 | 78% | 12 | 29 | 11 | 16 |
| Software Quality Engineering | 8 | 7 | 88% | 17 | 25 | 8 | 9 |
| Architecture Engineering | 23 | 16 | 70% | 10 | 48 | 12 | 0 |

**Total mapped: core 123, sub 408, skills 148, tools 146 — 825 of the 5,520 target (14.9%).**

## Serious shortfalls (zero sources)

- **Network Engineering → SDN & NFV**
- **Operating Systems Engineering → Linux Engineering**
- **Operating Systems Engineering → Kernel & System Internals**
- **Backend & Distributed Systems → Storage & Data Persistence**
- **Backend & Distributed Systems → Message Brokers & Streaming**
- **Deployment Engineering → Linux & Windows Server Deployment**
- **Deployment Engineering → Serverless Deployment**
- **Test Engineering → User Acceptance Testing (UAT)**
- **Test Engineering → Stress Testing**
- **Test Engineering → Exploratory Testing**
- **Test Engineering → Acceptance & Release Validation**
- **Software Quality Engineering → Quality Standards**
- **Architecture Engineering → Serverless Architecture**
- **Architecture Engineering → Edge Architecture**
- **Architecture Engineering → Layered Architecture**
- **Architecture Engineering → Service-Oriented Architecture (SOA)**
- **Architecture Engineering → AI & Cognitive Architecture**
- **Architecture Engineering → Agentic & Multi-Agent Architecture**
- **Architecture Engineering → Enterprise Architecture**
