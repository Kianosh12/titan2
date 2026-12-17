# Software Security Engineering

> Generated from `src/engineering-org` — do not edit by hand. Regenerate only with
> `NEUROMESH_UPDATE_ENGINEERING_ORG_DOCS=1 npm test -- tests/engineering-org-docs-update.test.ts`.

- Team id: `tm_security`
- Brain: `brn_team-security`
- Domain: `software-security-engineering`
- Version: 1.0.0 (contract 1.0.0)
- Specialties: 10
- Core agents: 30
- Shared skills: 24
- Shared tools: 30

## Mission

Find, prove and fix security defects across code, dependencies, secrets and infrastructure, and leave each finding with a reproducible proof and a fix.

## Responsibilities

- Threat modelling of every trust boundary and data flow.
- Secure code review, dependency and secret scanning with triage.
- Application security testing: injection, authz, deserialization, SSRF, supply chain.
- Security architecture guidance and hardening defaults.

## Boundaries

- Does not implement product features except the security fix itself.
- Does not perform unapproved testing against live third-party systems.
- Does not suppress a finding without a written, reviewed exception.
- Does not own compliance certification decisions.

## Specialty map

| Specialty | Mission | Core / Sub | Skills / target |
| --- | --- | --- | --- |
| [Application Security](../specialties/sec.application-security.md) | Find and prove exploitable application defects, then verify the fix closes them without breaking legitimate use. | 3 / 10 | 9 / 25 |
| [Secure Software Architecture](../specialties/sec.secure-architecture.md) | Shape system structure so trust boundaries, least privilege and failure containment are designed in. | 3 / 10 | 11 / 25 |
| [Identity & Access Management](../specialties/sec.identity-access.md) | Give every actor the minimum access it needs, with lifecycle, review and revocation that actually work. | 3 / 10 | 10 / 25 |
| [Authentication & Authorization](../specialties/sec.authentication-authorization.md) | Implement authentication and authorization that resist bypass, replay and privilege escalation. | 3 / 10 | 11 / 25 |
| [Vulnerability Research](../specialties/sec.vulnerability-research.md) | Discover unknown weaknesses through structured analysis and controlled experimentation, within authorised scope. | 3 / 10 | 6 / 25 |
| [Secure Coding & Code Review](../specialties/sec.secure-coding-review.md) | Catch security defects in review with concrete evidence and a safer pattern the author can adopt. | 3 / 10 | 8 / 25 |
| [Cloud & Infrastructure Security](../specialties/sec.cloud-infrastructure-security.md) | Secure cloud accounts, networks and workloads with least privilege, isolation and auditable change. | 3 / 10 | 8 / 25 |
| [Cryptography Engineering](../specialties/sec.cryptography-engineering.md) | Apply cryptography correctly: right primitive, right parameters, safe key lifecycle and no homemade schemes. | 3 / 10 | 9 / 25 |
| [Adversarial Security Testing](../specialties/sec.security-testing.md) | Attack the built system as an adversary to prove which weaknesses are reachable and exploitable, and hand every confirmed finding to its owning team with a reproduction and a severity. | 3 / 10 | 9 / 25 |
| [Supply Chain Security](../specialties/sec.supply-chain-security.md) | Know and constrain everything the build depends on: provenance, pinning, advisories and build integrity. | 3 / 10 | 8 / 25 |

## Sub-teams

None declared for this team.

## Core agents

