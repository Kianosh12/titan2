# Phase 6 — Memory, Neuroplasticity & NeuroReward: architecture

- Scope: `neuromesh/src/memory/` (additive), reusing accepted M2.6 `src/learning/` and M2.3 `src/durable/`
- Contract version: `memory/contracts.ts` `MEMORY_CONTRACT_VERSION = '1.0.0'`
- Status: implemented; acceptance evidence in `phase6-acceptance-report.md`

## 1. Principle

Open Cognitive Architecture, Guarded Learning. Memory, retrieval strategies, reward dimensions, consolidation
and plasticity policies are open and replaceable. What may become *trusted* is guarded, versioned and audited.
No component may buy trust with storage, repetition, rank or self-declaration.

## 2. What M2.6 already provided (reused, not rewritten)

| Capability | Where | Phase 6 use |
|---|---|---|
| Knowledge tiers and states | `learning/contracts.ts` | semantic/procedural content model |
| Append-only revision store + CAS | `learning/durable.ts`, `LearningStore` | pattern for `MemoryPort.append(record, expected_revision)` |
| Validation rules, self-approval refusal | `learning/memory.ts` | reused rule set; Phase 6 adds grounding + separation |
| Reward aggregation, claim capping, flags | `learning/reward.ts` | untouched; Phase 6 guards cover the remaining paths |
| Plasticity propose/experiment/validate/activate/rollback | `learning/plasticity.ts` | the only adaptation engine (tested end-to-end in P) |
| Protected targets | `learning/governance.ts` | extended, not replaced |
| Durable recovery, journal, fencing | `durable/` | unchanged |

## 3. Gap analysis (what Phase 6 adds)

1. **Category** — M2.6 tiers lack `reflective`; no working-context category separation. → `MEMORY_CATEGORIES`.
2. **Lifecycle** — M2.6 states do not separate pipeline stage from what a record is; no archive/expiry/reject
   semantics for audit. → `stage` + `lifecycle` axes.
3. **Retrieval intelligence** — M2.6 retrieval has strategies but no priority decay, no contradiction grouping in
   the result set, no explicit "relevance ≠ truth" reporting. → `memory/retrieval.ts`.
4. **Consolidation** — M2.6 has no bounded consolidation with reversible proposals and resumable checkpoints. →
   `memory/consolidation.ts`.
5. **Forgetting** — no governed deletion with tombstone; no distinct supersede/expire/archive/reject semantics. →
   `MemoryFabric.supersede|expire|archive|reject|forget`.
6. **Adversarial coverage** — M2.6 covers self-reward, collusion, inflation, Goodhart; it does not cover forged
   provenance, duplicate evidence digests, one-sided contradiction citation, task substitution, or policy
   rewriting through learning. → `memory/guards.ts`.
7. **Cross-brain sharing** — no scope-aware publication or contradiction-preserving sync. → `memory/sharing.ts`.
8. **Learning quality** — no measurable before/after harness. → `memory/quality.ts`.
9. **Planning bridge** — no adapter from validated memory to the Phase 5 synchronous `LearningSignalPort`. →
   `memory/planning-bridge.ts`.

## 4. Memory model

```
CaptureRequest ──capture──▶ MemoryRecordV1 (revision 1, stage=stored, lifecycle∈{observation,hypothesis,candidate})
                                   │
                    evaluate (non-owner validator, grounded evidence, ≥N sources)
                                   ▼
                       lifecycle=validated ──supersede──▶ superseded (evidence kept)
                                   │
                archive / reject ──┴──▶ archived / rejected (audit only)
                                   │
                 expire (TTL only) ─┴──▶ stage=expired (lifecycle unchanged)
                                   │
                 forget (owner|central) ──▶ tombstone(memory_id, last_revision, digest) + archived
```

Two axes:

- `stage`: captured → normalized → provenance_attached → classified → deduplicated → evaluated → stored →
  reconciled → consolidated → superseded → expired → archived. Forward-only.
- `lifecycle`: observation, hypothesis, candidate, validated, superseded, rejected, archived. `validated`
  requires `validation`.

Retrievable stages: stored, reconciled, consolidated, superseded, expired (the last two only on request).
Retrieval never mutates a record except `touch` (priority and usage counter only).

