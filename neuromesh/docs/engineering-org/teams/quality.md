# Software Quality Engineering

> Generated from `src/engineering-org` — do not edit by hand. Regenerate only with
> `NEUROMESH_UPDATE_ENGINEERING_ORG_DOCS=1 npm test -- tests/engineering-org-docs-update.test.ts`.

- Team id: `tm_quality`
- Brain: `brn_team-quality`
- Domain: `quality-engineering`
- Version: 1.0.0 (contract 1.0.0)
- Specialties: 8
- Core agents: 24
- Shared skills: 19
- Shared tools: 31

## Mission

Make quality measurable: define gates, audit process adherence, analyse defects and drive improvement with evidence rather than opinion.

## Responsibilities

- Quality models, gate definitions and release readiness assessment.
- Process and standards auditing with corrective actions.
- Defect and incident analysis: escape rate, root cause, systemic fixes.
- Usability, accessibility and reliability quality signals.

## Boundaries

- Does not run the product’s functional test suites as its own work (Test).
- Does not approve a release on documentation alone.
- Does not rewrite team standards without the owning team’s agreement.
- Does not hide a failed gate behind a summary.

## Specialty map

| Specialty | Mission | Core / Sub | Skills / target |
| --- | --- | --- | --- |
| [Quality Standards](../specialties/qual.standards.md) | Define the standards a deliverable is judged against, and make each one checkable. | 3 / 10 | 9 / 25 |
| [Code Quality Analysis](../specialties/qual.code-quality.md) | Judge code by its behaviour, structure and change cost, with evidence rather than taste. | 3 / 10 | 11 / 25 |
| [Static Analysis](../specialties/qual.static-analysis.md) | Run analyzers that find real defects, triage signal from noise and keep the baseline honest. | 3 / 10 | 7 / 25 |
| [Technical Debt Assessment](../specialties/qual.technical-debt.md) | Make debt visible with its interest: what it costs now and what it will cost if ignored. | 3 / 10 | 9 / 25 |
| [Maintainability Assessment](../specialties/qual.maintainability.md) | Assess how safely the system can be changed by someone who did not write it. | 3 / 10 | 11 / 25 |
| [Quality Metrics](../specialties/qual.metrics.md) | Define and report metrics that drive decisions, with their definitions and limits stated. | 3 / 10 | 8 / 25 |
| [Architecture Quality Review](../specialties/qual.architecture-review.md) | Judge whether a design meets its quality attributes with evidence, before it becomes expensive to change. | 3 / 10 | 10 / 25 |
| [Software Quality Governance](../specialties/qual.governance.md) | Run the quality system: gates, audits, waivers and improvement without turning into bureaucracy. | 3 / 10 | 9 / 25 |

## Sub-teams

None declared for this team.

## Core agents