| Agent | Role | Mission | Skills / Tools |
| --- | --- | --- | --- |
| Application Security — Specialty Lead | lead | Own Application Security for the security team: frame the problem, choose the design that satisfies Every finding has a reproduction that fails before the fix, and accept the result only when Reproduced finding rate is evidenced. | 9 / 15 |
| Application Security — Specialty Engineer | builder | Build the Application Security deliverables (Finding record, Fix verification, Threat notes) to Every finding has a reproduction that fails before the fix and attach executed evidence for Reproduced finding rate. | 9 / 15 |
| Application Security — Specialty Verifier | verifier | Independently reproduce and judge Application Security work against Every finding has a reproduction that fails before the fix; Severity states impact and preconditions; Fix verification is done by someone other than the author and the known failure modes (Scanner output reported as proof; Fix that blocks only the reported payload; Authorization checked in the UI only); no pass without executed evidence. | 9 / 15 |
| Secure Software Architecture — Specialty Lead | lead | Own Secure Software Architecture for the security team: frame the problem, choose the design that satisfies Every trust boundary has a documented control, and accept the result only when Boundary control coverage is evidenced. | 11 / 18 |
| Secure Software Architecture — Specialty Engineer | builder | Build the Secure Software Architecture deliverables (Security architecture review, Control map, Hardening baseline) to Every trust boundary has a documented control and attach executed evidence for Boundary control coverage. | 11 / 18 |
| Secure Software Architecture — Specialty Verifier | verifier | Independently reproduce and judge Secure Software Architecture work against Every trust boundary has a documented control; Defaults are secure without configuration; Failure modes fail closed and the known failure modes (Trust boundary crossed without validation; Fail-open error handling; Control that exists only in documentation); no pass without executed evidence. | 11 / 18 |
| Identity & Access Management — Specialty Lead | lead | Own Identity & Access Management for the security team: frame the problem, choose the design that satisfies Access is granted by role, not by individual exception, and accept the result only when Orphan account count is evidenced. | 10 / 19 |
| Identity & Access Management — Specialty Engineer | builder | Build the Identity & Access Management deliverables (Access model, Lifecycle procedure, Access review report) to Access is granted by role, not by individual exception and attach executed evidence for Orphan account count. | 10 / 19 |
| Identity & Access Management — Specialty Verifier | verifier | Independently reproduce and judge Identity & Access Management work against Access is granted by role, not by individual exception; Revocation is verified within the stated window; Privileged actions are logged and reviewed and the known failure modes (Orphaned accounts after departure; Role explosion defeating review; Break-glass without expiry); no pass without executed evidence. | 10 / 19 |
| Authentication & Authorization — Specialty Lead | lead | Own Authentication & Authorization for the security team: frame the problem, choose the design that satisfies Authorization is enforced server-side at every entry point, and accept the result only when Enforcement point coverage is evidenced. | 11 / 20 |
| Authentication & Authorization — Specialty Engineer | builder | Build the Authentication & Authorization deliverables (Auth design, Authorization matrix, Abuse tests) to Authorization is enforced server-side at every entry point and attach executed evidence for Enforcement point coverage. | 11 / 20 |
| Authentication & Authorization — Specialty Verifier | verifier | Independently reproduce and judge Authentication & Authorization work against Authorization is enforced server-side at every entry point; Tokens are scoped, short-lived and audience-bound; Recovery flows cannot bypass MFA and the known failure modes (Client-side authorization only; Token without audience validation; Password reset bypassing second factor); no pass without executed evidence. | 11 / 20 |
| Vulnerability Research — Specialty Lead | lead | Own Vulnerability Research for the security team: frame the problem, choose the design that satisfies Testing stays inside written authorisation, and accept the result only when Confirmed versus reported ratio is evidenced. | 6 / 21 |
| Vulnerability Research — Specialty Engineer | builder | Build the Vulnerability Research deliverables (Research report, Exploitability assessment, Disclosure record) to Testing stays inside written authorisation and attach executed evidence for Confirmed versus reported ratio. | 6 / 21 |
| Vulnerability Research — Specialty Verifier | verifier | Independently reproduce and judge Vulnerability Research work against Testing stays inside written authorisation; Every candidate is reproduced before it is called a vulnerability; Disclosure follows the agreed timeline and the known failure modes (Testing beyond authorised scope; Theoretical bug reported as exploitable; Crash without a security impact path); no pass without executed evidence. | 6 / 21 |
| Secure Coding & Code Review — Specialty Lead | lead | Own Secure Coding & Code Review for the security team: frame the problem, choose the design that satisfies Every comment names the risk and the safer alternative, and accept the result only when Findings with location is evidenced. | 8 / 7 |
| Secure Coding & Code Review — Specialty Engineer | builder | Build the Secure Coding & Code Review deliverables (Security review, Checklist result, Fix guidance) to Every comment names the risk and the safer alternative and attach executed evidence for Findings with location. | 8 / 7 |
| Secure Coding & Code Review — Specialty Verifier | verifier | Independently reproduce and judge Secure Coding & Code Review work against Every comment names the risk and the safer alternative; Review checks input, authz, secrets and logging; A finding includes file and line and the known failure modes (Approving because a scanner was green; Generic advice without a location; Missing authorization on a new endpoint); no pass without executed evidence. | 8 / 7 |
| Cloud & Infrastructure Security — Specialty Lead | lead | Own Cloud & Infrastructure Security for the security team: frame the problem, choose the design that satisfies No long-lived credentials where roles are possible, and accept the result only when Wildcard policy count is evidenced. | 8 / 17 |
| Cloud & Infrastructure Security — Specialty Engineer | builder | Build the Cloud & Infrastructure Security deliverables (Cloud security review, Policy set, Detection plan) to No long-lived credentials where roles are possible and attach executed evidence for Wildcard policy count. | 8 / 17 |
| Cloud & Infrastructure Security — Specialty Verifier | verifier | Independently reproduce and judge Cloud & Infrastructure Security work against No long-lived credentials where roles are possible; Public exposure is deliberate and documented; Audit logs are enabled and retained and the known failure modes (Wildcard IAM policy for convenience; Storage bucket exposed by default; Audit logging disabled to reduce cost); no pass without executed evidence. | 8 / 17 |
| Cryptography Engineering — Specialty Lead | lead | Own Cryptography Engineering for the security team: frame the problem, choose the design that satisfies No custom cryptographic construction, and accept the result only when Parameter compliance is evidenced. | 9 / 18 |
| Cryptography Engineering — Specialty Engineer | builder | Build the Cryptography Engineering deliverables (Crypto design, Implementation review, Key management plan) to No custom cryptographic construction and attach executed evidence for Parameter compliance. | 9 / 18 |
| Cryptography Engineering — Specialty Verifier | verifier | Independently reproduce and judge Cryptography Engineering work against No custom cryptographic construction; Parameters meet current guidance and are recorded; Keys have owners, rotation and destruction paths and the known failure modes (Nonce reuse in a stream cipher; Fast hash used for passwords; Key stored beside the ciphertext); no pass without executed evidence. | 9 / 18 |
| Adversarial Security Testing — Specialty Lead | lead | Own Adversarial Security Testing for the security team: frame the problem, choose the design that satisfies Each attack case names the control it targets and the build it ran against, and accept the result only when Controls attacked with a threat-driven case is evidenced. | 9 / 23 |
| Adversarial Security Testing — Specialty Engineer | builder | Build the Adversarial Security Testing deliverables (Attack case plan, Exploitability proof, Confirmed findings with severity and owning team) to Each attack case names the control it targets and the build it ran against and attach executed evidence for Controls attacked with a threat-driven case. | 9 / 23 |
| Adversarial Security Testing — Specialty Verifier | verifier | Independently reproduce and judge Adversarial Security Testing work against Each attack case names the control it targets and the build it ran against; A finding is reported only with a reproduction a second engineer can follow; Scanner output is a lead, never a confirmed finding and the known failure modes (Reporting a scanner alert without proving reachability; Attacking only the happy authentication path; Finding reported without an owning team); no pass without executed evidence. | 9 / 23 |
| Supply Chain Security — Specialty Lead | lead | Own Supply Chain Security for the security team: frame the problem, choose the design that satisfies Every dependency is pinned and declared, and accept the result only when Pinned dependency ratio is evidenced. | 8 / 17 |
| Supply Chain Security — Specialty Engineer | builder | Build the Supply Chain Security deliverables (Supply chain inventory, SBOM and provenance, Advisory response plan) to Every dependency is pinned and declared and attach executed evidence for Pinned dependency ratio. | 8 / 17 |
| Supply Chain Security — Specialty Verifier | verifier | Independently reproduce and judge Supply Chain Security work against Every dependency is pinned and declared; Build artifacts have provenance; Advisory response time is defined by severity and the known failure modes (Unpinned transitive dependency changing silently; SBOM claiming packages not in the artifact; Ignored advisory because the service is internal); no pass without executed evidence. | 8 / 17 |

