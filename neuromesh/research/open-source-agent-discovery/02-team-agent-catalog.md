# 02 — Team & Specialty Agent Catalog

Catalog of every external agent definition mapped to the official NeuroMesh Software Engineering Unit (**10 teams / 115 specialties**).

Every row is a real record read from a cloned repository (Tier A). Primary specialty decides the row's home; secondary links are noted in `03`.

Legend: `score` = 0–35 suitability (see `01` §4). `bucket` ∈ ADOPT / ADAPT / COMPOSE / REFERENCE.

## Network Engineering  (7/8 specialties with at least one source)

### Network Architecture & Design

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| cloud-infrastructure-network-engineer | wshobson/agents | `plugins/cloud-infrastructure/agents/network-engineer.md` | agent | 21 | ADAPT | primary |
| observability-monitoring-network-engineer | wshobson/agents | `plugins/observability-monitoring/agents/network-engineer.md` | agent | 21 | ADAPT | primary |
| network-engineer | autohandai/awesome-sub-agents | `categories/03-infrastructure/network-engineer.md` | agent | 17 | COMPOSE | primary |

### TCP/IP & Network Protocols

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| connectivity-triage | wshobson/agents | `plugins/incident-response/skills/connectivity-triage/SKILL.md` | skill | 20 | COMPOSE | primary |
| windows-infra-admin | autohandai/awesome-sub-agents | `categories/03-infrastructure/windows-infra-admin.md` | agent | 18 | COMPOSE | primary |

### Routing & Switching

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Network Engineer | msitarzewski/agency-agents | `engineering/engineering-network-engineer.md` | agent | 25 | ADAPT | primary |
| China Network Engineer | msitarzewski/agency-agents | `engineering/engineering-china-network-engineer.md` | agent | 21 | ADAPT | primary |
| design-system-patterns | wshobson/agents | `plugins/ui-design/skills/design-system-patterns/SKILL.md` | skill | 22 | ADAPT | secondary |

### Network Automation & Programmability

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| cloud-infrastructure-network-engineer | wshobson/agents | `plugins/cloud-infrastructure/agents/network-engineer.md` | agent | 21 | ADAPT | secondary |
| observability-monitoring-network-engineer | wshobson/agents | `plugins/observability-monitoring/agents/network-engineer.md` | agent | 21 | ADAPT | secondary |

### SDN & NFV

**NOT FOUND** — no external definition and no mention of the specialty's terms in any read document.

### Distributed Networking

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| istio-traffic-management | wshobson/agents | `plugins/cloud-infrastructure/skills/istio-traffic-management/SKILL.md` | skill | 18 | COMPOSE | primary |
| linkerd-patterns | wshobson/agents | `plugins/cloud-infrastructure/skills/linkerd-patterns/SKILL.md` | skill | 18 | COMPOSE | primary |
| service-mesh-expert | wshobson/agents | `plugins/cloud-infrastructure/agents/service-mesh-expert.md` | agent | 17 | COMPOSE | primary |
| service-mesh-observability | wshobson/agents | `plugins/cloud-infrastructure/skills/service-mesh-observability/SKILL.md` | skill | 17 | COMPOSE | primary |
| cicd-automation-kubernetes-architect | wshobson/agents | `plugins/cicd-automation/agents/kubernetes-architect.md` | agent | 23 | ADAPT | secondary |
| cloud-infrastructure-kubernetes-architect | wshobson/agents | `plugins/cloud-infrastructure/agents/kubernetes-architect.md` | agent | 23 | ADAPT | secondary |
| cloud-infrastructure-network-engineer | wshobson/agents | `plugins/cloud-infrastructure/agents/network-engineer.md` | agent | 21 | ADAPT | secondary |
| kubernetes-operations-kubernetes-architect | wshobson/agents | `plugins/kubernetes-operations/agents/kubernetes-architect.md` | agent | 23 | ADAPT | secondary |
| observability-monitoring-network-engineer | wshobson/agents | `plugins/observability-monitoring/agents/network-engineer.md` | agent | 21 | ADAPT | secondary |

### Network Monitoring & Observability

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| protocol-reverse-engineering | wshobson/agents | `plugins/reverse-engineering/skills/protocol-reverse-engineering/SKILL.md` | skill | 21 | ADAPT | secondary |

### Network Security

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| hybrid-cloud-networking | wshobson/agents | `plugins/cloud-infrastructure/skills/hybrid-cloud-networking/SKILL.md` | skill | 19 | COMPOSE | primary |

## Operating Systems Engineering  (7/10 specialties with at least one source)

### Linux Engineering

**NOT FOUND** — no dedicated external definition. Mentioned in passing in 6 read document(s); term-level mentions are not coverage.

### Windows Engineering

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| ad-security-reviewer | autohandai/awesome-sub-agents | `categories/04-quality-security/ad-security-reviewer.md` | agent | 18 | COMPOSE | primary |
| windows-infra-admin | autohandai/awesome-sub-agents | `categories/03-infrastructure/windows-infra-admin.md` | agent | 18 | COMPOSE | secondary |

### Kernel & System Internals

**NOT FOUND** — no dedicated external definition. Mentioned in passing in 14 read document(s); term-level mentions are not coverage.

### System Programming

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| c-pro | wshobson/agents | `plugins/systems-programming/agents/c-pro.md` | agent | 17 | COMPOSE | primary |
| posix-shell-pro | wshobson/agents | `plugins/shell-scripting/agents/posix-shell-pro.md` | agent | 20 | COMPOSE | secondary |

### Process & Memory Management

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| c-pro | wshobson/agents | `plugins/systems-programming/agents/c-pro.md` | agent | 17 | COMPOSE | secondary |

### Drivers & Hardware Interfaces

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Embedded Firmware Engineer | msitarzewski/agency-agents | `engineering/engineering-embedded-firmware-engineer.md` | agent | 23 | ADAPT | primary |

### Filesystem Engineering

**NOT FOUND** — no dedicated external definition. Mentioned in passing in 14 read document(s); term-level mentions are not coverage.

### Shell & Command-line Tooling

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Developer Advocate | msitarzewski/agency-agents | `specialized/specialized-developer-advocate.md` | agent | 25 | ADAPT | primary |
| Developer Tooling Engineer | msitarzewski/agency-agents | `engineering/engineering-developer-tooling-engineer.md` | agent | 24 | ADAPT | primary |
| bash-pro | wshobson/agents | `plugins/shell-scripting/agents/bash-pro.md` | agent | 22 | ADAPT | primary |
| bats-testing-patterns | wshobson/agents | `plugins/shell-scripting/skills/bats-testing-patterns/SKILL.md` | skill | 20 | COMPOSE | primary |
| posix-shell-pro | wshobson/agents | `plugins/shell-scripting/agents/posix-shell-pro.md` | agent | 20 | COMPOSE | primary |
| policy-enforcer | wshobson/agents | `plugins/protect-mcp/agents/policy-enforcer.md` | agent | 19 | COMPOSE | primary |
| debugging-toolkit-dx-optimizer | wshobson/agents | `plugins/debugging-toolkit/agents/dx-optimizer.md` | agent | 18 | COMPOSE | primary |
| team-collaboration-dx-optimizer | wshobson/agents | `plugins/team-collaboration/agents/dx-optimizer.md` | agent | 18 | COMPOSE | primary |
| bash-defensive-patterns | wshobson/agents | `plugins/shell-scripting/skills/bash-defensive-patterns/SKILL.md` | skill | 17 | COMPOSE | primary |
| powershell-7-expert | autohandai/awesome-sub-agents | `categories/02-language-specialists/powershell-7-expert.md` | agent | 17 | COMPOSE | primary |

### System Administration & Automation

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| IT Service Manager | msitarzewski/agency-agents | `engineering/engineering-it-service-manager.md` | agent | 26 | ADAPT | primary |
| ServiceNow Developer & Mentor | msitarzewski/agency-agents | `engineering/engineering-servicenow-developer-mentor.md` | agent | 23 | ADAPT | primary |
| cicd-automation-terraform-specialist | wshobson/agents | `plugins/cicd-automation/agents/terraform-specialist.md` | agent | 22 | ADAPT | primary |
| cloud-infrastructure-terraform-specialist | wshobson/agents | `plugins/cloud-infrastructure/agents/terraform-specialist.md` | agent | 22 | ADAPT | primary |
| customer-support | wshobson/agents | `plugins/customer-sales-automation/agents/customer-support.md` | agent | 22 | ADAPT | primary |
| deployment-strategies-terraform-specialist | wshobson/agents | `plugins/deployment-strategies/agents/terraform-specialist.md` | agent | 22 | ADAPT | primary |
| devops-incident-responder | autohandai/awesome-sub-agents | `categories/03-infrastructure/devops-incident-responder.md` | agent | 18 | COMPOSE | primary |
| python-configuration | wshobson/agents | `plugins/python-development/skills/python-configuration/SKILL.md` | skill | 18 | COMPOSE | primary |
| DevOps Automator | msitarzewski/agency-agents | `engineering/engineering-devops-automator.md` | agent | 24 | ADAPT | secondary |
| workflow-automate | wshobson/agents | `plugins/cicd-automation/commands/workflow-automate.md` | command | 22 | ADAPT | secondary |

### Virtualization

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| hybrid-cloud-architect | wshobson/agents | `plugins/cloud-infrastructure/agents/hybrid-cloud-architect.md` | agent | 21 | ADAPT | secondary |

## AI Engineering  (7/8 specialties with at least one source)

### RAG & Knowledge Engineering

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| RAG Pipeline Engineer | msitarzewski/agency-agents | `engineering/engineering-rag-pipeline-engineer.md` | agent | 28 | ADOPT | primary |
| Search Relevance Engineer | msitarzewski/agency-agents | `engineering/engineering-search-relevance-engineer.md` | agent | 25 | ADAPT | primary |
| Baidu SEO Specialist | msitarzewski/agency-agents | `marketing/marketing-baidu-seo-specialist.md` | agent | 23 | ADAPT | primary |
| ai-engineer | wshobson/agents | `plugins/llm-application-dev/agents/ai-engineer.md` | agent | 22 | ADAPT | primary |
| recsys-pipeline-architect | wshobson/agents | `plugins/machine-learning-ops/skills/recsys-pipeline-architect/SKILL.md` | skill | 21 | ADAPT | primary |
| vector-database-engineer | wshobson/agents | `plugins/llm-application-dev/agents/vector-database-engineer.md` | agent | 21 | ADAPT | primary |
| rag-implementation | wshobson/agents | `plugins/llm-application-dev/skills/rag-implementation/SKILL.md` | skill | 20 | COMPOSE | primary |
| embedding-strategies | wshobson/agents | `plugins/llm-application-dev/skills/embedding-strategies/SKILL.md` | skill | 18 | COMPOSE | primary |
| hybrid-search-implementation | wshobson/agents | `plugins/llm-application-dev/skills/hybrid-search-implementation/SKILL.md` | skill | 18 | COMPOSE | primary |
| nlp-engineer | autohandai/awesome-sub-agents | `categories/05-data-ai/nlp-engineer.md` | agent | 17 | COMPOSE | primary |

