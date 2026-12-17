# Skill catalog

> Generated. 36 reusable skills. A skill is bound by every
> specialty whose capability families include it; `Agents` counts bindings.

| Skill id | Name | Domain | Agents | Dependencies | Checks |
| --- | --- | --- | --- | --- | --- |
| skl_research-source-evaluation | Source evaluation | research | 3 | 0 | 2 |
| skl_gov-coverage-analysis | Coverage analysis | governance | 3 | 0 | 2 |
| skl_analysis-root-cause | Root-cause analysis | analysis | 63 | 0 | 2 |
| skl_design-specification | Specification writing | design | 351 | 0 | 2 |
| skl_design-tradeoff-matrix | Trade-off matrix | design | 129 | 1 | 2 |
| skl_arch-decision-record | Architecture decision record | architecture | 129 | 1 | 2 |
| skl_design-interface-contract | Interface contract design | contracts | 240 | 1 | 2 |
| skl_analysis-threat-model | Threat modelling | security | 51 | 1 | 2 |
| skl_analysis-failure-mode | Failure mode analysis | reliability | 108 | 1 | 2 |
| skl_gov-quality-gate | Quality gate definition | governance | 51 | 0 | 2 |
| skl_analysis-data-profiling | Data profiling | data | 147 | 0 | 2 |
| skl_analysis-capacity-model | Capacity model | performance | 147 | 1 | 2 |
| skl_analysis-cost-model | Cost model | cost | 132 | 1 | 2 |
| skl_impl-reference-slice | Reference slice | implementation | 96 | 1 | 2 |
| skl_impl-code-change | Scoped code change | implementation | 96 | 1 | 2 |
| skl_impl-configuration | Configuration change | operations | 96 | 0 | 2 |
| skl_impl-migration-plan | Migration planning | data | 39 | 1 | 2 |
| skl_impl-integration-adapter | Integration adapter | integration | 96 | 1 | 2 |
| skl_verify-test-plan | Test planning | testing | 234 | 1 | 2 |
| skl_verify-test-design | Test case design | testing | 234 | 1 | 2 |
| skl_verify-execution-evidence | Execution evidence capture | testing | 255 | 0 | 2 |
| skl_verify-regression-suite | Regression suite design | testing | 234 | 1 | 2 |
| skl_verify-load-test | Load and stress test | performance | 36 | 1 | 2 |
| skl_verify-security-scan | Security scanning and triage | security | 39 | 0 | 2 |
| skl_verify-accessibility-audit | Accessibility audit | accessibility | 21 | 0 | 2 |
| skl_verify-compatibility-matrix | Compatibility matrix | frontend | 21 | 0 | 2 |
| skl_ops-observability-plan | Observability plan | operations | 60 | 1 | 2 |
| skl_ops-runbook | Runbook authoring | operations | 60 | 1 | 2 |
| skl_ops-rollback-plan | Rollback planning | operations | 81 | 0 | 2 |
| skl_ops-release-gate | Release gate | release | 39 | 2 | 2 |
| skl_ops-incident-review | Incident review | operations | 60 | 1 | 2 |
| skl_doc-technical-writing | Technical writing | documentation | 117 | 0 | 2 |
| skl_doc-reference-generation | Reference generation | documentation | 117 | 1 | 2 |
| skl_gov-provenance-record | Provenance recording | governance | 78 | 0 | 2 |
| skl_collab-handoff-packet | Handoff packet | collaboration | 117 | 0 | 2 |
| skl_gov-dependency-audit | Dependency audit | supply-chain | 78 | 0 | 2 |

## Instructions

### Source evaluation (`skl_research-source-evaluation`)

Judge whether a source is authoritative, current and applicable before it is used as evidence.

Classify the source as normative (specification, vendor documentation), empirical (measurement, benchmark) or anecdotal. Record title, URL, licence and retrieval date. Separate what the source states from what you infer. Reject a source that cannot be opened or whose licence forbids reuse.

Procedure:
- Collect candidates.
- Classify each source.
- Extract only claims the source states.
- Record provenance for every accepted source.

Checks:
- Every accepted source has URL and licence.
- No claim is attributed to a source that does not state it.

### Coverage analysis (`skl_gov-coverage-analysis`)

Measure which required items are covered by evidence and which are gaps, without rounding up.

Enumerate the required items from the reference structure. For each item record covered, partial or missing, with the artifact that proves it. Never infer coverage from a name similarity. Publish totals and the exact gap list.