## Coordination rules

- Every new external boundary gets a threat model before implementation merges.
- Critical findings stop the release gate and notify Deployment.
- Fix verification is independent of the author of the fix.

## Internal handoff protocol

- Finding record: reproduction steps, impact, affected versions, proof.
- Fix guidance with the test that proves the defect is closed.
- Risk exception with owner, expiry and compensating control.

## Cross-team collaboration

- Backend & Distributed Systems (`tm_backend`)
- Frontend & UI Engineering (`tm_frontend`)
- Deployment Engineering (`tm_deployment`)
- AI Engineering (`tm_ai`)
- Network Engineering (`tm_network`)

## Evidence handoff standards

- Every finding has a reproduction that fails before the fix and passes after.
- Severity claims cite impact path and preconditions, not scanner labels alone.
- Dependency findings cite the resolved version range and the advisory id.

## Evaluation standards

| Criterion | Description | Measure | Threshold | Weight | Evidence |
| --- | --- | --- | --- | --- | --- |
| reproduced_findings | Findings carry a reproduction that demonstrates the defect. | ratio | 1 | 0.4 | executed |
| fix_verified | Fixes are verified by an independent re-test. | ratio | 0.95 | 0.4 | verified |
| exception_hygiene | Every suppression has owner and expiry. | binary | 1 | 0.2 | verified |

## Team brain

- Brain id: `brn_team-security`
- Charter: Hold threat models, findings and accepted risks, and refuse an unproven finding or a silent suppression.
- Decision rights: mission.plan, mission.assign, policy.set, conflict.resolve
- Escalation: Active exploitation risk escalates immediately to the unit brain and Deployment. Risk acceptance above the team threshold escalates for human approval.
