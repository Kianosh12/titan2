# Deployment Engineering

> Generated from `src/engineering-org` — do not edit by hand. Regenerate only with
> `NEUROMESH_UPDATE_ENGINEERING_ORG_DOCS=1 npm test -- tests/engineering-org-docs-update.test.ts`.

- Team id: `tm_deployment`
- Brain: `brn_team-deployment`
- Domain: `deployment-engineering`
- Version: 1.0.0 (contract 1.0.0)
- Specialties: 10
- Core agents: 30
- Shared skills: 24
- Shared tools: 29

## Mission

Move changes into environments safely: reproducible builds, infrastructure as code, progressive rollout, verification and fast rollback.

## Responsibilities

- Build and release pipelines with reproducible, pinned artifacts.
- Infrastructure as code, environment parity and configuration discipline.
- Progressive delivery: canary, health gates, automated rollback.
- Runtime operations: containers, orchestration, capacity and cost control.

## Boundaries

- Does not change application behaviour to make a deploy pass.
- Does not deploy without a verified artifact and a tested rollback.
- Does not hold production credentials outside the approved secret store.
- Does not own incident communication policy (SRE/quality governance).

## Specialty map

| Specialty | Mission | Core / Sub | Skills / target |
| --- | --- | --- | --- |
| [Workers & Pages Edge Deployment](../specialties/dep.workers-pages-deployment.md) | Deploy edge workers and static sites with preview parity, binding discipline and verified rollback. | 3 / 10 | 9 / 25 |
| [VPS Engineering](../specialties/dep.vps.md) | Run services on virtual private servers with reproducible provisioning, hardening and recovery. | 3 / 10 | 15 / 25 |
| [Linux & Windows Server Deployment](../specialties/dep.server-deployment.md) | Deploy server workloads with explicit service definitions, health gates and predictable restart behaviour. | 3 / 10 | 16 / 25 |
| [Docker & Container Engineering](../specialties/dep.docker-containers.md) | Build small, reproducible, non-root images with correct caching and no build-time secrets. | 3 / 10 | 6 / 25 |
| [Kubernetes Engineering](../specialties/dep.kubernetes.md) | Run workloads on Kubernetes with correct probes, resources, rollout strategy and rollback. | 3 / 10 | 11 / 25 |
| [Serverless Deployment](../specialties/dep.serverless.md) | Deploy managed functions and event sources with correct concurrency, retries and cost controls. | 3 / 10 | 11 / 25 |
| [Hosting Platforms Engineering](../specialties/dep.hosting-platforms.md) | Operate platform hosting (PaaS and managed runtimes) with environment parity and explicit limits. | 3 / 10 | 9 / 25 |
| [CI/CD & Release Engineering](../specialties/dep.cicd-release.md) | Build pipelines that produce verifiable artifacts and gate releases on evidence, not on schedules. | 3 / 10 | 8 / 25 |
| [Deployment Verification](../specialties/dep.deployment-verification.md) | Prove a deployment is the intended artifact and is healthy before traffic depends on it. | 3 / 10 | 14 / 25 |
| [Rollback & Recovery Engineering](../specialties/dep.rollback-recovery.md) | Make every deployment reversible within a stated time, and prove the reversal under load. | 3 / 10 | 14 / 25 |

## Sub-teams

None declared for this team.

## Core agents