Procedure:
- Enumerate requirements.
- Map artifacts to requirements.
- Classify each mapping.
- Publish totals and gaps.

Checks:
- Every covered item cites an artifact.
- Totals equal the sum of the three buckets.

### Root-cause analysis (`skl_analysis-root-cause`)

Find the cause of an observed defect instead of the symptom that surfaced it.

Reproduce the observation first. Build a timeline or call path from evidence, then rank hypotheses by what would falsify each. Change one variable per experiment. A cause is proven only when removing it removes the observation and restoring it restores the observation.

Procedure:
- Reproduce.
- Collect evidence along the path.
- Rank and test hypotheses one at a time.
- Confirm with a reversal experiment.

Checks:
- Cause is supported by an experiment, not by plausibility.
- A regression test fails before the fix and passes after.

### Specification writing (`skl_design-specification`)

Turn a goal into a testable specification with explicit scope, behaviour and non-goals.

Write the problem statement, the observable behaviour, the inputs and outputs, and the non-goals. Every requirement must be verifiable by a named check. Record assumptions separately from requirements. Refuse to specify behaviour the requester did not decide.

Procedure:
- State the problem.
- Write observable requirements.
- Name non-goals and assumptions.
- Map each requirement to a check.

Checks:
- Every requirement has a verification.
- No requirement embeds an unstated assumption.

### Trade-off matrix (`skl_design-tradeoff-matrix`)

Compare design options on declared criteria and make the deciding trade-off explicit.

List at least two options. Choose criteria before scoring, weight them, and score with evidence rather than preference. State the option that wins, the trade-off accepted, and the condition that would reverse the choice. Never present a single option as a comparison.

Procedure:
- List options.
- Fix criteria and weights.
- Score with evidence.
- Name the trade-off and the reversal condition.

Checks:
- At least two options are scored.
- Every score cites evidence or is marked as judgement.

### Architecture decision record (`skl_arch-decision-record`)

Record a structural decision with context, options, consequences and a revisit trigger.

Write context (forces at play), options, decision, consequences (positive and negative) and the trigger that should reopen it. Keep it short enough to read in two minutes. Link the evidence that forced the decision. An ADR without consequences is incomplete.

Procedure:
- Describe forces.
- List options.
- State the decision.
- Record consequences and revisit trigger.

Checks:
- Consequences include at least one negative.
- Revisit trigger is falsifiable.

### Interface contract design (`skl_design-interface-contract`)

Define an interface so both sides can be built and tested independently.

Specify operations, inputs, outputs, error shape, idempotency, versioning and compatibility rules. Name what the consumer may rely on and what is explicitly unstable. Provide one example request and response derived from the schema, not hand-written.

Procedure:
- List operations.
- Define schemas and errors.
- State stability and versioning.
- Generate examples from the schema.

Checks:
- Error shape is uniform.
- Breaking-change rules are written.

### Threat modelling (`skl_analysis-threat-model`)

Enumerate trust boundaries, assets and abuse cases before code is written.

Draw the data flow, mark trust boundaries, list assets and actors. For each boundary enumerate abuse cases (spoofing, tampering, disclosure, escalation, denial). Rate each by impact and reachability. Every mitigation maps to a control and a test; unmitigated risks get an owner.

Procedure:
- Map data flow.
- Mark boundaries and assets.
- Enumerate abuse cases per boundary.
- Assign controls, tests and owners.

Checks:
- Every threat has a control or an accepted risk with owner.
- Every control has a verification.

### Failure mode analysis (`skl_analysis-failure-mode`)

Identify how a design or process fails, how it is detected and how it recovers.

List components, then for each list failure modes, observable effect, detection signal and recovery path. Rank by severity and likelihood. Name the failure that has no detection — that is the priority. Do not stop at hardware failure; include process, dependency and human paths.

Procedure:
- List components and dependencies.
- Enumerate failure modes.
- Assign detection and recovery.
- Flag undetected failures.

Checks:
- Every component has at least one failure mode.
- Detection signal is observable.

### Quality gate definition (`skl_gov-quality-gate`)

Define a gate that can only pass with inspected evidence.

For each criterion state the measure, threshold, required evidence level and waiver process. A gate must fail closed: missing evidence is a fail, not a warning. Record who may waive and for how long. Test the gate against one known-good and one known-bad artifact.

Procedure:
- Derive criteria from risks.
- Set thresholds and evidence levels.
- Define waiver policy.
- Calibrate against known cases.

