# NeuroMesh Phase 2 — M1: Contract Gap Analysis and Cloudflare Runtime Architecture

**Status:** M1 deliverable, revised after acceptance review (revision 3 — replay classification, content verification, secondary-write fencing, required tests).
**Scope:** `neuromesh/` only. No Phase 1 source file edited, no dependency added, no deploy, no commit, M2–M8 not started.
**Supersedes:** the revision-1 analysis delivered in chat on 2026-12-05.

## 0. What this revision changes, and how it was verified

| # | Correction | Section |
|---|---|---|
| 1 | D1 optimistic concurrency rewritten: the checkpoint insert is now fenced by a per-invocation commit token, and the concurrent stale-writer anomaly in the revision-1 design is demonstrated | §5 |
| 2 | `node:sqlite` is explicitly classified as a **SQLite logic** harness, never as D1-faithful; D1 compatibility needs a separate, separately gated test layer | §6 |
| 3 | Backward-compatibility risks of adding the `local` brain type are enumerated against the actual Phase 1 validators and consumers | §7 |
| 4 | The 6 ms CPU figure is classified as a **provisional design target**, not a measurement | §8 |
| 5 | Replay classification fixed: the `idempotency_key` is derived from the logical identity only (no revision, no token), S1 is guarded by `NOT EXISTS` on that key, and an ambiguous commit followed by a new invocation with a new token and the same key classifies as `replay_ok`, not `conflict` | §5.3, §5.5 |
| 6 | Content verification defined: the canonical payload, the excluded nondeterministic fields, the digest, and the rule that a matching key with mismatched content is an `invariant_violation` | §5.4 |
| 7 | Every secondary write (`mission_transitions`, `decisions`, `memory_records`, `evidence_refs`) is explicitly required to carry the same fence or an equivalent unique identity | §5.6 |
| 8 | Four required tests specified (new-invocation retry, same key/different payload, stale writer's secondary writes, atomic rollback on constraint failure), plus two invariants, and proved against the statement set on `node:sqlite` | §5.7 |

Verification statement for this turn: every code claim below was read from the tree at the cited `path:line`; no source, test or configuration file was changed, so the existing suite still describes the code it describes. The commands executed were (a) a read-only probe of the local SQLite build used for §6 (`node:sqlite` on Node v24.22.1 reports `sqlite_version() = 3.53.4`, and `StatementSync.run()` returns `{ changes, lastInsertRowid }`); (b) a throwaway L1 probe that ran the six-statement batch of §5.3 through the four scenarios of §5.7, whose real output is quoted there (SQLite logic only — not a D1 compatibility test); (c) `npx tsc --noEmit` → exit 0 and `npx vitest run` → 14 files / 70 tests passed, both after the final documentation edit. No NeuroMesh performance figure was measured; nothing in §8 is a benchmark.

Cloudflare figures are from the official documentation fetched on 2026-12-05; URLs in §11.

## 1. Current architecture mapping

| Concern | Location | Today | Constrains Phase 2 |
|---|---|---|---|
| Persistence boundary | `src/persistence/interfaces.ts:9-53` | All **synchronous**: `save(): void`, `load(): T \| undefined`, `list(): T[]` | D1 is async (§4) |
| In-memory adapters | `src/persistence/memory.ts`, `src/persistence/memory-store.ts:14-27` | `structuredClone` per op; `max_records` default 1024 (`:21`), cap throws (`:27`) | clone cost is real CPU (§8) |
| Mission vocabulary | `src/contracts/mission.ts:17-28`, `:61-67` | 9 states; `MissionRecord` is `{mission_id, state, attempts, transitions, resumed_from?}` — **no revision, no commit token** | the CAS key must live in storage (§5) |
| Lifecycle | `src/lifecycle/machine.ts:15-24` | explicit transition table, illegal edge throws | resume must follow edges only |
| Brains / authority | `src/contracts/brain.ts:22` (`BRAIN_TYPES = ['central','team']`), `:9` (rights), `:25` (autonomy), `:28` (arbitration), `:66`, `:185-232` | exactly-one-central check `:187-190`; hierarchy walk only follows `current.type === 'team'` (`:196`) | `local` type + non-team walk (§7) |
| Org graph | `src/organization/graph.ts:259-261` (`validate()` calls `validateBrainHierarchy`), `:285` (a team must be governed by a `type === 'team'` brain), `:203-212` (`owningBrain`) | team-governance is type-checked, brain-type set is fixed | new type reaches two more consumers |
| Registries | `src/registries/registry.ts:39-52` | `register()` **validates first** (`:40`) and only then checks major-version compatibility (`:45`) | validation order defeats version gating (§7.2) |
| Versioning | `src/version.ts` (`CONTRACT_VERSION = '1.0.0'`, `isCompatibleContract` = same major) | same-major is loadable, nothing is silently migrated | an additive enum value is invisible to the gate (§7.2) |
| Prompt | `src/prompt/layers.ts:6-42`, `src/prompt/render.ts:143` | 10 layers, fixed trust, FNV-1a fingerprint | pure CPU inside the invocation |
| Events | `src/observability/bus.ts:26-40` | bounded, process-local pub/sub | needs a durable home (§7.5) |

Structurally favourable, unchanged from revision 1: `src/` imports no `node:` or `cloudflare:` module and `package.json` has `dependencies: {}` (so §6's SQL harness adds no runtime dependency).

## 2. Contract-gap analysis

| ID | Gap | Evidence | Sev | Resolution |
|---|---|---|---|---|
| G1 | sync-only persistence | `interfaces.ts:10-13,17-19,23-26,39-40` | B | additive `Async*` (§4) |
| G2 | `list(): T[]` unbounded | `interfaces.ts:13,19,26` | B | keyset `listPage` |
| G3 | no revision anywhere; `save()` is last-write-wins | `mission.ts:61-67` | B | revision **and commit token** in the D1 row (§5) |
| G4 | no `local` brain type | `brain.ts:22` | B | append `'local'` — now with the compatibility analysis of §7 |
| G5 | hierarchy walk only follows `team` | `brain.ts:196` | H | new validator in Phase 2 + shadow check (§7.3) |
| G6 | no authority vocabulary | `brain.ts:9-29` | B | 5 categories → existing fields (§5.9) |
| G7 | events have no durable home | `bus.ts:26-40` | H | `decisions` / `mission_transitions` in the commit batch |
| G8 | no checkpoint / work-unit / budget contract | nothing under `src/` | B | `src/execution/*` (§9) |
| G9 | no schema version | AD-8 defers durability | H | `schema_meta` + refuse to resume on mismatch |
| G10 | no D1 provider | AD-8 | B | M2 adapter; AD-8 is superseded for Phase 2, additively |
| G12 | no CPU measured anywhere | repo-wide | H | §8: provisional target now, measurement in M2 |
| **G13** | **an additive enum value is unversionable under the current gate** | `src/version.ts` (`isCompatibleContract`), `src/registries/registry.ts:39-47` | **H** | **§7.2 mitigation A** |

## 3. Requirements and assumptions (recorded, not inferred)

Functional: a durable mission store for a bounded-stage cognitive runtime that may be executed by many short Worker invocations over one mission.

| Constraint | Value | Source |
|---|---|---|
| CPU per invocation | 10 ms hard on Workers Free; 5 min Paid | [Workers limits] |
| Memory | 128 MB | [Workers limits] |
| Subrequests | 50 per invocation | [Workers limits] |
| D1 queries | 50 per invocation (Free) | [D1 limits] |
| D1 storage / rows | 5 GB, 10 DBs, 5M rows read/day, 100k rows written/day | [D1 pricing] |
| KV writes | 1,000/day, 1 write/s per key, eventual | [KV limits] |
| Row / statement size | 2 MB row, 100 KB statement, 100 bound params | [D1 limits] |
| Consistent read of own write | yes (single primary; read replication not enabled) | [D1 limits] |

Assumptions: one mission is executed by at most a handful of concurrent invocations; no Durable Objects (not authorised, and a lock primitive would be the wrong tool for a 10 ms budget anyway); mission checkpoints target ≤ 64 KB serialised, hard refuse > 1 MB.

## 4. Additive async persistence interfaces

New `src/persistence/async-interfaces.ts`; the synchronous surface is untouched and stays the authoring path.

```ts
export interface Page<T> { items: T[]; cursor?: string; has_more: boolean }

export type WriteOutcome<T> =
  | { ok: true; revision: number; value: T }
  | { ok: false; reason: 'conflict'; current_revision: number }
  | { ok: false; reason: 'version_mismatch'; expected: string; found: string }
  | { ok: false; reason: 'replay_ok'; revision: number }        // batch already committed
  | { ok: false; reason: 'invariant_violation'; detail: string } // never retried blindly

export interface AsyncMissionRepository {
  create(r: MissionRecord): Promise<WriteOutcome<MissionRecord>>;
  load(mission_id: string): Promise<MissionRecord | undefined>;
  commit(c: MissionCommit): Promise<WriteOutcome<MissionRecord>>; // §5.3
  listPage(p?: { limit?: number; cursor?: string }): Promise<Page<MissionRecord>>;
}
```

`replay_ok` and `invariant_violation` are new since revision 1: the commit protocol in §5 needs them in order to distinguish "my batch already landed" from "another writer landed first" and from "the platform half-applied my batch" (which must be impossible, and therefore must be loud if observed).

## 5. Correction 1 — D1 optimistic concurrency, done properly

### 5.1 The defect in the revision-1 design

Revision 1 committed the mission bump and the checkpoint in one `batch()` and gated the insert with
`WHERE EXISTS (SELECT 1 FROM missions WHERE mission_id = ?m AND revision = ?expected + 1)`.

That predicate proves only that **the mission row's revision is now `expected + 1`** — a fact *any* winning writer produces. It does not prove that the row's new state, and therefore the checkpoint about to be inserted, came from *this* invocation. Two consequences follow immediately:

- the checkpoint insert is not conditional on the insert's own writer; it is conditional on shared state that a different writer set;
- every non-unique write in the batch (`mission_transitions`, `decisions`, `mission_state` advancement) lands unconditionally for a stale writer, because those tables have no uniqueness guard at all.

### 5.2 Concurrent stale-writer trace (against cycle 1 of the design)

Initial row: `missions(mission_id = 'mis_x', revision = 5, next_unit_index = 3)`. Invocations **A** and **B** both read it (revision 5) before either commits. A runs unit 3 and commits; B runs unit 3 (its own attempt at the same stage) and commits later.

| Time | A | B | `missions` after | `checkpoints` after |
|---|---|---|---|---|
| t0 | load → rev 5 | load → rev 5 | rev 5 | — |
| t1 | batch: `UPDATE … WHERE revision = 5` → 1 row; `INSERT … SELECT … WHERE EXISTS(revision = 6)` → 1 row | — | rev 6, next 4 | `(unit 3, rev 6)` |
| t2 | — | batch: `UPDATE … WHERE revision = 5` → **0 rows**; `INSERT … SELECT … WHERE EXISTS(revision = 6)` → **predicate true** | rev 6, next 4 | insert attempt on `(unit 3, rev 6)` |
| t3 | — | `mission_transitions` row, `decisions` row, `memory_records` row all **inserted** | rev 6 | duplicate collapsed only by `UNIQUE(mission_id, unit_index)` |

Three readings of that trace:

1. **The only thing that stops B's checkpoint is `UNIQUE(mission_id, unit_index)`** — a constraint of a different table, not the concurrency condition. Remove or change that constraint (e.g. a later schema allows a re-run of the same unit after a retry with a different `attempt_no`) and B's stale checkpoint is inserted, stamped `revision = 6`, i.e. attributed to A's commit.
2. **B's outcome depends on what another writer did, not on whether B won.** If the mission had been at revision 7 by t2, B's insert would return 0 rows and the adapter would report `conflict`; at revision 6 it reports `conflict` for the wrong reason (unique collision), and in either case B cannot tell "I lost" from "I already committed" (the two cases are indistinguishable with `meta.changes = (0,0)`).
3. **D1's single-writer serialisation does not help.** It guarantees an order of batches; it does not make an order-dependent predicate safe. The stale writer's statements still execute after the winner and still evaluate shared state as true.

`(1,0)` in the truth table below is the residual case that revision 1 could not even name: mission advanced, checkpoint not written. On a platform whose batch is claimed atomic, that state should be unreachable — and must therefore be detected rather than guessed at.

### 5.3 Chosen design: per-invocation commit token, per-operation idempotency key

The design keeps two identities apart, and that separation is what makes replay decidable:

| Identity | Value | Scope | Purpose |
|---|---|---|---|
| `commit_token` | UUID v4 from `crypto.randomUUID()` | one invocation, one batch | **fencing**: proves S2 descends from this invocation's own S1 |
| `idempotency_key` | SHA-256 over the unit's logical identity | stable across invocations and retries | **replay**: recognises "this logical operation is already durable" |

The key is computed from the logical identity only:

```text
idempotency_key = SHA-256(
  lp(mission_id) ‖ lp(plan_version) ‖ lp(unit_index) ‖ lp(stage_id)
)
lp(x) = 4-byte big-endian byte length of UTF-8(x) followed by UTF-8(x)
```

Length prefixes make the tuple unambiguous (`('a','bc')` and `('ab','c')` hash differently). The key deliberately excludes the mission revision, the expected revision, the commit token, `attempt_no`, timestamps and the payload. §5.3.2 shows what goes wrong when the expected revision is folded into the key: a retry by a new invocation, which necessarily re-reads the mission at `expected + 1`, then computes a *different* key for the *same* logical unit.

`:token` is minted inside the invocation, never reused across invocations and never accepted from the caller. The fence itself is data written by this invocation's own first statement and read back by every later statement inside the same transaction — no reliance on connection identity or on any per-connection function.

Schema (tables not otherwise discussed keep the shape given in §8):

```sql
CREATE TABLE missions (
  mission_id      TEXT PRIMARY KEY,
  revision        INTEGER NOT NULL,
  commit_token    TEXT    NOT NULL,          -- token of the batch that produced `revision`
  state           TEXT    NOT NULL,
  next_unit_index INTEGER NOT NULL,
  plan_version    INTEGER NOT NULL,
  updated_at      TEXT    NOT NULL
);

CREATE TABLE checkpoints (
  idempotency_key TEXT PRIMARY KEY,          -- deterministic: hash(mission, plan_version, unit_index, stage_id)
  commit_token    TEXT NOT NULL UNIQUE,      -- one invocation commits at most one checkpoint
  mission_id      TEXT NOT NULL REFERENCES missions(mission_id),
  unit_index      INTEGER NOT NULL,
  revision        INTEGER NOT NULL,          -- the mission revision this checkpoint produced
  schema_version  TEXT NOT NULL,
  contract_version TEXT NOT NULL,
  plan_version    INTEGER NOT NULL,
  payload_json    TEXT NOT NULL,             -- canonical bytes, see §5.4
  payload_sha256  TEXT NOT NULL CHECK (length(payload_sha256) = 64),
  UNIQUE (mission_id, unit_index)
);

CREATE TABLE mission_transitions (
  mission_id TEXT NOT NULL, seq INTEGER NOT NULL, from_state TEXT, to_state TEXT,
  at TEXT, reason TEXT, commit_token TEXT,
  PRIMARY KEY (mission_id, seq));            -- seq = revision this row produced

CREATE TABLE decisions (
  idempotency_key TEXT PRIMARY KEY, mission_id TEXT NOT NULL, authority TEXT, right TEXT,
  actor TEXT, outcome TEXT, commit_token TEXT);

CREATE TABLE memory_records (
  idempotency_key TEXT PRIMARY KEY, mission_id TEXT NOT NULL, unit_index INTEGER,
  content_hash TEXT NOT NULL, commit_token TEXT);

CREATE TABLE evidence_refs (
  mission_id TEXT NOT NULL, evidence_id TEXT NOT NULL, hash TEXT NOT NULL, uri TEXT,
  commit_token TEXT, PRIMARY KEY (mission_id, evidence_id));
```

The commit is one `batch()` of six statements, one logical transaction:

```sql
-- S1: the compare-and-swap. Writes the fence, and is itself guarded by replay.
UPDATE missions
   SET revision        = revision + 1,
       commit_token    = :token,
       state           = :state,
       next_unit_index = :next,
       plan_version    = :plan,
       updated_at      = :now
 WHERE mission_id = :m
   AND revision   = :expected
   AND NOT EXISTS (SELECT 1 FROM checkpoints WHERE idempotency_key = :key);

-- S2: provably conditional on S1 of *this* invocation, in *this* transaction.
INSERT INTO checkpoints
       (idempotency_key, commit_token, mission_id, unit_index, revision,
        schema_version, contract_version, plan_version, payload_json, payload_sha256)
SELECT :key, :token, :m, :unit, :expected + 1,
       :sv, :cv, :plan, :payload, :sha
 WHERE EXISTS (
   SELECT 1 FROM missions
    WHERE mission_id  = :m
      AND revision    = :expected + 1
      AND commit_token = :token
 )
ON CONFLICT DO NOTHING;

-- S3–S6: secondary writes. Same fence, verbatim; each is a no-op for a losing writer.
INSERT INTO mission_transitions (mission_id, seq, from_state, to_state, at, reason, commit_token)
SELECT :m, :expected + 1, :from_state, :to_state, :now, :reason, :token
 WHERE EXISTS (SELECT 1 FROM missions
                WHERE mission_id = :m AND revision = :expected + 1 AND commit_token = :token)
ON CONFLICT DO NOTHING;

INSERT INTO decisions (idempotency_key, mission_id, authority, right, actor, outcome, commit_token)
SELECT :dec_key, :m, :authority, :right, :actor, :outcome, :token
 WHERE EXISTS (…same fence…)
ON CONFLICT DO NOTHING;

INSERT INTO memory_records (idempotency_key, mission_id, unit_index, content_hash, commit_token)
SELECT :mem_key, :m, :unit, :content_hash, :token
 WHERE EXISTS (…same fence…)
ON CONFLICT DO NOTHING;

INSERT INTO evidence_refs (mission_id, evidence_id, hash, uri, commit_token)
SELECT :m, :evidence_id, :hash, :uri, :token
 WHERE EXISTS (…same fence…)
ON CONFLICT DO NOTHING;
```

Why this is a proof and not a heuristic:

- **L1** — `commit_token` is written by exactly one statement in the schema (S1), is unique per invocation, and is unique across checkpoints (`checkpoints.commit_token UNIQUE`); nothing else assigns it.
- **L2** — S2 and S3–S6 insert only when the `missions` row they read carries *this* token at `expected + 1`.
- **L3** — `batch()` is a single SQLite transaction ([D1 batch]: all statements commit together), so no third writer can interleave between S1 and S2.
- **L4** — S1's `NOT EXISTS (checkpoints … :key)` guard makes the *whole batch* a no-op when this logical operation is already durable. Without it a retry would bump the revision without producing a new effect, and the resulting `(1,0)` change pair would be misclassified as an invariant violation (§5.3.2).
- **L5** — every secondary statement repeats the identical fence, so "S1 did not match" implies "no row in any table", which is what §5.5 checks after the fact.

Therefore a checkpoint row exists **iff this invocation's S1 matched**, not iff some invocation advanced the mission. A stale writer's S1 writes nothing, its token is never written, and every later statement's `EXISTS` is false because the winning row carries the winner's token.

Ordering note worth stating in the code: the fenced `INSERT … SELECT … WHERE … ON CONFLICT` form requires the `WHERE` clause to disambiguate SQLite's upsert parsing; ours has one. This is a documented SQLite parsing rule and **must be confirmed against D1 at M2** (§6, layer L3).

#### 5.3.1 What a retry actually looks like

| Time | Invocation A (token `tA`) | Invocation B (token `tB`), new invocation, same logical unit | `missions` | `checkpoints` |
|---|---|---|---|---|
| t0 | load → rev 5 | load after A commits → rev 6 | rev 6 | `(K, unit 3, rev 6)` |
| t1 | batch → `(1,1,1,1,1,1)` → `ok`, rev 6 | — | rev 6 | 1 row |
| t2 | — | batch with `:expected = 6`, `:key = K` → S1 `NOT EXISTS` fails → `(0,0,0,0,0,0)` | rev 6 | 1 row |
| t3 | — | classification: read the checkpoint by `K` → identity and digest match → `replay_ok { revision: 6 }` | rev 6 | 1 row |

B is a legitimate retry: same logical unit, same payload, new invocation, new token. The only correct answer is `replay_ok`; the token of record (`tA`) is reported for diagnosis and never compared.

#### 5.3.2 What the revision-1 rule got wrong

Revision 1 resolved `(0,0)` by testing `missions.commit_token = :token`, and derived `:key` from the expected revision. Three failures followed:

1. **Benign retry reported as conflict.** B's token is never written (only the winner's is), so the test is false and B returns `conflict`, although its unit is durable and no other writer touched it. Under the old rule the probe in §5.7 prints exactly this: `old_rule_verdict: "conflict (WRONG: unit already committed)"`.
2. **A re-run could silently advance the mission.** A caller that reacts to `conflict` by re-loading and re-running the unit at `expected = 6` computes a *different* key (revision was in the hash), S1 succeeds, and the revision moves 6 → 7 for an effect that was already committed.
3. **The re-run then misclassifies as an invariant violation.** `UNIQUE (mission_id, unit_index)` collapses the second checkpoint, so the change pair is `(1,0)` — "mission advanced, checkpoint not written" — which the truth table must treat as a violation. A correct protocol never produces that pair for a retry.

Correction: the key is revision-free (§5.3), the S1 guard is the replay check (L4), and the classification resolves `(0,0)` by the *key and its content*, never by the token (§5.5).

Recorded as **AD-10** in `research/architecture-decisions.md`.

### 5.4 Payload identity: canonical form and content verification

A matching `idempotency_key` means "the same logical operation", not "the same content". Replay therefore compares content before it reports success, and a mismatch is a hard error.

**What is hashed.** The checkpoint payload is the unit's declared result, and only that:

```text
{ schema_version, contract_version, plan_version, unit_index,
  next_unit_index, state_after, findings, memory_writes[], decisions[], evidence_refs[] }
```

**What is excluded, and why it must be.** `commit_token`, `revision`, `attempt_no`, `created_at`, `updated_at`, `duration_ms`, invocation ids, host and clock values, and any model latency. Each of these differs on every attempt; hashing any of them would turn every legitimate retry into a content mismatch, which is the failure mode this section exists to prevent. They live in their own columns, outside `payload_json`.

**Canonicalisation** (implemented once, in one function, used by writer and verifier):

- object keys sorted by Unicode code unit at every nesting level;
- arrays kept in their declared order (order is semantically meaningful, e.g. `findings`);
- strings normalised to NFC, escaped minimally, encoded as UTF-8;
- integers in decimal without leading zeros or `+`; no floats in the payload (any fractional value is a string with a declared scale);
- no insignificant whitespace (`,` and `:` only).

`payload_sha256 = hex(crypto.subtle.digest('SHA-256', utf8(canonical)))`, lowercase.

**How replay verifies it** — all four checks, in this order, on the stored row:

| # | Check | Failure |
|---|---|---|
| 1 | `row.mission_id`, `row.plan_version`, `row.unit_index`, `row.schema_version`, `row.contract_version` equal the incoming values | `invariant_violation: identity_mismatch` |
| 2 | `row.payload_sha256` equals the digest recomputed from the incoming canonical payload | `invariant_violation: payload_digest_mismatch` |
| 3 | `SHA-256(row.payload_json)` equals `row.payload_sha256` (stored bytes agree with the stored digest) | `invariant_violation: stored_payload_corrupt` |
| 4 | all of the above | `replay_ok { revision: row.revision, token_of_record: row.commit_token }` |

Check 3 is what makes the comparison trustworthy: without it a row whose digest was written against different bytes would pass check 2 only by collision. `payload_json` is stored precisely so this can be re-derived later, not only at insert time.

A mismatch is never reconciled: no `ON CONFLICT DO UPDATE`, no overwrite, no "latest wins". The same key with different content means a unit ran twice with different inputs — a defect in the caller or in the planner — and the mission stops with `invariant_violation` naming the failing check. The probe in §5.7 (scenario B) shows the real classification string.

### 5.5 Post-commit classification

`batch()` returns per-statement change counts only after the transaction commits, so the adapter cannot branch inside it. It classifies afterwards, never retries blindly, and uses these rules:

1. A successful commit is `(S1 = 1, S2 = 1)` and **every** secondary count equal to its declared count for this unit — the number of elements in the corresponding payload array (`state_after` change → 1 transition, `decisions[]` → that many rows, and so on). A unit that declares no memory writes has a declared count of 0 and is not a defect.
2. Anything else that involves a nonzero count on a losing or non-matching path is a fence defect, reported as `invariant_violation` — never repaired, never retried.
3. The `(0,0)` path is resolved by the **key and its content**, never by the token (§5.4). The token of record is reported, not compared.

| S1 | S2 | S3–S6 | Meaning | Outcome |
|---|---|---|---|---|
| 1 | 1 | each = declared | this invocation committed | `{ ok: true, revision: expected + 1 }` |
| 1 | 1 | any ≠ declared | a secondary statement ran without its guard, or collapsed on a duplicate | `invariant_violation: secondary_count` |
| 1 | 0 | — | mission advanced, checkpoint not written | `invariant_violation: checkpoint_missing` — unreachable if the batch is atomic; loud if observed |
| 0 | 1 | — | checkpoint written without the bump | `invariant_violation: fence_bypass` |
| 0 | 0 | any ≠ 0 | a secondary write escaped the fence on a stale or losing batch | `invariant_violation: fence_leak` |
| 0 | 0 | all 0 | nothing of this batch landed: either this operation is already durable, or another writer won | one read by `:key`, resolved below |

The `(0,0,0…)` row — **the ambiguity case** — is resolved in this order, with exactly one read:

```text
row = SELECT * FROM checkpoints WHERE idempotency_key = :key

row is absent
  → conflict(current_revision)                 // another writer advanced the mission; nothing of ours is durable

row exists, checks 1–3 of §5.4 all pass
  → replay_ok { revision: row.revision, token_of_record: row.commit_token }

row exists, any check fails
  → invariant_violation { check, expected, actual }   // same key, different content
```

This is the case this revision corrects: an ambiguous commit (the invocation lost the response — dropped connection, timeout, worker eviction after `batch()` landed) followed by a *new* invocation with a *newly minted* `commit_token` but the *same* deterministic `idempotency_key`. The new token cannot match `missions.commit_token`, so any token-based test answers `conflict`; the key-based resolution above answers `replay_ok` without writing anything, because S1's `NOT EXISTS` guard (L4) has already made the batch a no-op.

The one read costs one of the 50 Free-tier queries per invocation and happens only on this path. A successful first attempt reads nothing extra.

### 5.6 Secondary writes: the same fence or a unique identity

A fence is total only if every statement in the batch is behind it. A stale writer whose S1 matched nothing must leave **no** row in **any** table. Both admissible forms are constraints, not conventions:

| Table | Identity / constraint | Statement form | Second application |
|---|---|---|---|
| `missions` | `PRIMARY KEY (mission_id)` + `revision` in the predicate | S1 (the fence writer) | 0 rows, and L4 makes the whole batch a no-op |
| `checkpoints` | `idempotency_key` PK, `commit_token` UNIQUE, `UNIQUE(mission_id, unit_index)` | S2, fenced | 0 rows; the unique keys are the backstop |
| `mission_transitions` | `PRIMARY KEY (mission_id, seq)`, `seq = :expected + 1` | S3, fenced | 0 rows; PK collision is the backstop |
| `decisions` | `idempotency_key` PK = `hash(unit_key ‖ 'decision' ‖ index)` | S4, fenced | 0 rows; PK is the backstop |
| `memory_records` | `idempotency_key` PK = `hash(unit_key ‖ 'memory' ‖ record_id)` | S5, fenced | 0 rows; PK is the backstop |
| `evidence_refs` | `PRIMARY KEY (mission_id, evidence_id)`, `evidence_id` derived from the artifact hash | S6, fenced | 0 rows; PK is the backstop |

Rules that hold for every table, including any added later:

- Each row must be inserted either as `INSERT … SELECT … WHERE EXISTS (<the S1 fence block, verbatim>)` with `ON CONFLICT DO NOTHING`, or with a natural key that makes a second application a no-op at the constraint level. A bare `INSERT … VALUES` with neither is forbidden.
- Secondary idempotency keys are derived from the same unit key and a per-array index or record id, so a retry regenerates them identically.
- The fence is the only *condition* used for correctness. Unique constraints are backstops that produce a detectable `(1,0)`-style anomaly if the fence is ever removed — they are not the guard.
- All six statements live in one module, and an L0 test asserts textually that every `INSERT` in that module carries the fence marker (a cheap guard against a later hand-written statement).

### 5.7 Tests this revision requires

Written at M2.2 (T-5, T-6 — key derivation and canonicalisation need no SQL) and M2.3 (T-1…T-4, which assert per-statement counts and stored rows), run at L1 (`node:sqlite`) and re-run unchanged at L3 (remote D1). Each test seeds `missions(mis_x, revision = 5, commit_token = 't0')` and drives the real statement set from §5.3 — no doubles for the SQL.

| ID | Test | Setup | Expected |
|---|---|---|---|
| **T-1** | successful commit followed by a new-invocation retry | A commits unit 3 (token `tA`, key `K`, payload `P`) → rev 6; B is a **new invocation** (token `tB`, same `K`, same `P`, `expected = 6`) | A: `ok`, rev 6, one row per table. B: all six counts 0, `replay_ok { revision: 6, token_of_record: 'tA' }`, revision still 6, still one checkpoint and one transition |
| **T-2** | same `idempotency_key`, different payload | A commits with `P`; B sends `K` with `P'` differing in one declared field (`findings[1]`) | all counts 0, `invariant_violation` naming `payload_digest_mismatch` (identity fields unchanged); row count unchanged; `payload_json` of the stored row untouched |
| **T-3** | stale writer attempting secondary writes | A commits unit 3; B is a *different* logical unit (key `K'`, `expected = 5`) | B: all six counts 0, `conflict { current_revision: 6 }`, zero rows added to `mission_transitions`, `decisions`, `memory_records`, `evidence_refs`; revision 6. Negative control: the same scenario with unfenced secondary statements inserts one row in each of the four tables — the test asserts the shipped statements do not |
| **T-4** | atomic rollback when a constraint fails | S1 matches (1 change), then a real constraint violation on a later statement (e.g. `checkpoints.commit_token NOT NULL`, or a `CHECK` on `payload_sha256` length) | the batch returns the error, the transaction rolls back: `missions.revision` and `commit_token` unchanged, zero rows in all five tables, and the adapter classifies `invariant_violation` rather than `ok` |
| T-5 | key is revision-free | compute `K` for the same `(mission, plan_version, unit_index, stage_id)` at `expected = 5` and `expected = 6` | identical key; a key derived from the expected revision would differ — this pins §5.3.2 |
| T-6 | canonical payload is order-insensitive, excluded fields do not count | same payload with different key insertion order; then the same payload plus a changed `commit_token`/`updated_at` outside `payload_json` | identical digest in both cases; adding a field to the excluded set never changes `payload_sha256` |

**Evidence that the SQL behaves as stated.** A throwaway L1 probe (SQLite 3.53.4, Node 24.22.1) ran the six-statement batch from §5.3 against all four scenarios. This is statement-level SQLite logic; it is not a D1 compatibility test (§6). Actual output, abridged:

```text
A. replay by a new invocation (old rule: token equality)
   first:            s1..s6 = 1, outcome "ok"
   second_invocation: s1..s6 = 0
   old_rule_token_matches: false
   old_rule_verdict: "conflict (WRONG: unit already committed)"
   new_rule_verdict: { "outcome": "replay_ok", "revision": 6, "token_of_record": "tok-A" }
   revision_after: 6, checkpoints: 1, transitions: 1

B. same logical key, different payload
   second: s1..s6 = 0
   verdict: { "outcome": "invariant_violation",
              "detail": "same idempotency_key, different content (identity=true, digest=false)" }
   checkpoints: 1

C. stale writer, secondary writes
   revision1_design_unfenced_secondary:
     changes: s3..s6 = 1        rows_inserted_by_losing_writer: 1 in each of the four tables
   fenced_design:
     changes: s1..s6 = 0        rows_inserted_by_losing_writer: 0 in all four
     verdict: { "outcome": "conflict", "current_revision": 6 }     revision_after: 6

D. constraint failure mid-batch
   injected failure at s6: committed false, rolled_back true
   revision_before 5 / revision_after 5, all five tables 0 rows
D2. real NOT NULL violation (s1 matched: changes 1)
   "NOT NULL constraint failed: checkpoints.commit_token"
   revision_before 6 / revision_after_rollback 6, checkpoints_after_rollback 1
```

The probe is a scratch file outside the repository and is not part of the deliverable; T-1…T-6 are the tests to carry into M2.

### 5.8 Alternatives considered

| Option | Mechanism | Why rejected / chosen |
|---|---|---|
| **A. Fenced token plus a revision-free key, same batch (chosen)** | S1 writes `:token` and is guarded by `NOT EXISTS (:key)`; S2–S6 require `:token`; `(0,0)` is resolved by `:key` + content | provable from atomicity + uniqueness; works with any SQLite ≥ 3.24; no reliance on connection state; testable as pure SQL; replay is decided by the logical key, not by an invocation-scoped token (§5.3.2) |
| B. `WHERE changes() = 1` on S2 | connection-local function observing S1 | correct only if D1 executes a batch on one connection — undocumented for D1, unprovable locally (§6), and it fails silently (inserts 0 rows) if D1 ever changes that. Keep as a *debug assertion*, never as the guard. |
| C. `UNIQUE(mission_id, unit_index)` only (revision 1) | implicit | the anomaly of §5.2; protects one table with a constraint of another |
| D. Lease / lock row with expiry | `UPDATE … SET locked_by WHERE locked_until < now` | no Durable Objects ⇒ no renewable lock; a lease that cannot be renewed inside 10 ms CPU is a false guarantee, and a crashed holder blocks the mission until expiry |
| E. Two round trips: bump, then insert if revision matches | sequential `run()` calls | the gap between them is exactly the window the fence exists to close |
| F. Token equality as the replay test (revision 1) | `missions.commit_token = :token` on the `(0,0)` path, with `:key` derived from the expected revision | a new invocation's token is never the one of record, so a benign retry is reported as `conflict`; §5.3.2 and §5.7 scenario A |

Migration/rollback for §5: the schema is new (no data to migrate). Rollback is "stop using the tables"; no Phase 1 file is touched, `MissionRecord` (`mission.ts:61-67`) is unchanged and `revision`/`commit_token` live only in the D1 row, not in the Phase 1 contract. A later decision to expose the revision in `MissionRecord` would be a Phase 1 contract change and is explicitly out of scope for M2.

### 5.9 Authority mapping (no parallel system)

The five authority categories map onto the existing `DECISION_RIGHTS` (`brain.ts:9`), `AUTONOMY_LEVELS` (`:25`) and `ARBITRATION_MODES` (`:28`). No second vocabulary is introduced.

| Category | Expressed as | Enforcement |
|---|---|---|
| Global governance | `policy.set`, `agent.define`, `skill.register`, `resource.allocate`, `conflict.resolve` | central brain only; `autonomy.level = 'supervised'` turns each into `requires_approval` |
| Domain decision | `mission.plan`, `mission.assign` + `scope.domains` | right held **and** domain in scope **and** every ancestor holds it |
| Advisory | empty `decision_rights` + `delegation.grants[]` with `requires_approval: true` | may write a `decisions` row with `authority: 'advisory'`; never mutates mission state alone |
| Review | `mission.approve` without `mission.plan` | can gate `running → completed`, cannot create or assign |
| Escalation | `arbitration: 'escalate'` + `escalation_rules[]` | resolver returns `escalate` naming `parent_brain_id`; chain ends at central's `central_decides` |

One consequence, unchanged from revision 1: `conflict.resolve` on a non-central brain becomes illegal (stricter than Phase 1, whose fixtures give team brains only `mission.plan`).

## 6. Correction 2 — what `node:sqlite` can and cannot prove

`node:sqlite` is a **SQLite logic harness**, not a D1 emulator. It shares the SQL dialect dialect, not the deployment. Measured on this machine: Node v24.22.1, `sqlite_version() = 3.53.4`, `run()` → `{ changes, lastInsertRowid }`.

| Layer | Runs | Proves | Does **not** prove |
|---|---|---|---|
| **L0** contract/unit | pure TS (`vitest`) | validation logic, codecs | anything about SQL |
| **L1** SQL logic | `node:sqlite` in-process, e.g. `tests/sql/*.sqlite.test.ts` | statement semantics of *that* SQLite build: predicate evaluation, unique/`ON CONFLICT`, `changes()`, the §5 truth table, the §5.2 anomaly reproducing as a red test before the fix | D1's engine version; D1 binding rules (booleans, `undefined`, `ArrayBuffer`); `D1Result.meta` shape; statements D1 rejects (`BEGIN`/`COMMIT`/`PRAGMA`); batch connection identity; row/statement/query limits; FK enforcement defaults |
| **L2** local D1 | `wrangler dev` local D1 binding (workerd) | the D1 **API surface**: binding shapes, `meta.changes`, batch result array order | production D1: real engine version, real limits, real replication behaviour |
| **L3** remote D1 | `wrangler dev --remote` or a deployed Worker against a real D1 database | actual D1 behaviour, and the only layer that can record `SELECT sqlite_version()` from the service | nothing about cost; requires deploy credentials and explicit authorization |

Rules this imposes on M2:

1. Never call an L1 test a D1 test. File naming carries the claim: `*.sqlite.test.ts` (L1) versus `*.d1.test.ts` (L2/L3). A comment block at the top of each names the layer.
2. The §5 concurrency test is written once as a statement-level scenario and run at **both** L1 and L3. L1 proves the SQL is right; L3 proves D1 runs that SQL the way we think. Until L3 runs, the D1 column of every claim in this document is "unverified on the service".
3. L3 is gated: it needs a real D1 database and a deploy, which M1 authorization does not include. M2 must record it as a required gate, with the exact commands, before M2 can be signed off.
4. Differences to settle explicitly at L3 rather than assume: SQLite version, `ON CONFLICT DO NOTHING` after `INSERT … SELECT … WHERE`, FK enforcement, boolean binding, and whether a batch is one connection.
5. `node:sqlite` timings never appear in a CPU budget. A 10 ms budget measured on a 4-CPU VM with a local file database says nothing about workerd (§8).

## 7. Correction 3 — backward compatibility of the `local` brain type

Adding `'local'` to `BRAIN_TYPES` (`brain.ts:22`) is additive in source and **not** additive in behaviour. Four distinct failure directions, each grounded:

### 7.1 Hard rejection by older validators (fail-closed, correct, but a rollback hazard)

`validateBrainContract` calls `expectEnum(…, BRAIN_TYPES)` (`brain.ts:109`); `expectEnum` pushes an issue for any value outside the list (`validation.ts:29-38`) and `finish` throws `ValidationError` (`validation.ts:81-83`). An older build therefore **rejects** a document with `type: 'local'`.

Consequence: any `local` brain already persisted by Phase 2 becomes unreadable if the deployment is rolled back to a Phase 1 build, or if a mixed-version pair of Workers shares one D1 database. Rollback is not "revert the constant" — it requires quarantining those rows first. M2 must ship the query:

```sql
SELECT brain_id, version FROM brains WHERE definition_json LIKE '%"type":"local"%';
```

### 7.2 The version gate cannot protect an additive enum value

`isCompatibleContract` accepts any same-major version (`version.ts`, "only same-major contracts are loadable"), and `Registry.register` runs **validation before** the compatibility check (`src/registries/registry.ts:40` then `:45`). So a `1.x` document containing `'local'` is rejected as a *validation* error, never as an *incompatibility* error: the diagnosis points at the enum, not at the version, and no version number in the document can warn an older reader. This is G13 in §2.

### 7.3 Silent under-governance in the hierarchy validator (the dangerous direction)

`validateBrainHierarchy` walks upward only while `current.type === 'team'` (`brain.ts:196`); the per-brain parent rule is likewise guarded by `brain.type === 'team'` (`brain.ts:141`). A `local` brain therefore:

- is **not** checked for having a parent (the "team must be governed" rule does not fire);
- is **not** checked for rights or scope exceeding its parent, because the walk never enters it;
- is **not** cycle-checked.

If Phase 2 accepts `local` documents (its own validator) and then calls the *unchanged* `validateBrainHierarchy` (e.g. via `OrgGraph.validate`, `graph.ts:259-261`), an over-scoped local brain passes silently. Fail-open governance is worse than the hard rejection of §7.1 — it is the reason §7.4 exists.

### 7.4 Consumers that branch on type

- `brain.ts:138,141` — parent rules keyed on `central`/`team`; `local` falls through both.
- `graph.ts:285` — "a team must be governed by a team brain"; a `local` brain cannot govern a team. Any consumer that assumes *non-central ⇒ team* changes behaviour.
- `graph.ts:203-212` (`owningBrain`) — resolves agents through `team.brain_id` and `unit.brain_id`; a local brain is reachable only via `unit.brain_id`.
- TypeScript: `BrainType` widens, but `src/` contains no `assertNever`/exhaustive switch, so an older compiled consumer does not throw on an unknown type — it takes the fall-through branch. Compile-time safety does not cover the unknown case here.
- `tests/fixtures.ts:23,54` and `tests/brain-governance.test.ts` encode the two-type world; they stay valid (they never emit `local`) and must not be edited.

### 7.5 Mitigation, ranked

| Option | Change | Verdict |
|---|---|---|
| **A. Append `'local'` + explicit capability marker + Phase 2 shadow validator (chosen)** | `BRAIN_TYPES` gains `'local'`; documents that may contain it carry `extensions.capabilities: ['local_brain']`; Phase 2 adds `validateAuthorityHierarchy` that walks **all** non-central parents and then calls the Phase 1 validator for the central/team layer | additive, no Phase 1 edit, one deployment target; the rollback path is §7.1's quarantine query plus a startup refuse |
| B. Represent local as `type: 'team'` with `delegation.max_depth = 0` | no vocabulary change | rejected: conflates governance rank with delegation depth and silently grants `mission.plan`/`mission.assign` to what is meant to be an execution-scoped brain |
| C. Replace `type` with a `governance_rank` + `scope` object | contract break | rejected for M2: a Phase 1 contract change, needs its own authorization |
| D. Bump `contract_version` to `2.0.0` for any document containing `local` | version break | rejected as the *primary* mechanism: the gate runs after validation (§7.2), so it changes the error class, not the outcome; keep it as an optional belt |

M2 obligations this creates: (a) a Phase 2 shadow validator that rejects a brain type its own vocabulary does not know; (b) a test asserting an older validator rejects `'local'` with `must be one of` (§7.1); (c) a test asserting the new walker catches an over-scoped local brain that the Phase 1 walker ignores (§7.3); (d) the quarantine query shipped in the datastore module, not just in docs.

Recorded as **AD-11** in `research/architecture-decisions.md`.

### 7.6 What the `local` type is allowed to be

Every constraint below is a **Phase 2 rule enforced by the new walker (§7.5 A)**, not by Phase 1 — which is exactly the gap §7.3 describes.

| Property | `central` | `team` | `local` |
|---|---|---|---|
| parent | `null` (`brain.ts:138-140`) | required (`:141-143`) | required, `team` or `central` (Phase 2 only) |
| `policy.set` / `agent.define` / `skill.register` | yes | no | no |
| `mission.plan` / `mission.assign` | yes | yes | only in scope **and** only if every ancestor holds it |
| `mission.approve` | yes | yes | yes |
| delegation depth | ≥ 0 | ≥ 0 | 0–1 |
| may govern a team | yes | yes | no (`graph.ts:285`) |

## 8. Correction 4 — the CPU budget, classified

| Figure | Class | Basis |
|---|---|---|
| 10 ms CPU per invocation (Free) | documented hard limit | [Workers limits] |
| 128 MB, 50 subrequests, 50 D1 queries | documented | [Workers limits], [D1 limits] |
| **6 ms per invocation** | **provisional design target — not measured, not derived from any run of this code** | our own headroom choice: 10 ms limit − ~4 ms reserved for runtime, binding and response overhead. It is an input to M2's design, and it becomes a *result* only when a deployed invocation's CPU time is read from Cloudflare's metrics. |
| "a stage group fits in 6 ms" | unverified hypothesis | to be tested in M2 by `wrangler tail` + CPU metrics (L3, needs deploy approval); `performance.now()` deltas measure wall time, not billable CPU, and cannot prove this |

Rules: no M2 document may cite 6 ms as evidence; it is labelled `provisional target` everywhere, including code comments and test names. Local `node:sqlite` or `vitest` timings are never compared against it (§6, rule 5). The design must remain correct if the real budget turns out to be 3 ms (more invocations, same protocol) or 15 ms (fewer), which is why the work-unit boundary is expressed in stages, not milliseconds.

## 9. D1 persistence design (tables and protocol)

Why D1 only: D1 Free is 5M rows read + 100k rows written/day, 5 GB, 10 databases ([D1 pricing]); KV Free allows 1,000 writes/day overall and 1 write/s per key with eventual consistency ([KV limits]) and cannot hold mission state. Durable Objects are excluded by authorization.

Tables (`src/persistence/d1/schema/0001_init.sql`): `schema_meta` (schema_version, contract_version, `sqlite_version` recorded at L3), `missions` and `checkpoints` exactly as in §5.3, plus `mission_transitions` (`mission_id, seq, from, to, at, reason, commit_token`), `decisions` (`authority, right, actor, outcome, idempotency_key UNIQUE, commit_token`), `evidence_refs` (hash/URI only, never bodies), `memory_records`.

Protocol rules:

1. One logical commit = one `batch()`; D1 rejects transaction-control statements inside a batch, so there is no nested transaction and no second chance to branch.
2. Every write in a batch carries the same `commit_token`, and **every secondary statement** (`mission_transitions`, `decisions`, `memory_records`, `evidence_refs`) repeats the identical `EXISTS` fence or is keyed so that a second application is a constraint-level no-op (§5.6). A bare `INSERT … VALUES` with neither is not admissible. The fence (§5.3) is the only *condition* used for correctness; unique keys are backstops.
3. Conditions live in SQL, never in application branching between round trips.
4. Retries are absorbed by `idempotency_key` + `ON CONFLICT DO NOTHING`, and the outcome is classified by the §5.5 truth table before any retry decision.
5. 2 MB row and 100 KB statement caps bound the payload: checkpoint target ≤ 64 KB, hard refuse > 1 MB with `invariant_violation`, never truncate.
6. `crypto.subtle` SHA-256 for `payload_sha256` — integrity; Phase 1's FNV-1a remains a change-detection fingerprint (AD-5) and is not reused for this.

## 10. Delivery plan for M2 (reversible increments)

Each step is independently revertible and ends with a green check; the riskiest assumption is proven first.

| Step | Work | Exit check | Reversible by |
|---|---|---|---|
| **M2.0 (riskiest assumption, spike)** | Prove the §5 fence against a *real* D1: create a scratch database, run S1/S2, reproduce the §5.2 anomaly with the revision-only predicate, then show the token predicate returns 0 rows for the loser; re-run the new-invocation replay of §5.3.1 (T-1) against D1 | L3 transcript: two racing batches, a replayed batch, `meta.changes` per statement, `SELECT sqlite_version()`; recorded in `docs/` | drop the scratch database; no code merged |
| M2.1 | `src/execution/*` contracts (work unit, stage group, checkpoint, budget) + `async-interfaces.ts` | L0 tests; `tsc --noEmit` clean | delete the new directory; `src/` untouched |
| M2.2 | Memory-backed async provider (no I/O) proving the protocol's classification table | L0: §5.5 truth table as table-driven tests, plus T-5/T-6 (key derivation and canonical payload; no SQL needed) | revert the file |
| M2.3 | D1 adapter + schema + migration | L1 (`node:sqlite`) suite: §5.3 SQL, §5.2 anomaly red→green, **T-1…T-6**, §7.1 rejection test | drop the tables |
| M2.4 | L3 confirmation of M2.3 on a real D1 | same suite against remote; recorded transcript | drop the database |
| M2.5 | Authority walker + shadow validator (§7.5), no Phase 1 edit | L0: §7.3 over-scoped local brain rejected; Phase 1 tests unchanged and green | delete the new module |
| M2.6 | CPU measurement (provisional target → measurement, §8) | deployed CPU metrics recorded; §8 table updated | none needed; documentation only |

Riskiest assumption, stated plainly: **that a D1 `batch()` gives us the atomic, condition-evaluated-in-transaction behaviour §5.3 assumes.** M2.0 proves or kills it before any adapter code exists. If it fails, the fallback is a single-statement commit written as one `INSERT … SELECT` plus a `RETURNING`-based classification — same fence, one statement — and that is a design change requiring a new decision record, not a silent substitution.

## 11. Sources

- Workers limits — https://developers.cloudflare.com/workers/platform/limits/
- Workers pricing — https://developers.cloudflare.com/workers/platform/pricing/
- D1 limits — https://developers.cloudflare.com/d1/platform/limits/
- D1 pricing — https://developers.cloudflare.com/d1/platform/pricing/
- D1 batch / transactions — https://developers.cloudflare.com/d1/worker-api/d1-database/#batch
- KV limits — https://developers.cloudflare.com/kv/platform/limits/

All fetched 2026-12-05. Anything about D1's runtime behaviour beyond these pages is marked unverified in §6 and gated behind M2.0.

## 12. Open items for the M2 authorization (not started)

1. Authorization for **M2.0 only**: one scratch D1 database, no deploy of NeuroMesh code, no commit.
2. Confirmation that L3 tests may run against that database (`wrangler dev --remote`), since they touch a real Cloudflare account.
3. A decision on whether the `local`-brain capability marker (§7.5 A) goes into `extensions` (AD-8-compatible, no contract change) or waits for a Phase 1 contract revision. Recommendation: `extensions`.
