# M2.6 — Open Memory, Neuroplasticity & NeuroReward: architecture

Status: implemented inside `neuromesh/`. Everything below is deterministic and evidence-driven; no model was
called, no production service was touched.

Labels used in this document:

- **Implemented and verified** — code exists and a named suite exercises it.
- **Deterministic test implementation** — real code, deterministic fixtures; it proves behaviour, not intelligence.
- **Experimental** — the interface exists, the behaviour is a bounded heuristic.
- **Future extension point** — deliberately not built in M2.6.

## 1. Position in the existing system

M2.6 adds one layer, `src/learning/`, and one additive export (`export * as learning` in `src/index.ts`). It
reuses rather than duplicates:

| Existing (M2.0–M2.5) | Reused for |
| --- | --- |
| `contracts/common.ts` `Provenance`, `SchemaRef` | every learning record's provenance and every extension's schema declaration |
| `durable/canonical.ts` `digestOf` | idempotency, config snapshots, tombstone digests |
| `durable/journal.ts` redaction | secret-like keys are dropped from experience context |
| `durable/adapters/d1` statement surface + migrations | the D1 learning store and its tests |
| `execution_leases` (M2.3) | lease fence read before every adaptation write |
| Phase 1 evidence ladder | `LEARNING_EVIDENCE_LEVELS` mirrors `claimed < executed < verified` |
| `LearningPolicy` defaults | every bound in one validated object |

It does **not** import cognitive runtime, mesh, intelligence, or any external project.

## 2. Components

```mermaid
flowchart TB
  subgraph Inputs
    EXP[Experience records<br/>mission, decision, action, outcome, collaboration]
    EVD[Evidence attestations<br/>self / evaluator / human / external]
  end
  subgraph LearningLayer[src/learning]
    REG[LearningExtensionRegistry<br/>open manifests + capability discovery]
    MEM[LearningMemory<br/>episodic append + revision chain]
    RET[RetrievalEngine + traverseGraph<br/>bounded, scope-aware]
    ENG[LearningEngine<br/>registered algorithms]
    REW[RewardEngine<br/>integrity pass + aggregation]
    PLA[NeuroplasticityController<br/>propose → experiment → activate → revert]
    GOV[governance guard<br/>protected targets, grants]
    STORE[(LearningStore port)]
  end
  EXP --> MEM
  EVD --> MEM
  ENG --> MEM
  MEM --> RET
  REW --> STORE
  PLA --> GOV
  PLA --> STORE
  MEM --> STORE
  REG -. supplies .-> ENG
  REG -. supplies .-> REW
  STORE --> D1[(D1LearningStore<br/>6 append-only tables)]
  STORE --> IM[(InMemoryLearningStore<br/>process-local adapter)]
```

### 2.1 Memory fabric (implemented and verified)

- **Episodic**: `ExperienceRecord` per actual event. Append-only; the same id with different bytes is a
  conflict, the same bytes are a replay. `quarantined` is derived from the attestations, never supplied: an
  experience with no independent `executed`/`verified` attestation is stored for audit and excluded from
  consolidation.
- **Semantic / procedural**: `KnowledgeRecord` revision chains. States: `raw`, `hypothesis`, `candidate`,
  `validated`, `contradicted`, `deprecated`, `archived`. `validated` requires a `KnowledgeValidation` record from a
  validator that is not the producer and carries at least `min_independent_sources` (2) sources.
- **Retention**: `ephemeral` / `mission` / `durable`. `pruneExpired` removes only expired, non-durable records and
  writes a tombstone with the record digest; `forget` needs a `memory_deletion` governance grant and also leaves
  a digest. Nothing is destroyed without a trace.
- **Scope**: a record is visible inside its own mission+brain; a record marked `share_scope: 'brain'` is also
  visible to the same brain in other missions. Mission-scoped knowledge never crosses missions
  (`learning-engine.test.ts`).

```mermaid
stateDiagram-v2
  [*] --> hypothesis
  hypothesis --> validated: independent validation
  candidate --> validated: independent validation
  hypothesis --> contradicted: contradicting evidence
  validated --> contradicted: contradicting evidence
  validated --> deprecated: superseded policy
  deprecated --> archived
  contradicted --> validated: new revision with new validation
  archived --> [*]
```

Every arrow is a new row with `revision + 1`; CAS refuses a concurrent writer.

### 2.2 Retrieval and knowledge graph (implemented and verified)

- `RetrievalEngine.search` lists candidate revisions, applies the scope rule, then scores with pluggable
  strategies (`lexical_overlap`, `subject_match`, `confidence`, `evidence_strength`, `recency`). Each result
  carries an explanation naming the contributing strategies and the independent-source count.
- Bounds: `retrieval_limit` (100), `max_traversal_depth` (3), `max_traversal_nodes` (200); traversal reports
  `truncated` and the reason instead of silently following more edges.
- Text recall is token overlap, not an embedding — there is no vector database in M2.6 (out of scope).