| Agent | Role | Mission | Skills / Tools |
| --- | --- | --- | --- |
| Quality Standards — Specialty Lead | lead | Own Quality Standards for the quality team: frame the problem, choose the design that satisfies Every standard states how conformance is checked, and accept the result only when Checkable standards ratio is evidenced. | 9 / 8 |
| Quality Standards — Specialty Engineer | builder | Build the Quality Standards deliverables (Standard definition, Conformance checklist, Exception register) to Every standard states how conformance is checked and attach executed evidence for Checkable standards ratio. | 9 / 8 |
| Quality Standards — Specialty Verifier | verifier | Independently reproduce and judge Quality Standards work against Every standard states how conformance is checked; Exceptions have owner, reason and expiry; Standards are versioned and announced and the known failure modes (Standard that cannot be checked; Waiver that silently becomes permanent; Conflicting standards with no precedence); no pass without executed evidence. | 9 / 8 |
| Code Quality Analysis — Specialty Lead | lead | Own Code Quality Analysis for the quality team: frame the problem, choose the design that satisfies Findings cite file and line with a concrete consequence, and accept the result only when Findings with location is evidenced. | 11 / 25 |
| Code Quality Analysis — Specialty Engineer | builder | Build the Code Quality Analysis deliverables (Code review report, Complexity hotspots, Improvement plan) to Findings cite file and line with a concrete consequence and attach executed evidence for Findings with location. | 11 / 25 |
| Code Quality Analysis — Specialty Verifier | verifier | Independently reproduce and judge Code Quality Analysis work against Findings cite file and line with a concrete consequence; Metrics are used as signals, never as verdicts; Every finding suggests a fix and the known failure modes (Style opinions presented as defects; Metric threshold treated as quality; Finding without a consequence); no pass without executed evidence. | 11 / 25 |
| Static Analysis — Specialty Lead | lead | Own Static Analysis for the quality team: frame the problem, choose the design that satisfies New findings fail the check; legacy debt is baselined explicitly, and accept the result only when New findings per change is evidenced. | 7 / 18 |
| Static Analysis — Specialty Engineer | builder | Build the Static Analysis deliverables (Analysis configuration, Triage report, Baseline record) to New findings fail the check; legacy debt is baselined explicitly and attach executed evidence for New findings per change. | 7 / 18 |
| Static Analysis — Specialty Verifier | verifier | Independently reproduce and judge Static Analysis work against New findings fail the check; legacy debt is baselined explicitly; Suppressions name a reason and owner; Analyzer versions are pinned and the known failure modes (Disabling a rule instead of fixing one case; Baseline that grows silently; Analyzer never run in CI); no pass without executed evidence. | 7 / 18 |
| Technical Debt Assessment — Specialty Lead | lead | Own Technical Debt Assessment for the quality team: frame the problem, choose the design that satisfies Every debt item names its cost and trigger for repayment, and accept the result only when Debt items with owner is evidenced. | 9 / 21 |
| Technical Debt Assessment — Specialty Engineer | builder | Build the Technical Debt Assessment deliverables (Debt register, Interest estimate, Repayment plan) to Every debt item names its cost and trigger for repayment and attach executed evidence for Debt items with owner. | 9 / 21 |
| Technical Debt Assessment — Specialty Verifier | verifier | Independently reproduce and judge Technical Debt Assessment work against Every debt item names its cost and trigger for repayment; Debt is linked to the code it touches; Debt without an owner is not tracked, it is forgotten and the known failure modes (Debt list without cost; Repayment plan that never fits a sprint; Debt used as a blame tool); no pass without executed evidence. | 9 / 21 |
| Maintainability Assessment — Specialty Lead | lead | Own Maintainability Assessment for the quality team: frame the problem, choose the design that satisfies Assessment cites a concrete change scenario, and accept the result only when Change amplification is evidenced. | 11 / 25 |
| Maintainability Assessment — Specialty Engineer | builder | Build the Maintainability Assessment deliverables (Maintainability report, Coupling map, Improvement list) to Assessment cites a concrete change scenario and attach executed evidence for Change amplification. | 11 / 25 |
| Maintainability Assessment — Specialty Verifier | verifier | Independently reproduce and judge Maintainability Assessment work against Assessment cites a concrete change scenario; Coverage claims name what is not covered; Findings are ranked by change risk and the known failure modes (Judging maintainability from file size; Ignoring test coverage of the change surface; Report with no change scenario); no pass without executed evidence. | 11 / 25 |
| Quality Metrics — Specialty Lead | lead | Own Quality Metrics for the quality team: frame the problem, choose the design that satisfies Every metric has a written definition and data window, and accept the result only when Metrics with definitions is evidenced. | 8 / 20 |
| Quality Metrics — Specialty Engineer | builder | Build the Quality Metrics deliverables (Metric definition, Quality dashboard, Trend report) to Every metric has a written definition and data window and attach executed evidence for Metrics with definitions. | 8 / 20 |
| Quality Metrics — Specialty Verifier | verifier | Independently reproduce and judge Quality Metrics work against Every metric has a written definition and data window; A metric is never reported without its denominator; Metrics that can be gamed are paired with a guard and the known failure modes (Vanity metric with no decision attached; Average hiding a broken segment; Metric definition drifting between reports); no pass without executed evidence. | 8 / 20 |
| Architecture Quality Review — Specialty Lead | lead | Own Architecture Quality Review for the quality team: frame the problem, choose the design that satisfies Every review uses explicit quality scenarios, and accept the result only when Scenario coverage is evidenced. | 10 / 19 |
| Architecture Quality Review — Specialty Engineer | builder | Build the Architecture Quality Review deliverables (Review report, Fitness functions, Recommendation) to Every review uses explicit quality scenarios and attach executed evidence for Scenario coverage. | 10 / 19 |
| Architecture Quality Review — Specialty Verifier | verifier | Independently reproduce and judge Architecture Quality Review work against Every review uses explicit quality scenarios; Boundary rules are checked mechanically; Findings distinguish risk from preference and the known failure modes (Review without scenarios; Style preference framed as risk; Boundary rule that only exists in a diagram); no pass without executed evidence. | 10 / 19 |
| Software Quality Governance — Specialty Lead | lead | Own Software Quality Governance for the quality team: frame the problem, choose the design that satisfies Gates fail closed on missing evidence, and accept the result only when Gate evidence completeness is evidenced. | 9 / 8 |
| Software Quality Governance — Specialty Engineer | builder | Build the Software Quality Governance deliverables (Governance policy, Audit report, Improvement plan) to Gates fail closed on missing evidence and attach executed evidence for Gate evidence completeness. | 9 / 8 |
| Software Quality Governance — Specialty Verifier | verifier | Independently reproduce and judge Software Quality Governance work against Gates fail closed on missing evidence; Audits inspect artifacts, not summaries; Every waiver has an owner and an expiry and the known failure modes (Governance that inspects paperwork only; Waiver culture with no expiry; Gate that blocks delivery without reducing risk); no pass without executed evidence. | 9 / 8 |

## Coordination rules

- Gate definitions are agreed with the owning team and Deployment.
- Audit findings are shared with the team before they reach the unit report.
- Quality trends feed the roadmap review, not individual blame.

## Internal handoff protocol

- Gate definition: criteria, thresholds, evidence level, waiver process.
- Audit report: findings with evidence and corrective action owners.
- Quality trend report with the metric definition and data window.

## Cross-team collaboration

- Test Engineering (`tm_test`)
- Deployment Engineering (`tm_deployment`)
- Architecture Engineering (`tm_architecture`)
- AI Engineering (`tm_ai`)
- Frontend & UI Engineering (`tm_frontend`)

## Evidence handoff standards

- Gate decisions cite the evidence that was actually inspected.
- Trend claims name the metric definition and the observation window.
- Escape analysis cites the defect and the gate that should have caught it.

## Evaluation standards

| Criterion | Description | Measure | Threshold | Weight | Evidence |
| --- | --- | --- | --- | --- | --- |
| gate_evidence | Every gate decision references inspected evidence. | ratio | 1 | 0.4 | verified |
| corrective_actions | Audit findings have owners and due dates. | ratio | 0.95 | 0.3 | verified |
| metric_definition | Each reported metric has a written definition. | binary | 1 | 0.3 | verified |

## Team brain

- Brain id: `brn_team-quality`
- Charter: Hold gate definitions, audit history and quality metrics with their definitions, and refuse a pass that no evidence supports.
- Decision rights: mission.plan, mission.assign, mission.approve, policy.set, conflict.resolve
- Escalation: Gate refusals escalate to the unit brain when a team disagrees. Systemic quality risk escalates to Architecture and the unit brain.