### Transformer & Model Architecture

**NOT FOUND** — no dedicated external definition. Mentioned in passing in 15 read document(s); term-level mentions are not coverage.

### Fine-tuning & Model Training

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| llm-finetuning-eval-engineer | wshobson/agents | `plugins/llm-finetuning/agents/llm-finetuning-eval-engineer.md` | agent | 23 | ADAPT | primary |
| finetuning-method-selection | wshobson/agents | `plugins/llm-finetuning/skills/finetuning-method-selection/SKILL.md` | skill | 21 | ADAPT | primary |
| lora-qlora-recipes | wshobson/agents | `plugins/llm-finetuning/skills/lora-qlora-recipes/SKILL.md` | skill | 21 | ADAPT | primary |
| eval-harness-first | wshobson/agents | `plugins/llm-finetuning/skills/eval-harness-first/SKILL.md` | skill | 20 | COMPOSE | primary |
| llm-finetuning-architect | wshobson/agents | `plugins/llm-finetuning/agents/llm-finetuning-architect.md` | agent | 20 | COMPOSE | primary |
| llm-finetuning-training-engineer | wshobson/agents | `plugins/llm-finetuning/agents/llm-finetuning-training-engineer.md` | agent | 20 | COMPOSE | primary |
| vision-sft | wshobson/agents | `plugins/llm-finetuning/skills/vision-sft/SKILL.md` | skill | 19 | COMPOSE | primary |
| finetune | wshobson/agents | `plugins/llm-finetuning/commands/finetune.md` | command | 15 | COMPOSE | primary |
| dataset-curation | wshobson/agents | `plugins/llm-finetuning/skills/dataset-curation/SKILL.md` | skill | 21 | ADAPT | secondary |
| quantized-export | wshobson/agents | `plugins/llm-finetuning/skills/quantized-export/SKILL.md` | skill | 20 | COMPOSE | secondary |

### Agentic AI & Cognitive Systems

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Agentic Identity & Trust Architect | msitarzewski/agency-agents | `specialized/agentic-identity-trust.md` | agent | 25 | ADAPT | primary |
| Multi-Agent Systems Architect | msitarzewski/agency-agents | `engineering/engineering-multi-agent-systems-architect.md` | agent | 24 | ADAPT | primary |
| Agentic Search Optimizer | msitarzewski/agency-agents | `marketing/marketing-agentic-search-optimizer.md` | agent | 23 | ADAPT | primary |
| Identity Graph Operator | msitarzewski/agency-agents | `specialized/identity-graph-operator.md` | agent | 23 | ADAPT | primary |
| agent-orchestration-context-manager | wshobson/agents | `plugins/agent-orchestration/agents/context-manager.md` | agent | 23 | ADAPT | primary |
| context-management-context-manager | wshobson/agents | `plugins/context-management/agents/context-manager.md` | agent | 22 | ADAPT | primary |
| improve-agent | wshobson/agents | `plugins/agent-orchestration/commands/improve-agent.md` | command | 22 | ADAPT | primary |
| backend-development-tdd-orchestrator | wshobson/agents | `plugins/backend-development/agents/tdd-orchestrator.md` | agent | 21 | ADAPT | primary |
| prompt-engineering-patterns | wshobson/agents | `plugins/llm-application-dev/skills/prompt-engineering-patterns/SKILL.md` | skill | 21 | ADAPT | primary |
| tdd-workflows-tdd-orchestrator | wshobson/agents | `plugins/tdd-workflows/agents/tdd-orchestrator.md` | agent | 21 | ADAPT | primary |

### AI Infrastructure & Inference

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| ml-engineer | wshobson/agents | `plugins/machine-learning-ops/agents/ml-engineer.md` | agent | 21 | ADAPT | primary |
| quantized-export | wshobson/agents | `plugins/llm-finetuning/skills/quantized-export/SKILL.md` | skill | 20 | COMPOSE | primary |
| spark-environment-setup | wshobson/agents | `plugins/dgx-spark-ops/skills/spark-environment-setup/SKILL.md` | skill | 19 | COMPOSE | primary |
| machine-learning-engineer | autohandai/awesome-sub-agents | `categories/05-data-ai/machine-learning-engineer.md` | agent | 17 | COMPOSE | primary |
| typescript-pro | wshobson/agents | `plugins/javascript-typescript/agents/typescript-pro.md` | agent | 16 | COMPOSE | primary |
| vector-index-tuning | wshobson/agents | `plugins/llm-application-dev/skills/vector-index-tuning/SKILL.md` | skill | 17 | COMPOSE | secondary |

### AI Evaluation & Alignment

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Project Shepherd | msitarzewski/agency-agents | `project-management/project-management-project-shepherd.md` | agent | 25 | ADAPT | primary |
| Product Manager | msitarzewski/agency-agents | `product/product-manager.md` | agent | 24 | ADAPT | primary |
| Knowledge Graph Engineer | msitarzewski/agency-agents | `engineering/engineering-knowledge-graph-engineer.md` | agent | 23 | ADAPT | primary |
| Master Plan Architect | msitarzewski/agency-agents | `specialized/specialized-master-plan-architect.md` | agent | 22 | ADAPT | primary |
| Resume Tailor | msitarzewski/agency-agents | `specialized/resume-tailor.md` | agent | 21 | ADAPT | primary |
| hallucination-investigator | autohandai/awesome-sub-agents | `categories/13-llmops-evals-observability/hallucination-investigator.md` | agent | 20 | COMPOSE | primary |
| compliance-auditor | autohandai/awesome-sub-agents | `categories/04-quality-security/compliance-auditor.md` | agent | 18 | COMPOSE | primary |
| llm-evaluation | wshobson/agents | `plugins/llm-application-dev/skills/llm-evaluation/SKILL.md` | skill | 18 | COMPOSE | primary |
| platform-product-manager | VoltAgent/awesome-codex-subagents | `categories/12-platform-engineering-idp/platform-product-manager.toml` | agent | 17 | COMPOSE | primary |
| resume-refiner | VoltAgent/awesome-codex-subagents | `categories/08-business-product/resume-refiner.toml` | agent | 16 | COMPOSE | primary |

### Computer Vision & Multimodal AI

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| GeoAI/ML Engineer | msitarzewski/agency-agents | `gis/gis-geoai-ml-engineer.md` | agent | 20 | COMPOSE | primary |
| ai-engineer | wshobson/agents | `plugins/llm-application-dev/agents/ai-engineer.md` | agent | 22 | ADAPT | secondary |

### AI Data Engineering

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| dataset-curation | wshobson/agents | `plugins/llm-finetuning/skills/dataset-curation/SKILL.md` | skill | 21 | ADAPT | primary |
| trace-to-training-data | wshobson/agents | `plugins/llm-finetuning/skills/trace-to-training-data/SKILL.md` | skill | 21 | ADAPT | primary |
| llm-finetuning-training-engineer | wshobson/agents | `plugins/llm-finetuning/agents/llm-finetuning-training-engineer.md` | agent | 20 | COMPOSE | secondary |

## Backend & Distributed Systems  (11/12 specialties with at least one source)

### Backend Architecture & System Design

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| prompt-engineer | wshobson/agents | `plugins/llm-application-dev/agents/prompt-engineer.md` | agent | 25 | ADAPT | primary |
| Backend Architect | msitarzewski/agency-agents | `integrations/mcp-memory/backend-architect-with-memory.md` | agent | 24 | ADAPT | primary |
| Software Architect | msitarzewski/agency-agents | `engineering/engineering-software-architect.md` | agent | 24 | ADAPT | primary |
| Corporate Training Designer | msitarzewski/agency-agents | `specialized/corporate-training-designer.md` | agent | 21 | ADAPT | primary |
| scala-pro | wshobson/agents | `plugins/jvm-languages/agents/scala-pro.md` | agent | 17 | COMPOSE | primary |
| cloud-architect | autohandai/awesome-sub-agents | `categories/03-infrastructure/cloud-architect.md` | agent | 17 | COMPOSE | secondary |
| dotnet-architect | wshobson/agents | `plugins/dotnet-contribution/agents/dotnet-architect.md` | agent | 20 | COMPOSE | secondary |
| event-sourcing-architect | wshobson/agents | `plugins/backend-development/agents/event-sourcing-architect.md` | agent | 20 | COMPOSE | secondary |

### API Engineering

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| API Platform Engineer | msitarzewski/agency-agents | `engineering/engineering-api-platform-engineer.md` | agent | 24 | ADAPT | primary |
| Payments & Billing Engineer | msitarzewski/agency-agents | `engineering/engineering-payments-billing-engineer.md` | agent | 24 | ADAPT | primary |
| api-scaffolding-backend-architect | wshobson/agents | `plugins/api-scaffolding/agents/backend-architect.md` | agent | 23 | ADAPT | primary |
| backend-api-security-backend-architect | wshobson/agents | `plugins/backend-api-security/agents/backend-architect.md` | agent | 23 | ADAPT | primary |
| backend-development-backend-architect | wshobson/agents | `plugins/backend-development/agents/backend-architect.md` | agent | 23 | ADAPT | primary |
| data-engineering-backend-architect | wshobson/agents | `plugins/data-engineering/agents/backend-architect.md` | agent | 23 | ADAPT | primary |
| database-cloud-optimization-backend-architect | wshobson/agents | `plugins/database-cloud-optimization/agents/backend-architect.md` | agent | 23 | ADAPT | primary |
| multi-platform-apps-backend-architect | wshobson/agents | `plugins/multi-platform-apps/agents/backend-architect.md` | agent | 23 | ADAPT | primary |
| api-testing-observability-api-documenter | wshobson/agents | `plugins/api-testing-observability/agents/api-documenter.md` | agent | 22 | ADAPT | primary |
| documentation-generation-api-documenter | wshobson/agents | `plugins/documentation-generation/agents/api-documenter.md` | agent | 22 | ADAPT | primary |