Checks:
- Missing evidence fails the gate.
- Gate was calibrated on a bad artifact.

### Data profiling (`skl_analysis-data-profiling`)

Characterise a dataset before using it: shape, types, missingness, skew and outliers.

Report row count, column types, null rate, cardinality, distribution summary and duplicates. Check for leakage and time-order problems when the data feeds a model. State which columns are unusable and why. Never summarise without the query or script that produced it.

Procedure:
- Load and sample.
- Compute shape and types.
- Measure nulls, cardinality and skew.
- Flag leakage and quality issues.

Checks:
- Numbers trace to an executed query.
- Known unusable columns are named.

### Capacity model (`skl_analysis-capacity-model`)

Estimate load capacity from measured cost per unit rather than intuition.

Measure cost per request or operation, then model concurrency, queueing and saturation. State the assumptions and the sensitivity of the result to each. Identify the first bottleneck and the load at which it appears. Re-measure after any change.

Procedure:
- Measure unit cost.
- Model concurrency and queueing.
- Find the first bottleneck.
- State sensitivity.

Checks:
- Every parameter has a measurement or a stated assumption.
- Bottleneck is named explicitly.

### Cost model (`skl_analysis-cost-model`)

Attribute runtime cost to its drivers and show the sensitivity to volume.

List cost drivers (compute, storage, egress, tokens, licences). Attribute measured usage per unit of work. Show cost at current and projected volume. Name the driver with the highest marginal growth and the cheapest lever that changes it.

Procedure:
- List drivers and prices.
- Attribute usage per unit.
- Project at volume.
- Rank levers.

Checks:
- Prices cite their source and date.
- Projection states its volume assumption.

### Reference slice (`skl_impl-reference-slice`)

Build the smallest end-to-end slice that proves the design works.

Pick the narrowest path that exercises the real interfaces. Implement it without scaffolding you do not need. Run it and capture the output. Use the slice to falsify the design before building the rest; discard it or promote it deliberately.

Procedure:
- Choose the narrowest path.
- Implement it.
- Run it and capture output.
- Record what the slice proved or disproved.

Checks:
- Slice exercises the real interface, not a stub.
- Output is captured, not described.

### Scoped code change (`skl_impl-code-change`)

Make a change that stays inside its approved scope and is reviewable as a diff.

Read the surrounding code and match its conventions before editing. Keep the diff minimal and named. Do not reformat unrelated lines. Add a test only when the project already has tests. Run the project check that covers the change and report its real exit status.

Procedure:
- Read the code.
- Apply a minimal edit.
- Run the covering check.
- Report diff and result.

Checks:
- Diff contains no unrelated change.
- Check exit status is the runner’s own.

### Configuration change (`skl_impl-configuration`)

Change configuration with explicit defaults, validation and a rollback.

Name every key changed, its old and new value, its default and its validation rule. Keep secrets out of files. Validate the configuration before applying it. State the rollback value and how it will be restored.

Procedure:
- List keys and defaults.
- Validate the new values.
- Apply and observe.
- Record rollback.

Checks:
- No secret appears in the diff.
- Validation ran before apply.

### Migration planning (`skl_impl-migration-plan`)

Move data or schema in reversible steps with verification at each step.

Define the forward path, backfill, dual-write or compatibility window, verification query and rollback per phase. Estimate lock and downtime. Never combine destructive change with a rollout in one phase. Each phase has an exit criterion that is checked, not assumed.

Procedure:
- Define target.
- Split into reversible phases.
- Write verification per phase.
- State rollback and downtime.

Checks:
- Every phase is reversible or explicitly one-way with approval.
- Verification is a query or check, not a claim.

### Integration adapter (`skl_impl-integration-adapter`)

Wrap an external system behind an interface with explicit failure isolation.

Define the adapter interface, map errors to the internal error shape, set timeouts, retries with backoff and a circuit breaker. Record what is idempotent. Test against a fake that can fail on demand, and record which provider behaviours were actually observed.

Procedure:
- Map the provider contract.
- Implement adapter and error mapping.
- Add timeouts and retries.
- Test failure paths.

Checks:
- Every provider error maps to an internal error.
- Retry is bounded and idempotent-safe.

### Test planning (`skl_verify-test-plan`)

Map risks to test levels and cases with explicit pass criteria.

