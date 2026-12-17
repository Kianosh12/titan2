# 07 — Recommendations per Specialty

One decision per specialty, produced from the measured rows in `05` and the buckets in `02`. The rule applied:

- ≥3 sources scoring ≥24 → **ADOPT the strongest, ADAPT a second, build nothing**
- 1–2 sources or scores <24 → **ADAPT/COMPOSE**; the missing Core role must be authored
- 0 sources → **BUILD FROM SCRATCH** (a real gap, not a quota to fill)

| Team | Specialty | Sources | Core (≥24) | Recommended action | Anchor source |
|---|---|---|---|---|---|
| Network Engineering | Network Architecture & Design | 3 | 1 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Network Engineer |
| Network Engineering | TCP/IP & Network Protocols | 2 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | connectivity-triage |
| Network Engineering | Routing & Switching | 3 | 1 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Network Engineer |
| Network Engineering | Network Automation & Programmability | 2 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | observability-monitoring-network-engineer |
| Network Engineering | SDN & NFV | 0 | 0 | BUILD FROM SCRATCH — no external definition exists | — |
| Network Engineering | Distributed Networking | 9 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | cloud-infrastructure-kubernetes-architect |
| Network Engineering | Network Monitoring & Observability | 1 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | protocol-reverse-engineering |
| Network Engineering | Network Security | 1 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | hybrid-cloud-networking |
| Operating Systems Engineering | Linux Engineering | 0 | 0 | BUILD FROM SCRATCH — no external definition exists | — |
| Operating Systems Engineering | Windows Engineering | 2 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | ad-security-reviewer |
| Operating Systems Engineering | Kernel & System Internals | 0 | 0 | BUILD FROM SCRATCH — no external definition exists | — |
| Operating Systems Engineering | System Programming | 2 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | posix-shell-pro |
| Operating Systems Engineering | Process & Memory Management | 1 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | c-pro |
| Operating Systems Engineering | Drivers & Hardware Interfaces | 1 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | Embedded Firmware Engineer |
| Operating Systems Engineering | Filesystem Engineering | 0 | 0 | BUILD FROM SCRATCH — no external definition exists | — |
| Operating Systems Engineering | Shell & Command-line Tooling | 21 | 2 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Developer Advocate |
| Operating Systems Engineering | System Administration & Automation | 10 | 2 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | IT Service Manager |
| Operating Systems Engineering | Virtualization | 1 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | hybrid-cloud-architect |
| AI Engineering | RAG & Knowledge Engineering | 12 | 2 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | RAG Pipeline Engineer |
| AI Engineering | Transformer & Model Architecture | 0 | 0 | BUILD FROM SCRATCH — no external definition exists | — |
| AI Engineering | Fine-tuning & Model Training | 10 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | llm-finetuning-eval-engineer |
| AI Engineering | Agentic AI & Cognitive Systems | 19 | 3 | ADOPT `Agentic Identity & Trust Architect`, ADAPT a second, COMPOSE the third; no authoring needed for Core | Agentic Identity & Trust Architect |
| AI Engineering | AI Infrastructure & Inference | 6 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | ml-engineer |
| AI Engineering | AI Evaluation & Alignment | 12 | 3 | ADOPT `Project Shepherd`, ADAPT a second, COMPOSE the third; no authoring needed for Core | Project Shepherd |
| AI Engineering | Computer Vision & Multimodal AI | 2 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | ai-engineer |
| AI Engineering | AI Data Engineering | 3 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | dataset-curation |
| Backend & Distributed Systems | Backend Architecture & System Design | 8 | 3 | ADOPT `prompt-engineer`, ADAPT a second, COMPOSE the third; no authoring needed for Core | prompt-engineer |
| Backend & Distributed Systems | API Engineering | 19 | 2 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Payments & Billing Engineer |
| Backend & Distributed Systems | Microservices Architecture | 31 | 1 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Backend Architect |
| Backend & Distributed Systems | Distributed Systems & Event-driven Architecture | 17 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | api-scaffolding-backend-architect |
| Backend & Distributed Systems | Database Engineering | 10 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | database-design-database-architect |
| Backend & Distributed Systems | Database Optimization & Query Engineering | 7 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | Database Optimizer |
| Backend & Distributed Systems | Cloud Backend & Serverless | 10 | 1 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | FinOps Engineer |
| Backend & Distributed Systems | Edge Computing | 1 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | hybrid-cloud-architect |
| Backend & Distributed Systems | Caching & Concurrency | 23 | 2 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Drupal Performance Engineer |
| Backend & Distributed Systems | Storage & Data Persistence | 0 | 0 | BUILD FROM SCRATCH — no external definition exists | — |
| Backend & Distributed Systems | Message Brokers & Streaming | 1 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | monitor-setup |
| Backend & Distributed Systems | Backend Performance Engineering | 6 | 1 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Database Reliability Engineer |
| Frontend & UI Engineering | Web Frontend Engineering | 39 | 13 | ADOPT `Internationalization Engineer`, ADAPT a second, COMPOSE the third; no authoring needed for Core | Internationalization Engineer |
| Frontend & UI Engineering | Mobile Application Engineering | 23 | 9 | ADOPT `Mobile App Builder`, ADAPT a second, COMPOSE the third; no authoring needed for Core | Mobile App Builder |
| Frontend & UI Engineering | UI/UX & Interaction Engineering | 9 | 4 | ADOPT `UX Researcher`, ADAPT a second, COMPOSE the third; no authoring needed for Core | UX Researcher |
| Frontend & UI Engineering | Design Systems & Component Engineering | 10 | 2 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | UI Finish-Gate Reviewer |
| Frontend & UI Engineering | Frontend Performance Engineering | 6 | 2 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Drupal Performance Engineer |
| Frontend & UI Engineering | JavaScript & Web Platform Engineering | 5 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | javascript-testing-patterns |
| Frontend & UI Engineering | 3D & Immersive Web Engineering | 7 | 2 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Godot Shader Developer |
| Frontend & UI Engineering | Frontend Quality & Accessibility | 17 | 3 | ADOPT `Accessibility Auditor`, ADAPT a second, COMPOSE the third; no authoring needed for Core | Accessibility Auditor |
| Software Security Engineering | Application Security | 23 | 5 | ADOPT `Application Security Engineer`, ADAPT a second, COMPOSE the third; no authoring needed for Core | Application Security Engineer |
| Software Security Engineering | Secure Software Architecture | 1 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | Penetration Tester |
| Software Security Engineering | Identity & Access Management | 9 | 1 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Identity & Access Engineer |
| Software Security Engineering | Authentication & Authorization | 13 | 4 | ADOPT `Senior SecOps Engineer`, ADAPT a second, COMPOSE the third; no authoring needed for Core | Senior SecOps Engineer |
| Software Security Engineering | Vulnerability Research | 5 | 1 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Blockchain Security Auditor |
| Software Security Engineering | Secure Coding & Code Review | 9 | 2 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Application Security Engineer |
| Software Security Engineering | Cloud & Infrastructure Security | 11 | 1 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | FedRAMP & RMF Compliance Engineer |
| Software Security Engineering | Cryptography Engineering | 1 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | Ad Creative Strategist |
| Software Security Engineering | Security Testing | 4 | 2 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Security Architect |
| Software Security Engineering | Supply Chain Security | 6 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | Supply Chain Strategist |
| Deployment Engineering | Cloudflare Workers & Pages | 4 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | Persona Walkthrough Specialist |
| Deployment Engineering | VPS Engineering | 0 | 0 | BUILD FROM SCRATCH — no external definition exists | — |
| Deployment Engineering | Linux & Windows Server Deployment | 0 | 0 | BUILD FROM SCRATCH — no external definition exists | — |
| Deployment Engineering | Docker & Container Engineering | 2 | 1 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | WordPress Performance Engineer |
| Deployment Engineering | Kubernetes Engineering | 11 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | k8s-security-policies |
| Deployment Engineering | Serverless Deployment | 0 | 0 | BUILD FROM SCRATCH — no external definition exists | — |
| Deployment Engineering | Hosting Platforms Engineering | 5 | 3 | ADOPT `API Platform Engineer`, ADAPT a second, COMPOSE the third; no authoring needed for Core | API Platform Engineer |
| Deployment Engineering | CI/CD & Release Engineering | 36 | 4 | ADOPT `Mobile Release Engineer`, ADAPT a second, COMPOSE the third; no authoring needed for Core | Mobile Release Engineer |
| Deployment Engineering | Deployment Verification | 2 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | quantized-export |
| Deployment Engineering | Rollback & Recovery Engineering | 27 | 3 | ADOPT `Incident Response Commander`, ADAPT a second, COMPOSE the third; no authoring needed for Core | Incident Response Commander |
| Test Engineering | User Acceptance Testing (UAT) | 0 | 0 | BUILD FROM SCRATCH — no external definition exists | — |
| Test Engineering | Functional Testing | 1 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | ui-ux-tester |
| Test Engineering | UI & UX Testing | 2 | 1 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | UX Researcher |
| Test Engineering | API Testing | 3 | 1 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | API Tester |
| Test Engineering | Integration Testing | 1 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | temporal-python-testing |
| Test Engineering | End-to-End Testing | 20 | 3 | ADOPT `Test Automation Engineer`, ADAPT a second, COMPOSE the third; no authoring needed for Core | Test Automation Engineer |
| Test Engineering | Unit & Component Testing | 7 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | pr-enhance |
| Test Engineering | Regression Testing | 1 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | ui-visual-validator |
| Test Engineering | Performance & Load Testing | 7 | 2 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | API Tester |
| Test Engineering | Stress Testing | 0 | 0 | BUILD FROM SCRATCH — no external definition exists | — |
| Test Engineering | Compatibility Testing | 1 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | minecraft-bukkit-pro |
| Test Engineering | Security Testing | 5 | 2 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Application Security Engineer |
| Test Engineering | Reliability & Resilience Testing | 1 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | SRE (Site Reliability Engineer) |
| Test Engineering | Accessibility Testing | 3 | 1 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Section 508 Accessibility Specialist |
| Test Engineering | Automation & Test Framework Engineering | 8 | 1 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Test Automation Engineer |
| Test Engineering | Test Data & Scenario Engineering | 1 | 1 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Test Automation Engineer |
| Test Engineering | Exploratory Testing | 0 | 0 | BUILD FROM SCRATCH — no external definition exists | — |
| Test Engineering | Acceptance & Release Validation | 0 | 0 | BUILD FROM SCRATCH — no external definition exists | — |
| Software Quality Engineering | Quality Standards | 0 | 0 | BUILD FROM SCRATCH — no external definition exists | — |
| Software Quality Engineering | Code Quality Analysis | 28 | 9 | ADOPT `Application Security Engineer`, ADAPT a second, COMPOSE the third; no authoring needed for Core | Application Security Engineer |
| Software Quality Engineering | Static Analysis | 10 | 6 | ADOPT `tdd-workflows-code-reviewer`, ADAPT a second, COMPOSE the third; no authoring needed for Core | tdd-workflows-code-reviewer |
| Software Quality Engineering | Technical Debt Assessment | 4 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | tech-debt |
| Software Quality Engineering | Maintainability Assessment | 8 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | refactor-clean |
| Software Quality Engineering | Quality Metrics | 2 | 1 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Test Results Analyzer |
| Software Quality Engineering | Architecture Quality Review | 4 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | design-review |
| Software Quality Engineering | Software Quality Governance | 4 | 1 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Retail Customer Returns |
| Architecture Engineering | Microservices Architecture | 22 | 1 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Backend Architect |
| Architecture Engineering | Modular Architecture | 1 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | python-design-patterns |
| Architecture Engineering | Monolithic & Modular Monolith Architecture | 3 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | python-design-patterns |
| Architecture Engineering | Distributed Systems Architecture | 5 | 2 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Model QA Specialist |
| Architecture Engineering | Event-Driven Architecture | 3 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | event-sourcing-architect |
| Architecture Engineering | Serverless Architecture | 0 | 0 | BUILD FROM SCRATCH — no external definition exists | — |
| Architecture Engineering | Cloud-Native Architecture | 20 | 2 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Security Architect |
| Architecture Engineering | Edge Architecture | 0 | 0 | BUILD FROM SCRATCH — no external definition exists | — |
| Architecture Engineering | Microkernel & Plugin Architecture | 1 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | minecraft-bukkit-pro |
| Architecture Engineering | Hexagonal Architecture | 1 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | architecture-patterns |
| Architecture Engineering | Clean Architecture | 3 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | comprehensive-review-architect-review |
| Architecture Engineering | Layered Architecture | 0 | 0 | BUILD FROM SCRATCH — no external definition exists | — |
| Architecture Engineering | Service-Oriented Architecture (SOA) | 0 | 0 | BUILD FROM SCRATCH — no external definition exists | — |
| Architecture Engineering | Data Architecture | 1 | 1 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Salesforce Architect |
| Architecture Engineering | Database Architecture | 3 | 1 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Backend Architect |
| Architecture Engineering | AI & Cognitive Architecture | 0 | 0 | BUILD FROM SCRATCH — no external definition exists | — |
| Architecture Engineering | Agentic & Multi-Agent Architecture | 0 | 0 | BUILD FROM SCRATCH — no external definition exists | — |
| Architecture Engineering | Network & Infrastructure Architecture | 2 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | idp-architect |
| Architecture Engineering | Security Architecture | 1 | 0 | ADAPT the candidates as reference; author all Core roles; treat as thin coverage | threat-modeling-expert |
| Architecture Engineering | Enterprise Architecture | 0 | 0 | BUILD FROM SCRATCH — no external definition exists | — |
| Architecture Engineering | High-Availability & Resilient Architecture | 2 | 1 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Database Reliability Engineer |
| Architecture Engineering | Scalable Systems Architecture | 1 | 1 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Operations Manager |
| Architecture Engineering | Real-Time Systems Architecture | 2 | 1 | ADOPT/ADAPT the best candidate; author 1–2 Core roles; COMPOSE Sub-Agents from the cluster | Video Streaming Engineer |