### Microservices Architecture

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| temporal-python-pro | wshobson/agents | `plugins/backend-development/agents/temporal-python-pro.md` | agent | 19 | COMPOSE | primary |
| workflow-orchestration-patterns | wshobson/agents | `plugins/backend-development/skills/workflow-orchestration-patterns/SKILL.md` | skill | 19 | COMPOSE | primary |
| api-scaffolding-fastapi-pro | wshobson/agents | `plugins/api-scaffolding/agents/fastapi-pro.md` | agent | 18 | COMPOSE | primary |
| architecture-patterns | wshobson/agents | `plugins/backend-development/skills/architecture-patterns/SKILL.md` | skill | 18 | COMPOSE | primary |
| microservices-architect | autohandai/awesome-sub-agents | `categories/01-core-development/microservices-architect.md` | agent | 18 | COMPOSE | primary |
| python-development-fastapi-pro | wshobson/agents | `plugins/python-development/agents/fastapi-pro.md` | agent | 18 | COMPOSE | primary |
| distributed-tracing | wshobson/agents | `plugins/observability-monitoring/skills/distributed-tracing/SKILL.md` | skill | 17 | COMPOSE | primary |
| microservices-patterns | wshobson/agents | `plugins/backend-development/skills/microservices-patterns/SKILL.md` | skill | 17 | COMPOSE | primary |
| saga-orchestration | wshobson/agents | `plugins/backend-development/skills/saga-orchestration/SKILL.md` | skill | 17 | COMPOSE | primary |
| api-scaffolding-backend-architect | wshobson/agents | `plugins/api-scaffolding/agents/backend-architect.md` | agent | 23 | ADAPT | secondary |

### Distributed Systems & Event-driven Architecture

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| comprehensive-review-architect-review | wshobson/agents | `plugins/comprehensive-review/agents/architect-review.md` | agent | 20 | COMPOSE | primary |
| event-sourcing-architect | wshobson/agents | `plugins/backend-development/agents/event-sourcing-architect.md` | agent | 20 | COMPOSE | primary |
| framework-migration-architect-review | wshobson/agents | `plugins/framework-migration/agents/architect-review.md` | agent | 20 | COMPOSE | primary |
| python-background-jobs | wshobson/agents | `plugins/python-development/skills/python-background-jobs/SKILL.md` | skill | 19 | COMPOSE | primary |
| event-store-design | wshobson/agents | `plugins/backend-development/skills/event-store-design/SKILL.md` | skill | 18 | COMPOSE | primary |
| payment-integration | autohandai/awesome-sub-agents | `categories/07-specialized-domains/payment-integration.md` | agent | 18 | COMPOSE | primary |
| cqrs-implementation | wshobson/agents | `plugins/backend-development/skills/cqrs-implementation/SKILL.md` | skill | 17 | COMPOSE | primary |
| projection-patterns | wshobson/agents | `plugins/backend-development/skills/projection-patterns/SKILL.md` | skill | 16 | COMPOSE | primary |
| api-scaffolding-backend-architect | wshobson/agents | `plugins/api-scaffolding/agents/backend-architect.md` | agent | 23 | ADAPT | secondary |
| backend-api-security-backend-architect | wshobson/agents | `plugins/backend-api-security/agents/backend-architect.md` | agent | 23 | ADAPT | secondary |

### Database Engineering

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| database-cloud-optimization-database-architect | wshobson/agents | `plugins/database-cloud-optimization/agents/database-architect.md` | agent | 23 | ADAPT | primary |
| database-design-database-architect | wshobson/agents | `plugins/database-design/agents/database-architect.md` | agent | 23 | ADAPT | primary |
| sql-pro | wshobson/agents | `plugins/database-design/agents/sql-pro.md` | agent | 21 | ADAPT | primary |
| GaussDB Expert Engineer | msitarzewski/agency-agents | `engineering/engineering-gaussdb-expert.md` | agent | 20 | COMPOSE | primary |
| api-scaffolding-django-pro | wshobson/agents | `plugins/api-scaffolding/agents/django-pro.md` | agent | 19 | COMPOSE | primary |
| postgres-pro | autohandai/awesome-sub-agents | `categories/05-data-ai/postgres-pro.md` | agent | 19 | COMPOSE | primary |
| python-development-django-pro | wshobson/agents | `plugins/python-development/agents/django-pro.md` | agent | 19 | COMPOSE | primary |
| sql-migrations | wshobson/agents | `plugins/database-migrations/commands/sql-migrations.md` | command | 19 | COMPOSE | primary |
| database-optimizer | autohandai/awesome-sub-agents | `categories/05-data-ai/database-optimizer.md` | agent | 18 | COMPOSE | primary |
| django-developer | autohandai/awesome-sub-agents | `categories/02-language-specialists/django-developer.md` | agent | 17 | COMPOSE | primary |

### Database Optimization & Query Engineering

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Database Optimizer | msitarzewski/agency-agents | `engineering/engineering-database-optimizer.md` | agent | 21 | ADAPT | primary |
| database-cloud-optimization-database-optimizer | wshobson/agents | `plugins/database-cloud-optimization/agents/database-optimizer.md` | agent | 21 | ADAPT | primary |
| database-migrations-database-optimizer | wshobson/agents | `plugins/database-migrations/agents/database-optimizer.md` | agent | 21 | ADAPT | primary |
| observability-monitoring-database-optimizer | wshobson/agents | `plugins/observability-monitoring/agents/database-optimizer.md` | agent | 21 | ADAPT | primary |
| sql-optimization-patterns | wshobson/agents | `plugins/developer-essentials/skills/sql-optimization-patterns/SKILL.md` | skill | 20 | COMPOSE | primary |
| vector-index-tuning | wshobson/agents | `plugins/llm-application-dev/skills/vector-index-tuning/SKILL.md` | skill | 17 | COMPOSE | primary |
| GaussDB Expert Engineer | msitarzewski/agency-agents | `engineering/engineering-gaussdb-expert.md` | agent | 20 | COMPOSE | secondary |

### Cloud Backend & Serverless

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| FinOps Engineer | msitarzewski/agency-agents | `engineering/engineering-finops-engineer.md` | agent | 25 | ADAPT | primary |
| cicd-automation-cloud-architect | wshobson/agents | `plugins/cicd-automation/agents/cloud-architect.md` | agent | 21 | ADAPT | primary |
| cloud-infrastructure-cloud-architect | wshobson/agents | `plugins/cloud-infrastructure/agents/cloud-architect.md` | agent | 21 | ADAPT | primary |
| database-cloud-optimization-cloud-architect | wshobson/agents | `plugins/database-cloud-optimization/agents/cloud-architect.md` | agent | 21 | ADAPT | primary |
| deployment-validation-cloud-architect | wshobson/agents | `plugins/deployment-validation/agents/cloud-architect.md` | agent | 21 | ADAPT | primary |
| cost-optimization | wshobson/agents | `plugins/cloud-infrastructure/skills/cost-optimization/SKILL.md` | skill | 19 | COMPOSE | primary |
| cicd-automation-kubernetes-architect | wshobson/agents | `plugins/cicd-automation/agents/kubernetes-architect.md` | agent | 23 | ADAPT | secondary |
| cloud-infrastructure-kubernetes-architect | wshobson/agents | `plugins/cloud-infrastructure/agents/kubernetes-architect.md` | agent | 23 | ADAPT | secondary |
| database-admin | wshobson/agents | `plugins/database-migrations/agents/database-admin.md` | agent | 22 | ADAPT | secondary |
| kubernetes-operations-kubernetes-architect | wshobson/agents | `plugins/kubernetes-operations/agents/kubernetes-architect.md` | agent | 23 | ADAPT | secondary |

### Edge Computing

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| hybrid-cloud-architect | wshobson/agents | `plugins/cloud-infrastructure/agents/hybrid-cloud-architect.md` | agent | 21 | ADAPT | secondary |

### Caching & Concurrency

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| WordPress Performance Engineer | msitarzewski/agency-agents | `engineering/engineering-wordpress-performance.md` | agent | 24 | ADAPT | primary |
| golang-pro | wshobson/agents | `plugins/systems-programming/agents/golang-pro.md` | agent | 21 | ADAPT | primary |
| dotnet-architect | wshobson/agents | `plugins/dotnet-contribution/agents/dotnet-architect.md` | agent | 20 | COMPOSE | primary |
| dotnet-backend-patterns | wshobson/agents | `plugins/dotnet-contribution/skills/dotnet-backend-patterns/SKILL.md` | skill | 20 | COMPOSE | primary |
| turborepo-caching | wshobson/agents | `plugins/developer-essentials/skills/turborepo-caching/SKILL.md` | skill | 20 | COMPOSE | primary |
| cpp-pro | autohandai/awesome-sub-agents | `categories/02-language-specialists/cpp-pro.md` | agent | 17 | COMPOSE | primary |
| go-concurrency-patterns | wshobson/agents | `plugins/systems-programming/skills/go-concurrency-patterns/SKILL.md` | skill | 17 | COMPOSE | primary |
| spark-optimization | wshobson/agents | `plugins/data-engineering/skills/spark-optimization/SKILL.md` | skill | 17 | COMPOSE | primary |
| haskell-pro | wshobson/agents | `plugins/functional-programming/agents/haskell-pro.md` | agent | 16 | COMPOSE | primary |
| nx-workspace-patterns | wshobson/agents | `plugins/developer-essentials/skills/nx-workspace-patterns/SKILL.md` | skill | 16 | COMPOSE | primary |

### Storage & Data Persistence

**NOT FOUND** — no dedicated external definition. Mentioned in passing in 52 read document(s); term-level mentions are not coverage.

### Message Brokers & Streaming

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| monitor-setup | wshobson/agents | `plugins/observability-monitoring/commands/monitor-setup.md` | command | 18 | COMPOSE | primary |

### Backend Performance Engineering

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| debug-trace | wshobson/agents | `plugins/distributed-debugging/commands/debug-trace.md` | command | 19 | COMPOSE | primary |
| debugging-strategies | wshobson/agents | `plugins/developer-essentials/skills/debugging-strategies/SKILL.md` | skill | 19 | COMPOSE | primary |
| performance-optimization | wshobson/agents | `plugins/application-performance/commands/performance-optimization.md` | command | 19 | COMPOSE | primary |
| multi-agent-optimize | wshobson/agents | `plugins/agent-orchestration/commands/multi-agent-optimize.md` | command | 18 | COMPOSE | primary |
| kpi-dashboard-design | wshobson/agents | `plugins/business-analytics/skills/kpi-dashboard-design/SKILL.md` | skill | 17 | COMPOSE | primary |
| Database Reliability Engineer | msitarzewski/agency-agents | `engineering/engineering-database-reliability-engineer.md` | agent | 24 | ADAPT | secondary |

## Frontend & UI Engineering  (8/8 specialties with at least one source)

