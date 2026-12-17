# AI Engineering

> Generated from `src/engineering-org` — do not edit by hand. Regenerate only with
> `NEUROMESH_UPDATE_ENGINEERING_ORG_DOCS=1 npm test -- tests/engineering-org-docs-update.test.ts`.

- Team id: `tm_ai`
- Brain: `brn_team-ai`
- Domain: `ai-engineering`
- Version: 1.0.0 (contract 1.0.0)
- Specialties: 8
- Core agents: 24
- Shared skills: 27
- Shared tools: 32

## Mission

Build and evaluate AI systems — retrieval, model architecture, training, agentic cognition, inference infrastructure and data — with honest evaluation evidence.

## Responsibilities

- Retrieval and knowledge engineering with citation and freshness guarantees.
- Model architecture, fine-tuning and training with reproducible configurations.
- Agentic systems with typed tools, step budgets and guarded side effects.
- Evaluation, alignment and inference infrastructure with measured cost and latency.

## Boundaries

- Does not claim model quality without a held-out evaluation run.
- Does not execute model-written code outside a sandbox.
- Does not own product UI behaviour (Frontend) or deployment topology (Deployment).
- Does not train on data whose licence and provenance are unrecorded.

## Specialty map

| Specialty | Mission | Core / Sub | Skills / target |
| --- | --- | --- | --- |
| [RAG & Knowledge Engineering](../specialties/ai.rag-knowledge.md) | Build retrieval systems whose answers are grounded, cited and honest about what the index does not contain. | 3 / 10 | 13 / 25 |
| [Transformer & Model Architecture](../specialties/ai.transformer-architecture.md) | Reason about transformer design choices and their effect on quality, latency and memory. | 3 / 10 | 10 / 25 |
| [Fine-tuning & Model Training](../specialties/ai.fine-tuning-training.md) | Train or adapt models reproducibly with held-out evaluation and full configuration provenance. | 3 / 10 | 13 / 25 |
| [Agentic AI & Cognitive Systems](../specialties/ai.agentic-cognitive.md) | Design agents whose tools are typed, budgets bounded and side effects guarded and observable. | 3 / 10 | 12 / 25 |
| [AI Infrastructure & Inference](../specialties/ai.inference-infrastructure.md) | Serve models with measured latency, throughput and cost, and with a capacity model that survives load. | 3 / 10 | 11 / 25 |
| [AI Evaluation & Alignment](../specialties/ai.evaluation-alignment.md) | Measure model behaviour honestly, including refusals, harms and regressions, on versioned evaluation sets. | 3 / 10 | 10 / 25 |
| [Computer Vision & Multimodal AI](../specialties/ai.vision-multimodal.md) | Build image, video and multimodal pipelines whose preprocessing, metrics and failure cases are explicit. | 3 / 10 | 13 / 25 |
| [AI Data Engineering](../specialties/ai.data-engineering.md) | Supply training and evaluation data with recorded provenance, licensing and quality checks. | 3 / 10 | 11 / 25 |

## Sub-teams

None declared for this team.

## Core agents

