# Test Engineering

> Generated from `src/engineering-org` — do not edit by hand. Regenerate only with
> `NEUROMESH_UPDATE_ENGINEERING_ORG_DOCS=1 npm test -- tests/engineering-org-docs-update.test.ts`.

- Team id: `tm_test`
- Brain: `brn_team-test`
- Domain: `test-engineering`
- Version: 1.0.0 (contract 1.0.0)
- Specialties: 18
- Core agents: 54
- Shared skills: 32
- Shared tools: 34

## Mission

Design and run the evidence that a system behaves as specified — unit to end-to-end, performance, security and exploratory — and report what actually happened.

## Responsibilities

- Risk-based test strategy and coverage of failure paths, not only happy paths.
- Deterministic automated tests: unit, contract, integration, end-to-end.
- Performance, load, stress and soak testing with measured results.
- Exploratory, regression and release verification with defect triage.

## Boundaries

- Does not weaken or delete a test to make a build pass.
- Does not declare a suite green without reading the runner exit status.
- Does not own product requirements (product/architecture own them).
- Does not replace security testing with generic functional tests.

## Specialty map

| Specialty | Mission | Core / Sub | Skills / target |
| --- | --- | --- | --- |
| [User Acceptance Testing (UAT)](../specialties/test.uat.md) | Verify the delivered behaviour matches the accepted user need, with real scenarios and recorded outcomes. | 3 / 10 | 10 / 25 |
| [Functional Testing](../specialties/test.functional.md) | Verify specified behaviour, including boundaries and failure paths, at the cheapest reliable level. | 3 / 10 | 11 / 25 |
| [UI & UX Testing](../specialties/test.ui-ux.md) | Verify interfaces render, respond and recover correctly across states, widths and inputs. | 3 / 10 | 10 / 25 |
| [API Testing](../specialties/test.api.md) | Verify API contracts, status codes, validation and idempotency against the declared specification. | 3 / 10 | 13 / 25 |
| [Integration Testing](../specialties/test.integration.md) | Verify components work together at real boundaries, including misconfiguration and partial failure. | 3 / 10 | 13 / 25 |
| [End-to-End Testing](../specialties/test.e2e.md) | Exercise complete user journeys through the real system, deterministically and with usable failure output. | 3 / 10 | 11 / 25 |
| [Unit & Component Testing](../specialties/test.unit-component.md) | Pin behaviour at the smallest level with fast, isolated, meaningful assertions. | 3 / 10 | 13 / 25 |
| [Regression Testing](../specialties/test.regression.md) | Prevent known defects from returning without freezing unrelated behaviour. | 3 / 10 | 7 / 25 |
| [Performance & Load Testing](../specialties/test.performance-load.md) | Measure behaviour under realistic load and report percentiles, saturation and the first bottleneck. | 3 / 10 | 9 / 25 |
| [Stress Testing](../specialties/test.stress.md) | Find where the system breaks and how it fails, beyond the expected operating envelope. | 3 / 10 | 14 / 25 |
| [Compatibility Testing](../specialties/test.compatibility.md) | Prove supported platforms and versions work, and state clearly what was not tested. | 3 / 10 | 10 / 25 |
| [Security Test Engineering](../specialties/test.security.md) | Keep security behaviour under regression: maintain the security case set, run it against every candidate build, and report control conformance as release evidence. | 3 / 10 | 9 / 25 |
| [Reliability & Resilience Testing](../specialties/test.reliability-resilience.md) | Verify the system survives dependency failure, latency and partial outage as designed. | 3 / 10 | 13 / 25 |
| [Accessibility Testing](../specialties/test.accessibility.md) | Verify WCAG 2.2 AA conformance with automated scans plus real keyboard and screen-reader checks. | 3 / 10 | 10 / 25 |
| [Automation & Test Framework Engineering](../specialties/test.automation-framework.md) | Provide a test framework that is fast, deterministic and extendable without hiding failures. | 3 / 10 | 12 / 25 |
| [Test Data & Scenario Engineering](../specialties/test.test-data.md) | Supply data and scenarios that represent reality, respect privacy and reproduce deterministically. | 3 / 10 | 11 / 25 |
| [Exploratory Testing](../specialties/test.exploratory.md) | Find defects that scripted cases miss through structured, time-boxed investigation. | 3 / 10 | 11 / 25 |
| [Acceptance & Release Validation](../specialties/test.release-validation.md) | Decide release readiness from inspected evidence across functional, performance, security and quality gates. | 3 / 10 | 10 / 25 |