### Web Frontend Engineering

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Internationalization Engineer | msitarzewski/agency-agents | `engineering/engineering-i18n-engineer.md` | agent | 26 | ADAPT | primary |
| China Market Localization Strategist | msitarzewski/agency-agents | `marketing/marketing-china-market-localization-strategist.md` | agent | 25 | ADAPT | primary |
| Frontend Developer | msitarzewski/agency-agents | `engineering/engineering-frontend-developer.md` | agent | 25 | ADAPT | primary |
| Analytics Reporter | msitarzewski/agency-agents | `support/support-analytics-reporter.md` | agent | 24 | ADAPT | primary |
| Data Visualization Engineer | msitarzewski/agency-agents | `engineering/engineering-data-visualization-engineer.md` | agent | 24 | ADAPT | primary |
| Drupal Performance Engineer | msitarzewski/agency-agents | `engineering/engineering-drupal-performance.md` | agent | 24 | ADAPT | primary |
| Drupal Shopping Cart Engineer | msitarzewski/agency-agents | `engineering/engineering-drupal-shopping-cart.md` | agent | 24 | ADAPT | primary |
| USWDS Developer | msitarzewski/agency-agents | `engineering/engineering-uswds-developer.md` | agent | 24 | ADAPT | primary |
| WebAssembly Engineer | msitarzewski/agency-agents | `engineering/engineering-webassembly-engineer.md` | agent | 24 | ADAPT | primary |
| WordPress Shopping Cart Engineer | msitarzewski/agency-agents | `engineering/engineering-wordpress-shopping-cart.md` | agent | 24 | ADAPT | primary |

### Mobile Application Engineering

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Mobile App Builder | msitarzewski/agency-agents | `engineering/engineering-mobile-app-builder.md` | agent | 26 | ADAPT | primary |
| Mobile Release Engineer | msitarzewski/agency-agents | `engineering/engineering-mobile-release-engineer.md` | agent | 26 | ADAPT | primary |
| WeChat Mini Program Developer | msitarzewski/agency-agents | `engineering/engineering-wechat-mini-program-developer.md` | agent | 25 | ADAPT | primary |
| App Store Optimizer | msitarzewski/agency-agents | `marketing/marketing-app-store-optimizer.md` | agent | 24 | ADAPT | primary |
| frontend-mobile-development-mobile-developer | wshobson/agents | `plugins/frontend-mobile-development/agents/mobile-developer.md` | agent | 24 | ADAPT | primary |
| ios-developer | wshobson/agents | `plugins/multi-platform-apps/agents/ios-developer.md` | agent | 24 | ADAPT | primary |
| multi-platform-apps-mobile-developer | wshobson/agents | `plugins/multi-platform-apps/agents/mobile-developer.md` | agent | 24 | ADAPT | primary |
| WeChat Official Account Manager | msitarzewski/agency-agents | `marketing/marketing-wechat-official-account.md` | agent | 22 | ADAPT | primary |
| flutter-expert | wshobson/agents | `plugins/multi-platform-apps/agents/flutter-expert.md` | agent | 22 | ADAPT | primary |
| Private Domain Operator | msitarzewski/agency-agents | `marketing/marketing-private-domain-operator.md` | agent | 21 | ADAPT | primary |

### UI/UX & Interaction Engineering

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Support Responder | msitarzewski/agency-agents | `support/support-support-responder.md` | agent | 25 | ADAPT | primary |
| UX Researcher | msitarzewski/agency-agents | `design/design-ux-researcher.md` | agent | 25 | ADAPT | primary |
| UX Architect | msitarzewski/agency-agents | `design/design-ux-architect.md` | agent | 24 | ADAPT | primary |
| Workflow Architect | msitarzewski/agency-agents | `specialized/specialized-workflow-architect.md` | agent | 24 | ADAPT | primary |
| ui-ux-designer | wshobson/agents | `plugins/multi-platform-apps/agents/ui-ux-designer.md` | agent | 23 | ADAPT | primary |
| Filament Optimization Specialist | msitarzewski/agency-agents | `engineering/engineering-filament-optimization-specialist.md` | agent | 22 | ADAPT | primary |
| design-review | wshobson/agents | `plugins/ui-design/commands/design-review.md` | command | 21 | ADAPT | primary |
| interaction-design | wshobson/agents | `plugins/ui-design/skills/interaction-design/SKILL.md` | skill | 20 | COMPOSE | primary |
| ui-designer | autohandai/awesome-sub-agents | `categories/01-core-development/ui-designer.md` | agent | 17 | COMPOSE | primary |

### Design Systems & Component Engineering

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| UI Finish-Gate Reviewer | msitarzewski/agency-agents | `design/design-ui-finish-gate-reviewer.md` | agent | 24 | ADAPT | primary |
| design-system-architect | wshobson/agents | `plugins/ui-design/agents/design-system-architect.md` | agent | 23 | ADAPT | primary |
| design-system-patterns | wshobson/agents | `plugins/ui-design/skills/design-system-patterns/SKILL.md` | skill | 22 | ADAPT | primary |
| design-system-setup | wshobson/agents | `plugins/ui-design/commands/design-system-setup.md` | command | 21 | ADAPT | primary |
| visual-design-foundations | wshobson/agents | `plugins/ui-design/skills/visual-design-foundations/SKILL.md` | skill | 20 | COMPOSE | primary |
| tailwind-design-system | wshobson/agents | `plugins/frontend-mobile-development/skills/tailwind-design-system/SKILL.md` | skill | 19 | COMPOSE | primary |
| component-scaffold | wshobson/agents | `plugins/frontend-mobile-development/commands/component-scaffold.md` | command | 18 | COMPOSE | secondary |
| ui-ux-designer | wshobson/agents | `plugins/multi-platform-apps/agents/ui-ux-designer.md` | agent | 23 | ADAPT | secondary |
| ui-visual-validator | wshobson/agents | `plugins/accessibility-compliance/agents/ui-visual-validator.md` | agent | 23 | ADAPT | secondary |
| USWDS Developer | msitarzewski/agency-agents | `engineering/engineering-uswds-developer.md` | agent | 24 | ADAPT | secondary |

### Frontend Performance Engineering

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| application-performance-performance-engineer | wshobson/agents | `plugins/application-performance/agents/performance-engineer.md` | agent | 21 | ADAPT | secondary |
| Drupal Performance Engineer | msitarzewski/agency-agents | `engineering/engineering-drupal-performance.md` | agent | 24 | ADAPT | secondary |
| full-stack-orchestration-performance-engineer | wshobson/agents | `plugins/full-stack-orchestration/agents/performance-engineer.md` | agent | 21 | ADAPT | secondary |
| observability-monitoring-performance-engineer | wshobson/agents | `plugins/observability-monitoring/agents/performance-engineer.md` | agent | 21 | ADAPT | secondary |
| performance-testing-review-performance-engineer | wshobson/agents | `plugins/performance-testing-review/agents/performance-engineer.md` | agent | 21 | ADAPT | secondary |
| WordPress Performance Engineer | msitarzewski/agency-agents | `engineering/engineering-wordpress-performance.md` | agent | 24 | ADAPT | secondary |

### JavaScript & Web Platform Engineering

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| javascript-pro | autohandai/awesome-sub-agents | `categories/02-language-specialists/javascript-pro.md` | agent | 18 | COMPOSE | primary |
| modern-javascript-patterns | wshobson/agents | `plugins/javascript-typescript/skills/modern-javascript-patterns/SKILL.md` | skill | 16 | COMPOSE | primary |
| javascript-testing-patterns | wshobson/agents | `plugins/javascript-typescript/skills/javascript-testing-patterns/SKILL.md` | skill | 22 | ADAPT | secondary |
| test-generate | wshobson/agents | `plugins/unit-testing/commands/test-generate.md` | command | 20 | COMPOSE | secondary |
| xss-scan | wshobson/agents | `plugins/frontend-mobile-security/commands/xss-scan.md` | command | 21 | ADAPT | secondary |

### 3D & Immersive Web Engineering

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Godot Shader Developer | msitarzewski/agency-agents | `game-development/godot/godot-shader-developer.md` | agent | 24 | ADAPT | primary |
| Unity Shader Graph Artist | msitarzewski/agency-agents | `game-development/unity/unity-shader-graph-artist.md` | agent | 24 | ADAPT | primary |
| 3D & Scene Developer | msitarzewski/agency-agents | `gis/gis-3d-scene-developer.md` | agent | 22 | ADAPT | primary |
| Senior Developer | msitarzewski/agency-agents | `engineering/engineering-senior-developer.md` | agent | 21 | ADAPT | primary |
| XR Immersive Developer | msitarzewski/agency-agents | `spatial-computing/xr-immersive-developer.md` | agent | 19 | COMPOSE | primary |
| XR Cockpit Interaction Specialist | msitarzewski/agency-agents | `spatial-computing/xr-cockpit-interaction-specialist.md` | agent | 18 | COMPOSE | primary |
| XR Interface Architect | msitarzewski/agency-agents | `spatial-computing/xr-interface-architect.md` | agent | 18 | COMPOSE | primary |

### Frontend Quality & Accessibility

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Accessibility Auditor | msitarzewski/agency-agents | `testing/testing-accessibility-auditor.md` | agent | 28 | ADOPT | primary |
| Section 508 Accessibility Specialist | msitarzewski/agency-agents | `engineering/engineering-section-508-specialist.md` | agent | 27 | ADOPT | primary |
| team-reviewer | wshobson/agents | `plugins/agent-teams/agents/team-reviewer.md` | agent | 25 | ADAPT | primary |
| accessibility-audit | wshobson/agents | `plugins/accessibility-compliance/commands/accessibility-audit.md` | command | 24 | ADAPT | primary |
| accessibility-expert | wshobson/agents | `plugins/ui-design/agents/accessibility-expert.md` | agent | 23 | ADAPT | primary |
| ui-visual-validator | wshobson/agents | `plugins/accessibility-compliance/agents/ui-visual-validator.md` | agent | 23 | ADAPT | primary |
| screen-reader-testing | wshobson/agents | `plugins/accessibility-compliance/skills/screen-reader-testing/SKILL.md` | skill | 20 | COMPOSE | primary |
| accessibility-tester | autohandai/awesome-sub-agents | `categories/04-quality-security/accessibility-tester.md` | agent | 19 | COMPOSE | primary |
| accessibility-compliance | wshobson/agents | `plugins/ui-design/skills/accessibility-compliance/SKILL.md` | skill | 18 | COMPOSE | primary |
| wcag-audit-patterns | wshobson/agents | `plugins/accessibility-compliance/skills/wcag-audit-patterns/SKILL.md` | skill | 18 | COMPOSE | primary |

## Software Security Engineering  (10/10 specialties with at least one source)