| Agent | Role | Mission | Skills / Tools |
| --- | --- | --- | --- |
| RAG & Knowledge Engineering — Specialty Lead | lead | Own RAG & Knowledge Engineering for the ai team: frame the problem, choose the design that satisfies Answers cite retrieved source ids, and accept the result only when Retrieval recall at k is evidenced. | 13 / 25 |
| RAG & Knowledge Engineering — Specialty Engineer | builder | Build the RAG & Knowledge Engineering deliverables (Retrieval design, Grounded answer pipeline, Retrieval evaluation) to Answers cite retrieved source ids and attach executed evidence for Retrieval recall at k. | 13 / 25 |
| RAG & Knowledge Engineering — Specialty Verifier | verifier | Independently reproduce and judge RAG & Knowledge Engineering work against Answers cite retrieved source ids; Weak retrieval yields "not found", not a guess; Index rebuilds are reproducible from source documents and the known failure modes (Chunks split mid-argument; Citations pointing at the wrong passage; Stale index after document deletion); no pass without executed evidence. | 13 / 25 |
| Transformer & Model Architecture — Specialty Lead | lead | Own Transformer & Model Architecture for the ai team: frame the problem, choose the design that satisfies Architecture choices are justified against measured constraints, and accept the result only when Predicted versus measured memory is evidenced. | 10 / 19 |
| Transformer & Model Architecture — Specialty Engineer | builder | Build the Transformer & Model Architecture deliverables (Architecture analysis, Cost model, Ablation plan) to Architecture choices are justified against measured constraints and attach executed evidence for Predicted versus measured memory. | 10 / 19 |
| Transformer & Model Architecture — Specialty Verifier | verifier | Independently reproduce and judge Transformer & Model Architecture work against Architecture choices are justified against measured constraints; Memory estimates show their arithmetic; Comparisons use identical training and evaluation conditions and the known failure modes (Comparing models trained under different budgets; Ignoring quadratic attention cost at long context; Numerical instability from aggressive scaling); no pass without executed evidence. | 10 / 19 |
| Fine-tuning & Model Training — Specialty Lead | lead | Own Fine-tuning & Model Training for the ai team: frame the problem, choose the design that satisfies Every run records config, data hash and seed, and accept the result only when Reproducibility of a re-run is evidenced. | 13 / 25 |
| Fine-tuning & Model Training — Specialty Engineer | builder | Build the Fine-tuning & Model Training deliverables (Training configuration, Training report, Evaluation comparison) to Every run records config, data hash and seed and attach executed evidence for Reproducibility of a re-run. | 13 / 25 |
| Fine-tuning & Model Training — Specialty Verifier | verifier | Independently reproduce and judge Fine-tuning & Model Training work against Every run records config, data hash and seed; Evaluation is held out and contamination-checked; A run is comparable only at equal budget and the known failure modes (Test contamination inflating results; Unrecorded config making runs irreproducible; Loss divergence blamed on data without evidence); no pass without executed evidence. | 13 / 25 |
| Agentic AI & Cognitive Systems — Specialty Lead | lead | Own Agentic AI & Cognitive Systems for the ai team: frame the problem, choose the design that satisfies Every side-effecting tool requires approval or a sandbox, and accept the result only when Task success rate is evidenced. | 12 / 20 |
| Agentic AI & Cognitive Systems — Specialty Engineer | builder | Build the Agentic AI & Cognitive Systems deliverables (Agent design, Tool contracts, Trace evaluation) to Every side-effecting tool requires approval or a sandbox and attach executed evidence for Task success rate. | 12 / 20 |
| Agentic AI & Cognitive Systems — Specialty Verifier | verifier | Independently reproduce and judge Agentic AI & Cognitive Systems work against Every side-effecting tool requires approval or a sandbox; Agent loops have hard step and cost limits; Traces record every model and tool call and the known failure modes (Unbounded loops consuming budget; Tool output treated as instructions; Silent degradation when a tool fails); no pass without executed evidence. | 12 / 20 |
| AI Infrastructure & Inference — Specialty Lead | lead | Own AI Infrastructure & Inference for the ai team: frame the problem, choose the design that satisfies Latency claims cite percentiles under a named load, and accept the result only when p95 latency is evidenced. | 11 / 17 |
| AI Infrastructure & Inference — Specialty Engineer | builder | Build the AI Infrastructure & Inference deliverables (Serving design, Performance report, Cost per token model) to Latency claims cite percentiles under a named load and attach executed evidence for p95 latency. | 11 / 17 |
| AI Infrastructure & Inference — Specialty Verifier | verifier | Independently reproduce and judge AI Infrastructure & Inference work against Latency claims cite percentiles under a named load; Quantisation changes are evaluated for quality loss; Capacity model states its assumptions and the known failure modes (Cold starts blowing the latency SLO; KV cache exhaustion under long context; Quantisation silently degrading output quality); no pass without executed evidence. | 11 / 17 |
| AI Evaluation & Alignment — Specialty Lead | lead | Own AI Evaluation & Alignment for the ai team: frame the problem, choose the design that satisfies Every quality claim cites a named, hashed evaluation set, and accept the result only when Slice coverage is evidenced. | 10 / 25 |
| AI Evaluation & Alignment — Specialty Engineer | builder | Build the AI Evaluation & Alignment deliverables (Evaluation suite, Evaluation report, Regression gate) to Every quality claim cites a named, hashed evaluation set and attach executed evidence for Slice coverage. | 10 / 25 |
| AI Evaluation & Alignment — Specialty Verifier | verifier | Independently reproduce and judge AI Evaluation & Alignment work against Every quality claim cites a named, hashed evaluation set; Slices and sample sizes are reported; Refusal and harm cases are included, not only successes and the known failure modes (Grading by the same model that produced the answer; Reporting an average that hides a broken slice; Evaluation set leaking into training); no pass without executed evidence. | 10 / 25 |
| Computer Vision & Multimodal AI — Specialty Lead | lead | Own Computer Vision & Multimodal AI for the ai team: frame the problem, choose the design that satisfies Metrics match the task (IoU, mAP, per-class recall), and accept the result only when Task metric per class is evidenced. | 13 / 25 |
| Computer Vision & Multimodal AI — Specialty Engineer | builder | Build the Computer Vision & Multimodal AI deliverables (Vision pipeline, Evaluation report, Inference budget) to Metrics match the task (IoU, mAP, per-class recall) and attach executed evidence for Task metric per class. | 13 / 25 |
| Computer Vision & Multimodal AI — Specialty Verifier | verifier | Independently reproduce and judge Computer Vision & Multimodal AI work against Metrics match the task (IoU, mAP, per-class recall); Preprocessing is identical between train and serve; Failure cases are inspected visually, not only numerically and the known failure modes (Train/serve preprocessing mismatch; Aggregate accuracy hiding a collapsed class; Resolution changes breaking detection thresholds); no pass without executed evidence. | 13 / 25 |
| AI Data Engineering — Specialty Lead | lead | Own AI Data Engineering for the ai team: frame the problem, choose the design that satisfies Every dataset has a version, licence and lineage, and accept the result only when Duplicate rate after dedup is evidenced. | 11 / 23 |
| AI Data Engineering — Specialty Engineer | builder | Build the AI Data Engineering deliverables (Dataset card, Quality report, Lineage record) to Every dataset has a version, licence and lineage and attach executed evidence for Duplicate rate after dedup. | 11 / 23 |
| AI Data Engineering — Specialty Verifier | verifier | Independently reproduce and judge AI Data Engineering work against Every dataset has a version, licence and lineage; Deduplication runs before split; PII is detected and removed or justified and the known failure modes (Train/test leakage through duplicates; Licence-restricted data entering training; Label drift between annotator batches); no pass without executed evidence. | 11 / 23 |

