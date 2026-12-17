# 04 — Skills & Tools Catalog

Skills (agent-invocable procedures) discovered with their repository and path, grouped by the specialty they best serve; then the tool inventory from `yeaight7/awesome-ai-devtools` (400 entries) and the MCP/tool-named agents found in the agent repositories.

Totals: **185 SKILL.md files** read in full from 5 repositories, plus **1682 SKILL.md paths** in 9 metadata-tier repositories, plus **400 tool catalog entries**.

## 4.1 Skills by specialty

| Specialty | Skill | Repository | Path | Score | Bucket |
|---|---|---|---|---|---|
| TCP/IP & Network Protocols | connectivity-triage | wshobson/agents | `plugins/incident-response/skills/connectivity-triage/SKILL.md` | 20 | COMPOSE |
| Routing & Switching | design-system-patterns | wshobson/agents | `plugins/ui-design/skills/design-system-patterns/SKILL.md` | 22 | ADAPT |
| Distributed Networking | istio-traffic-management | wshobson/agents | `plugins/cloud-infrastructure/skills/istio-traffic-management/SKILL.md` | 18 | COMPOSE |
| Distributed Networking | linkerd-patterns | wshobson/agents | `plugins/cloud-infrastructure/skills/linkerd-patterns/SKILL.md` | 18 | COMPOSE |
| Distributed Networking | service-mesh-observability | wshobson/agents | `plugins/cloud-infrastructure/skills/service-mesh-observability/SKILL.md` | 17 | COMPOSE |
| Network Monitoring & Observability | protocol-reverse-engineering | wshobson/agents | `plugins/reverse-engineering/skills/protocol-reverse-engineering/SKILL.md` | 21 | ADAPT |
| Network Security | hybrid-cloud-networking | wshobson/agents | `plugins/cloud-infrastructure/skills/hybrid-cloud-networking/SKILL.md` | 19 | COMPOSE |
| Shell & Command-line Tooling | bats-testing-patterns | wshobson/agents | `plugins/shell-scripting/skills/bats-testing-patterns/SKILL.md` | 20 | COMPOSE |
| Shell & Command-line Tooling | bash-defensive-patterns | wshobson/agents | `plugins/shell-scripting/skills/bash-defensive-patterns/SKILL.md` | 17 | COMPOSE |
| Shell & Command-line Tooling | shellcheck-configuration | wshobson/agents | `plugins/shell-scripting/skills/shellcheck-configuration/SKILL.md` | 17 | COMPOSE |
| System Administration & Automation | python-configuration | wshobson/agents | `plugins/python-development/skills/python-configuration/SKILL.md` | 18 | COMPOSE |
| RAG & Knowledge Engineering | recsys-pipeline-architect | wshobson/agents | `plugins/machine-learning-ops/skills/recsys-pipeline-architect/SKILL.md` | 21 | ADAPT |
| RAG & Knowledge Engineering | rag-implementation | wshobson/agents | `plugins/llm-application-dev/skills/rag-implementation/SKILL.md` | 20 | COMPOSE |
| RAG & Knowledge Engineering | embedding-strategies | wshobson/agents | `plugins/llm-application-dev/skills/embedding-strategies/SKILL.md` | 18 | COMPOSE |
| RAG & Knowledge Engineering | hybrid-search-implementation | wshobson/agents | `plugins/llm-application-dev/skills/hybrid-search-implementation/SKILL.md` | 18 | COMPOSE |
| RAG & Knowledge Engineering | similarity-search-patterns | wshobson/agents | `plugins/llm-application-dev/skills/similarity-search-patterns/SKILL.md` | 17 | COMPOSE |
| RAG & Knowledge Engineering | finetuning-method-selection | wshobson/agents | `plugins/llm-finetuning/skills/finetuning-method-selection/SKILL.md` | 21 | ADAPT |
| Fine-tuning & Model Training | finetuning-method-selection | wshobson/agents | `plugins/llm-finetuning/skills/finetuning-method-selection/SKILL.md` | 21 | ADAPT |
| Fine-tuning & Model Training | lora-qlora-recipes | wshobson/agents | `plugins/llm-finetuning/skills/lora-qlora-recipes/SKILL.md` | 21 | ADAPT |
| Fine-tuning & Model Training | eval-harness-first | wshobson/agents | `plugins/llm-finetuning/skills/eval-harness-first/SKILL.md` | 20 | COMPOSE |
| Fine-tuning & Model Training | vision-sft | wshobson/agents | `plugins/llm-finetuning/skills/vision-sft/SKILL.md` | 19 | COMPOSE |
| Fine-tuning & Model Training | dataset-curation | wshobson/agents | `plugins/llm-finetuning/skills/dataset-curation/SKILL.md` | 21 | ADAPT |
| Fine-tuning & Model Training | quantized-export | wshobson/agents | `plugins/llm-finetuning/skills/quantized-export/SKILL.md` | 20 | COMPOSE |
| Agentic AI & Cognitive Systems | prompt-engineering-patterns | wshobson/agents | `plugins/llm-application-dev/skills/prompt-engineering-patterns/SKILL.md` | 21 | ADAPT |
| Agentic AI & Cognitive Systems | parallel-feature-development | wshobson/agents | `plugins/agent-teams/skills/parallel-feature-development/SKILL.md` | 19 | COMPOSE |
| Agentic AI & Cognitive Systems | task-coordination-strategies | wshobson/agents | `plugins/agent-teams/skills/task-coordination-strategies/SKILL.md` | 18 | COMPOSE |
| AI Infrastructure & Inference | quantized-export | wshobson/agents | `plugins/llm-finetuning/skills/quantized-export/SKILL.md` | 20 | COMPOSE |
| AI Infrastructure & Inference | spark-environment-setup | wshobson/agents | `plugins/dgx-spark-ops/skills/spark-environment-setup/SKILL.md` | 19 | COMPOSE |
| AI Infrastructure & Inference | vector-index-tuning | wshobson/agents | `plugins/llm-application-dev/skills/vector-index-tuning/SKILL.md` | 17 | COMPOSE |
| AI Evaluation & Alignment | llm-evaluation | wshobson/agents | `plugins/llm-application-dev/skills/llm-evaluation/SKILL.md` | 18 | COMPOSE |
| AI Data Engineering | dataset-curation | wshobson/agents | `plugins/llm-finetuning/skills/dataset-curation/SKILL.md` | 21 | ADAPT |
| AI Data Engineering | trace-to-training-data | wshobson/agents | `plugins/llm-finetuning/skills/trace-to-training-data/SKILL.md` | 21 | ADAPT |
| API Engineering | api-design-principles | wshobson/agents | `plugins/backend-development/skills/api-design-principles/SKILL.md` | 21 | ADAPT |
| API Engineering | python-project-structure | wshobson/agents | `plugins/python-development/skills/python-project-structure/SKILL.md` | 19 | COMPOSE |
| API Engineering | openapi-spec-generation | wshobson/agents | `plugins/documentation-generation/skills/openapi-spec-generation/SKILL.md` | 18 | COMPOSE |
| API Engineering | nodejs-backend-patterns | wshobson/agents | `plugins/javascript-typescript/skills/nodejs-backend-patterns/SKILL.md` | 16 | COMPOSE |
| Microservices Architecture | workflow-orchestration-patterns | wshobson/agents | `plugins/backend-development/skills/workflow-orchestration-patterns/SKILL.md` | 19 | COMPOSE |
| Microservices Architecture | architecture-patterns | wshobson/agents | `plugins/backend-development/skills/architecture-patterns/SKILL.md` | 18 | COMPOSE |
| Microservices Architecture | distributed-tracing | wshobson/agents | `plugins/observability-monitoring/skills/distributed-tracing/SKILL.md` | 17 | COMPOSE |
| Microservices Architecture | microservices-patterns | wshobson/agents | `plugins/backend-development/skills/microservices-patterns/SKILL.md` | 17 | COMPOSE |
| Microservices Architecture | saga-orchestration | wshobson/agents | `plugins/backend-development/skills/saga-orchestration/SKILL.md` | 17 | COMPOSE |
| Microservices Architecture | istio-traffic-management | wshobson/agents | `plugins/cloud-infrastructure/skills/istio-traffic-management/SKILL.md` | 18 | COMPOSE |
| Distributed Systems & Event-driven Architecture | python-background-jobs | wshobson/agents | `plugins/python-development/skills/python-background-jobs/SKILL.md` | 19 | COMPOSE |
| Distributed Systems & Event-driven Architecture | event-store-design | wshobson/agents | `plugins/backend-development/skills/event-store-design/SKILL.md` | 18 | COMPOSE |
| Distributed Systems & Event-driven Architecture | cqrs-implementation | wshobson/agents | `plugins/backend-development/skills/cqrs-implementation/SKILL.md` | 17 | COMPOSE |
| Distributed Systems & Event-driven Architecture | projection-patterns | wshobson/agents | `plugins/backend-development/skills/projection-patterns/SKILL.md` | 16 | COMPOSE |
| Distributed Systems & Event-driven Architecture | microservices-patterns | wshobson/agents | `plugins/backend-development/skills/microservices-patterns/SKILL.md` | 17 | COMPOSE |
| Distributed Systems & Event-driven Architecture | saga-orchestration | wshobson/agents | `plugins/backend-development/skills/saga-orchestration/SKILL.md` | 17 | COMPOSE |
| Database Optimization & Query Engineering | sql-optimization-patterns | wshobson/agents | `plugins/developer-essentials/skills/sql-optimization-patterns/SKILL.md` | 20 | COMPOSE |
| Database Optimization & Query Engineering | vector-index-tuning | wshobson/agents | `plugins/llm-application-dev/skills/vector-index-tuning/SKILL.md` | 17 | COMPOSE |
| Cloud Backend & Serverless | cost-optimization | wshobson/agents | `plugins/cloud-infrastructure/skills/cost-optimization/SKILL.md` | 19 | COMPOSE |
| Caching & Concurrency | dotnet-backend-patterns | wshobson/agents | `plugins/dotnet-contribution/skills/dotnet-backend-patterns/SKILL.md` | 20 | COMPOSE |
| Caching & Concurrency | turborepo-caching | wshobson/agents | `plugins/developer-essentials/skills/turborepo-caching/SKILL.md` | 20 | COMPOSE |
| Caching & Concurrency | go-concurrency-patterns | wshobson/agents | `plugins/systems-programming/skills/go-concurrency-patterns/SKILL.md` | 17 | COMPOSE |
| Caching & Concurrency | spark-optimization | wshobson/agents | `plugins/data-engineering/skills/spark-optimization/SKILL.md` | 17 | COMPOSE |
| Caching & Concurrency | nx-workspace-patterns | wshobson/agents | `plugins/developer-essentials/skills/nx-workspace-patterns/SKILL.md` | 16 | COMPOSE |
| Caching & Concurrency | gitlab-ci-patterns | wshobson/agents | `plugins/cicd-automation/skills/gitlab-ci-patterns/SKILL.md` | 22 | ADAPT |
| Backend Performance Engineering | debugging-strategies | wshobson/agents | `plugins/developer-essentials/skills/debugging-strategies/SKILL.md` | 19 | COMPOSE |
| Backend Performance Engineering | kpi-dashboard-design | wshobson/agents | `plugins/business-analytics/skills/kpi-dashboard-design/SKILL.md` | 17 | COMPOSE |
| Web Frontend Engineering | web-component-design | wshobson/agents | `plugins/ui-design/skills/web-component-design/SKILL.md` | 21 | ADAPT |
| Web Frontend Engineering | react-state-management | wshobson/agents | `plugins/frontend-mobile-development/skills/react-state-management/SKILL.md` | 19 | COMPOSE |
| Web Frontend Engineering | nextjs-app-router-patterns | wshobson/agents | `plugins/frontend-mobile-development/skills/nextjs-app-router-patterns/SKILL.md` | 18 | COMPOSE |
| Web Frontend Engineering | react-modernization | wshobson/agents | `plugins/framework-migration/skills/react-modernization/SKILL.md` | 18 | COMPOSE |
| Web Frontend Engineering | react-native-architecture | wshobson/agents | `plugins/frontend-mobile-development/skills/react-native-architecture/SKILL.md` | 19 | COMPOSE |
| Web Frontend Engineering | react-native-design | wshobson/agents | `plugins/ui-design/skills/react-native-design/SKILL.md` | 18 | COMPOSE |
| Mobile Application Engineering | mobile-ios-design | wshobson/agents | `plugins/ui-design/skills/mobile-ios-design/SKILL.md` | 20 | COMPOSE |
| Mobile Application Engineering | react-native-architecture | wshobson/agents | `plugins/frontend-mobile-development/skills/react-native-architecture/SKILL.md` | 19 | COMPOSE |
| Mobile Application Engineering | mobile-android-design | wshobson/agents | `plugins/ui-design/skills/mobile-android-design/SKILL.md` | 18 | COMPOSE |
| Mobile Application Engineering | react-native-design | wshobson/agents | `plugins/ui-design/skills/react-native-design/SKILL.md` | 18 | COMPOSE |
| UI/UX & Interaction Engineering | interaction-design | wshobson/agents | `plugins/ui-design/skills/interaction-design/SKILL.md` | 20 | COMPOSE |
| Design Systems & Component Engineering | design-system-patterns | wshobson/agents | `plugins/ui-design/skills/design-system-patterns/SKILL.md` | 22 | ADAPT |
| Design Systems & Component Engineering | visual-design-foundations | wshobson/agents | `plugins/ui-design/skills/visual-design-foundations/SKILL.md` | 20 | COMPOSE |
| Design Systems & Component Engineering | tailwind-design-system | wshobson/agents | `plugins/frontend-mobile-development/skills/tailwind-design-system/SKILL.md` | 19 | COMPOSE |
| JavaScript & Web Platform Engineering | modern-javascript-patterns | wshobson/agents | `plugins/javascript-typescript/skills/modern-javascript-patterns/SKILL.md` | 16 | COMPOSE |
| JavaScript & Web Platform Engineering | javascript-testing-patterns | wshobson/agents | `plugins/javascript-typescript/skills/javascript-testing-patterns/SKILL.md` | 22 | ADAPT |
| Frontend Quality & Accessibility | screen-reader-testing | wshobson/agents | `plugins/accessibility-compliance/skills/screen-reader-testing/SKILL.md` | 20 | COMPOSE |
| Frontend Quality & Accessibility | accessibility-compliance | wshobson/agents | `plugins/ui-design/skills/accessibility-compliance/SKILL.md` | 18 | COMPOSE |
| Frontend Quality & Accessibility | wcag-audit-patterns | wshobson/agents | `plugins/accessibility-compliance/skills/wcag-audit-patterns/SKILL.md` | 18 | COMPOSE |
| Frontend Quality & Accessibility | pptx-quality-gates | wshobson/agents | `plugins/pptx-deck-creation/skills/pptx-quality-gates/SKILL.md` | 17 | COMPOSE |
| Application Security | gdpr-data-handling | wshobson/agents | `plugins/hr-legal-compliance/skills/gdpr-data-handling/SKILL.md` | 18 | COMPOSE |
| Application Security | python-error-handling | wshobson/agents | `plugins/python-development/skills/python-error-handling/SKILL.md` | 18 | COMPOSE |
| Application Security | sast-configuration | wshobson/agents | `plugins/security-scanning/skills/sast-configuration/SKILL.md` | 21 | ADAPT |
| Identity & Access Management | auth-implementation-patterns | wshobson/agents | `plugins/developer-essentials/skills/auth-implementation-patterns/SKILL.md` | 19 | COMPOSE |
| Identity & Access Management | k8s-security-policies | wshobson/agents | `plugins/kubernetes-operations/skills/k8s-security-policies/SKILL.md` | 23 | ADAPT |
| Authentication & Authorization | auth-implementation-patterns | wshobson/agents | `plugins/developer-essentials/skills/auth-implementation-patterns/SKILL.md` | 19 | COMPOSE |
| Authentication & Authorization | nodejs-backend-patterns | wshobson/agents | `plugins/javascript-typescript/skills/nodejs-backend-patterns/SKILL.md` | 16 | COMPOSE |
| Vulnerability Research | protocol-reverse-engineering | wshobson/agents | `plugins/reverse-engineering/skills/protocol-reverse-engineering/SKILL.md` | 21 | ADAPT |
| Vulnerability Research | anti-reversing-techniques | wshobson/agents | `plugins/reverse-engineering/skills/anti-reversing-techniques/SKILL.md` | 16 | COMPOSE |
| Secure Coding & Code Review | sast-configuration | wshobson/agents | `plugins/security-scanning/skills/sast-configuration/SKILL.md` | 21 | ADAPT |
| Cloud & Infrastructure Security | k8s-security-policies | wshobson/agents | `plugins/kubernetes-operations/skills/k8s-security-policies/SKILL.md` | 23 | ADAPT |
| Security Testing | sast-configuration | wshobson/agents | `plugins/security-scanning/skills/sast-configuration/SKILL.md` | 21 | ADAPT |
| Supply Chain Security | grounded-vault | wshobson/agents | `plugins/documentation-standards/skills/grounded-vault/SKILL.md` | 19 | COMPOSE |
| Supply Chain Security | signed-audit-trails-recipe | wshobson/agents | `plugins/signed-audit-trails/skills/signed-audit-trails-recipe/SKILL.md` | 19 | COMPOSE |
| Supply Chain Security | pptx-quality-gates | wshobson/agents | `plugins/pptx-deck-creation/skills/pptx-quality-gates/SKILL.md` | 17 | COMPOSE |
| Cloudflare Workers & Pages | grounded-vault | wshobson/agents | `plugins/documentation-standards/skills/grounded-vault/SKILL.md` | 19 | COMPOSE |
| Kubernetes Engineering | k8s-security-policies | wshobson/agents | `plugins/kubernetes-operations/skills/k8s-security-policies/SKILL.md` | 23 | ADAPT |
| Kubernetes Engineering | k8s-manifest-generator | wshobson/agents | `plugins/kubernetes-operations/skills/k8s-manifest-generator/SKILL.md` | 21 | ADAPT |
| Kubernetes Engineering | gitops-workflow | wshobson/agents | `plugins/kubernetes-operations/skills/gitops-workflow/SKILL.md` | 20 | COMPOSE |
| Kubernetes Engineering | helm-chart-scaffolding | wshobson/agents | `plugins/kubernetes-operations/skills/helm-chart-scaffolding/SKILL.md` | 20 | COMPOSE |
| CI/CD & Release Engineering | gitlab-ci-patterns | wshobson/agents | `plugins/cicd-automation/skills/gitlab-ci-patterns/SKILL.md` | 22 | ADAPT |
| CI/CD & Release Engineering | github-actions-templates | wshobson/agents | `plugins/cicd-automation/skills/github-actions-templates/SKILL.md` | 21 | ADAPT |
| CI/CD & Release Engineering | secrets-management | wshobson/agents | `plugins/cicd-automation/skills/secrets-management/SKILL.md` | 20 | COMPOSE |
| CI/CD & Release Engineering | changelog-automation | wshobson/agents | `plugins/documentation-generation/skills/changelog-automation/SKILL.md` | 19 | COMPOSE |
| CI/CD & Release Engineering | deployment-pipeline-design | wshobson/agents | `plugins/cicd-automation/skills/deployment-pipeline-design/SKILL.md` | 19 | COMPOSE |
| CI/CD & Release Engineering | memory-forensics | wshobson/agents | `plugins/reverse-engineering/skills/memory-forensics/SKILL.md` | 19 | COMPOSE |
| Deployment Verification | quantized-export | wshobson/agents | `plugins/llm-finetuning/skills/quantized-export/SKILL.md` | 20 | COMPOSE |
| Rollback & Recovery Engineering | incident-runbook-templates | wshobson/agents | `plugins/incident-response/skills/incident-runbook-templates/SKILL.md` | 21 | ADAPT |
| Rollback & Recovery Engineering | postmortem-writing | wshobson/agents | `plugins/incident-response/skills/postmortem-writing/SKILL.md` | 21 | ADAPT |
| Rollback & Recovery Engineering | on-call-handoff-patterns | wshobson/agents | `plugins/incident-response/skills/on-call-handoff-patterns/SKILL.md` | 18 | COMPOSE |
| Rollback & Recovery Engineering | database-migration | wshobson/agents | `plugins/framework-migration/skills/database-migration/SKILL.md` | 17 | COMPOSE |
| Integration Testing | temporal-python-testing | wshobson/agents | `plugins/backend-development/skills/temporal-python-testing/SKILL.md` | 21 | ADAPT |
| End-to-End Testing | e2e-testing-patterns | wshobson/agents | `plugins/developer-essentials/skills/e2e-testing-patterns/SKILL.md` | 22 | ADAPT |
| End-to-End Testing | ml-pipeline-workflow | wshobson/agents | `plugins/machine-learning-ops/skills/ml-pipeline-workflow/SKILL.md` | 21 | ADAPT |
| End-to-End Testing | javascript-testing-patterns | wshobson/agents | `plugins/javascript-typescript/skills/javascript-testing-patterns/SKILL.md` | 22 | ADAPT |
| Unit & Component Testing | javascript-testing-patterns | wshobson/agents | `plugins/javascript-typescript/skills/javascript-testing-patterns/SKILL.md` | 22 | ADAPT |
| Unit & Component Testing | temporal-python-testing | wshobson/agents | `plugins/backend-development/skills/temporal-python-testing/SKILL.md` | 21 | ADAPT |
| Unit & Component Testing | python-testing-patterns | wshobson/agents | `plugins/python-development/skills/python-testing-patterns/SKILL.md` | 19 | COMPOSE |
| Security Testing | security-requirement-extraction | wshobson/agents | `plugins/security-scanning/skills/security-requirement-extraction/SKILL.md` | 16 | COMPOSE |
| Security Testing | sast-configuration | wshobson/agents | `plugins/security-scanning/skills/sast-configuration/SKILL.md` | 21 | ADAPT |
| Accessibility Testing | wcag-audit-patterns | wshobson/agents | `plugins/accessibility-compliance/skills/wcag-audit-patterns/SKILL.md` | 18 | COMPOSE |
| Automation & Test Framework Engineering | javascript-testing-patterns | wshobson/agents | `plugins/javascript-typescript/skills/javascript-testing-patterns/SKILL.md` | 22 | ADAPT |
| Code Quality Analysis | code-review-excellence | wshobson/agents | `plugins/developer-essentials/skills/code-review-excellence/SKILL.md` | 21 | ADAPT |
| Code Quality Analysis | python-design-patterns | wshobson/agents | `plugins/python-development/skills/python-design-patterns/SKILL.md` | 19 | COMPOSE |
| Code Quality Analysis | modern-javascript-patterns | wshobson/agents | `plugins/javascript-typescript/skills/modern-javascript-patterns/SKILL.md` | 16 | COMPOSE |
| Static Analysis | binary-analysis-patterns | wshobson/agents | `plugins/reverse-engineering/skills/binary-analysis-patterns/SKILL.md` | 19 | COMPOSE |
| Static Analysis | python-type-safety | wshobson/agents | `plugins/python-development/skills/python-type-safety/SKILL.md` | 19 | COMPOSE |
| Static Analysis | shellcheck-configuration | wshobson/agents | `plugins/shell-scripting/skills/shellcheck-configuration/SKILL.md` | 17 | COMPOSE |
| Maintainability Assessment | python-design-patterns | wshobson/agents | `plugins/python-development/skills/python-design-patterns/SKILL.md` | 19 | COMPOSE |
| Software Quality Governance | protect-mcp-setup | wshobson/agents | `plugins/protect-mcp/skills/protect-mcp-setup/SKILL.md` | 17 | COMPOSE |
| Microservices Architecture | istio-traffic-management | wshobson/agents | `plugins/cloud-infrastructure/skills/istio-traffic-management/SKILL.md` | 18 | COMPOSE |
| Microservices Architecture | linkerd-patterns | wshobson/agents | `plugins/cloud-infrastructure/skills/linkerd-patterns/SKILL.md` | 18 | COMPOSE |
| Microservices Architecture | nodejs-backend-patterns | wshobson/agents | `plugins/javascript-typescript/skills/nodejs-backend-patterns/SKILL.md` | 16 | COMPOSE |
| Microservices Architecture | service-mesh-observability | wshobson/agents | `plugins/cloud-infrastructure/skills/service-mesh-observability/SKILL.md` | 17 | COMPOSE |
| Modular Architecture | python-design-patterns | wshobson/agents | `plugins/python-development/skills/python-design-patterns/SKILL.md` | 19 | COMPOSE |
| Monolithic & Modular Monolith Architecture | architecture-patterns | wshobson/agents | `plugins/backend-development/skills/architecture-patterns/SKILL.md` | 18 | COMPOSE |
| Monolithic & Modular Monolith Architecture | python-design-patterns | wshobson/agents | `plugins/python-development/skills/python-design-patterns/SKILL.md` | 19 | COMPOSE |
| Distributed Systems Architecture | incident-runbook-templates | wshobson/agents | `plugins/incident-response/skills/incident-runbook-templates/SKILL.md` | 21 | ADAPT |
| Event-Driven Architecture | python-background-jobs | wshobson/agents | `plugins/python-development/skills/python-background-jobs/SKILL.md` | 19 | COMPOSE |
| Cloud-Native Architecture | multi-cloud-architecture | wshobson/agents | `plugins/cloud-infrastructure/skills/multi-cloud-architecture/SKILL.md` | 20 | COMPOSE |
| Hexagonal Architecture | architecture-patterns | wshobson/agents | `plugins/backend-development/skills/architecture-patterns/SKILL.md` | 18 | COMPOSE |
| Clean Architecture | architecture-patterns | wshobson/agents | `plugins/backend-development/skills/architecture-patterns/SKILL.md` | 18 | COMPOSE |