### Application Security

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Application Security Engineer | msitarzewski/agency-agents | `security/security-appsec-engineer.md` | agent | 26 | ADAPT | primary |
| Privacy Engineer | msitarzewski/agency-agents | `engineering/engineering-privacy-engineer.md` | agent | 26 | ADAPT | primary |
| Security Architect | msitarzewski/agency-agents | `security/security-architect.md` | agent | 26 | ADAPT | primary |
| Data Privacy Officer | msitarzewski/agency-agents | `specialized/data-privacy-officer.md` | agent | 24 | ADAPT | primary |
| Healthcare Marketing Compliance Specialist | msitarzewski/agency-agents | `specialized/healthcare-marketing-compliance.md` | agent | 21 | ADAPT | primary |
| backend-api-security-backend-security-coder | wshobson/agents | `plugins/backend-api-security/agents/backend-security-coder.md` | agent | 21 | ADAPT | primary |
| data-validation-suite-backend-security-coder | wshobson/agents | `plugins/data-validation-suite/agents/backend-security-coder.md` | agent | 21 | ADAPT | primary |
| mobile-security-coder | wshobson/agents | `plugins/frontend-mobile-security/agents/mobile-security-coder.md` | agent | 20 | COMPOSE | primary |
| security-sast | wshobson/agents | `plugins/security-scanning/commands/security-sast.md` | command | 20 | COMPOSE | primary |
| gdpr-ccpa-compliance | autohandai/awesome-sub-agents | `categories/04-quality-security/gdpr-ccpa-compliance.md` | agent | 19 | COMPOSE | primary |

### Secure Software Architecture

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| penetration-tester | autohandai/awesome-sub-agents | `categories/04-quality-security/penetration-tester.md` | agent | 17 | COMPOSE | primary |

### Identity & Access Management

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Identity & Access Engineer | msitarzewski/agency-agents | `engineering/engineering-identity-access-engineer.md` | agent | 25 | ADAPT | primary |
| comprehensive-review-security-auditor | wshobson/agents | `plugins/comprehensive-review/agents/security-auditor.md` | agent | 22 | ADAPT | primary |
| full-stack-orchestration-security-auditor | wshobson/agents | `plugins/full-stack-orchestration/agents/security-auditor.md` | agent | 22 | ADAPT | primary |
| security-compliance-security-auditor | wshobson/agents | `plugins/security-compliance/agents/security-auditor.md` | agent | 22 | ADAPT | primary |
| security-scanning-security-auditor | wshobson/agents | `plugins/security-scanning/agents/security-auditor.md` | agent | 22 | ADAPT | primary |
| Feishu Integration Developer | msitarzewski/agency-agents | `engineering/engineering-feishu-integration-developer.md` | agent | 21 | ADAPT | primary |
| security-engineer | autohandai/awesome-sub-agents | `categories/03-infrastructure/security-engineer.md` | agent | 18 | COMPOSE | primary |
| auth-implementation-patterns | wshobson/agents | `plugins/developer-essentials/skills/auth-implementation-patterns/SKILL.md` | skill | 19 | COMPOSE | secondary |
| k8s-security-policies | wshobson/agents | `plugins/kubernetes-operations/skills/k8s-security-policies/SKILL.md` | skill | 23 | ADAPT | secondary |

### Authentication & Authorization

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Senior SecOps Engineer | msitarzewski/agency-agents | `security/security-senior-secops.md` | agent | 25 | ADAPT | primary |
| FedRAMP & RMF Compliance Engineer | msitarzewski/agency-agents | `specialized/specialized-fedramp-rmf-compliance.md` | agent | 24 | ADAPT | primary |
| auth-implementation-patterns | wshobson/agents | `plugins/developer-essentials/skills/auth-implementation-patterns/SKILL.md` | skill | 19 | COMPOSE | primary |
| Agentic Identity & Trust Architect | msitarzewski/agency-agents | `specialized/agentic-identity-trust.md` | agent | 25 | ADAPT | secondary |
| backend-api-security-backend-security-coder | wshobson/agents | `plugins/backend-api-security/agents/backend-security-coder.md` | agent | 21 | ADAPT | secondary |
| comprehensive-review-security-auditor | wshobson/agents | `plugins/comprehensive-review/agents/security-auditor.md` | agent | 22 | ADAPT | secondary |
| data-validation-suite-backend-security-coder | wshobson/agents | `plugins/data-validation-suite/agents/backend-security-coder.md` | agent | 21 | ADAPT | secondary |
| Feishu Integration Developer | msitarzewski/agency-agents | `engineering/engineering-feishu-integration-developer.md` | agent | 21 | ADAPT | secondary |
| full-stack-orchestration-security-auditor | wshobson/agents | `plugins/full-stack-orchestration/agents/security-auditor.md` | agent | 22 | ADAPT | secondary |
| Identity & Access Engineer | msitarzewski/agency-agents | `engineering/engineering-identity-access-engineer.md` | agent | 25 | ADAPT | secondary |

### Vulnerability Research

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Blockchain Security Auditor | msitarzewski/agency-agents | `security/security-blockchain-security-auditor.md` | agent | 25 | ADAPT | primary |
| firmware-analyst | wshobson/agents | `plugins/reverse-engineering/agents/firmware-analyst.md` | agent | 22 | ADAPT | primary |
| protocol-reverse-engineering | wshobson/agents | `plugins/reverse-engineering/skills/protocol-reverse-engineering/SKILL.md` | skill | 21 | ADAPT | primary |
| reverse-engineer | wshobson/agents | `plugins/reverse-engineering/agents/reverse-engineer.md` | agent | 21 | ADAPT | primary |
| anti-reversing-techniques | wshobson/agents | `plugins/reverse-engineering/skills/anti-reversing-techniques/SKILL.md` | skill | 16 | COMPOSE | primary |

### Secure Coding & Code Review

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| sast-configuration | wshobson/agents | `plugins/security-scanning/skills/sast-configuration/SKILL.md` | skill | 21 | ADAPT | primary |
| security-auditor | autohandai/awesome-sub-agents | `categories/04-quality-security/security-auditor.md` | agent | 17 | COMPOSE | primary |
| ad-security-reviewer | autohandai/awesome-sub-agents | `categories/04-quality-security/ad-security-reviewer.md` | agent | 18 | COMPOSE | secondary |
| Application Security Engineer | msitarzewski/agency-agents | `security/security-appsec-engineer.md` | agent | 26 | ADAPT | secondary |
| backend-development-security-auditor | wshobson/agents | `plugins/backend-development/agents/security-auditor.md` | agent | 18 | COMPOSE | secondary |
| graphql-architect | autohandai/awesome-sub-agents | `categories/01-core-development/graphql-architect.md` | agent | 18 | COMPOSE | secondary |
| Security Architect | msitarzewski/agency-agents | `security/security-architect.md` | agent | 26 | ADAPT | secondary |
| security-sast | wshobson/agents | `plugins/security-scanning/commands/security-sast.md` | command | 20 | COMPOSE | secondary |
| xss-scan | wshobson/agents | `plugins/frontend-mobile-security/commands/xss-scan.md` | command | 21 | ADAPT | secondary |

### Cloud & Infrastructure Security

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Cloud Security Architect | msitarzewski/agency-agents | `security/security-cloud-security-architect.md` | agent | 23 | ADAPT | primary |
| cicd-automation-deployment-engineer | wshobson/agents | `plugins/cicd-automation/agents/deployment-engineer.md` | agent | 22 | ADAPT | secondary |
| cloud-infrastructure-deployment-engineer | wshobson/agents | `plugins/cloud-infrastructure/agents/deployment-engineer.md` | agent | 22 | ADAPT | secondary |
| comprehensive-review-security-auditor | wshobson/agents | `plugins/comprehensive-review/agents/security-auditor.md` | agent | 22 | ADAPT | secondary |
| deployment-strategies-deployment-engineer | wshobson/agents | `plugins/deployment-strategies/agents/deployment-engineer.md` | agent | 22 | ADAPT | secondary |
| FedRAMP & RMF Compliance Engineer | msitarzewski/agency-agents | `specialized/specialized-fedramp-rmf-compliance.md` | agent | 24 | ADAPT | secondary |
| full-stack-orchestration-deployment-engineer | wshobson/agents | `plugins/full-stack-orchestration/agents/deployment-engineer.md` | agent | 22 | ADAPT | secondary |
| full-stack-orchestration-security-auditor | wshobson/agents | `plugins/full-stack-orchestration/agents/security-auditor.md` | agent | 22 | ADAPT | secondary |
| k8s-security-policies | wshobson/agents | `plugins/kubernetes-operations/skills/k8s-security-policies/SKILL.md` | skill | 23 | ADAPT | secondary |
| security-compliance-security-auditor | wshobson/agents | `plugins/security-compliance/agents/security-auditor.md` | agent | 22 | ADAPT | secondary |

### Cryptography Engineering

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Ad Creative Strategist | msitarzewski/agency-agents | `paid-media/paid-media-creative-strategist.md` | agent | 18 | COMPOSE | primary |

### Security Testing

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Application Security Engineer | msitarzewski/agency-agents | `security/security-appsec-engineer.md` | agent | 26 | ADAPT | secondary |
| sast-configuration | wshobson/agents | `plugins/security-scanning/skills/sast-configuration/SKILL.md` | skill | 21 | ADAPT | secondary |
| Security Architect | msitarzewski/agency-agents | `security/security-architect.md` | agent | 26 | ADAPT | secondary |
| security-sast | wshobson/agents | `plugins/security-scanning/commands/security-sast.md` | command | 20 | COMPOSE | secondary |

### Supply Chain Security

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Supply Chain Strategist | msitarzewski/agency-agents | `specialized/supply-chain-strategist.md` | agent | 23 | ADAPT | primary |
| deps-audit | wshobson/agents | `plugins/codebase-cleanup/commands/deps-audit.md` | command | 21 | ADAPT | primary |
| grounded-vault | wshobson/agents | `plugins/documentation-standards/skills/grounded-vault/SKILL.md` | skill | 19 | COMPOSE | primary |
| security-dependencies | wshobson/agents | `plugins/security-scanning/commands/security-dependencies.md` | command | 19 | COMPOSE | primary |
| signed-audit-trails-recipe | wshobson/agents | `plugins/signed-audit-trails/skills/signed-audit-trails-recipe/SKILL.md` | skill | 19 | COMPOSE | primary |
| pptx-quality-gates | wshobson/agents | `plugins/pptx-deck-creation/skills/pptx-quality-gates/SKILL.md` | skill | 17 | COMPOSE | primary |

## Deployment Engineering  (7/10 specialties with at least one source)

### Cloudflare Workers & Pages

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Persona Walkthrough Specialist | msitarzewski/agency-agents | `design/design-persona-walkthrough.md` | agent | 23 | ADAPT | primary |
| seo-cannibalization-detector | wshobson/agents | `plugins/seo-analysis-monitoring/agents/seo-cannibalization-detector.md` | agent | 18 | COMPOSE | primary |
| sales-automator | wshobson/agents | `plugins/customer-sales-automation/agents/sales-automator.md` | agent | 16 | COMPOSE | primary |
| grounded-vault | wshobson/agents | `plugins/documentation-standards/skills/grounded-vault/SKILL.md` | skill | 19 | COMPOSE | secondary |

### VPS Engineering

