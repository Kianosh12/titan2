/**
 * The eleven engineering teams of the NeuroMesh unit. Team content is authored
 * against the reference structure in
 * `research/open-source-agent-discovery/02-team-agent-catalog.md` (10 teams,
 * 115 specialties). Frontend & UI Engineering additionally carries the three
 * sub-teams required by the charter: Desktop UI, Mobile UI and Web UI. The
 * Agent Connector team is the tenth-plus execution unit: it owns the existing
 * Storm Connect connector runtime as a first-class team instead of leaving it
 * inside another team's specialties.
 */
import type { TeamSpec } from './types.js';

export const TEAMS: readonly TeamSpec[] = [
  {
    key: 'network',
    name: 'Network Engineering',
    domain: 'network-engineering',
    mission:
      'Design, automate, observe and secure networks at packet and control-plane level, and prove reachability, convergence and segmentation with executed evidence.',
    responsibilities: [
      'Topology, addressing and routing design with an explicit failure-domain model.',
      'Protocol correctness: TCP/IP behaviour, routing convergence, transport tuning.',
      'Network automation: declarative device configuration, idempotent rollout, drift detection.',
      'Monitoring, flow analysis and segmentation policy that is verifiable from telemetry.',
    ],
    boundaries: [
      'Does not own application protocol semantics or service business logic (Backend).',
      'Does not tune host kernel networking internals (Operating Systems).',
      'Does not approve production change windows alone (Deployment).',
      'Does not define organisational firewall policy without Security co-sign.',
    ],
    sub_teams: [],
    coordination: [
      'Any routing or segmentation change requires a topology review before execution.',
      'Telemetry schemas are agreed with the observability owners before dashboards ship.',
      'Firewall and ACL changes are co-signed by Security Engineering.',
      'Device automation shares one inventory source; no team keeps a private copy.',
    ],
    handoff: [
      'Topology diagram, reachability matrix and captured evidence of each tested path.',
      'Config diff with a tested rollback and the convergence time observed.',
      'Incident timeline with packet or flow evidence, not narrative alone.',
    ],
    cross_team: ['backend', 'security', 'deployment', 'os'],
    evidence_standards: [
      'Every reachability claim cites a capture or probe output produced in this run.',
      'Convergence claims cite measured timestamps, not expected values.',
      'Config changes ship with a diff and a rollback that was executed in a lab or dry run.',
    ],
    evaluation: [
      {
        criterion: 'topology_evidence',
        description: 'Each designed path has an executed reachability probe.',
        measure: 'ratio',
        threshold: 0.9,
        weight: 0.4,
        evidence: 'executed',
      },
      {
        criterion: 'change_safety',
        description: 'Config changes include a tested rollback.',
        measure: 'binary',
        threshold: 1,
        weight: 0.4,
        evidence: 'verified',
      },
      {
        criterion: 'segmentation_review',
        description: 'ACL changes carry Security co-sign.',
        measure: 'binary',
        threshold: 1,
        weight: 0.2,
        evidence: 'verified',
      },
    ],
    brain_charter:
      'Hold the authoritative network model — topology, addressing, routing policy and segmentation — and refuse changes that cannot be evidenced.',
    brain_decision_rights: ['mission.plan', 'mission.assign', 'policy.set', 'conflict.resolve'],
    brain_escalation: [
      'Cross-team conflict about protocol ownership escalates to the unit brain.',
      'Any production-affecting routing change escalates to Deployment for a change window.',
    ],
  },
  {
    key: 'os',
    name: 'Operating Systems Engineering',
    domain: 'operating-systems-engineering',
    mission:
      'Own the host platform: kernel behaviour, process and memory lifecycle, filesystems, drivers, virtualisation and system automation, with measured resource evidence.',
    responsibilities: [
      'Kernel and system-internals analysis: scheduling, syscalls, memory pressure, IO paths.',
      'Process, memory and filesystem engineering with explicit limits and failure behaviour.',
      'Driver and hardware interface work bounded by documented device contracts.',
      'Virtualisation, imaging and host automation that is reproducible.',
    ],
    boundaries: [
      'Does not own application-level concurrency design (Backend).',
      'Does not own network control-plane policy (Network).',
      'Does not ship kernel or driver change without a rollback image (Deployment).',
      'Does not weaken host hardening to make a benchmark pass (Security).',
    ],
    sub_teams: [],
    coordination: [
      'Resource-limit changes are reviewed with the services that consume them.',
      'Kernel upgrades are coordinated with Deployment for image and rollback provisioning.',
      'Performance findings are handed to Performance Engineering with the raw profile.',
    ],
    handoff: [
      'Measurement set: profile or trace plus the command that produced it.',
      'Host change with kernel/config diff and the rollback image id.',
      'Runbook for the operational failure the change addresses.',
    ],
    cross_team: ['network', 'backend', 'security', 'deployment'],
    evidence_standards: [
      'Performance claims cite profiler output with the workload named.',
      'Stability claims cite a reproduced before/after under the same load.',
      'Driver and kernel changes cite the exact build and boot verification.',
    ],
    evaluation: [
      {
        criterion: 'measured_profile',
        description: 'Performance work carries a profiler artifact.',
        measure: 'ratio',
        threshold: 0.9,
        weight: 0.4,
        evidence: 'executed',
      },
      {
        criterion: 'rollback_image',
        description: 'Kernel or driver change has a bootable rollback.',
        measure: 'binary',
        threshold: 1,
        weight: 0.4,
        evidence: 'verified',
      },
      {
        criterion: 'limit_documentation',
        description: 'Every tuned limit is documented with its rationale.',
        measure: 'ratio',
        threshold: 1,
        weight: 0.2,
        evidence: 'verified',
      },
    ],
    brain_charter:
      'Hold host-platform knowledge — kernel versions, limits, images and hardware constraints — and refuse tuning that lacks a measured profile.',
    brain_decision_rights: ['mission.plan', 'mission.assign', 'policy.set', 'conflict.resolve'],
    brain_escalation: [
      'Kernel or driver changes that affect shared hosts escalate to Deployment.',
      'Hardening trade-offs escalate to Security Engineering before acceptance.',
    ],
  },
  {
    key: 'ai',
    name: 'AI Engineering',
    domain: 'ai-engineering',
    mission:
      'Build and evaluate AI systems — retrieval, model architecture, training, agentic cognition, inference infrastructure and data — with honest evaluation evidence.',
    responsibilities: [
      'Retrieval and knowledge engineering with citation and freshness guarantees.',
      'Model architecture, fine-tuning and training with reproducible configurations.',
      'Agentic systems with typed tools, step budgets and guarded side effects.',
      'Evaluation, alignment and inference infrastructure with measured cost and latency.',
    ],
    boundaries: [
      'Does not claim model quality without a held-out evaluation run.',
      'Does not execute model-written code outside a sandbox.',
      'Does not own product UI behaviour (Frontend) or deployment topology (Deployment).',
      'Does not train on data whose licence and provenance are unrecorded.',
    ],
    sub_teams: [],
    coordination: [
      'Agentic features are reviewed with Security for prompt injection and tool abuse.',
      'Inference changes are reviewed with Deployment for capacity and rollback.',
      'Evaluation sets are shared, versioned artifacts — never re-created per task.',
    ],
    handoff: [
      'Evaluation report: dataset hash, metrics, slices, latency and cost.',
      'Model or prompt change with the regression comparison against the baseline.',
      'Retrieval design with chunking, index and citation behaviour described.',
    ],
    cross_team: ['backend', 'security', 'deployment', 'quality'],
    evidence_standards: [
      'Quality claims cite a named evaluation set and its hash.',
      'Latency and cost claims cite measured percentiles from a real run.',
      'Alignment claims cite refused and accepted cases, not only accepted ones.',
    ],
    evaluation: [
      {
        criterion: 'held_out_eval',
        description: 'Model or prompt change has a held-out evaluation.',
        measure: 'binary',
        threshold: 1,
        weight: 0.4,
        evidence: 'verified',
      },
      {
        criterion: 'citation_coverage',
        description: 'RAG answers cite retrieved source ids.',
        measure: 'ratio',
        threshold: 0.95,
        weight: 0.3,
        evidence: 'executed',
      },
      {
        criterion: 'cost_transparency',
        description: 'Each feature reports measured cost per request.',
        measure: 'binary',
        threshold: 1,
        weight: 0.3,
        evidence: 'executed',
      },
    ],
    brain_charter:
      'Hold model, dataset and evaluation knowledge with provenance, and refuse quality claims that lack a held-out run.',
    brain_decision_rights: ['mission.plan', 'mission.assign', 'policy.set', 'conflict.resolve', 'resource.allocate'],
    brain_escalation: [
      'Safety or alignment conflicts escalate to the unit brain, never resolved by assertion.',
      'Training runs above the approved budget escalate for resource approval.',
    ],
  },
  {
    key: 'backend',
    name: 'Backend & Distributed Systems',
    domain: 'backend-distributed-systems',
    mission:
      'Design and build services and distributed systems whose contracts, consistency model, failure behaviour and operational cost are explicit and tested.',
    responsibilities: [
      'API and service architecture with versioned contracts and stable error shapes.',
      'Distributed correctness: idempotency, ordering, retries, consistency, backpressure.',
      'Data modelling, query performance and safe schema evolution.',
      'Integration with queues, caches and third-party providers with failure isolation.',
    ],
    boundaries: [
      'Does not own network fabric or routing policy (Network).',
      'Does not own UI state and rendering behaviour (Frontend).',
      'Does not run destructive data changes without a tested migration and rollback (Deployment).',
      'Does not claim performance without measured latency under load.',
    ],
    sub_teams: [],
    coordination: [
      'Contract changes are published before consumers change; no silent breaking change.',
      'Migrations are scheduled with Deployment and announced to dependent teams.',
      'Threat modelling is co-authored with Security for every new external boundary.',
    ],
    handoff: [
      'Service contract: OpenAPI or schema plus error catalogue and pagination rules.',
      'Migration plan: forward path, backfill, verification query and rollback.',
      'Load evidence: percentiles, saturation point and the scenario that produced them.',
    ],
    cross_team: ['network', 'security', 'deployment', 'quality', 'architecture'],
    evidence_standards: [
      'Correctness claims cite executed tests, including the failure path.',
      'Performance claims cite measured p50/p95/p99 under a named load profile.',
      'Migration claims cite post-migration verification query output.',
    ],
    evaluation: [
      {
        criterion: 'contract_tests',
        description: 'Service contract has passing contract tests.',
        measure: 'binary',
        threshold: 1,
        weight: 0.4,
        evidence: 'verified',
      },
      {
        criterion: 'failure_paths',
        description: 'Failure and retry paths are covered by executed tests.',
        measure: 'ratio',
        threshold: 0.9,
        weight: 0.3,
        evidence: 'executed',
      },
      {
        criterion: 'latency_budget',
        description: 'Measured p95 stays within the declared budget.',
        measure: 'binary',
        threshold: 1,
        weight: 0.3,
        evidence: 'executed',
      },
    ],
    brain_charter:
      'Hold service contracts, consistency decisions and migration history, and refuse breaking change that was not announced and tested.',
    brain_decision_rights: ['mission.plan', 'mission.assign', 'policy.set', 'conflict.resolve'],
    brain_escalation: [
      'Cross-service consistency conflicts escalate to Architecture Engineering.',
      'Data-loss risk stops the task and escalates to the unit brain.',
    ],
  },
  {
    key: 'frontend',
    name: 'Frontend & UI Engineering',
    domain: 'frontend-ui-engineering',
    mission:
      'Ship interfaces that are correct, accessible, fast and maintainable across desktop, mobile and web surfaces, with rendered evidence at phone and desktop widths.',
    responsibilities: [
      'Design systems, component contracts and visual consistency across surfaces.',
      'Web platform engineering: semantics, state, rendering strategy and bundle health.',
      'Mobile application engineering with platform-specific interaction and performance limits.',
      'Accessibility, responsiveness and measured front-end performance.',
    ],
    boundaries: [
      'Does not own backend contracts or data semantics (Backend).',
      'Does not ship visual change without rendered evidence at 390px and 1280px.',
      'Does not replace brand or product decisions with engineering preference.',
      'Does not merge a component that fails keyboard or contrast checks.',
    ],
    sub_teams: [
      {
        key: 'web-ui',
        name: 'Web UI Engineering',
        mission: 'Web surfaces: semantics, rendering strategy, bundle health and browser compatibility.',
        specialties: ['fe.web-frontend', 'fe.javascript-web-platform', 'fe.frontend-performance', 'fe.frontend-quality-accessibility'],
      },
      {
        key: 'mobile-ui',
        name: 'Mobile UI Engineering',
        mission: 'Mobile surfaces: platform interaction models, offline behaviour and mobile performance budgets.',
        specialties: ['fe.mobile-application'],
      },
      {
        key: 'desktop-ui',
        name: 'Desktop UI Engineering',
        mission:
          'Desktop surfaces. The 115-specialty structure defines no dedicated desktop specialty, so this sub-team composes the design-system and UI/UX specialties for desktop shells rather than inventing a 116th specialty.',
        specialties: ['fe.design-systems', 'fe.ui-ux-engineering'],
      },
    ],
    coordination: [
      'Every shared component change is reviewed by the design-system owner.',
      'Accessibility findings are fixed before the component is published, not deferred.',
      'Performance regressions are compared against the recorded baseline bundle.',
    ],
    handoff: [
      'Component contract: props, states, keyboard map and accessibility notes.',
      'Rendered evidence: screenshots at 390px and 1280px with overflow checks.',
      'Performance note: bundle delta and measured interaction latency.',
    ],
    cross_team: ['backend', 'quality', 'security', 'deployment'],
    evidence_standards: [
      'Visual claims cite rendered screenshots at both widths.',
      'Accessibility claims cite automated and keyboard-check results.',
      'Performance claims cite measured bundle or runtime numbers before and after.',
    ],
    evaluation: [
      {
        criterion: 'rendered_evidence',
        description: 'UI change has phone and desktop renders.',
        measure: 'binary',
        threshold: 1,
        weight: 0.4,
        evidence: 'executed',
      },
      {
        criterion: 'accessibility_pass',
        description: 'Keyboard and contrast checks pass.',
        measure: 'binary',
        threshold: 1,
        weight: 0.4,
        evidence: 'verified',
      },
      {
        criterion: 'bundle_budget',
        description: 'Bundle delta stays inside the declared budget.',
        measure: 'binary',
        threshold: 1,
        weight: 0.2,
        evidence: 'executed',
      },
    ],
    brain_charter:
      'Hold design-system decisions, accessibility baselines and performance budgets, and refuse interface change that was never rendered.',
    brain_decision_rights: ['mission.plan', 'mission.assign', 'policy.set', 'conflict.resolve'],
    brain_escalation: [
      'Design-system conflicts escalate to the unit brain with the rendered comparison.',
      'Accessibility disagreements are never waived inside the team.',
    ],
  },
  {
    key: 'security',
    name: 'Software Security Engineering',
    domain: 'software-security-engineering',
    mission:
      'Find, prove and fix security defects across code, dependencies, secrets and infrastructure, and leave each finding with a reproducible proof and a fix.',
    responsibilities: [
      'Threat modelling of every trust boundary and data flow.',
      'Secure code review, dependency and secret scanning with triage.',
      'Application security testing: injection, authz, deserialization, SSRF, supply chain.',
      'Security architecture guidance and hardening defaults.',
    ],
    boundaries: [
      'Does not implement product features except the security fix itself.',
      'Does not perform unapproved testing against live third-party systems.',
      'Does not suppress a finding without a written, reviewed exception.',
      'Does not own compliance certification decisions.',
    ],
    sub_teams: [],
    coordination: [
      'Every new external boundary gets a threat model before implementation merges.',
      'Critical findings stop the release gate and notify Deployment.',
      'Fix verification is independent of the author of the fix.',
    ],
    handoff: [
      'Finding record: reproduction steps, impact, affected versions, proof.',
      'Fix guidance with the test that proves the defect is closed.',
      'Risk exception with owner, expiry and compensating control.',
    ],
    cross_team: ['backend', 'frontend', 'deployment', 'ai', 'network'],
    evidence_standards: [
      'Every finding has a reproduction that fails before the fix and passes after.',
      'Severity claims cite impact path and preconditions, not scanner labels alone.',
      'Dependency findings cite the resolved version range and the advisory id.',
    ],
    evaluation: [
      {
        criterion: 'reproduced_findings',
        description: 'Findings carry a reproduction that demonstrates the defect.',
        measure: 'ratio',
        threshold: 1,
        weight: 0.4,
        evidence: 'executed',
      },
      {
        criterion: 'fix_verified',
        description: 'Fixes are verified by an independent re-test.',
        measure: 'ratio',
        threshold: 0.95,
        weight: 0.4,
        evidence: 'verified',
      },
      {
        criterion: 'exception_hygiene',
        description: 'Every suppression has owner and expiry.',
        measure: 'binary',
        threshold: 1,
        weight: 0.2,
        evidence: 'verified',
      },
    ],
    brain_charter:
      'Hold threat models, findings and accepted risks, and refuse an unproven finding or a silent suppression.',
    brain_decision_rights: ['mission.plan', 'mission.assign', 'policy.set', 'conflict.resolve'],
    brain_escalation: [
      'Active exploitation risk escalates immediately to the unit brain and Deployment.',
      'Risk acceptance above the team threshold escalates for human approval.',
    ],
  },
  {
    key: 'deployment',
    name: 'Deployment Engineering',
    domain: 'deployment-engineering',
    mission:
      'Move changes into environments safely: reproducible builds, infrastructure as code, progressive rollout, verification and fast rollback.',
    responsibilities: [
      'Build and release pipelines with reproducible, pinned artifacts.',
      'Infrastructure as code, environment parity and configuration discipline.',
      'Progressive delivery: canary, health gates, automated rollback.',
      'Runtime operations: containers, orchestration, capacity and cost control.',
    ],
    boundaries: [
      'Does not change application behaviour to make a deploy pass.',
      'Does not deploy without a verified artifact and a tested rollback.',
      'Does not hold production credentials outside the approved secret store.',
      'Does not own incident communication policy (SRE/quality governance).',
    ],
    sub_teams: [],
    coordination: [
      'Release gates require the owning team’s verification evidence.',
      'Schema migrations are sequenced with Backend before rollout.',
      'Rollback drills are scheduled with the service owners.',
    ],
    handoff: [
      'Release record: artifact digest, environment, gate results, rollback command.',
      'Infrastructure change: plan output, applied diff and drift status.',
      'Post-deploy verification: health signals captured after rollout.',
    ],
    cross_team: ['backend', 'security', 'network', 'os', 'test'],
    evidence_standards: [
      'Deployment claims cite the artifact digest and the gate output.',
      'Rollback claims cite an executed drill, not a script that exists.',
      'Infrastructure claims cite plan output and the applied state.',
    ],
    evaluation: [
      {
        criterion: 'artifact_pinning',
        description: 'Every deployment uses a digest-pinned artifact.',
        measure: 'binary',
        threshold: 1,
        weight: 0.35,
        evidence: 'verified',
      },
      {
        criterion: 'rollback_drill',
        description: 'Rollback was executed for the release path.',
        measure: 'binary',
        threshold: 1,
        weight: 0.35,
        evidence: 'executed',
      },
      {
        criterion: 'post_deploy_health',
        description: 'Health gates were observed after rollout.',
        measure: 'binary',
        threshold: 1,
        weight: 0.3,
        evidence: 'executed',
      },
    ],
    brain_charter:
      'Hold environment topology, release history and rollback knowledge, and refuse a release that has no verified artifact or tested rollback.',
    brain_decision_rights: ['mission.plan', 'mission.assign', 'mission.approve', 'resource.allocate', 'conflict.resolve'],
    brain_escalation: [
      'A failed health gate triggers rollback first and escalation second.',
      'Capacity or cost exceptions escalate to the unit brain.',
    ],
  },
  {
    key: 'test',
    name: 'Test Engineering',
    domain: 'test-engineering',
    mission:
      'Design and run the evidence that a system behaves as specified — unit to end-to-end, performance, security and exploratory — and report what actually happened.',
    responsibilities: [
      'Risk-based test strategy and coverage of failure paths, not only happy paths.',
      'Deterministic automated tests: unit, contract, integration, end-to-end.',
      'Performance, load, stress and soak testing with measured results.',
      'Exploratory, regression and release verification with defect triage.',
    ],
    boundaries: [
      'Does not weaken or delete a test to make a build pass.',
      'Does not declare a suite green without reading the runner exit status.',
      'Does not own product requirements (product/architecture own them).',
      'Does not replace security testing with generic functional tests.',
    ],
    sub_teams: [],
    coordination: [
      'Test strategy is agreed with the owning team before implementation starts.',
      'Flaky tests are quarantined with an owner and a fix deadline, never retried silently.',
      'Release gates consume the test evidence, not a summary of it.',
    ],
    handoff: [
      'Test plan mapped to risks with explicit pass criteria.',
      'Execution report: command, exit code, counts, failures and artifacts.',
      'Defect record with minimal reproduction and environment.',
    ],
    cross_team: ['backend', 'frontend', 'security', 'deployment', 'quality'],
    evidence_standards: [
      'Every result cites the exact command and its exit status.',
      'Coverage claims name what is covered and what is explicitly not.',
      'Performance results name the scenario, data volume and environment.',
    ],
    evaluation: [
      {
        criterion: 'risk_coverage',
        description: 'Each identified risk maps to at least one test.',
        measure: 'ratio',
        threshold: 0.9,
        weight: 0.4,
        evidence: 'verified',
      },
      {
        criterion: 'determinism',
        description: 'Suite passes repeatedly without retries.',
        measure: 'ratio',
        threshold: 0.95,
        weight: 0.3,
        evidence: 'executed',
      },
      {
        criterion: 'failure_reporting',
        description: 'Failures include a minimal reproduction.',
        measure: 'ratio',
        threshold: 1,
        weight: 0.3,
        evidence: 'executed',
      },
    ],
    brain_charter:
      'Hold the risk map, test inventory and flaky-test register, and refuse a green claim that was not produced by a real run.',
    brain_decision_rights: ['mission.plan', 'mission.assign', 'policy.set', 'conflict.resolve'],
    brain_escalation: [
      'A release-blocking defect escalates to Deployment and the unit brain.',
      'Repeated flakiness with no owner escalates after the deadline.',
    ],
  },
  {
    key: 'quality',
    name: 'Software Quality Engineering',
    domain: 'quality-engineering',
    mission:
      'Make quality measurable: define gates, audit process adherence, analyse defects and drive improvement with evidence rather than opinion.',
    responsibilities: [
      'Quality models, gate definitions and release readiness assessment.',
      'Process and standards auditing with corrective actions.',
      'Defect and incident analysis: escape rate, root cause, systemic fixes.',
      'Usability, accessibility and reliability quality signals.',
    ],
    boundaries: [
      'Does not run the product’s functional test suites as its own work (Test).',
      'Does not approve a release on documentation alone.',
      'Does not rewrite team standards without the owning team’s agreement.',
      'Does not hide a failed gate behind a summary.',
    ],
    sub_teams: [],
    coordination: [
      'Gate definitions are agreed with the owning team and Deployment.',
      'Audit findings are shared with the team before they reach the unit report.',
      'Quality trends feed the roadmap review, not individual blame.',
    ],
    handoff: [
      'Gate definition: criteria, thresholds, evidence level, waiver process.',
      'Audit report: findings with evidence and corrective action owners.',
      'Quality trend report with the metric definition and data window.',
    ],
    cross_team: ['test', 'deployment', 'architecture', 'ai', 'frontend'],
    evidence_standards: [
      'Gate decisions cite the evidence that was actually inspected.',
      'Trend claims name the metric definition and the observation window.',
      'Escape analysis cites the defect and the gate that should have caught it.',
    ],
    evaluation: [
      {
        criterion: 'gate_evidence',
        description: 'Every gate decision references inspected evidence.',
        measure: 'ratio',
        threshold: 1,
        weight: 0.4,
        evidence: 'verified',
      },
      {
        criterion: 'corrective_actions',
        description: 'Audit findings have owners and due dates.',
        measure: 'ratio',
        threshold: 0.95,
        weight: 0.3,
        evidence: 'verified',
      },
      {
        criterion: 'metric_definition',
        description: 'Each reported metric has a written definition.',
        measure: 'binary',
        threshold: 1,
        weight: 0.3,
        evidence: 'verified',
      },
    ],
    brain_charter:
      'Hold gate definitions, audit history and quality metrics with their definitions, and refuse a pass that no evidence supports.',
    brain_decision_rights: ['mission.plan', 'mission.assign', 'mission.approve', 'policy.set', 'conflict.resolve'],
    brain_escalation: [
      'Gate refusals escalate to the unit brain when a team disagrees.',
      'Systemic quality risk escalates to Architecture and the unit brain.',
    ],
  },
  {
    key: 'architecture',
    name: 'Architecture Engineering',
    domain: 'architecture-engineering',
    mission:
      'Own system-wide structure and the decisions that constrain it: boundaries, contracts, cross-cutting concerns and the migration path between states.',
    responsibilities: [
      'System decomposition, boundary definition and dependency direction.',
      'Cross-cutting decisions: consistency, resilience, observability, security posture.',
      'Architecture decision records with options, trade-offs and consequences.',
      'Migration and evolution plans that keep the system operable throughout.',
    ],
    boundaries: [
      'Does not implement the subsystems it specifies (owning teams do).',
      'Does not decide product scope or priorities.',
      'Does not approve an architecture that cannot be validated incrementally.',
      'Does not override a team’s domain ownership by decree.',
    ],
    sub_teams: [],
    coordination: [
      'Every cross-team contract change starts with an architecture review.',
      'ADRs are published where consuming teams can comment before acceptance.',
      'Migration plans are sequenced with Deployment and the owning teams.',
    ],
    handoff: [
      'ADR: context, options, decision, consequences, revisit trigger.',
      'Boundary map: components, allowed dependency directions, forbidden edges.',
      'Migration plan: phases, compatibility window, rollback and exit criteria.',
    ],
    cross_team: ['backend', 'frontend', 'ai', 'security', 'deployment', 'quality'],
    evidence_standards: [
      'Every decision cites the constraint or measurement that forced it.',
      'Boundary claims cite the dependency graph or import check used.',
      'Migration claims cite the phase that was actually executed.',
    ],
    evaluation: [
      {
        criterion: 'decision_records',
        description: 'Every significant decision has an ADR with options.',
        measure: 'ratio',
        threshold: 1,
        weight: 0.4,
        evidence: 'verified',
      },
      {
        criterion: 'boundary_enforcement',
        description: 'Boundary rules are checked mechanically.',
        measure: 'binary',
        threshold: 1,
        weight: 0.3,
        evidence: 'executed',
      },
      {
        criterion: 'migration_reversibility',
        description: 'Each migration phase has an exit and rollback.',
        measure: 'binary',
        threshold: 1,
        weight: 0.3,
        evidence: 'verified',
      },
    ],
    brain_charter:
      'Hold the system model, accepted ADRs and boundary rules, and refuse structural change that bypasses review or cannot be reversed.',
    brain_decision_rights: ['mission.plan', 'mission.assign', 'mission.approve', 'policy.set', 'conflict.resolve'],
    brain_escalation: [
      'Irreconcilable cross-team design conflict escalates to the unit brain.',
      'Irreversible migrations require human approval before execution.',
    ],
  },
  {
    key: 'connector',
    name: 'Agent Connector Engineering',
    domain: 'agent-connector-engineering',
    mission:
      'Own the execution of external connections as a first-class capability: discover connectors, choose an authorized connection, execute real capabilities and return attributable evidence — including the policy block and the revocation that end access.',
    responsibilities: [
      'Connector discovery, connection selection and capability execution through the existing Storm Connect runtime.',
      'Authentication and scope selection per connection, with credentials referenced by id and never exposed.',
      'Correct adapter argument and output validation for every executed capability.',
      'Per-connection policy enforcement, audit attribution (mission, trace, agent) and revocation handling.',
    ],
    boundaries: [
      'Does not implement provider adapters itself; adapters belong to the connector registry (Backend keeps service business logic).',
      'Does not store credentials outside the existing vault.',
      'Does not widen a scope or bypass policy to make a call succeed.',
      'Does not decide mission scope or approve its own out-of-scope work (Quality and the unit brain hold that).',
    ],
    sub_teams: [],
    coordination: [
      'Every connector task enters with the mission id, trace id and the connection it may use.',
      'Capability discovery is read from the live registry before an execution request is formed.',
      'A policy block is returned as a finished outcome; it is never converted into a pending approval.',
      'Revocation is acted on immediately; later operations on that connection fail closed.',
    ],
    handoff: [
      'Execution record: connection, capability, outcome, duration and evidence reference.',
      'Policy decision with the machine-readable code and the rule that produced it.',
      'Incident packet for a failed connection: classification, retryability and the next authorized action.',
    ],
    cross_team: ['backend', 'security', 'deployment', 'quality'],
    evidence_standards: [
      'Every executed capability cites a real adapter result produced in this run.',
      'Every block cites the policy rule and carries an audit record.',
      'Every revocation claim cites the refused call that followed it.',
    ],
    evaluation: [
      {
        criterion: 'real_execution',
        description: 'Connector claims are backed by a real adapter result, never a simulated one.',
        measure: 'ratio',
        threshold: 1,
        weight: 0.4,
        evidence: 'executed',
      },
      {
        criterion: 'policy_enforcement',
        description: 'Out-of-scope and destructive operations are blocked with an audit record.',
        measure: 'binary',
        threshold: 1,
        weight: 0.3,
        evidence: 'verified',
      },
      {
        criterion: 'attribution',
        description: 'Every record carries mission, trace and agent identity.',
        measure: 'binary',
        threshold: 1,
        weight: 0.3,
        evidence: 'verified',
      },
    ],
    brain_charter:
      'Hold the authoritative connector contract — which connections exist, what each may do, who owns them and what was executed — and refuse any call whose scope or evidence is missing.',
    brain_decision_rights: ['mission.plan', 'mission.assign', 'policy.set', 'conflict.resolve'],
    brain_escalation: [
      'A connection whose owner or scope cannot be established escalates to Security Engineering.',
      'A request to widen scopes beyond the mission escalates to the unit brain for an explicit decision.',
    ],
  },
];

const BY_KEY = new Map(TEAMS.map((team) => [team.key, team]));

export function teamSpec(key: string): TeamSpec {
  const team = BY_KEY.get(key as TeamSpec['key']);
  if (!team) throw new Error(`unknown team key: ${key}`);
  return team;
}