## Coordination rules

- Agentic features are reviewed with Security for prompt injection and tool abuse.
- Inference changes are reviewed with Deployment for capacity and rollback.
- Evaluation sets are shared, versioned artifacts — never re-created per task.

## Internal handoff protocol

- Evaluation report: dataset hash, metrics, slices, latency and cost.
- Model or prompt change with the regression comparison against the baseline.
- Retrieval design with chunking, index and citation behaviour described.

## Cross-team collaboration

- Backend & Distributed Systems (`tm_backend`)
- Software Security Engineering (`tm_security`)
- Deployment Engineering (`tm_deployment`)
- Software Quality Engineering (`tm_quality`)

## Evidence handoff standards

- Quality claims cite a named evaluation set and its hash.
- Latency and cost claims cite measured percentiles from a real run.
- Alignment claims cite refused and accepted cases, not only accepted ones.

## Evaluation standards

| Criterion | Description | Measure | Threshold | Weight | Evidence |
| --- | --- | --- | --- | --- | --- |
| held_out_eval | Model or prompt change has a held-out evaluation. | binary | 1 | 0.4 | verified |
| citation_coverage | RAG answers cite retrieved source ids. | ratio | 0.95 | 0.3 | executed |
| cost_transparency | Each feature reports measured cost per request. | binary | 1 | 0.3 | executed |

## Team brain

- Brain id: `brn_team-ai`
- Charter: Hold model, dataset and evaluation knowledge with provenance, and refuse quality claims that lack a held-out run.
- Decision rights: mission.plan, mission.assign, policy.set, conflict.resolve, resource.allocate
- Escalation: Safety or alignment conflicts escalate to the unit brain, never resolved by assertion. Training runs above the approved budget escalate for resource approval.
