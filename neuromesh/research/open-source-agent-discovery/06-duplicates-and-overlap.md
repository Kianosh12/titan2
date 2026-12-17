# 06 — Duplicates & Overlap Analysis

Of **1119** read definitions there are **891** unique normalised names: **228 rows are name-duplicates** across repositories.

## 6.1 Mirror repository: `autohandai/awesome-sub-agents` vs `VoltAgent/awesome-codex-subagents`

- 172 of 176 VoltAgent sub-agents appear in autohandai under the same slug.
- 170 of those 172 have a **byte-identical description**; the only systematic difference is the model field.
- 4 VoltAgent agents are absent from autohandai (`anti-ui-slop-reviewer`, `azure-databricks-platform-architect`, `ponder-reviewer`, `resume-refiner`).
- **Decision: count as one source.** autohandai contributes 0 unique capability and is recorded as a mirror, not as separate coverage.

## 6.2 Same-name, different repositories

| Name | Repos | Best score | Score spread | Description overlap (Jaccard) |
|---|---|---|---|---|
| UI Designer | VoltAgent, autohandai, msitarzewski, wshobson | 21 | 5 | 0.2 |
| ai-engineer | VoltAgent, autohandai, msitarzewski, wshobson | 22 | 7 | 0.15 |
| data-engineer | VoltAgent, autohandai, msitarzewski, wshobson | 21 | 7 | 0.3 |
| prompt-engineer | VoltAgent, autohandai, msitarzewski, wshobson | 25 | 8 | 0.08 |
| Incident Responder | VoltAgent, autohandai, msitarzewski, wshobson | 24 | 9 | 0.06 |
| UX Researcher | VoltAgent, autohandai, msitarzewski | 25 | 10 | 0.07 |
| Code Reviewer | VoltAgent, autohandai, msitarzewski | 20 | 3 | 0.11 |
| Database Optimizer | VoltAgent, autohandai, msitarzewski | 21 | 4 | 0.22 |
| Frontend Developer | VoltAgent, autohandai, msitarzewski | 25 | 8 | 0.09 |
| Network Engineer | VoltAgent, autohandai, msitarzewski | 25 | 9 | 0.04 |
| Platform Engineer | VoltAgent, autohandai, msitarzewski | 24 | 7 | 0.21 |
| Technical Writer | VoltAgent, autohandai, msitarzewski | 20 | 3 | 0.03 |
| SEO Specialist | VoltAgent, autohandai, msitarzewski | 23 | 8 | 0.09 |
| Product Manager | VoltAgent, autohandai, msitarzewski | 24 | 10 | 0.11 |
| Sales Engineer | VoltAgent, autohandai, msitarzewski | 20 | 5 | 0.03 |
| Compliance Auditor | VoltAgent, autohandai, msitarzewski | 22 | 5 | 0.08 |
| Penetration Tester | VoltAgent, autohandai, msitarzewski | 22 | 6 | 0.0 |
| Customer Success Manager | VoltAgent, autohandai, msitarzewski | 22 | 7 | 0.02 |
| blockchain-developer | VoltAgent, autohandai, wshobson | 17 | 2 | 0.06 |
| business-analyst | VoltAgent, autohandai, wshobson | 20 | 4 | 0.0 |
| content-marketer | VoltAgent, autohandai, wshobson | 18 | 4 | 0.03 |
| search-specialist | VoltAgent, autohandai, wshobson | 17 | 2 | 0.03 |
| sql-pro | VoltAgent, autohandai, wshobson | 21 | 6 | 0.09 |
| legal-advisor | VoltAgent, autohandai, wshobson | 18 | 4 | 0.09 |
| javascript-pro | VoltAgent, autohandai, wshobson | 18 | 1 | 1.0 |
| typescript-pro | VoltAgent, autohandai, wshobson | 16 | 2 | 0.06 |
| data-scientist | VoltAgent, autohandai, wshobson | 19 | 5 | 0.1 |
| ml-engineer | VoltAgent, autohandai, wshobson | 21 | 7 | 0.12 |
| mlops-engineer | VoltAgent, autohandai, wshobson | 18 | 4 | 0.11 |
| flutter-expert | VoltAgent, autohandai, wshobson | 22 | 5 | 0.21 |
| payment-integration | VoltAgent, autohandai, wshobson | 18 | 2 | 1.0 |
| python-pro | VoltAgent, autohandai, wshobson | 17 | 3 | 0.03 |
| quant-analyst | VoltAgent, autohandai, wshobson | 16 | 1 | 1.0 |
| risk-manager | VoltAgent, autohandai, wshobson | 16 | 2 | 1.0 |
| cpp-pro | VoltAgent, autohandai, wshobson | 17 | 1 | 1.0 |
| golang-pro | VoltAgent, autohandai, wshobson | 21 | 5 | 0.06 |
| php-pro | VoltAgent, autohandai, wshobson | 15 | 1 | 1.0 |
| api-designer | VoltAgent, autohandai | 17 | 1 | 1.0 |
| backend-developer | VoltAgent, autohandai | 15 | 1 | 1.0 |
| code-mapper | VoltAgent, autohandai | 14 | 0 | 1.0 |
| design-bridge | VoltAgent, autohandai | 16 | 1 | 1.0 |
| electron-pro | VoltAgent, autohandai | 15 | 1 | 1.0 |
| fullstack-developer | VoltAgent, autohandai | 17 | 1 | 1.0 |
| graphql-architect | VoltAgent, autohandai | 18 | 1 | 1.0 |
| microservices-architect | VoltAgent, autohandai | 18 | 1 | 1.0 |
| mobile-developer | VoltAgent, autohandai | 15 | 1 | 1.0 |
| ui-fixer | VoltAgent, autohandai | 14 | 0 | 1.0 |
| websocket-engineer | VoltAgent, autohandai | 15 | 1 | 1.0 |
| angular-architect | VoltAgent, autohandai | 15 | 1 | 1.0 |
| csharp-developer | VoltAgent, autohandai | 15 | 1 | 1.0 |
| django-developer | VoltAgent, autohandai | 17 | 1 | 1.0 |
| dotnet-core-expert | VoltAgent, autohandai | 15 | 1 | 1.0 |
| dotnet-framework-4.8-expert | VoltAgent, autohandai | 15 | 1 | 1.0 |
| elixir-expert | VoltAgent, autohandai | 15 | 1 | 1.0 |
| erlang-expert | VoltAgent, autohandai | 15 | 1 | 1.0 |
| expo-react-native-expert | VoltAgent, autohandai | 20 | 1 | 1.0 |
| fastapi-developer | VoltAgent, autohandai | 15 | 1 | 1.0 |
| java-architect | VoltAgent, autohandai | 15 | 1 | 1.0 |
| kotlin-specialist | VoltAgent, autohandai | 17 | 1 | 1.0 |
| laravel-specialist | VoltAgent, autohandai | 15 | 1 | 1.0 |
| nextjs-developer | VoltAgent, autohandai | 18 | 1 | 1.0 |
| node-specialist | VoltAgent, autohandai | 15 | 1 | 1.0 |
| powershell-5.1-expert | VoltAgent, autohandai | 15 | 1 | 1.0 |
| powershell-7-expert | VoltAgent, autohandai | 17 | 1 | 1.0 |
| rails-expert | VoltAgent, autohandai | 15 | 1 | 1.0 |
| react-specialist | VoltAgent, autohandai | 18 | 1 | 1.0 |
| rust-engineer | VoltAgent, autohandai | 15 | 1 | 1.0 |
| spring-boot-engineer | VoltAgent, autohandai | 15 | 1 | 1.0 |
| swift-expert | VoltAgent, autohandai | 18 | 1 | 1.0 |
| symfony-specialist | VoltAgent, autohandai | 15 | 1 | 1.0 |
| vue-expert | VoltAgent, autohandai | 19 | 1 | 1.0 |
| azure-infra-engineer | VoltAgent, autohandai | 16 | 1 | 1.0 |
| cloud-architect | VoltAgent, autohandai | 17 | 1 | 1.0 |
| database-administrator | VoltAgent, autohandai | 15 | 1 | 1.0 |
| deployment-engineer | VoltAgent, autohandai | 19 | 1 | 1.0 |
| devops-engineer | VoltAgent, autohandai | 19 | 1 | 1.0 |
| devops-incident-responder | VoltAgent, autohandai | 18 | 1 | 1.0 |
| docker-expert | VoltAgent, autohandai | 19 | 0 | 1.0 |
| kubernetes-specialist | VoltAgent, autohandai | 20 | 1 | 1.0 |
| security-engineer | VoltAgent, autohandai | 18 | 1 | 1.0 |
| sre-engineer | VoltAgent, autohandai | 15 | 1 | 1.0 |
| terraform-engineer | VoltAgent, autohandai | 17 | 1 | 1.0 |
| terragrunt-expert | VoltAgent, autohandai | 15 | 0 | 1.0 |
| windows-infra-admin | VoltAgent, autohandai | 18 | 1 | 1.0 |
| accessibility-tester | VoltAgent, autohandai | 19 | 1 | 1.0 |
| ad-security-reviewer | VoltAgent, autohandai | 18 | 1 | 1.0 |
| ai-writing-auditor | VoltAgent, autohandai | 15 | 0 | 1.0 |
| architect-reviewer | VoltAgent, autohandai | 19 | 1 | 1.0 |
| browser-debugger | VoltAgent, autohandai | 15 | 1 | 1.0 |
| chaos-engineer | VoltAgent, autohandai | 15 | 1 | 1.0 |
| debugger | VoltAgent, autohandai | 15 | 1 | 1.0 |
| error-detective | VoltAgent, autohandai | 15 | 0 | 1.0 |
| gdpr-ccpa-compliance | VoltAgent, autohandai | 19 | 1 | 1.0 |
| performance-engineer | VoltAgent, autohandai | 15 | 1 | 1.0 |
| powershell-security-hardening | VoltAgent, autohandai | 15 | 1 | 1.0 |
| qa-expert | VoltAgent, autohandai | 18 | 1 | 1.0 |
| reviewer | VoltAgent, autohandai | 15 | 1 | 1.0 |
| security-auditor | VoltAgent, autohandai | 17 | 1 | 1.0 |
| test-automator | VoltAgent, autohandai | 17 | 0 | 1.0 |
| ui-ux-tester | VoltAgent, autohandai | 19 | 1 | 1.0 |
| data-analyst | VoltAgent, autohandai | 14 | 0 | 1.0 |
| llm-architect | VoltAgent, autohandai | 19 | 1 | 1.0 |
| machine-learning-engineer | VoltAgent, autohandai | 17 | 1 | 1.0 |
| nlp-engineer | VoltAgent, autohandai | 17 | 1 | 1.0 |
| postgres-pro | VoltAgent, autohandai | 19 | 1 | 1.0 |
| reinforcement-learning-engineer | VoltAgent, autohandai | 17 | 1 | 1.0 |
| build-engineer | VoltAgent, autohandai | 15 | 0 | 1.0 |
| cli-developer | VoltAgent, autohandai | 16 | 1 | 1.0 |
| dependency-manager | VoltAgent, autohandai | 15 | 0 | 1.0 |
| documentation-engineer | VoltAgent, autohandai | 16 | 0 | 1.0 |
| dx-optimizer | VoltAgent, autohandai | 16 | 1 | 1.0 |
| git-workflow-manager | VoltAgent, autohandai | 19 | 0 | 1.0 |
| legacy-modernizer | VoltAgent, autohandai | 16 | 1 | 1.0 |
| mcp-developer | VoltAgent, autohandai | 16 | 1 | 1.0 |
| powershell-module-architect | VoltAgent, autohandai | 16 | 1 | 1.0 |
| powershell-ui-architect | VoltAgent, autohandai | 16 | 1 | 1.0 |
| readme-generator | VoltAgent, autohandai | 14 | 0 | 1.0 |
| refactoring-specialist | VoltAgent, autohandai | 20 | 1 | 1.0 |
| slack-expert | VoltAgent, autohandai | 16 | 1 | 1.0 |
| tooling-engineer | VoltAgent, autohandai | 17 | 0 | 1.0 |
| visual-asset-generator | VoltAgent, autohandai | 14 | 0 | 1.0 |
| api-documenter | VoltAgent, autohandai | 15 | 0 | 1.0 |
| embedded-systems | VoltAgent, autohandai | 16 | 1 | 1.0 |
| fintech-engineer | VoltAgent, autohandai | 16 | 1 | 1.0 |
| game-developer | VoltAgent, autohandai | 16 | 1 | 1.0 |
| healthcare-admin | VoltAgent, autohandai | 17 | 1 | 1.0 |
| hipaa-compliance | VoltAgent, autohandai | 15 | 1 | 1.0 |
| iot-engineer | VoltAgent, autohandai | 16 | 1 | 1.0 |
| m365-admin | VoltAgent, autohandai | 16 | 1 | 1.0 |
| mobile-app-developer | VoltAgent, autohandai | 19 | 1 | 1.0 |
| assumption-mapping | VoltAgent, autohandai | 16 | 1 | 1.0 |
| backlog-grooming | VoltAgent, autohandai | 14 | 0 | 1.0 |
| content-quality-editor | VoltAgent, autohandai | 16 | 0 | 1.0 |
| growth-loops | VoltAgent, autohandai | 15 | 1 | 1.0 |
| license-engineer | VoltAgent, autohandai | 15 | 1 | 1.0 |
| project-manager | VoltAgent, autohandai | 16 | 1 | 1.0 |
| scrum-master | VoltAgent, autohandai | 16 | 0 | 1.0 |
| wordpress-master | VoltAgent, autohandai | 19 | 1 | 1.0 |
| agent-installer | VoltAgent, autohandai | 14 | 1 | 0.83 |
| agent-organizer | VoltAgent, autohandai | 15 | 1 | 1.0 |
| codebase-orchestrator | VoltAgent, autohandai | 16 | 1 | 1.0 |
| context-manager | VoltAgent, autohandai | 15 | 0 | 1.0 |
| error-coordinator | VoltAgent, autohandai | 16 | 1 | 1.0 |
| it-ops-orchestrator | VoltAgent, autohandai | 20 | 1 | 1.0 |
| knowledge-synthesizer | VoltAgent, autohandai | 14 | 0 | 1.0 |
| multi-agent-coordinator | VoltAgent, autohandai | 18 | 1 | 1.0 |
| performance-monitor | VoltAgent, autohandai | 15 | 0 | 1.0 |
| task-distributor | VoltAgent, autohandai | 18 | 1 | 1.0 |
| workflow-orchestrator | VoltAgent, autohandai | 17 | 2 | 0.8 |
| ab-test-analysis | VoltAgent, autohandai | 15 | 1 | 1.0 |
| cohort-analysis | VoltAgent, autohandai | 15 | 1 | 1.0 |
| competitive-analyst | VoltAgent, autohandai | 14 | 0 | 1.0 |
| data-researcher | VoltAgent, autohandai | 15 | 0 | 1.0 |
| docs-researcher | VoltAgent, autohandai | 14 | 0 | 1.0 |
| first-principles-thinking | VoltAgent, autohandai | 15 | 1 | 1.0 |
| market-researcher | VoltAgent, autohandai | 14 | 0 | 1.0 |
| project-idea-validator | VoltAgent, autohandai | 15 | 1 | 1.0 |
| research-analyst | VoltAgent, autohandai | 15 | 1 | 1.0 |
| scientific-literature-researcher | VoltAgent, autohandai | 15 | 0 | 1.0 |
| trend-analyst | VoltAgent, autohandai | 14 | 0 | 1.0 |
| ai-governance-auditor | VoltAgent, autohandai | 16 | 1 | 1.0 |
| model-risk-manager | VoltAgent, autohandai | 16 | 1 | 1.0 |
| policy-guardrail-designer | VoltAgent, autohandai | 16 | 1 | 1.0 |
| responsible-ai-reviewer | VoltAgent, autohandai | 16 | 1 | 1.0 |
| backstage-specialist | VoltAgent, autohandai | 18 | 1 | 1.0 |
| golden-path-designer | VoltAgent, autohandai | 16 | 1 | 1.0 |
| idp-architect | VoltAgent, autohandai | 18 | 1 | 1.0 |
| platform-product-manager | VoltAgent, autohandai | 17 | 0 | 1.0 |
| ai-observability-engineer | VoltAgent, autohandai | 16 | 1 | 1.0 |
| eval-engineer | VoltAgent, autohandai | 16 | 1 | 1.0 |
| hallucination-investigator | VoltAgent, autohandai | 20 | 1 | 1.0 |
| prompt-regression-tester | VoltAgent, autohandai | 15 | 0 | 1.0 |