Skills mapped to a specialty: 141 of 185. The remainder are framework/authoring skills (skill-creator, handoff, grilling) with no NeuroMesh specialty home.

## 4.2 Metadata-tier repositories (not read)

| Repository | SKILL.md | agent .md | Representative slugs |
|---|---|---|---|
| mattpocock/skills | 40 | 1 | ask-matt, chief-of-staff, claude-handoff, code-review, codebase-design, diagnosing-bugs |
| obra/superpowers | 15 | — | brainstorming, diagnosing-superpowers, dispatching-parallel-agents, executing-plans, finishing-a-development-branch, receiving-code-review |
| addyosmani/agent-skills | 26 | 5 | accessibility-engineering, api-and-interface-design, browser-testing-with-devtools, ci-cd-and-automation, code-review-and-quality, code-simplification |
| anthropics/skills | 20 | 3 | academy-guide, algorithmic-art, brand-guidelines, canvas-design, claude-api, discernment-nudge |
| lst97/claude-code-sub-agents | — | 37 | — |
| hashicorp/agent-skills | 20 | — | aws-ami-builder, azure-image-builder, azure-verified-modules, new-terraform-provider, provider-actions, provider-configuration |
| cloudflare/security-audit-skill | 1 | — | security-audit |
| affaan-m/ECC | 1089 | 311 | accessibility, agent-architecture-audit, agent-eval, agent-harness-construction, agent-introspection-debugging, agent-payment-x402 |
| davepoon/buildwithclaude | 471 | 343 | about-atlantic-home-mortgage, activecampaign-automation, ad-angle-research, add-backlog, add-phase, add-tests |