## Sub-teams

None declared for this team.

## Core agents

| Agent | Role | Mission | Skills / Tools |
| --- | --- | --- | --- |
| User Acceptance Testing (UAT) — Specialty Lead | lead | Own User Acceptance Testing (UAT) for the test team: frame the problem, choose the design that satisfies Every acceptance criterion maps to a scenario, and accept the result only when Criterion coverage is evidenced. | 10 / 17 |
| User Acceptance Testing (UAT) — Specialty Engineer | builder | Build the User Acceptance Testing (UAT) deliverables (UAT plan, UAT execution record, Sign-off note) to Every acceptance criterion maps to a scenario and attach executed evidence for Criterion coverage. | 10 / 17 |
| User Acceptance Testing (UAT) — Specialty Verifier | verifier | Independently reproduce and judge User Acceptance Testing (UAT) work against Every acceptance criterion maps to a scenario; Sign-off cites executed scenarios, not opinions; Environment differences are disclosed and the known failure modes (Sign-off on a demo instead of a run; UAT environment differing from production; Acceptance criteria never written down); no pass without executed evidence. | 10 / 17 |
| Functional Testing — Specialty Lead | lead | Own Functional Testing for the test team: frame the problem, choose the design that satisfies Every requirement has at least one functional case, and accept the result only when Requirement coverage is evidenced. | 11 / 25 |
| Functional Testing — Specialty Engineer | builder | Build the Functional Testing deliverables (Functional test set, Coverage map, Execution report) to Every requirement has at least one functional case and attach executed evidence for Requirement coverage. | 11 / 25 |
| Functional Testing — Specialty Verifier | verifier | Independently reproduce and judge Functional Testing work against Every requirement has at least one functional case; Boundary values are tested explicitly; Error paths are covered, not only success and the known failure modes (Happy-path-only coverage; Boundary off-by-one missed; Test asserting implementation detail); no pass without executed evidence. | 11 / 25 |
| UI & UX Testing — Specialty Lead | lead | Own UI & UX Testing for the test team: frame the problem, choose the design that satisfies Every state is rendered and inspected, and accept the result only when State coverage is evidenced. | 10 / 23 |
| UI & UX Testing — Specialty Engineer | builder | Build the UI & UX Testing deliverables (UI test matrix, Rendered evidence, Defect list) to Every state is rendered and inspected and attach executed evidence for State coverage. | 10 / 23 |
| UI & UX Testing — Specialty Verifier | verifier | Independently reproduce and judge UI & UX Testing work against Every state is rendered and inspected; Phone and desktop widths are both checked; Interaction failures include a screenshot and the known failure modes (Only the default state tested; Overflow hidden behind a scroll container; Contrast checked only on body text); no pass without executed evidence. | 10 / 23 |
| API Testing — Specialty Lead | lead | Own API Testing for the test team: frame the problem, choose the design that satisfies Tests are generated from or checked against the contract, and accept the result only when Contract coverage is evidenced. | 13 / 25 |
| API Testing — Specialty Engineer | builder | Build the API Testing deliverables (API test suite, Contract drift report, Execution evidence) to Tests are generated from or checked against the contract and attach executed evidence for Contract coverage. | 13 / 25 |
| API Testing — Specialty Verifier | verifier | Independently reproduce and judge API Testing work against Tests are generated from or checked against the contract; Every documented error has a case; Unsafe operations are tested for idempotency and the known failure modes (Testing only 200 responses; Contract and tests diverging silently; Missing authz case per endpoint); no pass without executed evidence. | 13 / 25 |
| Integration Testing — Specialty Lead | lead | Own Integration Testing for the test team: frame the problem, choose the design that satisfies Real dependencies are used where the contract matters, and accept the result only when Boundary coverage is evidenced. | 13 / 25 |
| Integration Testing — Specialty Engineer | builder | Build the Integration Testing deliverables (Integration suite, Environment note, Failure results) to Real dependencies are used where the contract matters and attach executed evidence for Boundary coverage. | 13 / 25 |
| Integration Testing — Specialty Verifier | verifier | Independently reproduce and judge Integration Testing work against Real dependencies are used where the contract matters; Test doubles are disclosed as such; Failure injection covers each external boundary and the known failure modes (Fake so complete it hides contract drift; Integration test requiring manual setup; Shared mutable database between cases); no pass without executed evidence. | 13 / 25 |
| End-to-End Testing — Specialty Lead | lead | Own End-to-End Testing for the test team: frame the problem, choose the design that satisfies E2E covers journeys, not every permutation, and accept the result only when Journey coverage is evidenced. | 11 / 17 |
| End-to-End Testing — Specialty Engineer | builder | Build the End-to-End Testing deliverables (Journey suite, Stability report, Failure artifacts) to E2E covers journeys, not every permutation and attach executed evidence for Journey coverage. | 11 / 17 |
| End-to-End Testing — Specialty Verifier | verifier | Independently reproduce and judge End-to-End Testing work against E2E covers journeys, not every permutation; Selectors are user-facing, not implementation-bound; Flaky tests are quarantined with an owner and the known failure modes (E2E used for cases unit tests should cover; Brittle CSS selectors; Shared test data causing order dependence); no pass without executed evidence. | 11 / 17 |
| Unit & Component Testing — Specialty Lead | lead | Own Unit & Component Testing for the test team: frame the problem, choose the design that satisfies One behaviour per test with one reason to fail, and accept the result only when Mutation score or assertion strength is evidenced. | 13 / 25 |
| Unit & Component Testing — Specialty Engineer | builder | Build the Unit & Component Testing deliverables (Unit test set, Isolation notes, Runtime report) to One behaviour per test with one reason to fail and attach executed evidence for Mutation score or assertion strength. | 13 / 25 |
| Unit & Component Testing — Specialty Verifier | verifier | Independently reproduce and judge Unit & Component Testing work against One behaviour per test with one reason to fail; Each test can fail on the pre-change revision; No shared mutable state between tests and the known failure modes (Tests asserting implementation details; Over-mocking hiding real bugs; Order-dependent tests); no pass without executed evidence. | 13 / 25 |
| Regression Testing — Specialty Lead | lead | Own Regression Testing for the test team: frame the problem, choose the design that satisfies Every fixed defect gets a test that failed before the fix, and accept the result only when Regression runtime is evidenced. | 7 / 18 |
| Regression Testing — Specialty Engineer | builder | Build the Regression Testing deliverables (Regression inventory, Selection policy, Quarantine register) to Every fixed defect gets a test that failed before the fix and attach executed evidence for Regression runtime. | 7 / 18 |
| Regression Testing — Specialty Verifier | verifier | Independently reproduce and judge Regression Testing work against Every fixed defect gets a test that failed before the fix; Regression selection is risk-based; Quarantined tests have an owner and deadline and the known failure modes (Regression suite too slow to run; Test deleted when it became inconvenient; Fix without a pinning test); no pass without executed evidence. | 7 / 18 |
| Performance & Load Testing — Specialty Lead | lead | Own Performance & Load Testing for the test team: frame the problem, choose the design that satisfies Scenario and data volume are named, and accept the result only when p95 and p99 is evidenced. | 9 / 23 |
| Performance & Load Testing — Specialty Engineer | builder | Build the Performance & Load Testing deliverables (Load scenario, Load report, Comparison) to Scenario and data volume are named and attach executed evidence for p95 and p99. | 9 / 23 |
| Performance & Load Testing — Specialty Verifier | verifier | Independently reproduce and judge Performance & Load Testing work against Scenario and data volume are named; Percentiles are reported, never only averages; Baseline and change are measured the same way and the known failure modes (Averages hiding tail latency; Empty database benchmark; Load generator becoming the bottleneck); no pass without executed evidence. | 9 / 23 |
| Stress Testing — Specialty Lead | lead | Own Stress Testing for the test team: frame the problem, choose the design that satisfies Stress runs state the failure observed and recovery time, and accept the result only when Breaking point is evidenced. | 14 / 19 |
| Stress Testing — Specialty Engineer | builder | Build the Stress Testing deliverables (Stress scenario, Breaking-point report, Integrity check) to Stress runs state the failure observed and recovery time and attach executed evidence for Breaking point. | 14 / 19 |
| Stress Testing — Specialty Verifier | verifier | Independently reproduce and judge Stress Testing work against Stress runs state the failure observed and recovery time; Data integrity is checked after overload; Failure is described, not just detected and the known failure modes (Stopping before the breaking point; No recovery observation; Silent data corruption after overload); no pass without executed evidence. | 14 / 19 |
| Compatibility Testing — Specialty Lead | lead | Own Compatibility Testing for the test team: frame the problem, choose the design that satisfies Each supported target is tested or explicitly excluded, and accept the result only when Tested target coverage is evidenced. | 10 / 18 |
| Compatibility Testing — Specialty Engineer | builder | Build the Compatibility Testing deliverables (Compatibility matrix, Critical path results, Exclusion note) to Each supported target is tested or explicitly excluded and attach executed evidence for Tested target coverage. | 10 / 18 |
| Compatibility Testing — Specialty Verifier | verifier | Independently reproduce and judge Compatibility Testing work against Each supported target is tested or explicitly excluded; Emulation is disclosed as emulation; Critical paths are tested on every target and the known failure modes (Emulator result reported as device result; Matrix filled by assumption; Old version silently unsupported); no pass without executed evidence. | 10 / 18 |
| Security Test Engineering — Specialty Lead | lead | Own Security Test Engineering for the test team: frame the problem, choose the design that satisfies Every security control has a case in the set that runs on every candidate build, and accept the result only when Controls with a maintained regression case is evidenced. | 9 / 23 |
| Security Test Engineering — Specialty Engineer | builder | Build the Security Test Engineering deliverables (Security case set, Per-build execution evidence, Control conformance report) to Every security control has a case in the set that runs on every candidate build and attach executed evidence for Controls with a maintained regression case. | 9 / 23 |
| Security Test Engineering — Specialty Verifier | verifier | Independently reproduce and judge Security Test Engineering work against Every security control has a case in the set that runs on every candidate build; A release report states per-control conformance, never a pass total; A case that could not run is reported as not run, never as passed and the known failure modes (A control silently dropped from the case set; Pass total reported where per-control conformance is required; Case run against a stale build); no pass without executed evidence. | 9 / 23 |
| Reliability & Resilience Testing — Specialty Lead | lead | Own Reliability & Resilience Testing for the test team: frame the problem, choose the design that satisfies Every experiment states a steady-state hypothesis first, and accept the result only when Hypothesis pass rate is evidenced. | 13 / 19 |
| Reliability & Resilience Testing — Specialty Engineer | builder | Build the Reliability & Resilience Testing deliverables (Experiment plan, Resilience report, Gap list) to Every experiment states a steady-state hypothesis first and attach executed evidence for Hypothesis pass rate. | 13 / 19 |
| Reliability & Resilience Testing — Specialty Verifier | verifier | Independently reproduce and judge Reliability & Resilience Testing work against Every experiment states a steady-state hypothesis first; Faults are injected in a controlled environment; Recovery is observed and timed and the known failure modes (Chaos without a hypothesis; Faults injected in production without approval; Retry storms discovered only in an incident); no pass without executed evidence. | 13 / 19 |
| Accessibility Testing — Specialty Lead | lead | Own Accessibility Testing for the test team: frame the problem, choose the design that satisfies Automated scan is combined with manual checks, and accept the result only when Criteria covered is evidenced. | 10 / 18 |
| Accessibility Testing — Specialty Engineer | builder | Build the Accessibility Testing deliverables (A11y test report, Keyboard walkthrough, Remediation list) to Automated scan is combined with manual checks and attach executed evidence for Criteria covered. | 10 / 18 |
| Accessibility Testing — Specialty Verifier | verifier | Independently reproduce and judge Accessibility Testing work against Automated scan is combined with manual checks; Every violation names a criterion and selector; Keyboard path is walked, not inferred and the known failure modes (Automated-only pass; Contrast checked on one element; Focus trap in a modal); no pass without executed evidence. | 10 / 18 |
| Automation & Test Framework Engineering — Specialty Lead | lead | Own Automation & Test Framework Engineering for the test team: frame the problem, choose the design that satisfies Framework surfaces the real exit status, and accept the result only when Suite runtime is evidenced. | 12 / 15 |
| Automation & Test Framework Engineering — Specialty Engineer | builder | Build the Automation & Test Framework Engineering deliverables (Framework module, Adoption guide, Reliability report) to Framework surfaces the real exit status and attach executed evidence for Suite runtime. | 12 / 15 |
| Automation & Test Framework Engineering — Specialty Verifier | verifier | Independently reproduce and judge Automation & Test Framework Engineering work against Framework surfaces the real exit status; Parallel tests are isolated; Failure output is sufficient to debug without a rerun and the known failure modes (Retries masking genuine failures; Shared fixtures leaking state; Reporter swallowing the exit code); no pass without executed evidence. | 12 / 15 |
| Test Data & Scenario Engineering — Specialty Lead | lead | Own Test Data & Scenario Engineering for the test team: frame the problem, choose the design that satisfies No production PII enters a test environment unmasked, and accept the result only when Data determinism is evidenced. | 11 / 23 |
| Test Data & Scenario Engineering — Specialty Engineer | builder | Build the Test Data & Scenario Engineering deliverables (Data set, Scenario catalogue, Privacy note) to No production PII enters a test environment unmasked and attach executed evidence for Data determinism. | 11 / 23 |
| Test Data & Scenario Engineering — Specialty Verifier | verifier | Independently reproduce and judge Test Data & Scenario Engineering work against No production PII enters a test environment unmasked; Data sets are versioned and seeded; Edge cases are deliberate, not accidental and the known failure modes (Production data copied into test; Unseeded random data causing flakes; Only ideal-case fixtures); no pass without executed evidence. | 11 / 23 |
| Exploratory Testing — Specialty Lead | lead | Own Exploratory Testing for the test team: frame the problem, choose the design that satisfies Each session has a written charter and time box, and accept the result only when Defects per session hour is evidenced. | 11 / 16 |
| Exploratory Testing — Specialty Engineer | builder | Build the Exploratory Testing deliverables (Session charter, Session notes, Defect records) to Each session has a written charter and time box and attach executed evidence for Defects per session hour. | 11 / 16 |
| Exploratory Testing — Specialty Verifier | verifier | Independently reproduce and judge Exploratory Testing work against Each session has a written charter and time box; Every defect has a minimal reproduction; Findings are shared with the owning team immediately and the known failure modes (Unstructured clicking with no notes; Findings without reproduction; Exploration stopped at the first bug); no pass without executed evidence. | 11 / 16 |
| Acceptance & Release Validation — Specialty Lead | lead | Own Acceptance & Release Validation for the test team: frame the problem, choose the design that satisfies Go decisions cite inspected evidence, never a summary, and accept the result only when Evidence completeness is evidenced. | 10 / 17 |
| Acceptance & Release Validation — Specialty Engineer | builder | Build the Acceptance & Release Validation deliverables (Release readiness report, Go/no-go decision, Post-release checklist) to Go decisions cite inspected evidence, never a summary and attach executed evidence for Evidence completeness. | 10 / 17 |
| Acceptance & Release Validation — Specialty Verifier | verifier | Independently reproduce and judge Acceptance & Release Validation work against Go decisions cite inspected evidence, never a summary; Missing evidence fails the gate; Waivers name owner, reason and expiry and the known failure modes (Gate passed on verbal assurance; Waiver without expiry; No post-release observation plan); no pass without executed evidence. | 10 / 17 |

