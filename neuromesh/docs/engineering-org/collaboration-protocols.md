# Collaboration and handoff protocols

> Generated from the team definitions. The unit-level rules come first; the
> per-team table shows what each team actually declares.

## Unit-level rules

1. **One owner per deliverable.** Every artifact names its specialty and one
   accountable agent; a second agent may review it, never silently replace it.
2. **Handoff carries evidence.** A packet contains the decision, artifact paths,
   commands with results, open questions and what the receiver must re-verify.
3. **Parallel work is allowed, shared state is not.** Independent specialties may
   run concurrently; agents exchange evidence through packets, not mutable state.
4. **Escalation is explicit.** Team conflicts go to the team brain; cross-team
   conflicts go to `brn_engineering`; irreversible actions require human approval.
5. **No ownership transfer.** A team never absorbs another team's specialty; it
   requests a handoff and keeps the resulting evidence.
6. **Tool honesty crosses boundaries.** A packet states which tools were available
   and which were PROPOSED, so the receiver does not assume a capability exists.

## Per-team protocol summary

| Team | Channel | Coordination rules | First handoff item | Cross-team | Escalation |
| --- | --- | --- | --- | --- | --- |
| Network Engineering | channel:team-network | 4 | Topology diagram, reachability matrix and captured evidence of each tested path. | backend, security, deployment, os | brn_team-network → brn_engineering |
| Operating Systems Engineering | channel:team-os | 3 | Measurement set: profile or trace plus the command that produced it. | network, backend, security, deployment | brn_team-os → brn_engineering |
| AI Engineering | channel:team-ai | 3 | Evaluation report: dataset hash, metrics, slices, latency and cost. | backend, security, deployment, quality | brn_team-ai → brn_engineering |
| Backend & Distributed Systems | channel:team-backend | 3 | Service contract: OpenAPI or schema plus error catalogue and pagination rules. | network, security, deployment, quality, architecture | brn_team-backend → brn_engineering |
| Frontend & UI Engineering | channel:team-frontend | 3 | Component contract: props, states, keyboard map and accessibility notes. | backend, quality, security, deployment | brn_team-frontend → brn_engineering |
| Software Security Engineering | channel:team-security | 3 | Finding record: reproduction steps, impact, affected versions, proof. | backend, frontend, deployment, ai, network | brn_team-security → brn_engineering |
| Deployment Engineering | channel:team-deployment | 3 | Release record: artifact digest, environment, gate results, rollback command. | backend, security, network, os, test | brn_team-deployment → brn_engineering |
| Test Engineering | channel:team-test | 3 | Test plan mapped to risks with explicit pass criteria. | backend, frontend, security, deployment, quality | brn_team-test → brn_engineering |
| Software Quality Engineering | channel:team-quality | 3 | Gate definition: criteria, thresholds, evidence level, waiver process. | test, deployment, architecture, ai, frontend | brn_team-quality → brn_engineering |
| Architecture Engineering | channel:team-architecture | 3 | ADR: context, options, decision, consequences, revisit trigger. | backend, frontend, ai, security, deployment, quality | brn_team-architecture → brn_engineering |
| Agent Connector Engineering | channel:team-connector | 4 | Execution record: connection, capability, outcome, duration and evidence reference. | backend, security, deployment, quality | brn_team-connector → brn_engineering |

## Evidence handoff

- **Network Engineering**: Every reachability claim cites a capture or probe output produced in this run.
- **Operating Systems Engineering**: Performance claims cite profiler output with the workload named.
- **AI Engineering**: Quality claims cite a named evaluation set and its hash.
- **Backend & Distributed Systems**: Correctness claims cite executed tests, including the failure path.
- **Frontend & UI Engineering**: Visual claims cite rendered screenshots at both widths.
- **Software Security Engineering**: Every finding has a reproduction that fails before the fix and passes after.
- **Deployment Engineering**: Deployment claims cite the artifact digest and the gate output.
- **Test Engineering**: Every result cites the exact command and its exit status.
- **Software Quality Engineering**: Gate decisions cite the evidence that was actually inspected.
- **Architecture Engineering**: Every decision cites the constraint or measurement that forced it.
- **Agent Connector Engineering**: Every executed capability cites a real adapter result produced in this run.