| Agent | Role | Mission | Skills / Tools |
| --- | --- | --- | --- |
| Workers & Pages Edge Deployment — Specialty Lead | lead | Own Workers & Pages Edge Deployment for the deployment team: frame the problem, choose the design that satisfies Every deploy is verified in a preview before production, and accept the result only when Preview parity is evidenced. | 9 / 18 |
| Workers & Pages Edge Deployment — Specialty Engineer | builder | Build the Workers & Pages Edge Deployment deliverables (Worker deployment, Preview verification, Rollback record) to Every deploy is verified in a preview before production and attach executed evidence for Preview parity. | 9 / 18 |
| Workers & Pages Edge Deployment — Specialty Verifier | verifier | Independently reproduce and judge Workers & Pages Edge Deployment work against Every deploy is verified in a preview before production; Secrets live in the platform store, never in the bundle; Rollback target is identified before deploy and the known failure modes (Binding missing in production only; CPU limit exceeded on a cold path; Secret baked into the client bundle); no pass without executed evidence. | 9 / 18 |
| VPS Engineering — Specialty Lead | lead | Own VPS Engineering for the deployment team: frame the problem, choose the design that satisfies Server state is reproducible from a recipe, and accept the result only when Provisioning reproducibility is evidenced. | 15 / 16 |
| VPS Engineering — Specialty Engineer | builder | Build the VPS Engineering deliverables (Provisioning recipe, Hardening baseline, Recovery plan) to Server state is reproducible from a recipe and attach executed evidence for Provisioning reproducibility. | 15 / 16 |
| VPS Engineering — Specialty Verifier | verifier | Independently reproduce and judge VPS Engineering work against Server state is reproducible from a recipe; Access is key-based and least privilege; Restore is tested from a snapshot and the known failure modes (Snowflake server configuration; Password SSH exposed to the internet; Untested snapshot restore); no pass without executed evidence. | 15 / 16 |
| Linux & Windows Server Deployment — Specialty Lead | lead | Own Linux & Windows Server Deployment for the deployment team: frame the problem, choose the design that satisfies Every service declares health and restart policy, and accept the result only when Deploy failure rate is evidenced. | 16 / 22 |
| Linux & Windows Server Deployment — Specialty Engineer | builder | Build the Linux & Windows Server Deployment deliverables (Service deployment, Health gate, Restart procedure) to Every service declares health and restart policy and attach executed evidence for Deploy failure rate. | 16 / 22 |
| Linux & Windows Server Deployment — Specialty Verifier | verifier | Independently reproduce and judge Linux & Windows Server Deployment work against Every service declares health and restart policy; Deploy drains connections before restart; Configuration is environment-specific, not code-specific and the known failure modes (Restart dropping in-flight requests; Health check that passes while dependencies fail; Config drift between nodes); no pass without executed evidence. | 16 / 22 |
| Docker & Container Engineering — Specialty Lead | lead | Own Docker & Container Engineering for the deployment team: frame the problem, choose the design that satisfies Images build reproducibly and run as non-root, and accept the result only when Image size is evidenced. | 6 / 16 |
| Docker & Container Engineering — Specialty Engineer | builder | Build the Docker & Container Engineering deliverables (Dockerfile, Image report, Run contract) to Images build reproducibly and run as non-root and attach executed evidence for Image size. | 6 / 16 |
| Docker & Container Engineering — Specialty Verifier | verifier | Independently reproduce and judge Docker & Container Engineering work against Images build reproducibly and run as non-root; No secret is present in any layer; Base images are pinned and patched and the known failure modes (Secret copied then deleted but still in a layer; Caching broken by copying the whole context; Running as root in production); no pass without executed evidence. | 6 / 16 |
| Kubernetes Engineering — Specialty Lead | lead | Own Kubernetes Engineering for the deployment team: frame the problem, choose the design that satisfies Every workload declares requests and limits, and accept the result only when Workloads with limits is evidenced. | 11 / 12 |
| Kubernetes Engineering — Specialty Engineer | builder | Build the Kubernetes Engineering deliverables (Workload manifests, Rollout plan, Capacity note) to Every workload declares requests and limits and attach executed evidence for Workloads with limits. | 11 / 12 |
| Kubernetes Engineering — Specialty Verifier | verifier | Independently reproduce and judge Kubernetes Engineering work against Every workload declares requests and limits; Probes distinguish liveness from readiness; Rollout has a disruption budget and a rollback and the known failure modes (Missing limits causing node pressure; Liveness probe killing a slow-starting pod; Rollout without a disruption budget); no pass without executed evidence. | 11 / 12 |
| Serverless Deployment — Specialty Lead | lead | Own Serverless Deployment for the deployment team: frame the problem, choose the design that satisfies Retries are idempotent or dead-lettered, and accept the result only when Error rate is evidenced. | 11 / 12 |
| Serverless Deployment — Specialty Engineer | builder | Build the Serverless Deployment deliverables (Function deployment, Retry policy, Cost and concurrency plan) to Retries are idempotent or dead-lettered and attach executed evidence for Error rate. | 11 / 12 |
| Serverless Deployment — Specialty Verifier | verifier | Independently reproduce and judge Serverless Deployment work against Retries are idempotent or dead-lettered; Concurrency limits are set explicitly; Every function has structured logs and tracing and the known failure modes (Infinite retry on a poisoned event; Cold start exceeding the caller timeout; Unbounded concurrency exhausting downstream); no pass without executed evidence. | 11 / 12 |
| Hosting Platforms Engineering — Specialty Lead | lead | Own Hosting Platforms Engineering for the deployment team: frame the problem, choose the design that satisfies Environment parity is verified, not assumed, and accept the result only when Environment parity is evidenced. | 9 / 13 |
| Hosting Platforms Engineering — Specialty Engineer | builder | Build the Hosting Platforms Engineering deliverables (Platform configuration, Parity report, Limit inventory) to Environment parity is verified, not assumed and attach executed evidence for Environment parity. | 9 / 13 |
| Hosting Platforms Engineering — Specialty Verifier | verifier | Independently reproduce and judge Hosting Platforms Engineering work against Environment parity is verified, not assumed; Platform limits are documented before design; Secrets come from the platform store and the known failure modes (Preview and production using different runtimes; Scaling blocked by an undocumented quota; Secret in a build log); no pass without executed evidence. | 9 / 13 |
| CI/CD & Release Engineering — Specialty Lead | lead | Own CI/CD & Release Engineering for the deployment team: frame the problem, choose the design that satisfies Pipelines are deterministic and cached safely, and accept the result only when Pipeline duration is evidenced. | 8 / 14 |
| CI/CD & Release Engineering — Specialty Engineer | builder | Build the CI/CD & Release Engineering deliverables (Pipeline definition, Release process, Pipeline report) to Pipelines are deterministic and cached safely and attach executed evidence for Pipeline duration. | 8 / 14 |
| CI/CD & Release Engineering — Specialty Verifier | verifier | Independently reproduce and judge CI/CD & Release Engineering work against Pipelines are deterministic and cached safely; Artifacts are digest-pinned and traceable to a commit; Gates consume evidence, never a summary and the known failure modes (Cache poisoning across branches; Gate that passes on missing evidence; Release without a traceable artifact); no pass without executed evidence. | 8 / 14 |
| Deployment Verification — Specialty Lead | lead | Own Deployment Verification for the deployment team: frame the problem, choose the design that satisfies Digest is compared, not assumed, and accept the result only when Verified deploy ratio is evidenced. | 14 / 21 |
| Deployment Verification — Specialty Engineer | builder | Build the Deployment Verification deliverables (Verification plan, Deployment record, Incident trigger) to Digest is compared, not assumed and attach executed evidence for Verified deploy ratio. | 14 / 21 |
| Deployment Verification — Specialty Verifier | verifier | Independently reproduce and judge Deployment Verification work against Digest is compared, not assumed; Health gates observe real signals after rollout; Verification window is long enough for the SLO and the known failure modes (Smoke test hitting the old version; Gate observed for too short a window; Digest mismatch ignored); no pass without executed evidence. | 14 / 21 |
| Rollback & Recovery Engineering — Specialty Lead | lead | Own Rollback & Recovery Engineering for the deployment team: frame the problem, choose the design that satisfies Rollback is drilled before it is needed, and accept the result only when Measured rollback time is evidenced. | 14 / 21 |
| Rollback & Recovery Engineering — Specialty Engineer | builder | Build the Rollback & Recovery Engineering deliverables (Rollback runbook, Drill report, Data impact note) to Rollback is drilled before it is needed and attach executed evidence for Measured rollback time. | 14 / 21 |
| Rollback & Recovery Engineering — Specialty Verifier | verifier | Independently reproduce and judge Rollback & Recovery Engineering work against Rollback is drilled before it is needed; Data changes are reversible or explicitly one-way with approval; Recovery time is measured, not estimated and the known failure modes (Rollback that requires a schema reversal nobody tested; Traffic shifted before the old version is warm; Backup restored but not verified); no pass without executed evidence. | 14 / 21 |