## 4.3 Tool inventory

`yeaight7/awesome-ai-devtools` publishes **400** tool entries in `data/tools.yml`. Licence field is present for 276 entries and is `not specified` for 124.

| Tool | Primary category | Licence | URL |
|---|---|---|---|
| Langfuse | agent-observability | NOASSERTION | https://github.com/langfuse/langfuse |
| agent-watch | agent-observability | MIT | https://github.com/soul-sol/agent-watch |
| agenttrace | agent-observability | MIT | https://github.com/luoyuctl/agenttrace |
| ax | agent-observability | MIT | https://github.com/Necmttn/ax |
| 100x Engineer Skill | agent-skill-packs | MIT | https://github.com/DeadInternetStudios/100x-engineer-skill |
| UIZZE | agent-skill-packs | not specified | https://uizze.com |
| Bito AI Code Review Agent | ai-code-review-tools | not specified | https://bito.ai/product/ai-code-review-agent/ |
| CodeRabbit | ai-code-review-tools | not specified | https://coderabbit.ai/ |
| OpenAIDR | ai-devtools-security | Apache-2.0 | https://github.com/opensecurainc/openaidr |
| Aider | coding-agents | Apache-2.0 | https://github.com/Aider-AI/aider |
| Amazon Q Developer | coding-agents | not specified | https://aws.amazon.com/q/developer/ |
| Amp | coding-agents | not specified | https://ampcode.com/ |
| Augment Code | coding-agents | not specified | https://www.augmentcode.com/ |
| Claude Code | coding-agents | not specified | https://code.claude.com/docs/en/setup |
| Cline | coding-agents | Apache-2.0 | https://github.com/cline/cline |
| Factory Droid | coding-agents | not specified | https://factory.ai/ |
| Gemini CLI | coding-agents | Apache-2.0 | https://github.com/google-gemini/gemini-cli |
| Gemini Code Assist | coding-agents | not specified | https://developers.google.com/gemini-code-assist |
| Ivy Tendril | coding-agents | FSL-1.1-ALv2 | https://tendril.ivy.app |
| Junie | coding-agents | not specified | https://github.com/JetBrains/junie |
| Kolega Code | coding-agents | Apache-2.0 | https://github.com/kolega-ai/kolega-code |
| Mercury CLI | coding-agents | Apache-2.0 | https://github.com/Whq02/MercuryCLI |
| OpenAI Codex CLI | coding-agents | Apache-2.0 | https://github.com/openai/codex |
| OpenCode | coding-agents | MIT | https://github.com/anomalyco/opencode |
| Orbi | coding-agents | AGPL-3.0 | https://github.com/orbi-build/orbi |
| Orkas | coding-agents | MIT | https://github.com/Orkas-AI/Orkas |
| Qwen Code | coding-agents | Apache-2.0 | https://github.com/QwenLM/qwen-code |
| Refact.ai | coding-agents | NOASSERTION | https://github.com/smallcloudai/refact-vscode |
| Roo Code | coding-agents | Apache-2.0 | https://github.com/RooCodeInc/Roo-Code |
| Ruflo | coding-agents | MIT | https://github.com/ruvnet/ruflo |
| Sweep | coding-agents | NOASSERTION | https://github.com/sweepai/sweep |
| cursor-bridge | coding-agents | MIT | https://github.com/hkc5/cursor-bridge |
| molt | coding-agents | Apache-2.0 | https://github.com/solvyxtech/molt |
| mu | coding-agents | MIT AND Apache-2.0 | https://github.com/qybaihe/mu |
| dbt-semguard | data-ml-coding-assistants | MIT | https://github.com/yeaight7/dbt-semguard |
| write-the | documentation-agents | MIT | https://github.com/Wytamma/write-the |
| Continue | ide-assistants | Apache-2.0 | https://github.com/continuedev/continue |
| Cursor | ide-assistants | not specified | https://cursor.com/ |
| GitHub Copilot | ide-assistants | not specified | https://github.com/features/copilot |
| Windsurf Editor | ide-assistants | not specified | https://windsurf.com/ |
| Zed | ide-assistants | Apache-2.0 | https://github.com/zed-industries/zed |
| SandBase CLI | mcp-tooling | Apache-2.0 | https://github.com/sandbaseai/cli |
| Tabby | self-hosted-ai-dev-stacks | Apache-2.0 | https://github.com/TabbyML/tabby |
| Atomic Agent | terminal-agents | MIT | https://github.com/AtomicBot-ai/atomic-agent |
| Tokenade | terminal-agents | not specified | https://github.com/pi-infected/tokenade-npm |
| Tree Ring Memory | terminal-agents | MIT | https://github.com/TerminallyLazy/Tree-Ring-Memory |
| YYLO | terminal-agents | MIT | https://github.com/yylo-dev/yylo |
| Agent QA | test-generation-agents | FSL-1.1-ALv2 | https://github.com/vostride/agent-qa |
| Qodo | test-generation-agents | not specified | https://www.qodo.ai/ |
| Qodo-Cover | test-generation-agents | MIT | https://github.com/qodo-ai/qodo-cover |
| behave | test-generation-agents | MIT | https://github.com/emirmrkaljevic/behave |
| AI Document Creator | uncategorised | not specified | https://woden-ai.com |
| AI-Agent (Browser-Use WebUI) | uncategorised | not specified | https://github.com/kiranimmadi2/AI-Agent |
| AIFLow Dev | uncategorised | MIT | https://github.com/aiflow-dev/aiflow |
| AIGNE DocSmith | uncategorised | Elastic-2.0 | https://github.com/AIGNE-io/aigne-doc-smith |
| AWS Agent Evaluation | uncategorised | Apache-2.0 | https://github.com/awslabs/agent-evaluation |
| AWS Documentation MCP Server | uncategorised | Apache-2.0 | https://github.com/awslabs/mcp |
| Action to update GitHub Action documentation | uncategorised | not specified | https://github.com/marketplace/actions/action-to-update-github-action-documentation |
| Agent Browser | uncategorised | Apache-2.0 | https://github.com/vercel-labs/agent-browser |
| Agent Eval Framework | uncategorised | MIT | https://github.com/goker/agent-eval-framework |
| Agent Island | uncategorised | MIT | https://github.com/tristan666666/agent-island |
| Agent Notifications | uncategorised | GPL-3.0-or-later | https://github.com/777genius/agent-notifications |
| Agent Powerups | uncategorised | Apache-2.0 | https://github.com/yeaight7/agent-powerups |
| Agent Skills | uncategorised | BSD-3-Clause | https://github.com/datalayer/agent-skills |
| Agent Skills Specification | uncategorised | Apache-2.0 | https://github.com/agentskills/agentskills |
| Agent-E | uncategorised | MIT | https://github.com/EmergenceAI/Agent-E |
| Agent-WebVoyager | uncategorised | MIT | https://github.com/mrmoxon/Agent-WebVoyager |
| AgentOps | uncategorised | Apache-2.0 | https://github.com/agentops-ai/agentops |
| AgentSkills MCP | uncategorised | Apache-2.0 | https://github.com/zouyingcao/agentskills-mcp |
| Agenta | uncategorised | MIT | https://github.com/Agenta-AI/agenta |
| Agentic Security | uncategorised | Apache-2.0 | https://github.com/msoedov/agentic_security |
| Agentkit | uncategorised | Apache-2.0 | https://github.com/coinbase/agentkit |
| Alter Ego | uncategorised | not specified | https://cloudalterego.cafeboon.com |
| Althar | uncategorised | Apache-2.0 | https://github.com/AltharIDE/althar |
| Amazon CloudWatch GenAI Observability | uncategorised | MIT-0 | https://github.com/aws-samples/sample-amazon-cloudwatch-generative-ai-observability |
| Anchor Browser | uncategorised | not specified | https://anchorbrowser.io |
| Anki MCP Server | uncategorised | MIT | https://github.com/ankimcp/anki-mcp-server |
| Anthropic Knowledge Work Plugins | uncategorised | Apache-2.0 | https://github.com/anthropics/knowledge-work-plugins |
| Anthropic Skills | uncategorised | Apache-2.0 | https://github.com/anthropics/skills |
| AnythingLLM | uncategorised | MIT | https://github.com/Mintplex-Labs/anything-llm |
| ArXiv MCP Server | uncategorised | Apache-2.0 | https://github.com/blazickjp/arxiv-mcp-server |
| Arize AX | uncategorised | not specified | https://arize.com/ai-agents/agent-observability/ |
| Arize Phoenix | uncategorised | Apache-2.0 | https://github.com/arize-ai/phoenix |
| Astronomer Agents | uncategorised | Apache-2.0 | https://github.com/astronomer/agents |
| Async Labs LLM Eval (PHP) | uncategorised | MIT | https://github.com/Aysnc-Labs/llm-eval |
| Athenaeum | uncategorised | MIT | https://github.com/herakles-dev/athenaeum |
| Auto Documentation & Docstrings Action | uncategorised | not specified | https://github.com/marketplace/actions/auto-documentation-docstrings |
| Auto-Merge Pull Request | uncategorised | not specified | https://github.com/marketplace/actions/auto-merge-pull-request |
| AutoCodeDocs | uncategorised | not specified | https://autocodedocs.ai |
| AutoGPTQ | uncategorised | MIT | https://github.com/AutoGPTQ/AutoGPTQ |
| Automatic Pull Request (AutoPR) | uncategorised | not specified | https://github.com/marketplace/actions/automatic-pull-request |
| Automatic Pull Request Review | uncategorised | not specified | https://github.com/marketplace/actions/automatic-pull-request-review |
| Autopilot | uncategorised | Apache-2.0 | https://github.com/princeton-nlp/Autopilot |
| Awesome Agent Skills | uncategorised | MIT | https://github.com/heilcheng/awesome-agent-skills |
| Awesome Codex Skills | uncategorised | not specified | https://github.com/ComposioHQ/awesome-codex-skills |
| Awesome Cursorrules | uncategorised | CC0-1.0 | https://github.com/PatrickJS/awesome-cursorrules |
| Awesome GitHub Copilot | uncategorised | MIT | https://github.com/github/awesome-copilot |
| Awesome MCP Servers | uncategorised | not specified | https://github.com/appcypher/awesome-mcp-servers |
| Azure DevOps Skills | uncategorised | MIT | https://github.com/microsoft/azure-devops-skills |
| Braintrust | uncategorised | not specified | https://www.braintrust.dev |
| Browser MCP | uncategorised | not specified | https://browsermcp.io |
| Browser Use | uncategorised | MIT | https://github.com/browser-use/browser-use |
| BrowserAct | uncategorised | MIT | https://github.com/browser-act/skills |
| BrowserPilot | uncategorised | MIT | https://github.com/handrew/browserpilot |
| Browserbase | uncategorised | MIT | https://github.com/browserbase/integrations |
| Browserbase MCP Server | uncategorised | Apache-2.0 | https://github.com/browserbase/mcp-server-browserbase |
| Browserless | uncategorised | SSPL-1.0 | https://www.browserless.io |
| CC DevOps Skills | uncategorised | Apache-2.0 | https://github.com/akin-ozer/cc-devops-skills |
| Charlotte MCP Server | uncategorised | MIT | https://github.com/TickTockBent/charlotte |
| ChatGPT Retrieval Plugin | uncategorised | MIT | https://github.com/openai/chatgpt-retrieval-plugin |
| ChromaDB | uncategorised | Apache-2.0 | https://github.com/chroma-core/chroma |
| Chrome DevTools MCP | uncategorised | Apache-2.0 | https://github.com/ChromeDevTools/chrome-devtools-mcp |
| Claude Skills | uncategorised | MIT | https://github.com/alirezarezvani/claude-skills |
| Clawix AI Platform | uncategorised | not specified | https://github.com/ClawixAI/clawix |
| Cline Prompts | uncategorised | not specified | https://github.com/cline/prompts |
| Code Summarizer Action | uncategorised | Apache-2.0 | https://github.com/kubescape/code-summarizer |
| Code2Docs | uncategorised | MIT | https://github.com/xKarinSan/Code2Docs |
| CodeGeeX | uncategorised | Apache-2.0 | https://github.com/THUDM/CodeGeeX2 |
| Codebrush | uncategorised | MIT | https://github.com/tldraw/codebrush |
| Codex Quota Overlay | uncategorised | MIT | https://github.com/cpys/codex-quota-overlay |
| CodiumAI TestGen | uncategorised | Apache-2.0 | https://github.com/Codium-ai/codiumai-vscode-release |
| Comet Opik | uncategorised | Apache-2.0 | https://github.com/comet-ml/opik |
| Concord | uncategorised | MIT | https://github.com/Get-Concord-AI/concord-mcp |
| Confident AI | uncategorised | not specified | https://www.confident-ai.com |
| Context Guru | uncategorised | Apache-2.0 | https://github.com/rossoctl/context-guru |
| Context7 MCP Server | uncategorised | MIT | https://github.com/upstash/context7 |
| CrewAI | uncategorised | MIT | https://github.com/crewAIInc/crewAI |
| Cursor Rules | uncategorised | MIT | https://github.com/survivorforge/cursor-rules |
| Cursorrules Collection | uncategorised | MIT | https://github.com/nedcodes-ok/cursorrules-collection |
| Custom Modes for Roo Code | uncategorised | MIT | https://github.com/jtgsystems/Custom-Modes-Roo-Code |
| DESIGN:OS CLI | uncategorised | LicenseRef-PolyForm-Shield-1.0.0 | https://github.com/jangtrinh/design-os |
| Datadog LLM Observability | uncategorised | not specified | https://github.com/DataDog/llm-observability |
| DeepDocs | uncategorised | not specified | https://deepdocs.dev |
| DeepEval | uncategorised | Apache-2.0 | https://github.com/confident-ai/deepeval |
| DeepTeam | uncategorised | Apache-2.0 | https://github.com/confident-ai/deepteam |
| DeepWiki | uncategorised | not specified | https://deepwiki.com |
| Deepchecks LLM Evaluation | uncategorised | not specified | https://github.com/deepchecks/llm-evals-demos |
| Dependencies Autoupdate Action | uncategorised | not specified | https://github.com/marketplace/actions/dependencies-autoupdate |
| DeployCheck | uncategorised | not specified | https://github.com/cjaime708/mcp-deploycheck |
| DeployReview | uncategorised | not specified | https://poe.com/DeployReview |
| DevBox AI Dev Stack | uncategorised | MIT | https://github.com/gl0bal01/devbox |
| Developer Documentation AI Assistant | uncategorised | not specified | https://www.linkedin.com/posts/ephrem0001_developerproductivity-documentation-aitools-activity-7370959376548929536-mLz5 |
| Devin | uncategorised | not specified | https://devin.ai/ |
| DiffExplainerHQ | uncategorised | not specified | https://poe.com/DiffExplainerHQ |
| Diffblue Cover Community | uncategorised | Apache-2.0 | https://github.com/diffblue/cover-community-edition |
| Dify | uncategorised | NOASSERTION | https://github.com/langgenius/dify |
| DocMind | uncategorised | not specified | https://github.com/kanugurajesh/DocMind |
| DocWhizz | uncategorised | not specified | https://www.docwhizz.com |
| Docker Model Runner | uncategorised | not specified | https://www.docker.com/products/model-runner |
| Docs.dev | uncategorised | not specified | https://docs.dev |
| DocuWriter.ai | uncategorised | not specified | https://www.docuwriter.ai |
| Docudoodle | uncategorised | MIT | https://github.com/genericmilk/docudoodle |
| Documentation.AI | uncategorised | not specified | https://documentation.ai |
| DrMLlm | uncategorised | not specified | https://github.com/Vybhav448/DrMLlm |
| Dunetrace | uncategorised | Apache-2.0 | https://github.com/dunetrace/dunetrace |
| Ellipsis | uncategorised | not specified | https://www.ellipsis.dev/ |
| Everything Claude Code | uncategorised | MIT | https://github.com/affaan-m/everything-claude-code |
| Evidently AI | uncategorised | Apache-2.0 | https://github.com/evidentlyai/evidently |
| ExLlamaV2 | uncategorised | MIT | https://github.com/turboderp-org/exllamav2 |
| Exa MCP Server | uncategorised | MIT | https://github.com/exa-labs/exa-mcp-server |
| Fiddler AI Observability | uncategorised | not specified | https://www.fiddler.ai |
| Firecrawl | uncategorised | AGPL-3.0 | https://github.com/firecrawl/firecrawl |
| Firecrawl Web Agent | uncategorised | MIT | https://github.com/firecrawl/web-agent |
| Flexible GraphRAG Observability Stack | uncategorised | Apache-2.0 | https://github.com/stevereiner/flexible-graphrag |
| GPT Repository Loader | uncategorised | MIT | https://github.com/mpaepper/gpt-repository-loader |
| GPT4All | uncategorised | MIT | https://github.com/nomic-ai/gpt4all |
| Galileo AI | uncategorised | not specified | https://galileo.ai |
| Gateway From Scratch | uncategorised | MIT | https://github.com/yingsuan-ai/gateway-from-scratch |
| Generate AI Documentation Action | uncategorised | not specified | https://github.com/marketplace/actions/generate-ai-documentation |
| GitBook AI (Assistant & Agent) | uncategorised | not specified | https://www.gitbook.com |
| GitCrafts | uncategorised | not specified | https://gitcrafts.pro |
| GitHub Dependabot | uncategorised | not specified | https://docs.github.com/en/copilot/tutorials/copilot-chat-cookbook/analyze-security/manage-dependency-updates |
| GitHub MCP Server | uncategorised | MIT | https://github.com/github/github-mcp-server |
| GitHub Maintenance Action | uncategorised | not specified | https://github.com/marketplace/actions/github-maintenance-action |
| GitHub Pages Documentation MCP Server | uncategorised | not specified | https://www.pulsemcp.com/servers/tosin2013-github-pages-docs |
| GitHub Pull Request Action | uncategorised | not specified | https://github.com/marketplace/actions/auto-pull-request |
| GitHub Stacked PRs (gh stack) | uncategorised | not specified | https://github.github.com/gh-stack/ |
| GitHub Stale Action | uncategorised | MIT | https://github.com/actions/stale |
| Gitdocs AI | uncategorised | not specified | https://www.gitdocs.cloud |
| Go MCP SDK | uncategorised | MIT | https://github.com/jmorganca/go-mcp |
| Google Developer Knowledge API & MCP Server | uncategorised | not specified | https://developers.google.com/knowledge/api |
| Google MCP Servers | uncategorised | Apache-2.0 | https://github.com/google/mcp |
| Goose | uncategorised | Apache-2.0 | https://github.com/aaif-goose/goose |
| Grafana GenAI Observability | uncategorised | AGPL-3.0 | https://grafana.com |
| Guardrails AI | uncategorised | Apache-2.0 | https://github.com/ShreyaR/guardrails |
| Harbor CLI Stack | uncategorised | MIT | https://github.com/harbor-ai/harbor |
| Haystack | uncategorised | Apache-2.0 | https://github.com/deepset-ai/haystack |
| Helicone | uncategorised | Apache-2.0 | https://github.com/Helicone/helicone |
| Honeycomb AI Observability | uncategorised | Apache-2.0 | https://github.com/honeycombio/examples |
| HyperAgent | uncategorised | AGPL-3.0 | https://github.com/hyperbrowserai/HyperAgent |
| IBM Instana GenAI Observability | uncategorised | not specified | https://www.ibm.com/instana |
| IBM MCP CLI | uncategorised | Apache-2.0 | https://github.com/IBM/mcp-cli |
| Intel Neural Compressor | uncategorised | Apache-2.0 | https://github.com/intel/neural-compressor |
| Invariant Testing | uncategorised | Apache-2.0 | https://github.com/invariantlabs-ai/testing |
| Issue triage Action | uncategorised | not specified | https://github.com/marketplace/actions/issue-triage |
| Issue-Label Bot | uncategorised | not specified | https://github.com/marketplace/issue-labeler-bot |
| Jan Server | uncategorised | MIT | https://github.com/janhq/server |
| Jules | uncategorised | not specified | https://jules.google/ |
| Keywords AI | uncategorised | not specified | https://keywordsai.co |
| KoboldCpp | uncategorised | AGPL-3.0 | https://github.com/LostRuins/koboldcpp |
| Komos | uncategorised | not specified | https://www.komos.ai/browser-automation-tools |
| Kong LLM Gateway | uncategorised | Apache-2.0 | https://github.com/Kong/ai-gateway |
| LLM Agents Evaluation Framework | uncategorised | not specified | https://github.com/vladfeigin/llm-agents-evaluation |
| LLM Compressor | uncategorised | Apache-2.0 | https://github.com/vllm-project/llm-compressor |
| LLM Evaluation Framework (Inference-Time) | uncategorised | MIT | https://github.com/mmjerge/LLM-Evaluation-Framework |
| LLMAuditor | uncategorised | not specified | https://poe.com/LLMAuditor |
| LM Studio | uncategorised | not specified | https://github.com/lmstudio-ai |
| LMDeploy | uncategorised | Apache-2.0 | https://github.com/InternLM/lmdeploy |
| LaVague | uncategorised | Apache-2.0 | https://github.com/lavague-ai/LaVague |
| LangChain OpenEvals | uncategorised | MIT | https://github.com/langchain-ai/openevals |
| LangFair | uncategorised | Apache-2.0 | https://github.com/cvs-health/langfair |
| LangSmith | uncategorised | not specified | https://www.langchain.com/langsmith-platform |
| LangSmith Evaluations | uncategorised | not specified | https://www.langchain.com/langsmith/evaluation |
| LangWatch | uncategorised | BUSL-1.1 | https://github.com/langwatch/langwatch |
| Langtrace | uncategorised | AGPL-3.0 | https://github.com/Scale3-Labs/langtrace |
| LiteLLM | uncategorised | MIT | https://github.com/BerriAI/litellm/ |
| LlamaIndex | uncategorised | MIT | https://github.com/run-llama/llama_index |
| LlamaIndex Documentation MCP Server | uncategorised | not specified | https://github.com/LiteObject/llamaindex-mcp-server |
| Llamafile | uncategorised | Apache-2.0 | https://github.com/Mozilla-Ocho/llamafile |
| Local AI ML Development Stack (Rene Zander) | uncategorised | not specified | https://renezander.com/blog/docker-compose-ai-development-stack/ |
| Local LLM Docker (mythrantic) | uncategorised | NOASSERTION | https://github.com/mythrantic/ollama-docker |
| Local LLM Stack (Windows + NVIDIA) | uncategorised | not specified | https://gist.github.com/fuzboxz/a338e1966888d40f0e5e37c36f50a758 |
| Local LLM Stack (dalekurt) | uncategorised | not specified | https://github.com/dalekurt/local-llm-stack |
| LocalAI | uncategorised | MIT | https://github.com/go-skynet/LocalAI |
| LogNorm | uncategorised | not specified | https://github.com/lognorm/lognorm-mcp |
| Lunary | uncategorised | Apache-2.0 | https://github.com/lunary-ai/lunary |
| MCP Bundles (MCPB) | uncategorised | Apache-2.0 | https://github.com/modelcontextprotocol/mcpb |
| MCP C# SDK | uncategorised | Apache-2.0 | https://github.com/modelcontextprotocol/csharp-sdk |
| MCP Clients Registry | uncategorised | MIT | https://github.com/TianqiZhang/mcp-client-registry |
| MCP FS Server | uncategorised | MIT | https://github.com/kitsune-labs/mcp-fs |
| MCP Framework (QuantGeekDev) | uncategorised | MIT | https://github.com/QuantGeekDev/mcp-framework |
| MCP GitHub Actions | uncategorised | GPL-3.0 | https://github.com/wong2/mcp-github-actions |
| MCP Inspector | uncategorised | not specified | https://github.com/modelcontextprotocol/inspector |
| MCP Kubernetes | uncategorised | MIT | https://github.com/marcosnils/mcp-kubernetes |
| MCP OpenAPI Bridge | uncategorised | MIT | https://github.com/explodinggradients/openapi-mcp |
| MCP Redis Chat History | uncategorised | MIT | https://github.com/dirk4444/mcp-redis-chat-history |
| MCP Registry | uncategorised | Apache-2.0 | https://github.com/modelcontextprotocol/registry |
| MCP Registry Server (KBB99) | uncategorised | MIT | https://github.com/KBB99/mcp-registry-server |
| MCP Rust SDK (rmcp) | uncategorised | Apache-2.0 | https://github.com/modelcontextprotocol/rust-sdk |
| MCP Server Starter Template | uncategorised | not specified | https://mcpservers.org/servers/revskill10/hello-mcp |
| MCP Terraform | uncategorised | MIT | https://github.com/andreiborisov/mcp-terraform |
| MCP-B WebMCP Polyfill Runtime | uncategorised | not specified | https://docs.mcp-b.ai/explanation/webmcp-vs-mcp |
| MLC LLM | uncategorised | Apache-2.0 | https://github.com/mlc-ai/mlc-llm |
| MLX Engine for LM Studio | uncategorised | MIT | https://github.com/lmstudio-ai/mlx-engine |
| MLflow AI Observability | uncategorised | Apache-2.0 | https://github.com/mlflow/mlflow |
| Magnolia MCP Framework | uncategorised | not specified | https://www.npmjs.com/package/@magnolia-solutions/mcp-framework |
| Mastra Observability | uncategorised | Apache-2.0 | https://github.com/mastra-ai/mastra |
| Maxim AI | uncategorised | not specified | https://github.com/maximhq |
| Microsoft Skills | uncategorised | MIT | https://github.com/microsoft/skills |
| Mintlify | uncategorised | not specified | https://www.mintlify.com |
| Mintlify Scrape Docs | uncategorised | MIT | https://github.com/mintlify/scrape-docs |
| Mistral Inference | uncategorised | Apache-2.0 | https://github.com/mistralai/mistral-inference |
| Model Context Protocol Registry (Raycast Extension) | uncategorised | not specified | https://www.raycast.com/raycast/model-context-protocol-registry |
| Model Context Protocol Specification Repo | uncategorised | Apache-2.0 | https://github.com/modelcontextprotocol/modelcontextprotocol |
| Model Context Protocol TypeScript SDK | uncategorised | Apache-2.0 | https://github.com/modelcontextprotocol/typescript-sdk |
| Monocle | uncategorised | Apache-2.0 | https://github.com/monocle2ai/monocle |
| Monodoc | uncategorised | MIT | https://github.com/monodoc-org/monodoc |
| New Relic AI Monitoring | uncategorised | Apache-2.0 | https://github.com/newrelic/ai-examples |
| Next.js DevTools MCP | uncategorised | MIT | https://github.com/vercel/next-devtools-mcp |
| Nosia | uncategorised | not specified | https://nosia.ai |
| Nosia Installer Stack | uncategorised | not specified | https://get.nosia.ai |
| Noveum AI Agent Monitoring | uncategorised | not specified | https://noveum.ai/en/solutions/ai-agent-monitoring |
| Oh My Android | uncategorised | MIT | https://github.com/ateymoori/oh-my-android |
| Okahu | uncategorised | Apache-2.0 | https://github.com/okahu-demos |
| Ollama | uncategorised | MIT | https://github.com/ollama/ollama |
| Ollama + Open WebUI Stack | uncategorised | not specified | https://localaimaster.com/blog/ollama-open-webui-docker-setup |
| Onyx | uncategorised | MIT | https://github.com/onyx-dot-app/onyx |
| Open RAG Eval | uncategorised | Apache-2.0 | https://github.com/vectara/open-rag-eval |
| Open WebUI Platform | uncategorised | NOASSERTION | https://github.com/open-webui/open-webui |
| OpenAI Computer Use | uncategorised | not specified | https://developers.openai.com |
| OpenAI HumanEval Harness | uncategorised | MIT | https://github.com/openai/human-eval |
| OpenAI Traces and Evals | uncategorised | MIT | https://github.com/openai/evals |
| OpenAgents Web Agent | uncategorised | Apache-2.0 | https://github.com/xlang-ai/openagents |
| OpenClaw Monitor | uncategorised | MIT | https://github.com/flik2002/openclaw-monitor |
| OpenHands | uncategorised | MIT | https://github.com/OpenHands/OpenHands |
| OpenInference | uncategorised | Apache-2.0 | https://github.com/Arize-ai/openinference |
| OpenLIT | uncategorised | Apache-2.0 | https://github.com/openlit/openlit |
| OpenObserve LLM Observability | uncategorised | AGPL-3.0 | https://github.com/openobserve/openobserve |
| OpenPipe Evals | uncategorised | MIT | https://github.com/openpipe/evals |
| OpenRAG | uncategorised | Apache-2.0 | https://github.com/langflow-ai/openrag |
| OpenSearch GenAI Observability SDK | uncategorised | Apache-2.0 | https://github.com/opensearch-project/genai-observability-sdk-py |
| OpenWebAgent | uncategorised | not specified | https://github.com/THUDM/OpenWebAgent |
| OrcaReplay | uncategorised | Apache-2.0 | https://github.com/Continuum-AI-Corp/OrcaReplay |
| PR Test Generator Action | uncategorised | not specified | https://github.com/ka-brian/pr-test-generator |
| PR-Agent | uncategorised | Apache-2.0 | https://github.com/Codium-ai/pr-agent |
| Paddler | uncategorised | Apache-2.0 | https://github.com/intentee/paddler |
| PlaceCall | uncategorised | not specified | https://github.com/voygr-tech/placecall |
| Plandex | uncategorised | MIT | https://github.com/plandex-ai/plandex |
| Playwright Code Runner | uncategorised | MIT | https://github.com/exe-language/playwright-mcp |
| Playwright MCP Server | uncategorised | Apache-2.0 | https://github.com/microsoft/playwright-mcp |
| Pleng | uncategorised | AGPL-3.0 | https://github.com/mutonby/pleng |
| PostHog LLM Analytics | uncategorised | NOASSERTION | https://github.com/PostHog/posthog |
| Proactive Documentation Assistant | uncategorised | not specified | https://github.com/hans992/Proactive_Documentation_Assistant |
| Promptfoo | uncategorised | MIT | https://github.com/promptfoo/promptfoo |
| Pull Request Labeler (actions/labeler) | uncategorised | MIT | https://github.com/actions/labeler |
| PulseMCP Raycast Extension | uncategorised | not specified | https://www.raycast.com/ismi/pulsemcp |
| PulseMCP Registry | uncategorised | not specified | https://www.pulsemcp.com |
| Pulumi Agent Skills | uncategorised | Apache-2.0 | https://github.com/pulumi/agent-skills |
| PyHDL-Eval | uncategorised | MIT | https://github.com/cornell-brg/pyhdl-eval |
| PydanticAI | uncategorised | MIT | https://github.com/pydantic/pydantic-ai |
| Python MCP Client | uncategorised | Apache-2.0 | https://github.com/benesch/python-mcp-client |
| QuickGitHub | uncategorised | not specified | https://github.com/stym06/quickgithub |
| RAG Containers | uncategorised | not specified | https://github.com/plaggy/rag-containers |
| RAG Evaluation Harnesses | uncategorised | MIT | https://github.com/RulinShao/RAG-evaluation-harnesses |
| RAG Evaluation Pipeline (HotpotQA) | uncategorised | not specified | https://github.com/nagi1995/rag_evaluation |
| RAGAS | uncategorised | Apache-2.0 | https://github.com/vibrantlabsai/ragas |
| ReadMe Agent & Ask AI | uncategorised | not specified | https://readme.com |
| Redis + Ollama RAG Stack | uncategorised | MIT | https://github.com/TtheBC01/redis-ollama-RAG |
| Release Please | uncategorised | Apache-2.0 | https://github.com/googleapis/release-please |
| Renovate | uncategorised | AGPL-3.0 | https://github.com/renovatebot/renovate |
| RepoGPT | uncategorised | MIT | https://github.com/mbarinov/repogpt |
| RepoMix | uncategorised | MIT | https://github.com/microsoft/repomix |
| Respan | uncategorised | not specified | https://respan.ai |
| Rhesis AI | uncategorised | MIT | https://github.com/rhesis-ai/rhesis |
| SWE-agent | uncategorised | MIT | https://github.com/swe-agent/swe-agent |
| Sanctum | uncategorised | MIT | https://github.com/hotcoder/sanctum |
| Sandscale | uncategorised | not specified | https://sandscale.dev |
| Scalable Agentic RAG Platform (FareedKhan-dev) | uncategorised | MIT | https://github.com/FareedKhan-dev/scalable-rag-pipeline |
| Self-hosted AI Package | uncategorised | MIT | https://github.com/coleam00/ai-agents-masterclass |
| Self-hosted AI Starter Kit (n8n) | uncategorised | Apache-2.0 | https://github.com/n8n-io/self-hosted-ai-starter-kit |
| ServiceGraph MCP | uncategorised | Apache-2.0 | https://github.com/servicegraph/mcp-server |
| Shelfi AI GitHub Bot | uncategorised | not specified | https://shelfi.sh/features/github-ai-bot/ |
| Sillage | uncategorised | MIT | https://github.com/MarlBurroW/sillage |
| Skyvern | uncategorised | AGPL-3.0 | https://github.com/Skyvern-AI/skyvern |
| Smithery CLI | uncategorised | AGPL-3.0 | https://github.com/smithery-ai/cli |
| Smithery MCP Installer Server | uncategorised | GPL-3.0 | https://github.com/smithery-ai/smithery-cli-mcp |
| Source Trace | uncategorised | not specified | https://srctrace.com |
| SpaceApp | uncategorised | MIT | https://github.com/oll4com/spaceapp |
| Stagehand | uncategorised | MIT | https://github.com/browserbase/stagehand |
| Steel Browser | uncategorised | Apache-2.0 | https://github.com/steel-dev/steel-browser |
| Stenography | uncategorised | not specified | https://stenography.dev |
| Supabase MCP Server | uncategorised | Apache-2.0 | https://github.com/supabase-community/supabase-mcp |
| Superpowers | uncategorised | MIT | https://github.com/obra/superpowers |
| Superpowers Lab | uncategorised | MIT | https://github.com/obra/superpowers-lab |
| Swarms | uncategorised | MIT | https://github.com/am-will/swarms |
| Synaplan AI Platform | uncategorised | not specified | https://synaplan.com/solutions/developers |
| TabbyAPI | uncategorised | AGPL-3.0 | https://github.com/theroyallab/tabbyAPI |
| Tarsier | uncategorised | MIT | https://github.com/reworkd/tarsier |
| Testcontainers LLM | uncategorised | MIT | https://github.com/testcontainers/testcontainers-java |
| Text Generation Inference | uncategorised | Apache-2.0 | https://github.com/huggingface/text-generation-inference |
| TruLens | uncategorised | MIT | https://github.com/truera/trulens |
| Unitxt | uncategorised | Apache-2.0 | https://github.com/ibm/unitxt |
| Untrace | uncategorised | not specified | https://github.com/untrace-dev/untrace-sdk |
| UpdateBot | uncategorised | Apache-2.0 | https://github.com/jenkins-x/updatebot |
| VS Code Browser Agent Tools | uncategorised | not specified | https://code.visualstudio.com |
| VS Code Chat Copilot Samples | uncategorised | MIT | https://github.com/microsoft/vscode-chat-copilot-samples |
| Vectara Open Evaluation UI | uncategorised | not specified | https://www.vectara.com/blog/open-evaluation |
| Vercel Labs Agent Eval | uncategorised | not specified | https://github.com/vercel-labs/agent-eval |
| Web Browser MCP Server | uncategorised | not specified | https://mcpmarket.com/server/web-browser-1 |
| WebLLM | uncategorised | Apache-2.0 | https://github.com/mlc-ai/web-llm |
| WebMCP DevTools — Tool Inspector & Auditor | uncategorised | not specified | https://chromewebstore.google.com/detail/webmcp-devtools-%E2%80%94-tool-in/mkoppddbmiankfpbapbaodmamhocbbhi |
| WebMCP JavaScript Library | uncategorised | W3C | https://github.com/webmachinelearning/webmcp |
| WebVoyager | uncategorised | Apache-2.0 | https://github.com/MinorJerry/WebVoyager |
| Webagent (webagent-cloud) | uncategorised | MIT | https://github.com/webagent-cloud/webagent |
| Weights & Biases Weave | uncategorised | Apache-2.0 | https://github.com/wandb/weave |
| WhyLabs OpenLLMTelemetry | uncategorised | Apache-2.0 | https://github.com/whylabs/openllmtelemetry |
| Winy RAG Sample Stack | uncategorised | MIT | https://github.com/mfranzon/winy |
| Workflow Housekeeper | uncategorised | not specified | https://github.com/marketplace/actions/workflow-housekeeper |
| YYLO Benchmark | uncategorised | MIT | https://github.com/yylo-dev/yylo-benchmark |
| Zenity AI Observability Platform | uncategorised | not specified | https://zenity.io/platform/ai-observability |
| action-github-changelog-generator | uncategorised | not specified | https://github.com/marketplace/actions/generate-changelog |
| ai-doc-gen | uncategorised | MIT | https://github.com/divar-ir/ai-doc-gen |
| ai-smart-doc-generator | uncategorised | not specified | https://github.com/madakkuni/ai-smart-doc-generator |
| auto-changelog (cookpete) | uncategorised | MIT | https://github.com/cookpete/auto-changelog |
| auto-generate-changelog | uncategorised | not specified | https://github.com/marketplace/actions/auto-generate-changelog |
| automerge-action | uncategorised | MIT | https://github.com/pascalgn/automerge-action |
| cap-evolve | uncategorised | Apache-2.0 | https://github.com/skillberry-ai/cap-evolve |
| changelog-generator (jaywcjlove) | uncategorised | MIT | https://github.com/jaywcjlove/changelog-generator |
| cheqd MCP Toolkit | uncategorised | Apache-2.0 | https://github.com/cheqd/mcp-toolkit |
| ci-debug-action | uncategorised | not specified | https://github.com/alpacahq/ci-debug-action |
| codex-profiles | uncategorised | MIT | https://github.com/Ducksss/codex-profiles |
| dbt Agent Skills | uncategorised | Apache-2.0 | https://github.com/dbt-labs/dbt-agent-skills |
| dotskills | uncategorised | AGPL-3.0 | https://github.com/vincentkoc/dotskills |
| e2b-mcp | uncategorised | MIT | https://github.com/cased/e2b-mcp |
| git-housekeeper | uncategorised | not specified | https://github.com/mediamonks/git-housekeeper |
| helderberto/skills | uncategorised | MIT | https://github.com/helderberto/skills |
| llama-cpp-python | uncategorised | MIT | https://github.com/abetlen/llama-cpp-python |
| llama.cpp | uncategorised | MIT | https://github.com/ggml-org/llama.cpp |
| llm-llamafile | uncategorised | Apache-2.0 | https://github.com/simonw/llm-llamafile |
| mcp-cli (wong2) | uncategorised | GPL-3.0 | https://github.com/wong2/mcp-cli |
| mcp-client-go | uncategorised | not specified | https://github.com/yincongcyincong/mcp-client-go |
| mcpscan.ai | uncategorised | not specified | https://mcpscan.ai |
| mcptools | uncategorised | not specified | https://github.com/posit-dev/mcptools |
| mistral.rs | uncategorised | MIT | https://github.com/EricLBuehler/mistral.rs |
| mlx-lm | uncategorised | MIT | https://github.com/ml-explore/mlx-lm |
| nuclia-eval | uncategorised | MIT | https://github.com/nuclia/nuclia-eval |
| openllmetry | uncategorised | Apache-2.0 | https://github.com/traceloop/openllmetry |
| release-it | uncategorised | MIT | https://github.com/release-it/release-it |
| roomode | uncategorised | MIT | https://github.com/upamune/roomode |
| semantic-release | uncategorised | MIT | https://github.com/semantic-release/semantic-release |
| smol-dev | uncategorised | MIT | https://github.com/smol-ai/developer |
| stack-attack | uncategorised | MIT | https://github.com/taneliang/stack-attack |
| stack-pr | uncategorised | Apache-2.0 | https://github.com/modular/stack-pr |
| stale-repos Action | uncategorised | MIT | https://github.com/github/stale-repos |
| text-generation-webui | uncategorised | AGPL-3.0 | https://github.com/oobabooga/text-generation-webui |
| usb-rea | uncategorised | MIT | https://github.com/emirmrkaljevic/usb-rea |
| vLLM | uncategorised | Apache-2.0 | https://github.com/vllm-project/vllm |
| web-voyager | uncategorised | not specified | https://github.com/ElianBelot/web-voyager |
| whatbroke | uncategorised | MIT | https://github.com/arthi-arumugam-git/whatbroke |
| wshobson/agents | uncategorised | MIT | https://github.com/wshobson/agents |