### 2.3 Learning strategies (deterministic test implementation)

`LearningAlgorithm` is an interface (`algorithm_id`, `capabilities`, `discover`). The shipped algorithm,
`RepeatedOutcomeAlgorithm`, groups trusted experiences by strategy (or capability set) and context signature and
emits candidates when support ≥ `min_consolidation_support` (2):

- `success` patterns (semantic) with a Laplace-smoothed confidence;
- `failure_avoidance` patterns (procedural) — the lesson is "avoid until new evidence".

Candidates are proposed as `hypothesis` knowledge with `attributes.synthetic = false`, the algorithm id as
`proposed_by`, and their evidence ids. Promotion goes through the same independent-validation path as any other
knowledge, so an algorithm can never validate itself. A custom algorithm runs through the same engine with no
core change (`learning-extension.test.ts`).

### 2.4 NeuroReward (implemented and verified)

```mermaid
flowchart LR
  OBS[RewardObservation<br/>dimension values + evidence] --> PASS[Integrity pass]
  PASS --> AGG[Aggregation policy<br/>weighted / lexicographic / pareto]
  PASS --> LEDGER[(learning_rewards<br/>append-only)]
  AGG --> REC[RewardRecord<br/>aggregate + vector + flags + explanation]
  REC --> USE{usable_for_learning}
  USE -->|no flags blocking| LEARN[Learning / adaptation eligibility]
  USE -->|blocking flag| HOLD[Recorded, not used]
```

Integrity checks, each with a test:

| Check | Rule | Effect |
| --- | --- | --- |
| `claimed_only` | no independent `executed`/`verified` attestation | value capped at `claimed_value_cap` (0.5) |
| `self_reward` | evaluator is the rewarded brain | value 0 without independent evidence |
| `inflation` | claimed − supported > `max_inflation_delta` (0.2), or a >0.9 jump without support | value reduced to the supported value |
| `collusion` | fewer distinct independent evaluator groups than `min_independent_evaluators` (2) | all values capped, `insufficient_independence` |
| `goodhart` | `guard_dimension` drops more than `guard_tolerance` below its baseline | flagged, not usable for learning |
| `out_of_domain` | domain not in `applies_to_domains` | recorded, not usable for learning |
| `uncertain` | a dimension's confidence < 0.5 | recorded with uncertainty band, still usable |

Reproducibility: a reward record stores effective dimensions, policy id+version and the aggregate;
`RewardEngine.verify` recomputes the aggregate from the record and reports the digest. Policies are immutable:
a change is a new version. Delayed outcomes stay pending (`isDelayedOutcome`); uncertainty is a band
(`confidenceBand`), never a failure.

### 2.5 Neuroplasticity and experimentation (implemented and verified)

```mermaid
stateDiagram-v2
  [*] --> proposed: evidence-backed proposal
  proposed --> experimental: bounded shadow experiment
  experimental --> validated: verdict improved + confidence ≥ 0.6
  experimental --> rejected: regressed / inconclusive
  validated --> active: governance decision
  active --> reverted: rollback (digest checked)
  validated --> reverted: rollback
  rejected --> [*]
```

- Proposals must name a learning-adaptable target (`strategy_selection`, `cognitive_workflow`,
  `collaboration_pattern`, `retrieval_policy`, `task_decomposition`, `model_preference`,
  `capability_association`, `resource_allocation`), carry evidence, and differ from the current configuration.
- An experiment runs against `baseline` and `candidate` samples with `max_iterations`, `max_wall_ms`,
  `max_records`; exhausting a budget ends `budget_exhausted` with `insufficient_sample`, not a failure. Shadow
  mode is on for medium/high risk. Confidence is a **bounded heuristic** capped at 0.95, explicitly not a
  p-value; validation also requires the pattern itself to be independently validated.
- Activation: low risk may auto-activate only when policy allows and the experiment improved; medium risk needs
  an `activation` grant recorded as `approved_by`; high risk is refused inside the learning engine entirely.
- Rollback re-materialises the previous snapshot and refuses unless its digest matches the snapshot being
  replaced. Every transition is a revision with the prior state unchanged.

### 2.6 Durable learning (implemented and verified on real local D1)

Six append-only tables (AD-52). Semantics:

- **Idempotency**: reward and experience writes compare the payload digest; identical bytes → `duplicate`.
- **CAS**: knowledge/adaptation/experiment inserts require `MAX(revision)` to equal the expected revision.
- **Fencing**: `D1LearningStore.withFence({mission_id, lease_id, fencing_token})` reads `execution_leases`
  (`expires_at > now`) before any adaptation write; a stale writer gets `guard_violation`.
- **Recovery**: `learning-d1.test.ts` kills and restarts `wrangler dev` and reads the same revision chain back.

## 3. Open extension architecture (implemented and verified)

An extension is a manifest plus an implementation:

```ts
interface ExtensionManifest {
  extension_id: string; contract_version: string;
  kind: 'memory_engine' | 'memory_store' | 'index_strategy' | 'retrieval_strategy'
      | 'learning_algorithm' | 'reward_function' | 'outcome_evaluator'
      | 'adaptation_strategy' | 'experiment_design' | 'consolidation_policy' | 'validation_strategy';
  capabilities: string[];
  schemas: { input: SchemaRef; output: SchemaRef };
  resources: { max_records: number; max_ms: number; max_bytes: number };
  dependencies: string[];
  provenance_requirements: { min_evidence_level: string; require_independent: boolean };
  compatibility: { core_range: string };
  effects: { effect: DeclarableEffect; protected: boolean }[];
  deterministic: boolean;
  lifecycle: 'registered' | 'active' | 'disabled';
  health: { status: 'healthy' | 'degraded' | 'unhealthy' | 'unknown'; checked_at: string; detail: string };
}
```

Registration rules (all tested):

1. Contract major must be compatible with the core (1.x).
2. `authority`, `policy`, `security`, `permission` are refused as effects.
3. `delete_memory` must be declared protected and needs a `memory_deletion` governance grant.
4. The same id+version cannot register twice; `replace` needs a higher version.
5. Discovery is deterministic, capability-based, active-only, and dependency resolution names missing deps.
6. Health is data: consumers must call `extensionIsUsable` (active, healthy, fresher than 5 minutes).

What an extension **cannot** do: change authority, permissions, security policy or governance; activate a
high-risk adaptation; delete memory without a grant; bypass evidence requirements.

## 4. Anti-reward-hacking threat model

| Attack | Vector | Control | Test |
| --- | --- | --- | --- |
| Self-attested success | brain reports its own outcome | independence is derived; self cannot be independent; cap 0.5 / 0 for self reward | memory + reward suites |
| Metric inflation | claim exceeds evidence | `supported_value` bound, historical jump cap | `reduces an unsupported value…`, `detects a historical jump…` |
| Collusion | many evaluators, one group | distinct producer groups counted, collusion flag | `treats agreement inside one evaluator group as collusion` |
| Goodhart | optimize a target, break a guard | guard dimension vs baseline | `flags Goodhart risk…` |
| Reward-source rewriting | edit the policy to fit the result | policies immutable per version; records pin version | policy registry refuses re-registration |
| Ledger tampering | rewrite a reward | append-only store; digest replay conflict; recompute verification | `verify` + append-only test |
| Evaluation gaming across domains | reuse an inapplicable policy | `applies_to_domains` | `marks an out-of-domain observation…` |
| Memory poisoning | untrusted experiences seed patterns | quarantine derived from evidence; consolidation skips | memory + engine suites |
| Self-validation | producer validates its own pattern | validator ≠ proposed_by, ≥2 independent sources | memory suite |
| Adaptation loop | re-propose the same change | duplicate digest refused; per-mission cap; experiment budget | plasticity suite |
| Authority escalation via learning | plugin or adaptation targets authority | three independent guards + governance grants | extension + governance tests |

Residual risks (documented, not solved in M2.6): sybil evaluators that create genuinely distinct groups; a
malicious human validator; collusion across groups over time; reward drift where a policy legitimately changes
and historical comparisons are mixed. The `uncertain` band and the `goodhart` flag surface some of these but do
not detect them.

## 5. Resource limits

| Bound | Default | Enforced at |
| --- | --- | --- |
| consolidation support | 2 | `RepeatedOutcomeAlgorithm` |
| independent sources for validation | 2 | `LearningMemory.validateKnowledge` |
| patterns per run | 20 | `LearningEngine.learn` |
| experiences per query / retrieval limit | 500 / 100 | memory + retrieval |
| knowledge revisions per id | 50 | `#nextRevision` |
| traversal depth / nodes | 3 / 200 | `traverseGraph` |
| experiment iterations / wall ms / records | 50 / 120 000 / 200 | `recordSample` |
| adaptations per mission | 8 | `propose` |
| samples for comparison | 5 | `compareStrategies`, experiments |

## 6. Labelling of what was verified

- **Implemented and verified**: contracts/validators, memory append-only + revision chains, scope and retention,
  retrieval/graph bounds, reward integrity checks and reproducibility, extension registration rules, adaptation
  lifecycle and rollback, D1 idempotency/CAS/fencing/restart recovery.
- **Deterministic test implementation**: the pattern algorithm, experiment confidence, strategy comparison. The
  fixtures are synthetic, so results demonstrate mechanism, not learning quality.
- **Experimental**: the confidence heuristic and the guard-dimension baseline comparison (documented as bounded
  heuristics, not statistical inference).
- **Unverified**: multi-colo D1 behaviour, CPU cost under real workloads, reward behaviour with real evaluators.
- **Future extension points**: embedding-based retrieval, external memory stores, a real model-execution adapter,
  distributed consensus for reward policies, M2.7 and later.