**NOT FOUND** — no dedicated external definition. Mentioned in passing in 4 read document(s); term-level mentions are not coverage.

### Linux & Windows Server Deployment

**NOT FOUND** — no external definition and no mention of the specialty's terms in any read document.

### Docker & Container Engineering

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| docker-expert | VoltAgent/awesome-codex-subagents | `categories/03-infrastructure/docker-expert.toml` | agent | 19 | COMPOSE | primary |
| WordPress Performance Engineer | msitarzewski/agency-agents | `engineering/engineering-wordpress-performance.md` | agent | 24 | ADAPT | secondary |

### Kubernetes Engineering

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| cicd-automation-kubernetes-architect | wshobson/agents | `plugins/cicd-automation/agents/kubernetes-architect.md` | agent | 23 | ADAPT | primary |
| cloud-infrastructure-kubernetes-architect | wshobson/agents | `plugins/cloud-infrastructure/agents/kubernetes-architect.md` | agent | 23 | ADAPT | primary |
| k8s-security-policies | wshobson/agents | `plugins/kubernetes-operations/skills/k8s-security-policies/SKILL.md` | skill | 23 | ADAPT | primary |
| kubernetes-operations-kubernetes-architect | wshobson/agents | `plugins/kubernetes-operations/agents/kubernetes-architect.md` | agent | 23 | ADAPT | primary |
| cicd-automation-devops-troubleshooter | wshobson/agents | `plugins/cicd-automation/agents/devops-troubleshooter.md` | agent | 21 | ADAPT | primary |
| distributed-debugging-devops-troubleshooter | wshobson/agents | `plugins/distributed-debugging/agents/devops-troubleshooter.md` | agent | 21 | ADAPT | primary |
| k8s-manifest-generator | wshobson/agents | `plugins/kubernetes-operations/skills/k8s-manifest-generator/SKILL.md` | skill | 21 | ADAPT | primary |
| gitops-workflow | wshobson/agents | `plugins/kubernetes-operations/skills/gitops-workflow/SKILL.md` | skill | 20 | COMPOSE | primary |
| helm-chart-scaffolding | wshobson/agents | `plugins/kubernetes-operations/skills/helm-chart-scaffolding/SKILL.md` | skill | 20 | COMPOSE | primary |
| kubernetes-specialist | autohandai/awesome-sub-agents | `categories/03-infrastructure/kubernetes-specialist.md` | agent | 20 | COMPOSE | primary |

### Serverless Deployment

**NOT FOUND** — no dedicated external definition. Mentioned in passing in 13 read document(s); term-level mentions are not coverage.

### Hosting Platforms Engineering

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Platform Engineer | msitarzewski/agency-agents | `engineering/engineering-platform-engineer.md` | agent | 24 | ADAPT | primary |
| backstage-specialist | autohandai/awesome-sub-agents | `categories/12-platform-engineering-idp/backstage-specialist.md` | agent | 18 | COMPOSE | primary |
| idp-architect | autohandai/awesome-sub-agents | `categories/12-platform-engineering-idp/idp-architect.md` | agent | 18 | COMPOSE | primary |
| API Platform Engineer | msitarzewski/agency-agents | `engineering/engineering-api-platform-engineer.md` | agent | 24 | ADAPT | secondary |
| Drupal Performance Engineer | msitarzewski/agency-agents | `engineering/engineering-drupal-performance.md` | agent | 24 | ADAPT | secondary |

### CI/CD & Release Engineering

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Jira Workflow Steward | msitarzewski/agency-agents | `project-management/project-management-jira-workflow-steward.md` | agent | 25 | ADAPT | primary |
| LLM Post-Training Engineer | msitarzewski/agency-agents | `engineering/engineering-llm-post-training-engineer.md` | agent | 25 | ADAPT | primary |
| DevOps Automator | msitarzewski/agency-agents | `engineering/engineering-devops-automator.md` | agent | 24 | ADAPT | primary |
| Git Workflow Master | msitarzewski/agency-agents | `engineering/engineering-git-workflow-master.md` | agent | 22 | ADAPT | primary |
| cicd-automation-deployment-engineer | wshobson/agents | `plugins/cicd-automation/agents/deployment-engineer.md` | agent | 22 | ADAPT | primary |
| cloud-infrastructure-deployment-engineer | wshobson/agents | `plugins/cloud-infrastructure/agents/deployment-engineer.md` | agent | 22 | ADAPT | primary |
| codebase-cleanup-test-automator | wshobson/agents | `plugins/codebase-cleanup/agents/test-automator.md` | agent | 22 | ADAPT | primary |
| deployment-strategies-deployment-engineer | wshobson/agents | `plugins/deployment-strategies/agents/deployment-engineer.md` | agent | 22 | ADAPT | primary |
| full-stack-orchestration-deployment-engineer | wshobson/agents | `plugins/full-stack-orchestration/agents/deployment-engineer.md` | agent | 22 | ADAPT | primary |
| full-stack-orchestration-test-automator | wshobson/agents | `plugins/full-stack-orchestration/agents/test-automator.md` | agent | 22 | ADAPT | primary |

### Deployment Verification

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| prod-logs-health-check | wshobson/agents | `plugins/operating-kit/agents/prod-logs-health-check.md` | agent | 19 | COMPOSE | primary |
| quantized-export | wshobson/agents | `plugins/llm-finetuning/skills/quantized-export/SKILL.md` | skill | 20 | COMPOSE | secondary |

### Rollback & Recovery Engineering

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Incident Response Commander | msitarzewski/agency-agents | `engineering/engineering-incident-response-commander.md` | agent | 27 | ADOPT | primary |
| Database Reliability Engineer | msitarzewski/agency-agents | `engineering/engineering-database-reliability-engineer.md` | agent | 24 | ADAPT | primary |
| Incident Responder | msitarzewski/agency-agents | `security/security-incident-responder.md` | agent | 24 | ADAPT | primary |
| IoT Fleet Engineer | msitarzewski/agency-agents | `engineering/engineering-iot-fleet-engineer.md` | agent | 23 | ADAPT | primary |
| database-admin | wshobson/agents | `plugins/database-migrations/agents/database-admin.md` | agent | 22 | ADAPT | primary |
| incident-response-devops-troubleshooter | wshobson/agents | `plugins/incident-response/agents/devops-troubleshooter.md` | agent | 22 | ADAPT | primary |
| application-performance-observability-engineer | wshobson/agents | `plugins/application-performance/agents/observability-engineer.md` | agent | 21 | ADAPT | primary |
| hybrid-cloud-architect | wshobson/agents | `plugins/cloud-infrastructure/agents/hybrid-cloud-architect.md` | agent | 21 | ADAPT | primary |
| incident-runbook-templates | wshobson/agents | `plugins/incident-response/skills/incident-runbook-templates/SKILL.md` | skill | 21 | ADAPT | primary |
| observability-monitoring-observability-engineer | wshobson/agents | `plugins/observability-monitoring/agents/observability-engineer.md` | agent | 21 | ADAPT | primary |

## Test Engineering  (14/18 specialties with at least one source)

### User Acceptance Testing (UAT)

**NOT FOUND** — no dedicated external definition. Mentioned in passing in 3 read document(s); term-level mentions are not coverage.

### Functional Testing

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| ui-ux-tester | autohandai/awesome-sub-agents | `categories/04-quality-security/ui-ux-tester.md` | agent | 19 | COMPOSE | primary |

### UI & UX Testing

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| ui-visual-validator | wshobson/agents | `plugins/accessibility-compliance/agents/ui-visual-validator.md` | agent | 23 | ADAPT | secondary |
| UX Researcher | msitarzewski/agency-agents | `design/design-ux-researcher.md` | agent | 25 | ADAPT | secondary |

### API Testing

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| API Tester | msitarzewski/agency-agents | `testing/testing-api-tester.md` | agent | 25 | ADAPT | primary |
| api-mock | wshobson/agents | `plugins/api-testing-observability/commands/api-mock.md` | command | 21 | ADAPT | secondary |
| api-testing-observability-api-documenter | wshobson/agents | `plugins/api-testing-observability/agents/api-documenter.md` | agent | 22 | ADAPT | secondary |

### Integration Testing

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| temporal-python-testing | wshobson/agents | `plugins/backend-development/skills/temporal-python-testing/SKILL.md` | skill | 21 | ADAPT | secondary |

### End-to-End Testing

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Test Automation Engineer | msitarzewski/agency-agents | `testing/testing-test-automation-engineer.md` | agent | 26 | ADAPT | primary |
| Model QA Specialist | msitarzewski/agency-agents | `specialized/specialized-model-qa.md` | agent | 25 | ADAPT | primary |
| Voice AI Integration Engineer | msitarzewski/agency-agents | `engineering/engineering-voice-ai-integration-engineer.md` | agent | 24 | ADAPT | primary |
| PDF Engine Architect | msitarzewski/agency-agents | `engineering/engineering-pdf-engine-architect.md` | agent | 23 | ADAPT | primary |
| Carousel Growth Engine | msitarzewski/agency-agents | `marketing/marketing-carousel-growth-engine.md` | agent | 22 | ADAPT | primary |
| Study Abroad Advisor | msitarzewski/agency-agents | `specialized/study-abroad-advisor.md` | agent | 22 | ADAPT | primary |
| e2e-testing-patterns | wshobson/agents | `plugins/developer-essentials/skills/e2e-testing-patterns/SKILL.md` | skill | 22 | ADAPT | primary |
| ml-pipeline-workflow | wshobson/agents | `plugins/machine-learning-ops/skills/ml-pipeline-workflow/SKILL.md` | skill | 21 | ADAPT | primary |
| playwright | wshobson/agents | `plugins/ship-mate/agents/playwright.md` | agent | 19 | COMPOSE | primary |
| backend-development-test-automator | wshobson/agents | `plugins/backend-development/agents/test-automator.md` | agent | 18 | COMPOSE | primary |

### Unit & Component Testing

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| javascript-testing-patterns | wshobson/agents | `plugins/javascript-typescript/skills/javascript-testing-patterns/SKILL.md` | skill | 22 | ADAPT | primary |
| pr-enhance | wshobson/agents | `plugins/comprehensive-review/commands/pr-enhance.md` | command | 22 | ADAPT | primary |
| api-mock | wshobson/agents | `plugins/api-testing-observability/commands/api-mock.md` | command | 21 | ADAPT | primary |
| temporal-python-testing | wshobson/agents | `plugins/backend-development/skills/temporal-python-testing/SKILL.md` | skill | 21 | ADAPT | primary |
| python-testing-patterns | wshobson/agents | `plugins/python-development/skills/python-testing-patterns/SKILL.md` | skill | 19 | COMPOSE | primary |
| unit-testing-debugger | wshobson/agents | `plugins/unit-testing/agents/debugger.md` | agent | 15 | COMPOSE | primary |
| unit-testing-test-automator | wshobson/agents | `plugins/unit-testing/agents/test-automator.md` | agent | 22 | ADAPT | secondary |

