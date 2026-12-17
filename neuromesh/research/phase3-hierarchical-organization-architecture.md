# Phase 3 — Hierarchical Agent Organization

Status: implemented, tested and validated on the final tree (see `phase3-acceptance-report.md`).
Scope: `neuromesh/` only. Phase 1 and Phase 2 contracts are preserved; this phase is additive
(`src/hierarchy/`, exported as `hierarchy` from `src/index.ts`).

Core principle: **centralized governance, decentralized cognition, autonomous execution.**

## 1. Organizational model

Five node kinds share one versioned contract (`src/hierarchy/contracts.ts`,
`HIERARCHY_CONTRACT_VERSION = 1.0.0`):

| Kind | ID prefix | Structural parent | Main responsibility |
|---|---|---|---|
| `central_brain` | `brn_` | none (exactly one) | mission definition, decomposition, team formation, arbitration, final evaluation |
| `team_brain` | `brn_` | central brain | domain planning, local delegation, local recovery, negotiation |
| `specialist_agent` | `agt_` | team brain or unit | executes delegated tasks, returns evidence |
| `cognitive_unit` | `unt_` | team brain or unit | groups agents and skills into a reusable execution structure |
| `skill` | `skl_` | team, unit or agent | reusable capability exposed to its owner |

Every node declares identity, semver version, charter, lifecycle (`proposed → active →
suspended/draining → retired`), health, capability declarations, scope (domains, missions,
teams, units), resource limits, communication contract, failure/recovery semantics,
implementation `{type_id, version}` and provenance. New implementations are introduced by
declaring a new `type_id` — the orchestrator reads capabilities, never a closed taxonomy.

Authority is not an organizational field. `validateOrganizationalNode` rejects extension keys
such as `decision_rights`, `permissions`, `grants` or `governance`.

## 2. C4 context

```mermaid
flowchart LR
  Operator([Operator / Mission Owner]) -->|mission brief| Central[Central Brain]
  Central -->|delegated segment| T1[Team Brain A]
  Central -->|delegated segment| T2[Team Brain B]
  T1 -->|task delegation| A1[Specialist Agent]
  T1 -->|task delegation| A2[Specialist Agent]
  T2 -->|task delegation| A3[Specialist Agent]
  A1 & A2 & A3 -->|original evidence| E[(Evidence store)]
  T1 <-->|negotiation| T2
  Central -->|evaluation| E
  Central -->|arbitration| T1 & T2
  Central -->|adaptation proposal| Plasticity[M2.6 Neuroplasticity]
  Runtime[Organization Registry + Authority Enforcer] --- Central & T1 & T2
```

The operator sees one system boundary. `neuromesh` performs no model inference and has no
network transport in this phase.

## 3. Container view

```mermaid
flowchart TB
  subgraph Phase3 [src/hierarchy]
    Contracts[contracts.ts]
    Registry[registry.ts]
    Delegation[delegation.ts]
    Autonomy[autonomy.ts]
    Negotiation[negotiation.ts]
    Evaluation[evaluation.ts]
    Formation[formation.ts]
    Recovery[recovery.ts]
    Runtime[runtime.ts]
  end
  Registry --> Contracts
  Delegation -->|evaluateGrant / AuthorityEnforcer| M21[src/authority]
  Evaluation -->|digestOf| Durable[src/durable/canonical]
  Evaluation -->|RewardObservation| Reward[M2.6 RewardEngine]
  Formation -->|AdaptationProposal| Plasticity[M2.6 Neuroplasticity]
  Recovery --> Registry
  Recovery --> Delegation
  Runtime --> Registry & Delegation & Autonomy & Negotiation & Evaluation & Recovery
```

No second scheduler, event bus, learning engine or persistence layer is introduced.
Phase 2 mesh and durable modules are reused where a mission needs transport or durability;
this phase adds organizational semantics on top of them.

## 4. Authority and delegation

Delegation is an explicit record (`TaskDelegation`) naming:

- delegator brain, delegate (brain/agent/unit/skill), mission and task;
- an authority basis: the delegator's own right or an M2.1 grant id;
- decision rights, authorized capability actions, scope, constraints;
- evidence requirements, issue/expiry time, revocation, parent delegation and depth;
- provenance.

`issueTaskDelegation` refuses, in order: an inactive delegator, a delegate outside the
delegator's structural subtree (no sideways delegation), a capability the delegate or
delegator does not declare, domain scope outside the delegator, a non-delegable right, a
right the delegator does not hold, a grant that is not active or not issued to the delegator,
and an authority outcome other than `allowed` from the M2.1 enforcer.

`revalidateDelegation` re-derives validity from current state: status, revocation, expiry,
delegate lifecycle, capability declarations, grant state, parent-delegation validity and the
enforcer decision. It is called before sensitive execution and after every recovery.

## 5. Central Brain evaluation role

Evaluation is a separate context (`kind: 'evaluation'`) inside the Central Brain. It reads
original evidence through an `EvaluationEvidencePort`, recomputes each SHA-256 digest and:

- refuses a context that is also an executing context (`self_approval`);
- ignores self-reported completion as approval — a producer claim may be evidence, never a
  verdict;