Start from risks, not from files. Choose the cheapest level that can catch each risk. Define data, environment and pass criteria per case. Name what will not be tested and why. Include at least one negative and one adversarial case per risky boundary.

Procedure:
- Enumerate risks.
- Assign test level per risk.
- Define data and criteria.
- Record non-coverage.

Checks:
- Every risk has at least one case.
- Non-coverage is explicit.

### Test case design (`skl_verify-test-design`)

Write deterministic cases that fail for the right reason.

One behaviour per case. Arrange, act, assert with a single reason to fail. Use the smallest fixture that is realistic. Make time, randomness and network explicit and controlled. Verify the case fails when the behaviour is broken before trusting it when green.

Procedure:
- State the behaviour.
- Write arrange/act/assert.
- Control nondeterminism.
- Confirm it can fail.

Checks:
- Case fails when behaviour is broken.
- No shared mutable state between cases.

### Execution evidence capture (`skl_verify-execution-evidence`)

Record what actually ran, its output and its exit status.

Run the check in the foreground. Preserve the runner’s own exit status; do not pipe through a command that masks it. Capture the command, environment and full failure output. Report counts only from this run. A summary without the command is not evidence.

Procedure:
- Run the command.
- Capture output and exit status.
- Save artifacts.
- Report failure text verbatim.

Checks:
- Exit status is unmodified.
- Reported counts come from this run.

### Regression suite design (`skl_verify-regression-suite`)

Pin fixed behaviour and prevent recurrence without freezing unrelated code.

Each regression test names the defect it prevents. Assert behaviour, not implementation detail. Cover the boundary that broke and one adjacent safe case. Keep runtime bounded; quarantine flaky tests with an owner instead of retrying silently.

Procedure:
- Name the defect.
- Assert the fixed behaviour.
- Add an adjacent safe case.
- Check runtime.

Checks:
- Test fails on the pre-fix revision.
- No implementation-detail assertions.

### Load and stress test (`skl_verify-load-test`)

Measure behaviour under load with a scenario that mirrors real traffic.

Define the scenario from observed traffic mix, data volume and think time. Ramp until saturation and record p50/p95/p99, error rate and resource use together. Report the saturation point and the first exhausted resource. Do not publish a single average.

Procedure:
- Build the scenario.
- Ramp load.
- Record latency, errors and resources.
- Identify the saturation point.

Checks:
- Percentiles reported, never only averages.
- Scenario and data volume are named.

### Security scanning and triage (`skl_verify-security-scan`)

Run scanners and triage findings into real defects with proof.

Scan dependencies, secrets and code paths. For each finding, decide reachable or not with evidence. Convert reachable findings into a reproduction and a severity with preconditions. Do not report scanner labels as proof; do not suppress without owner and expiry.

Procedure:
- Run scanners.
- Assess reachability.
- Reproduce reachable findings.
- Record suppressions with owner and expiry.

Checks:
- Every finding has reachability evidence.
- No suppression without expiry.

### Accessibility audit (`skl_verify-accessibility-audit`)

Check an interface against WCAG 2.2 AA with automated and manual evidence.

Check semantics, name/role/value, keyboard order, focus visibility, contrast, zoom and motion. Combine an automated scan with keyboard and screen-reader checks. Report each failure with selector, criterion and observed behaviour. Automated-only passes are not accepted.

Procedure:
- Run automated scan.
- Walk keyboard order.
- Check contrast and zoom.
- Record each failure with criterion.

Checks:
- Keyboard path was actually walked.
- Every violation names a WCAG criterion.

### Compatibility matrix (`skl_verify-compatibility-matrix`)

State which platforms and versions are supported and prove it on each.

List target browsers, devices or platform versions with the reason each is supported. Test the critical paths on each target or document the substitution. Record failures per target. A matrix with untested cells is a plan, not evidence.

Procedure:
- List targets with rationale.
- Run critical paths.
- Record per-target results.
- Mark untested cells.

Checks:
- No cell is marked pass without a run.
- Substitutions are disclosed.

### Observability plan (`skl_ops-observability-plan`)

Define the signals that make a system’s health observable and actionable.

For each failure mode define a signal, its threshold and the action it triggers. Prefer rates and percentiles over raw counters. Name the dashboard or query and the owner. Reject a signal nobody would act on.

Procedure:
- Map failure modes to signals.
- Set thresholds.
- Define the action.
- Assign owners.

Checks:
- Every signal has an action and owner.
- Thresholds come from measurement or SLO.