**Reading the overlap column:** identical names do *not* mean identical agents. Across the 172 name collisions the description vocabulary overlaps by only **6–30 %** (median ≈ 0.13). They are independently written agents that converged on the same role title — so the choice between them must be made on depth and portability score, not on the name.

## 6.3 Overlapping capability clusters

A cluster is a set of differently-named assets that serve one specialty with substantially the same method. Within each cluster the recommended pick is the highest-scoring ADOPT/ADAPT candidate; the rest are kept only if they add a distinct workflow.

| Specialty | Assets in cluster | Recommended pick | Why |
|---|---|---|---|
| Network Architecture & Design | 3 | Network Engineer (msitarzewski) | score 25/35, 13795 chars, ADAPT |
| Routing & Switching | 3 | Network Engineer (msitarzewski) | score 25/35, 13795 chars, ADAPT |
| Distributed Networking | 9 | cloud-infrastructure-kubernetes-architect (wshobson) | score 23/35, 9354 chars, ADAPT |
| Shell & Command-line Tooling | 21 | Developer Advocate (msitarzewski) | score 25/35, 14708 chars, ADAPT |
| System Administration & Automation | 10 | IT Service Manager (msitarzewski) | score 26/35, 26532 chars, ADAPT |
| RAG & Knowledge Engineering | 12 | RAG Pipeline Engineer (msitarzewski) | score 28/35, 18894 chars, ADOPT |
| Fine-tuning & Model Training | 10 | llm-finetuning-eval-engineer (wshobson) | score 23/35, 9766 chars, ADAPT |
| Agentic AI & Cognitive Systems | 19 | Agentic Identity & Trust Architect (msitarzewski) | score 25/35, 18594 chars, ADAPT |
| AI Infrastructure & Inference | 6 | ml-engineer (wshobson) | score 21/35, 8905 chars, ADAPT |
| AI Evaluation & Alignment | 12 | Project Shepherd (msitarzewski) | score 25/35, 9779 chars, ADAPT |
| AI Data Engineering | 3 | dataset-curation (wshobson) | score 21/35, 7917 chars, ADAPT |
| Backend Architecture & System Design | 8 | prompt-engineer (wshobson) | score 25/35, 11006 chars, ADAPT |
| API Engineering | 19 | Payments & Billing Engineer (msitarzewski) | score 24/35, 14860 chars, ADAPT |
| Microservices Architecture | 31 | Backend Architect (msitarzewski) | score 24/35, 10936 chars, ADAPT |
| Distributed Systems & Event-driven Architecture | 17 | api-scaffolding-backend-architect (wshobson) | score 23/35, 18352 chars, ADAPT |
| Database Engineering | 10 | database-design-database-architect (wshobson) | score 23/35, 16779 chars, ADAPT |
| Database Optimization & Query Engineering | 7 | Database Optimizer (msitarzewski) | score 21/35, 6881 chars, ADAPT |
| Cloud Backend & Serverless | 10 | FinOps Engineer (msitarzewski) | score 25/35, 13167 chars, ADAPT |
| Caching & Concurrency | 23 | Drupal Performance Engineer (msitarzewski) | score 24/35, 22861 chars, ADAPT |
| Backend Performance Engineering | 6 | Database Reliability Engineer (msitarzewski) | score 24/35, 16178 chars, ADAPT |
| Web Frontend Engineering | 39 | Internationalization Engineer (msitarzewski) | score 26/35, 13961 chars, ADAPT |
| Mobile Application Engineering | 23 | Mobile App Builder (msitarzewski) | score 26/35, 17019 chars, ADAPT |
| UI/UX & Interaction Engineering | 9 | UX Researcher (msitarzewski) | score 25/35, 12982 chars, ADAPT |
| Design Systems & Component Engineering | 10 | UI Finish-Gate Reviewer (msitarzewski) | score 24/35, 8936 chars, ADAPT |
| Frontend Performance Engineering | 6 | Drupal Performance Engineer (msitarzewski) | score 24/35, 22861 chars, ADAPT |
| JavaScript & Web Platform Engineering | 5 | javascript-testing-patterns (wshobson) | score 22/35, 14629 chars, ADAPT |
| 3D & Immersive Web Engineering | 7 | Godot Shader Developer (msitarzewski) | score 24/35, 13390 chars, ADAPT |
| Frontend Quality & Accessibility | 17 | Accessibility Auditor (msitarzewski) | score 28/35, 16125 chars, ADOPT |
| Application Security | 23 | Application Security Engineer (msitarzewski) | score 26/35, 28579 chars, ADAPT |
| Identity & Access Management | 9 | Identity & Access Engineer (msitarzewski) | score 25/35, 15975 chars, ADAPT |
| Authentication & Authorization | 13 | Senior SecOps Engineer (msitarzewski) | score 25/35, 31670 chars, ADAPT |
| Vulnerability Research | 5 | Blockchain Security Auditor (msitarzewski) | score 25/35, 22186 chars, ADAPT |
| Secure Coding & Code Review | 9 | Application Security Engineer (msitarzewski) | score 26/35, 28579 chars, ADAPT |
| Cloud & Infrastructure Security | 11 | FedRAMP & RMF Compliance Engineer (msitarzewski) | score 24/35, 31751 chars, ADAPT |
| Security Testing | 4 | Security Architect (msitarzewski) | score 26/35, 18179 chars, ADAPT |
| Supply Chain Security | 6 | Supply Chain Strategist (msitarzewski) | score 23/35, 32660 chars, ADAPT |
| Cloudflare Workers & Pages | 4 | Persona Walkthrough Specialist (msitarzewski) | score 23/35, 16589 chars, ADAPT |
| Kubernetes Engineering | 11 | k8s-security-policies (wshobson) | score 23/35, 7192 chars, ADAPT |
| Hosting Platforms Engineering | 5 | API Platform Engineer (msitarzewski) | score 24/35, 14416 chars, ADAPT |
| CI/CD & Release Engineering | 36 | Mobile Release Engineer (msitarzewski) | score 26/35, 13596 chars, ADAPT |
| Rollback & Recovery Engineering | 27 | Incident Response Commander (msitarzewski) | score 27/35, 21029 chars, ADOPT |
| API Testing | 3 | API Tester (msitarzewski) | score 25/35, 14971 chars, ADAPT |
| End-to-End Testing | 20 | Test Automation Engineer (msitarzewski) | score 26/35, 12630 chars, ADAPT |
| Unit & Component Testing | 7 | pr-enhance (wshobson) | score 22/35, 20002 chars, ADAPT |
| Performance & Load Testing | 7 | API Tester (msitarzewski) | score 25/35, 14971 chars, ADAPT |
| Security Testing | 5 | Application Security Engineer (msitarzewski) | score 26/35, 28579 chars, ADAPT |
| Accessibility Testing | 3 | Section 508 Accessibility Specialist (msitarzewski) | score 27/35, 25928 chars, ADOPT |
| Automation & Test Framework Engineering | 8 | Test Automation Engineer (msitarzewski) | score 26/35, 12630 chars, ADAPT |
| Code Quality Analysis | 28 | Application Security Engineer (msitarzewski) | score 26/35, 28579 chars, ADAPT |
| Static Analysis | 10 | tdd-workflows-code-reviewer (wshobson) | score 24/35, 8429 chars, ADAPT |
| Technical Debt Assessment | 4 | tech-debt (wshobson) | score 22/35, 9856 chars, ADAPT |
| Maintainability Assessment | 8 | refactor-clean (wshobson) | score 23/35, 23212 chars, ADAPT |
| Architecture Quality Review | 4 | design-review (wshobson) | score 21/35, 7019 chars, ADAPT |
| Software Quality Governance | 4 | Retail Customer Returns (msitarzewski) | score 24/35, 25973 chars, ADAPT |
| Microservices Architecture | 22 | Backend Architect (msitarzewski) | score 24/35, 10936 chars, ADAPT |
| Monolithic & Modular Monolith Architecture | 3 | python-design-patterns (wshobson) | score 19/35, 4721 chars, COMPOSE |
| Distributed Systems Architecture | 5 | Model QA Specialist (msitarzewski) | score 25/35, 23386 chars, ADAPT |
| Event-Driven Architecture | 3 | event-sourcing-architect (wshobson) | score 20/35, 1861 chars, COMPOSE |
| Cloud-Native Architecture | 20 | Security Architect (msitarzewski) | score 26/35, 18179 chars, ADAPT |
| Clean Architecture | 3 | comprehensive-review-architect-review (wshobson) | score 20/35, 7781 chars, COMPOSE |
| Database Architecture | 3 | Backend Architect (msitarzewski) | score 24/35, 10936 chars, ADAPT |