### Regression Testing

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| ui-visual-validator | wshobson/agents | `plugins/accessibility-compliance/agents/ui-visual-validator.md` | agent | 23 | ADAPT | secondary |

### Performance & Load Testing

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Performance Benchmarker | msitarzewski/agency-agents | `testing/testing-performance-benchmarker.md` | agent | 24 | ADAPT | primary |
| performance-testing-review-test-automator | wshobson/agents | `plugins/performance-testing-review/agents/test-automator.md` | agent | 22 | ADAPT | primary |
| application-performance-performance-engineer | wshobson/agents | `plugins/application-performance/agents/performance-engineer.md` | agent | 21 | ADAPT | primary |
| full-stack-orchestration-performance-engineer | wshobson/agents | `plugins/full-stack-orchestration/agents/performance-engineer.md` | agent | 21 | ADAPT | primary |
| observability-monitoring-performance-engineer | wshobson/agents | `plugins/observability-monitoring/agents/performance-engineer.md` | agent | 21 | ADAPT | primary |
| performance-testing-review-performance-engineer | wshobson/agents | `plugins/performance-testing-review/agents/performance-engineer.md` | agent | 21 | ADAPT | primary |
| API Tester | msitarzewski/agency-agents | `testing/testing-api-tester.md` | agent | 25 | ADAPT | secondary |

### Stress Testing

**NOT FOUND** — no dedicated external definition. Mentioned in passing in 28 read document(s); term-level mentions are not coverage.

### Compatibility Testing

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| minecraft-bukkit-pro | wshobson/agents | `plugins/game-development/agents/minecraft-bukkit-pro.md` | agent | 19 | COMPOSE | secondary |

### Security Testing

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| security-requirement-extraction | wshobson/agents | `plugins/security-scanning/skills/security-requirement-extraction/SKILL.md` | skill | 16 | COMPOSE | primary |
| Application Security Engineer | msitarzewski/agency-agents | `security/security-appsec-engineer.md` | agent | 26 | ADAPT | secondary |
| sast-configuration | wshobson/agents | `plugins/security-scanning/skills/sast-configuration/SKILL.md` | skill | 21 | ADAPT | secondary |
| Security Architect | msitarzewski/agency-agents | `security/security-architect.md` | agent | 26 | ADAPT | secondary |
| security-sast | wshobson/agents | `plugins/security-scanning/commands/security-sast.md` | command | 20 | COMPOSE | secondary |

### Reliability & Resilience Testing

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| SRE (Site Reliability Engineer) | msitarzewski/agency-agents | `engineering/engineering-sre.md` | agent | 20 | COMPOSE | primary |

### Accessibility Testing

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| accessibility-audit | wshobson/agents | `plugins/accessibility-compliance/commands/accessibility-audit.md` | command | 24 | ADAPT | secondary |
| Section 508 Accessibility Specialist | msitarzewski/agency-agents | `engineering/engineering-section-508-specialist.md` | agent | 27 | ADOPT | secondary |
| wcag-audit-patterns | wshobson/agents | `plugins/accessibility-compliance/skills/wcag-audit-patterns/SKILL.md` | skill | 18 | COMPOSE | secondary |

### Automation & Test Framework Engineering

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| test-automator | VoltAgent/awesome-codex-subagents | `categories/04-quality-security/test-automator.toml` | agent | 17 | COMPOSE | primary |
| codebase-cleanup-test-automator | wshobson/agents | `plugins/codebase-cleanup/agents/test-automator.md` | agent | 22 | ADAPT | secondary |
| full-stack-orchestration-test-automator | wshobson/agents | `plugins/full-stack-orchestration/agents/test-automator.md` | agent | 22 | ADAPT | secondary |
| javascript-testing-patterns | wshobson/agents | `plugins/javascript-typescript/skills/javascript-testing-patterns/SKILL.md` | skill | 22 | ADAPT | secondary |
| performance-testing-review-test-automator | wshobson/agents | `plugins/performance-testing-review/agents/test-automator.md` | agent | 22 | ADAPT | secondary |
| playwright | wshobson/agents | `plugins/ship-mate/agents/playwright.md` | agent | 19 | COMPOSE | secondary |
| Test Automation Engineer | msitarzewski/agency-agents | `testing/testing-test-automation-engineer.md` | agent | 26 | ADAPT | secondary |
| unit-testing-test-automator | wshobson/agents | `plugins/unit-testing/agents/test-automator.md` | agent | 22 | ADAPT | secondary |

### Test Data & Scenario Engineering

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Test Automation Engineer | msitarzewski/agency-agents | `testing/testing-test-automation-engineer.md` | agent | 26 | ADAPT | secondary |

### Exploratory Testing

**NOT FOUND** — no dedicated external definition. Mentioned in passing in 4 read document(s); term-level mentions are not coverage.

### Acceptance & Release Validation

**NOT FOUND** — no dedicated external definition. Mentioned in passing in 24 read document(s); term-level mentions are not coverage.

## Software Quality Engineering  (7/8 specialties with at least one source)

### Quality Standards

**NOT FOUND** — no dedicated external definition. Mentioned in passing in 5 read document(s); term-level mentions are not coverage.

### Code Quality Analysis

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Rust Refactoring Specialist | msitarzewski/agency-agents | `engineering/engineering-rust-refactoring-specialist.md` | agent | 26 | ADAPT | primary |
| Operations Manager | msitarzewski/agency-agents | `specialized/operations-manager.md` | agent | 25 | ADAPT | primary |
| code-documentation-code-reviewer | wshobson/agents | `plugins/code-documentation/agents/code-reviewer.md` | agent | 24 | ADAPT | primary |
| code-refactoring-code-reviewer | wshobson/agents | `plugins/code-refactoring/agents/code-reviewer.md` | agent | 24 | ADAPT | primary |
| codebase-cleanup-code-reviewer | wshobson/agents | `plugins/codebase-cleanup/agents/code-reviewer.md` | agent | 24 | ADAPT | primary |
| comprehensive-review-code-reviewer | wshobson/agents | `plugins/comprehensive-review/agents/code-reviewer.md` | agent | 24 | ADAPT | primary |
| git-pr-workflows-code-reviewer | wshobson/agents | `plugins/git-pr-workflows/agents/code-reviewer.md` | agent | 24 | ADAPT | primary |
| tdd-workflows-code-reviewer | wshobson/agents | `plugins/tdd-workflows/agents/code-reviewer.md` | agent | 24 | ADAPT | primary |
| Minimal Change Engineer | msitarzewski/agency-agents | `engineering/engineering-minimal-change-engineer.md` | agent | 23 | ADAPT | primary |
| ai-review | wshobson/agents | `plugins/performance-testing-review/commands/ai-review.md` | command | 22 | ADAPT | primary |

### Static Analysis

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| binary-analysis-patterns | wshobson/agents | `plugins/reverse-engineering/skills/binary-analysis-patterns/SKILL.md` | skill | 19 | COMPOSE | primary |
| python-type-safety | wshobson/agents | `plugins/python-development/skills/python-type-safety/SKILL.md` | skill | 19 | COMPOSE | primary |
| ai-review | wshobson/agents | `plugins/performance-testing-review/commands/ai-review.md` | command | 22 | ADAPT | secondary |
| codebase-cleanup-code-reviewer | wshobson/agents | `plugins/codebase-cleanup/agents/code-reviewer.md` | agent | 24 | ADAPT | secondary |
| code-documentation-code-reviewer | wshobson/agents | `plugins/code-documentation/agents/code-reviewer.md` | agent | 24 | ADAPT | secondary |
| code-refactoring-code-reviewer | wshobson/agents | `plugins/code-refactoring/agents/code-reviewer.md` | agent | 24 | ADAPT | secondary |
| comprehensive-review-code-reviewer | wshobson/agents | `plugins/comprehensive-review/agents/code-reviewer.md` | agent | 24 | ADAPT | secondary |
| git-pr-workflows-code-reviewer | wshobson/agents | `plugins/git-pr-workflows/agents/code-reviewer.md` | agent | 24 | ADAPT | secondary |
| shellcheck-configuration | wshobson/agents | `plugins/shell-scripting/skills/shellcheck-configuration/SKILL.md` | skill | 17 | COMPOSE | secondary |
| tdd-workflows-code-reviewer | wshobson/agents | `plugins/tdd-workflows/agents/code-reviewer.md` | agent | 24 | ADAPT | secondary |

### Technical Debt Assessment

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| tech-debt | wshobson/agents | `plugins/code-refactoring/commands/tech-debt.md` | command | 22 | ADAPT | primary |
| dependency-management-legacy-modernizer | wshobson/agents | `plugins/dependency-management/agents/legacy-modernizer.md` | agent | 16 | COMPOSE | primary |
| framework-migration-legacy-modernizer | wshobson/agents | `plugins/framework-migration/agents/legacy-modernizer.md` | agent | 16 | COMPOSE | primary |
| code-refactoring-legacy-modernizer | wshobson/agents | `plugins/code-refactoring/agents/legacy-modernizer.md` | agent | 17 | COMPOSE | secondary |

### Maintainability Assessment

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| refactor-clean | wshobson/agents | `plugins/code-refactoring/commands/refactor-clean.md` | command | 23 | ADAPT | primary |
| Automation Governance Architect | msitarzewski/agency-agents | `specialized/automation-governance-architect.md` | agent | 22 | ADAPT | primary |
| Code Reviewer | msitarzewski/agency-agents | `engineering/engineering-code-reviewer.md` | agent | 20 | COMPOSE | primary |
| architect-reviewer | autohandai/awesome-sub-agents | `categories/04-quality-security/architect-reviewer.md` | agent | 19 | COMPOSE | primary |
| comprehensive-review-architect-review | wshobson/agents | `plugins/comprehensive-review/agents/architect-review.md` | agent | 20 | COMPOSE | secondary |
| framework-migration-architect-review | wshobson/agents | `plugins/framework-migration/agents/architect-review.md` | agent | 20 | COMPOSE | secondary |
| python-design-patterns | wshobson/agents | `plugins/python-development/skills/python-design-patterns/SKILL.md` | skill | 19 | COMPOSE | secondary |
| refactoring-specialist | autohandai/awesome-sub-agents | `categories/06-developer-experience/refactoring-specialist.md` | agent | 20 | COMPOSE | secondary |

### Quality Metrics

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Test Results Analyzer | msitarzewski/agency-agents | `testing/testing-test-results-analyzer.md` | agent | 24 | ADAPT | primary |
| search-specialist | wshobson/agents | `plugins/content-marketing/agents/search-specialist.md` | agent | 17 | COMPOSE | primary |