- compares claims with execution records and reports `unsupported_success` when a success
  claim has no committed success;
- flags `collusion` when two or more evaluator identities submit the same self-produced
  evidence with the same outcome;
- preserves contradictions (claim vs evidence, conflicting parallel claims) and minority
  findings rather than resolving them silently;
- emits `accepted | rejected | needs_more_evidence` with a trace, evidence references and
  `supporting_evaluator_groups`.

Reward integration is a bridge, not a second reward system: `buildRewardObservation` maps an
accepted decision to M2.6 dimensions with independent evidence; a rejected decision produces
zero-valued, non-independent dimensions, so it cannot become a positive learning signal.

## 6. Negotiation and conflict resolution

Resolution order: local attempt (recorded on the conflict) → `negotiate` between affected Team
Brains → `arbitrate` by the Central Brain. Negotiation is deterministic and bounded:
evidence-weighted support, quorum, configured tie-break, at most `max_rounds`. A tie, no
quorum, or a multi-domain (global-impact) conflict escalates. The escalation record carries
every position and every minority finding; arbitration cannot erase them and only the Central
Brain id may decide.

## 7. Formation and organizational change

`proposeTeamFormation` scores agents by verified reliability, uncertainty and experience; below-
floor agents are excluded. Output is a proposal with per-team rationale, unmet requirements,
risk, evidence ids and a snapshot-rollback revision. It never mutates the registry.

`applyOrganizationalChange` requires the proposal's revision to match the live registry and
applies create/assign/replace/dissolve; `merge_teams`, `split_team` and high risk require
Central approval. Rollback is snapshot restore, whose result always requires authority
revalidation. Organizational learning is submitted through M2.6 `NeuroplasticityController`
as an `AdaptationProposal` with previous/proposed config, evidence and risk.

## 8. Autonomy routing

`routeDecision` keeps a decision local only when: the area is routine for that brain, impact
is local (or negotiable), the decision is reversible when non-trivial, the M2.1 enforcer
returns `allowed`, and the local decision/cost budget is not exhausted. Everything else is
routed up with reasons. `LocalDecisionLedger` records `central_invoked`, so "the Central Brain
was not involved" is observable rather than asserted.

## 9. Parallel execution and failure isolation

`HierarchicalRuntime.run`:

1. central delegates one mission segment per team (revalidated parent chain);
2. each team delegates each task to a specialist inside its grant;
3. ready tasks run in bounded waves (`max_parallel`, default 4) with dependency checks;
4. a failed or blocked dependency isolates its dependents; sibling teams continue;
5. every execution writes original evidence (self-produced, digest recomputed later) and an
   execution record; committed tasks enter the completed set;
6. duplicate tasks are refused (`skipped_duplicate`) and committed work is never re-executed;
7. routine decisions are routed locally; conflicts go to negotiation/arbitration;
8. the Central evaluation context judges the mission from original evidence;
9. optional M2.6 reward assessment consumes the decision.

## 10. Recovery

`MissionCheckpoint` stores organization snapshot, completed tasks, attempts, delegations,
evidence ids and claims. `recoverMission`:

- refuses a checkpoint from another mission and an unsupported version;
- restores structure only; `restore` verifies the snapshot and returns
  `authority_revalidation_required: true`;
- revalidates every delegation against current brains, grants and revocations, dropping the
  invalid ones with reasons — a revocation that happened during downtime is honoured;
- reports completed tasks, evidence ids and `resume_task_ids` via `planResume`, which skips
  committed tasks and detects duplicate planned ids.

The trial "restore the grant because the checkpoint contained it" is structurally impossible:
no grant or right is stored in a snapshot or checkpoint.

## 11. Threat model

| Threat | Control |
|---|---|
| Delegation used to widen authority | structural containment, capability/scope/right subset checks, non-delegable rights, enforcer `allowed` only |
| Self-approval by the executing brain | evaluation context separation, producer claims never approve, independent evidence required |
| Colluding evaluators | correlated self-produced evidence detection, independent-evaluator minimum, preserved contradictions |
| Evidence tampering after the fact | SHA-256 digest recomputed over the original payload |
| Silent disagreement loss | minority findings and contradictions stored in decision and escalation records |
| Checkpoint replay restoring stale authority | restore never contains authority; delegations revalidated; revoked stays revoked |
| Unbounded organization growth/recursion | node/depth/member/team/task caps, bounded negotiation rounds and retry/attempt limits |
| Authority smuggling via extensions | forbidden authority keys rejected at contract validation |

## 12. Known limitations and non-goals

- No CPU, wall-clock, throughput or multi-colo measurements were taken; no performance claim
  is made.
- Evidence in tests is synthetic; the runtime is an in-process bounded orchestrator, not a
  production scheduler.
- Parallelism is bounded within one process; crash recovery relies on caller-supplied durable
  storage and revalidation, not on distributed consensus.
- The Central Brain has no model provider in this phase; planning/evaluation logic is
  deterministic and injectable.
- Non-goals: UI, HTTP API, Phase 4, remote D1, deployment, changing Phase 2 contracts.