## 5. Ports and components

- `MemoryPort` (5 methods): revisioned append with CAS, get, list, revisions, tombstones.
  `InMemoryMemoryPort` ships; the M2.6 D1 adapter remains the only durable store exercised.
- `MemoryFabric`: the only writer. Validates contracts, caps unvalidated confidence, enforces `max_records`,
  central/owner rules on evaluation and deletion.
- `MemoryRetriever`: seven default strategies (`lexical_overlap`, `subject_match`, `attribute_match`, `recency`,
  `evidence_quality`, `reliability`, `uncertainty`), each versioned; `register` replaces or extends; limit ≤ 50;
  result carries `considered`, `truncated`, `contradiction_groups`.
- `Consolidator`: bounded scan (`max_scan` ≤ 64, ≤ 8 proposals), four proposal kinds, idempotency token ledger,
  checkpoint/resume.
- `CrossBrainSharing`: owner-only publish, team/global policy, visibility predicate, contradiction-preserving sync.
- `detectRewardManipulation` and `assertLearningTargetAllowed`.
- `ValidatedLessons`: synchronous projection for `planning/engine.ts` `LearningSignalPort`.

## 6. Data flows

- **Local learning:** a mission outcome is captured by the owning brain as reflective/episodic memory; only the
  Central Brain (or a non-owner evaluator) can validate it; validated lessons reach planning through
  `ValidatedLessons`.
- **Collaboration:** teams record observations under their own ownership; scope (`brain|team|mission|global`)
  gates visibility; sync reports conflicts without resolving them; consolidation proposes derivation or merge.
- **Durable path:** records are appended with `expected_revision`; a stale write is a `revision_conflict`; recovery
  reads the last persisted revision and state unchanged.

## 7. Failure modes

| Failure | Behaviour |
|---|---|
| Two writers race a revision | second append → `revision_conflict`; no partial record |
| Validator is the producer | refused (`self_approval`) |
| Validation cites unknown evidence | refused (`evaluation_insufficient`) |
| Evidence payload forged | `provenance_forgery`; claim unusable |
| Duplicate evidence counted twice | `duplicate_evidence`; not independent |
| Consolidation interrupted | checkpoint resumes; same token → `already_applied` |
| Memory port restarted | expired/superseded/archived state persists |
| Capacity reached | `limit_exceeded` before write |
| Sharing by non-owner | `unauthorized` |
| Global share of unvalidated memory | `unauthorized` |

## 8. Threat model

- **Trust laundering:** store/popularity/rank as truth → blocked by two-axis model and capped confidence.
- **Sybil corroboration:** many records, one evidence digest → guard flags duplicate digests; corroboration
  requires distinct digest; derived confidence stays capped.
- **Evaluator collusion:** validator must be a non-owner with grounded evidence; independent-source count is
  checked against distinct evidence ids.
- **Provenance forgery:** evidence must exist in the known index.
- **Selective omission:** citing one side of a known contradiction is flagged.
- **Strategic simplification:** a claim about another task is flagged.
- **Policy capture:** evaluation/reward/evidence policy and M2.6 protected targets refuse learning-driven change.
- **Deletion abuse:** deletion needs an explicit grant, the owner or the central brain, and leaves a tombstone.

## 9. Resource limits

`MEMORY_LIMITS` (4096 records, 64 evidence ids, 32 sources, 32 attributes, 4000-char statement, 8 proposals per
scan), retrieval limit ≤ 50, scan ≤ 64 records, strategies bounded by registered set. No background worker.

## 10. Non-goals

No vector database, no external model provider, no UI/API, no second reward/learning/plasticity engine, no
automatic conversion of observations into trusted global knowledge, no Phase 7 work, no production performance
claims.

## 11. Known limitations

- `InMemoryMemoryPort` is process-local; durability is proven only through the existing D1 learning adapter, not a
  D1 memory table (none added).
- Consolidation is a bounded on-demand scan, not a scheduler.
- Reward quality is measured on deterministic synthetic fixtures; no operational dataset exists.
- No CPU, latency, throughput, capacity or multi-colo measurement is claimed.
- The pruning of the `MAX_RECORDS` bound is a hard stop, not an eviction policy.