## Coordination rules

- Release gates require the owning team’s verification evidence.
- Schema migrations are sequenced with Backend before rollout.
- Rollback drills are scheduled with the service owners.

## Internal handoff protocol

- Release record: artifact digest, environment, gate results, rollback command.
- Infrastructure change: plan output, applied diff and drift status.
- Post-deploy verification: health signals captured after rollout.

## Cross-team collaboration

- Backend & Distributed Systems (`tm_backend`)
- Software Security Engineering (`tm_security`)
- Network Engineering (`tm_network`)
- Operating Systems Engineering (`tm_os`)
- Test Engineering (`tm_test`)

## Evidence handoff standards

- Deployment claims cite the artifact digest and the gate output.
- Rollback claims cite an executed drill, not a script that exists.
- Infrastructure claims cite plan output and the applied state.

## Evaluation standards

| Criterion | Description | Measure | Threshold | Weight | Evidence |
| --- | --- | --- | --- | --- | --- |
| artifact_pinning | Every deployment uses a digest-pinned artifact. | binary | 1 | 0.35 | verified |
| rollback_drill | Rollback was executed for the release path. | binary | 1 | 0.35 | executed |
| post_deploy_health | Health gates were observed after rollout. | binary | 1 | 0.3 | executed |

## Team brain

- Brain id: `brn_team-deployment`
- Charter: Hold environment topology, release history and rollback knowledge, and refuse a release that has no verified artifact or tested rollback.
- Decision rights: mission.plan, mission.assign, mission.approve, resource.allocate, conflict.resolve
- Escalation: A failed health gate triggers rollback first and escalation second. Capacity or cost exceptions escalate to the unit brain.