## Team-level recommendations

| Team | What to take as-is | What to adapt | What to build |
|---|---|---|---|
| Network Engineering | network-engineer (VoltAgent) | routing/observability agents as reference | SDN/NFV, network automation, network architecture |
| Operating Systems Engineering | windows-infra-admin | desktop/tooling agents as reference | kernel, filesystem, drivers, process/memory, virtualization |
| AI Engineering | agent-eval / RAG specialists | transformer + inference agents | fine-tuning, CV/multimodal, AI data engineering |
| Backend & Distributed Systems | backend-architect, database agents | microservices + event-driven | edge computing, storage, backend performance |
| Frontend & UI Engineering | frontend + accessibility agents | design-system and 3D agents | nothing — densest coverage in the corpus |
| Software Security Engineering | security-audit skill, appsec agents | supply-chain + crypto agents | nothing critical |
| Deployment Engineering | container/k8s + ci-cd agents | cloudflare workers, hosting | VPS, server deployment, serverless, deployment verification |
| Test Engineering | e2e/playwright, unit, load agents | resilience + test-data agents | UAT, stress, exploratory, acceptance validation |
| Software Quality Engineering | code-review + static-analysis agents | metrics agents | quality standards, quality governance |
| Architecture Engineering | software-architect agent | hexagonal/clean/HA as reference | SOA, microkernel, layered, enterprise, agentic architecture |