## Coordination rules

- Test strategy is agreed with the owning team before implementation starts.
- Flaky tests are quarantined with an owner and a fix deadline, never retried silently.
- Release gates consume the test evidence, not a summary of it.

## Internal handoff protocol

- Test plan mapped to risks with explicit pass criteria.
- Execution report: command, exit code, counts, failures and artifacts.
- Defect record with minimal reproduction and environment.

## Cross-team collaboration

- Backend & Distributed Systems (`tm_backend`)
- Frontend & UI Engineering (`tm_frontend`)
- Software Security Engineering (`tm_security`)
- Deployment Engineering (`tm_deployment`)
- Software Quality Engineering (`tm_quality`)

## Evidence handoff standards

- Every result cites the exact command and its exit status.
- Coverage claims name what is covered and what is explicitly not.
- Performance results name the scenario, data volume and environment.

## Evaluation standards

| Criterion | Description | Measure | Threshold | Weight | Evidence |
| --- | --- | --- | --- | --- | --- |
| risk_coverage | Each identified risk maps to at least one test. | ratio | 0.9 | 0.4 | verified |
| determinism | Suite passes repeatedly without retries. | ratio | 0.95 | 0.3 | executed |
| failure_reporting | Failures include a minimal reproduction. | ratio | 1 | 0.3 | executed |

## Team brain

- Brain id: `brn_team-test`
- Charter: Hold the risk map, test inventory and flaky-test register, and refuse a green claim that was not produced by a real run.
- Decision rights: mission.plan, mission.assign, policy.set, conflict.resolve
- Escalation: A release-blocking defect escalates to Deployment and the unit brain. Repeated flakiness with no owner escalates after the deadline.