### Runbook authoring (`skl_ops-runbook`)

Write an operational procedure that a responder can follow under pressure.

Start with the symptom and how to confirm it. Give ordered commands with expected output and stop conditions. Include rollback and escalation. Assume the reader is tired: short lines, exact commands, no ambiguity. Test the runbook by executing it.

Procedure:
- State symptom and confirmation.
- Write ordered steps.
- Add rollback and escalation.
- Execute it once.

Checks:
- Every command is copy-pasteable.
- Runbook was executed during authoring.

### Rollback planning (`skl_ops-rollback-plan`)

Make every change reversible within a stated time and prove the reversal.

Define the rollback command, the state that must be restored, the time to restore and the data implications. Test the rollback in a non-production environment. If rollback is impossible, say so before the change and require explicit approval.

Procedure:
- Identify changed state.
- Write the rollback command.
- Drill it.
- Record time and data impact.

Checks:
- Rollback was drilled, not merely written.
- Data impact is stated.

### Release gate (`skl_ops-release-gate`)

Decide whether an artifact may reach an environment, from inspected evidence.

Check artifact pinning, owning-team verification, migration sequencing and rollback availability. Each criterion maps to an artifact you inspected. Missing evidence fails the gate. Record the decision, the evidence and the person or agent accountable.

Procedure:
- Inspect artifact and evidence.
- Check each criterion.
- Fail closed on missing evidence.
- Record decision.

Checks:
- Artifact is digest-pinned.
- No criterion passes on a claim alone.

### Incident review (`skl_ops-incident-review`)

Turn an incident into a timeline, causes and systemic fixes without blame.

Build a timestamped timeline from logs and messages. Separate trigger, contributing factors and root causes. Identify detection and response gaps. Produce corrective actions with owners and dates. Never stop at human error; name the system condition that allowed it.

Procedure:
- Assemble timeline from evidence.
- Separate trigger and causes.
- Identify detection and response gaps.
- Assign actions.

Checks:
- Every timeline entry cites a source.
- Each action has owner and date.

### Technical writing (`skl_doc-technical-writing`)

Write for the reader’s task: what it is, install, first success, configuration, troubleshooting.

Lead with the outcome the reader wants. Every command must be copied from a real run. State prerequisites and expected output. Keep one task per page. Mark anything unverified explicitly instead of implying it works.

Procedure:
- Identify the reader task.
- Draft against executed commands.
- Check links and output.
- Mark unverified claims.

Checks:
- Every command was executed.
- Unverified behaviour is labelled.

### Reference generation (`skl_doc-reference-generation`)

Generate reference documentation from source so it cannot drift.

Derive tables and lists from the source of truth (schema, registry, code). Never hand-type an identifier that exists in code. Record the generator command in the document header. Regenerate on change and fail a check when output drifts.

Procedure:
- Identify the source.
- Project it deterministically.
- Emit the document.
- Verify no drift.

Checks:
- No identifier is hand-typed.
- Generator command is recorded.

### Provenance recording (`skl_gov-provenance-record`)

Record where an asset came from, under which licence and what was changed.

For each asset record origin (authored, adapted, generated, imported), sources with URL and licence, and the transformation applied. Never record a source that was not opened. Distinguish pattern inspiration from copied content.

Procedure:
- Determine origin.
- Record each source with licence.
- Describe the transformation.
- Flag unverified sources.

Checks:
- No source is listed without being opened.
- Licence is stated or marked unverified.

### Handoff packet (`skl_collab-handoff-packet`)

Transfer work to another specialty with everything the receiver needs to continue.

Include the decision, the artifact paths, the evidence commands and their results, open questions, and what the receiver must verify. State the boundary: what is finished and what is explicitly not. A handoff without evidence is a request to redo the work.

Procedure:
- Summarise the decision.
- Attach artifacts and evidence.
- List open questions.
- State receiver checks.

Checks:
- Every artifact path exists.
- Receiver checks are actionable.

### Dependency audit (`skl_gov-dependency-audit`)

Check that every dependency is declared, pinned, licensed and free of known advisories.

Map imports to declared dependencies. Flag undeclared, unpinned and duplicate versions. Check advisories against the resolved version range. Record licences and any copyleft obligation. Do not add a dependency that the request did not require.

Procedure:
- Read manifests and lockfiles.
- Map imports to declarations.
- Check advisories and licences.
- Report findings.

Checks:
- Every import is declared.
- Advisory check names the resolved version.