### Architecture Quality Review

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| llm-architect | autohandai/awesome-sub-agents | `categories/05-data-ai/llm-architect.md` | agent | 19 | COMPOSE | primary |
| cloud-architect | autohandai/awesome-sub-agents | `categories/03-infrastructure/cloud-architect.md` | agent | 17 | COMPOSE | primary |
| threat-modeling-expert | wshobson/agents | `plugins/security-scanning/agents/threat-modeling-expert.md` | agent | 16 | COMPOSE | primary |
| design-review | wshobson/agents | `plugins/ui-design/commands/design-review.md` | command | 21 | ADAPT | secondary |

### Software Quality Governance

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Retail Customer Returns | msitarzewski/agency-agents | `specialized/retail-customer-returns.md` | agent | 24 | ADAPT | primary |
| audit-chain | wshobson/agents | `plugins/protect-mcp/commands/audit-chain.md` | command | 17 | COMPOSE | primary |
| protect-mcp-setup | wshobson/agents | `plugins/protect-mcp/skills/protect-mcp-setup/SKILL.md` | skill | 17 | COMPOSE | primary |
| event-sourcing-architect | wshobson/agents | `plugins/backend-development/agents/event-sourcing-architect.md` | agent | 20 | COMPOSE | secondary |

## Architecture Engineering  (16/23 specialties with at least one source)

### Microservices Architecture

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| java-pro | wshobson/agents | `plugins/jvm-languages/agents/java-pro.md` | agent | 20 | COMPOSE | primary |
| api-scaffolding-backend-architect | wshobson/agents | `plugins/api-scaffolding/agents/backend-architect.md` | agent | 23 | ADAPT | secondary |
| backend-api-security-backend-architect | wshobson/agents | `plugins/backend-api-security/agents/backend-architect.md` | agent | 23 | ADAPT | secondary |
| Backend Architect | msitarzewski/agency-agents | `integrations/mcp-memory/backend-architect-with-memory.md` | agent | 24 | ADAPT | secondary |
| backend-development-backend-architect | wshobson/agents | `plugins/backend-development/agents/backend-architect.md` | agent | 23 | ADAPT | secondary |
| cicd-automation-cloud-architect | wshobson/agents | `plugins/cicd-automation/agents/cloud-architect.md` | agent | 21 | ADAPT | secondary |
| cloud-infrastructure-cloud-architect | wshobson/agents | `plugins/cloud-infrastructure/agents/cloud-architect.md` | agent | 21 | ADAPT | secondary |
| cloud-infrastructure-network-engineer | wshobson/agents | `plugins/cloud-infrastructure/agents/network-engineer.md` | agent | 21 | ADAPT | secondary |
| comprehensive-review-architect-review | wshobson/agents | `plugins/comprehensive-review/agents/architect-review.md` | agent | 20 | COMPOSE | secondary |
| database-cloud-optimization-backend-architect | wshobson/agents | `plugins/database-cloud-optimization/agents/backend-architect.md` | agent | 23 | ADAPT | secondary |

### Modular Architecture

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| python-design-patterns | wshobson/agents | `plugins/python-development/skills/python-design-patterns/SKILL.md` | skill | 19 | COMPOSE | secondary |

### Monolithic & Modular Monolith Architecture

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| legacy-modernize | wshobson/agents | `plugins/framework-migration/commands/legacy-modernize.md` | command | 19 | COMPOSE | primary |
| architecture-patterns | wshobson/agents | `plugins/backend-development/skills/architecture-patterns/SKILL.md` | skill | 18 | COMPOSE | secondary |
| python-design-patterns | wshobson/agents | `plugins/python-development/skills/python-design-patterns/SKILL.md` | skill | 19 | COMPOSE | secondary |

### Distributed Systems Architecture

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Unreal Multiplayer Architect | msitarzewski/agency-agents | `game-development/unreal-engine/unreal-multiplayer-architect.md` | agent | 22 | ADAPT | primary |
| Godot Multiplayer Engineer | msitarzewski/agency-agents | `game-development/godot/godot-multiplayer-engineer.md` | agent | 21 | ADAPT | primary |
| Database Reliability Engineer | msitarzewski/agency-agents | `engineering/engineering-database-reliability-engineer.md` | agent | 24 | ADAPT | secondary |
| incident-runbook-templates | wshobson/agents | `plugins/incident-response/skills/incident-runbook-templates/SKILL.md` | skill | 21 | ADAPT | secondary |
| Model QA Specialist | msitarzewski/agency-agents | `specialized/specialized-model-qa.md` | agent | 25 | ADAPT | secondary |

### Event-Driven Architecture

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| minecraft-bukkit-pro | wshobson/agents | `plugins/game-development/agents/minecraft-bukkit-pro.md` | agent | 19 | COMPOSE | primary |
| event-sourcing-architect | wshobson/agents | `plugins/backend-development/agents/event-sourcing-architect.md` | agent | 20 | COMPOSE | secondary |
| python-background-jobs | wshobson/agents | `plugins/python-development/skills/python-background-jobs/SKILL.md` | skill | 19 | COMPOSE | secondary |

### Serverless Architecture

**NOT FOUND** — no dedicated external definition. Mentioned in passing in 2 read document(s); term-level mentions are not coverage.

### Cloud-Native Architecture

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Salesforce Architect | msitarzewski/agency-agents | `specialized/specialized-salesforce-architect.md` | agent | 24 | ADAPT | primary |
| data-engineer | wshobson/agents | `plugins/data-engineering/agents/data-engineer.md` | agent | 21 | ADAPT | primary |
| multi-cloud-architecture | wshobson/agents | `plugins/cloud-infrastructure/skills/multi-cloud-architecture/SKILL.md` | skill | 20 | COMPOSE | primary |
| azure-databricks-platform-architect | VoltAgent/awesome-codex-subagents | `categories/05-data-ai/azure-databricks-platform-architect.toml` | agent | 16 | COMPOSE | secondary |
| cicd-automation-cloud-architect | wshobson/agents | `plugins/cicd-automation/agents/cloud-architect.md` | agent | 21 | ADAPT | secondary |
| cicd-automation-terraform-specialist | wshobson/agents | `plugins/cicd-automation/agents/terraform-specialist.md` | agent | 22 | ADAPT | secondary |
| cloud-architect | autohandai/awesome-sub-agents | `categories/03-infrastructure/cloud-architect.md` | agent | 17 | COMPOSE | secondary |
| cloud-infrastructure-cloud-architect | wshobson/agents | `plugins/cloud-infrastructure/agents/cloud-architect.md` | agent | 21 | ADAPT | secondary |
| cloud-infrastructure-terraform-specialist | wshobson/agents | `plugins/cloud-infrastructure/agents/terraform-specialist.md` | agent | 22 | ADAPT | secondary |
| Cloud Security Architect | msitarzewski/agency-agents | `security/security-cloud-security-architect.md` | agent | 23 | ADAPT | secondary |

### Edge Architecture

**NOT FOUND** — no external definition and no mention of the specialty's terms in any read document.

### Microkernel & Plugin Architecture

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| minecraft-bukkit-pro | wshobson/agents | `plugins/game-development/agents/minecraft-bukkit-pro.md` | agent | 19 | COMPOSE | secondary |

### Hexagonal Architecture

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| architecture-patterns | wshobson/agents | `plugins/backend-development/skills/architecture-patterns/SKILL.md` | skill | 18 | COMPOSE | secondary |

### Clean Architecture

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| architecture-patterns | wshobson/agents | `plugins/backend-development/skills/architecture-patterns/SKILL.md` | skill | 18 | COMPOSE | secondary |
| comprehensive-review-architect-review | wshobson/agents | `plugins/comprehensive-review/agents/architect-review.md` | agent | 20 | COMPOSE | secondary |
| framework-migration-architect-review | wshobson/agents | `plugins/framework-migration/agents/architect-review.md` | agent | 20 | COMPOSE | secondary |

### Layered Architecture

**NOT FOUND** — no dedicated external definition. Mentioned in passing in 15 read document(s); term-level mentions are not coverage.

### Service-Oriented Architecture (SOA)

**NOT FOUND** — no dedicated external definition. Mentioned in passing in 1 read document(s); term-level mentions are not coverage.

### Data Architecture

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Salesforce Architect | msitarzewski/agency-agents | `specialized/specialized-salesforce-architect.md` | agent | 24 | ADAPT | secondary |

### Database Architecture

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Backend Architect | msitarzewski/agency-agents | `integrations/mcp-memory/backend-architect-with-memory.md` | agent | 24 | ADAPT | secondary |
| database-cloud-optimization-database-architect | wshobson/agents | `plugins/database-cloud-optimization/agents/database-architect.md` | agent | 23 | ADAPT | secondary |
| database-design-database-architect | wshobson/agents | `plugins/database-design/agents/database-architect.md` | agent | 23 | ADAPT | secondary |

### AI & Cognitive Architecture

**NOT FOUND** — no dedicated external definition. Mentioned in passing in 1 read document(s); term-level mentions are not coverage.

### Agentic & Multi-Agent Architecture

**NOT FOUND** — no dedicated external definition. Mentioned in passing in 6 read document(s); term-level mentions are not coverage.

### Network & Infrastructure Architecture

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| azure-databricks-platform-architect | VoltAgent/awesome-codex-subagents | `categories/05-data-ai/azure-databricks-platform-architect.toml` | agent | 16 | COMPOSE | secondary |
| idp-architect | autohandai/awesome-sub-agents | `categories/12-platform-engineering-idp/idp-architect.md` | agent | 18 | COMPOSE | secondary |

### Security Architecture

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| threat-modeling-expert | wshobson/agents | `plugins/security-scanning/agents/threat-modeling-expert.md` | agent | 16 | COMPOSE | secondary |

### Enterprise Architecture

**NOT FOUND** — no dedicated external definition. Mentioned in passing in 4 read document(s); term-level mentions are not coverage.

### High-Availability & Resilient Architecture

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| database-admin | wshobson/agents | `plugins/database-migrations/agents/database-admin.md` | agent | 22 | ADAPT | secondary |
| Database Reliability Engineer | msitarzewski/agency-agents | `engineering/engineering-database-reliability-engineer.md` | agent | 24 | ADAPT | secondary |

### Scalable Systems Architecture

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Operations Manager | msitarzewski/agency-agents | `specialized/operations-manager.md` | agent | 25 | ADAPT | secondary |

### Real-Time Systems Architecture

| Agent / asset | Repository | Path | Kind | Score | Bucket | Primary? |
|---|---|---|---|---|---|---|
| Video Streaming Engineer | msitarzewski/agency-agents | `engineering/engineering-video-streaming-engineer.md` | agent | 25 | ADAPT | primary |
| Realtime Collaboration Engineer | msitarzewski/agency-agents | `engineering/engineering-realtime-collaboration-engineer.md` | agent | 23 | ADAPT | primary |
