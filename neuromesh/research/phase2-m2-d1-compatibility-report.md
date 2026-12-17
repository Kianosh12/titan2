# NeuroMesh Phase 2 — M2.0: Cloudflare D1 Compatibility & Atomicity Spike

Scope: `neuromesh/` only. No Phase 1 file, no contract, no Worker, no UI, no model provider, no
Cloudflare account, no commit, no deploy. Remote D1 was never contacted; `--remote` was never passed.

Verdict: **ACCEPTED for the corrected commit protocol (AD-13).** The M1 revision-3 statement set as
written **fails T7** and is rejected; one additive table (`commit_tokens`) fixes it and all ten
scenarios then pass at L2. The D1 facts that Phase 2 may now rely on are listed in §10; everything
that needs L3 or real CPU accounting stays open (§9).

---

## 1. Environment and versions

| Item | Value |
| --- | --- |
| Worker runtime | `wrangler dev` (local), wrangler **4.160.0** (`/usr/local/bin/wrangler`) |
| Compatibility date | **2026-11-17** (2026-12-01 was rejected: the bundled workerd is older than that date) |
| D1 | local D1 database `neuromesh-m2-d1-spike`, binding `env.DB`, Mode `local` |
| On-disk database | `neuromesh/spike/d1/.wrangler/state/v3/d1/` (deleted before every run) |
| Remote | not used; no `CLOUDFLARE_API_TOKEN`/account id present, no network call to a D1 endpoint |
| Node | 24.22.1 |
| Harness | `neuromesh/spike/d1/src/worker.mjs` + `neuromesh/tests/d1-spike/run-d1-spike.mjs` |
| Run result | `68 passed, 0 failed`; the whole suite's HTTP traffic takes ≈0.4 s (378 ms in the recorded run) |

`wrangler dev` logged `getaddrinfo EAI_AGAIN workers.cloudflare.com` while starting (it tries to fetch
the `Request.cf` placeholder). Execution is local and unaffected; the same line appears in every run.

Reproduce:

```bash
cd neuromesh && node tests/d1-spike/run-d1-spike.mjs --json spike/d1/last-run.json
```

The runner refuses to start if something already answers on the port (it must own the process), wipes
`.wrangler/state` first, and kills its own child at the end. Everything it prints is asserted against
the live D1 responses; the generated evidence file is `research/d1-test-results.md`.

## 2. Schema and statements under test

The schema is the M1 design (`research/phase2-m1-contract-gap-analysis.md` §5), plus the
`commit_tokens` registry introduced by AD-13:

```sql
CREATE TABLE missions (
  mission_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, commit_token TEXT NOT NULL,
  state TEXT NOT NULL, next_unit_index INTEGER NOT NULL, plan_version INTEGER NOT NULL,
  updated_at TEXT NOT NULL);

CREATE TABLE checkpoints (
  idempotency_key TEXT PRIMARY KEY, commit_token TEXT NOT NULL UNIQUE,
  mission_id TEXT NOT NULL REFERENCES missions(mission_id),
  unit_index INTEGER NOT NULL, revision INTEGER NOT NULL,
  schema_version TEXT NOT NULL, contract_version TEXT NOT NULL, plan_version INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64),
  UNIQUE (mission_id, unit_index));

CREATE TABLE mission_transitions (
  mission_id TEXT NOT NULL, seq INTEGER NOT NULL, from_state TEXT, to_state TEXT,
  at TEXT, reason TEXT, commit_token TEXT, PRIMARY KEY (mission_id, seq));
CREATE TABLE decisions (
  idempotency_key TEXT PRIMARY KEY, mission_id TEXT NOT NULL, authority TEXT, right TEXT,
  actor TEXT, outcome TEXT, commit_token TEXT);
CREATE TABLE memory_records (
  idempotency_key TEXT PRIMARY KEY, mission_id TEXT NOT NULL, unit_index INTEGER,
  content_hash TEXT NOT NULL, commit_token TEXT);
CREATE TABLE evidence_refs (
  mission_id TEXT NOT NULL, evidence_id TEXT NOT NULL, hash TEXT NOT NULL, uri TEXT,
  commit_token TEXT, PRIMARY KEY (mission_id, evidence_id));

-- AD-13 candidate
CREATE TABLE commit_tokens (
  commit_token TEXT PRIMARY KEY, mission_id TEXT NOT NULL, created_at TEXT NOT NULL);
```

The commit is one `env.DB.batch([...])` per invocation, in this order:

```sql
-- S1  claims the revision (adds the registry guard in the corrected variant)
UPDATE missions SET revision = revision + 1, commit_token = ?, state = ?, next_unit_index = ?,
       plan_version = ?, updated_at = ?
 WHERE mission_id = ? AND revision = ?
   AND NOT EXISTS (SELECT 1 FROM checkpoints WHERE idempotency_key = ?)
   [AND NOT EXISTS (SELECT 1 FROM commit_tokens WHERE commit_token = ?)];

-- S2  checkpoint, fenced on exactly this invocation's commit
INSERT INTO checkpoints (idempotency_key, commit_token, mission_id, unit_index, revision,
       schema_version, contract_version, plan_version, payload_json, payload_sha256)
SELECT ?,?,?,?,?,?,?,?,?,?
 WHERE EXISTS (SELECT 1 FROM missions
               WHERE mission_id = ? AND revision = ? AND commit_token = ?)
ON CONFLICT DO NOTHING;
-- S3..S6 identical fences on mission_transitions, decisions, memory_records, evidence_refs
-- S7 (corrected variant) INSERT INTO commit_tokens ... WHERE <same fence>
```

`idempotency_key = SHA-256(length-prefixed (mission_id, plan_version, unit_index, stage_id))` and
`payload_sha256 = SHA-256(canonical payload)` are computed in the Worker with `crypto.subtle`, exactly
as M1 §5.3–5.4 specify.

## 3. How each scenario runs

Every scenario starts from `reset()` (drop in reverse FK order, recreate) + `seedMission()`; each HTTP
call is one Worker invocation, one batch. Concurrency means `Promise.all` of N invocations against the
same worker instance and the same database, so the batches really do race at the D1 boundary.

| # | Endpoint | Method |
| --- | --- | --- |
| T1 | `POST /t1` | seed rev 0, one valid commit; read back every table |
| T2 | `POST /t2` (+ `{concurrent:8}`) | seed rev 5; writer A commits, then stale writer B at expected 5; second mode fires 8 concurrent writers at rev 5 |
| T3 | `POST /t3` | commit at rev 0, then a *new* invocation (new token, same key, same payload) at rev 1 |
| T4 | `POST /t4` | commit, then same key with a different payload |
| T5 | `POST /t5` | commit whose S2 violates `CHECK(length(payload_sha256)=64)`; then one whose S6 violates `NOT NULL` |
| T6 | `POST /t6` | winner commits; the stale writer attempts a transition, two decisions, two memory rows and an evidence row |
| T7 | `POST /t7` | token reuse on v3 and on the corrected variant; a token minted on another mission; a lone S2 with an unrelated token |
| T8 | `POST /t8` | stale revision, future revision, real commit, duplicate checkpoint, lone S2 after the CAS |
| T9 | `POST /t9 {concurrent:8}` | eight simultaneous invocations with the same key, payload and expected revision |
| T10 | `POST /t10` | commit, drop the response, then re-read the mission from D1 and retry the same logical unit |
| §6 | `GET /probes` | the individual SQL behaviours listed in §6 of the brief |

## 4. Actual output

Full raw evidence, assertion by assertion, is in `research/d1-test-results.md`; the machine-readable
form is `spike/d1/last-run.json`. Representative lines:

```
PASS  T1  all six statements report changes=1
        [{"changes":1,"rows_written":1},{"changes":1,"rows_written":4},{"changes":1,"rows_written":2},
         {"changes":1,"rows_written":2},{"changes":1,"rows_written":2},{"changes":1,"rows_written":2}]
PASS  T2  stale writer is a conflict with zero changes
        {"raw":[{"changes":0}×6],"outcome":{"outcome":"conflict","current_revision":6}}
PASS  T2c exactly one of 8 concurrent writers commits
PASS  T3  retry classifies as replay_ok, revision stays 1, rows not duplicated
PASS  T4  mismatched payload is an invariant_violation naming payload_digest
PASS  T5  S2 failure: "D1_ERROR: CHECK constraint failed: length(payload_sha256) = 64: SQLITE_CONSTRAINT"
PASS  T5  S6 failure: "D1_ERROR: NOT NULL constraint failed: evidence_refs.hash: SQLITE_CONSTRAINT"
PASS  T5  after either failure: revision 0 and every table count 0
FAIL→   T7  (v3 as written) reuse of a spent token: changes [1,0,1,1,1,0], revision 1 → 2
PASS  T7  (corrected) same reuse: changes all 0, outcome conflict, revision stays 1
PASS  T9  exactly one real commit among 8 duplicates; one checkpoint; one transition
PASS  T10 recovery retry is replay_ok; nothing applied twice
```

The single `FAIL→` line is a **finding about the M1 statement set**, asserted on purpose: the runner
requires the defect to be reproducible before it accepts the corrected variant.

## 5. SQLite vs D1 — what differed from plain SQLite

Measured at L2 (`/probes`), not assumed:

| Behaviour | L2 result | Consequence for NeuroMesh |
| --- | --- | --- |
| `UPDATE … WHERE revision = ?` | `meta.changes` 1 on hit, 0 on stale revision; `changed_db` true/false accordingly | the CAS result is readable per statement — this is the only reliable channel |
| `SELECT changes()` | executes, returns **0** in its own statement context | unusable for commit decisions; M1 was right to reject it |
| `INSERT … SELECT … WHERE EXISTS` | works; the fence sees the row S1 wrote in the same batch | the fence is valid inside one batch |
| Statement order in a batch | honoured: with S2 placed before S1 the fence misses (`changes [0,1,1]`, no checkpoint) | **order is load-bearing**; S1 must stay first |
| `batch()` atomicity | a failing statement aborts the whole batch (both T5 cases, plus a mixed probe batch) | rollback proven, not assumed |
| `BEGIN` / `SAVEPOINT` | rejected — `D1_ERROR: … use the state.storage.transaction() APIs instead of the SQL BEGIN TRANSACTION or SAVEPOINT statements` | no manual transactions; `batch()` is the only atomic unit |
| `PRAGMA` | `PRAGMA journal_mode` → `D1_ERROR: not authorized: SQLITE_AUTH`; `PRAGMA foreign_keys` **is** readable and returns 1 | D1 exposes a whitelist of PRAGMAs |
| Foreign keys | enforced: insert with unknown `mission_id` → `FOREIGN KEY constraint failed`; deleting a mission that owns a checkpoint → same | parent/child order matters for lifecycle deletes |
| `PRAGMA foreign_keys = OFF` | accepted, **silently ignored** (reads back 1) | FK cannot be disabled; tests and loaders must satisfy it |
| `ON CONFLICT DO NOTHING` | swallows *every* unique conflict on the row, including `UNIQUE(commit_token)` | load-bearing for duplicate collapse **and** the cause of the T7 defect |
| Bound parameters | 100 accepted, 101 → `D1_ERROR: too many SQL variables` | a commit with many decisions/evidence items must be chunked |
| `RETURNING` | supported | optional read-back without a second statement |
| `meta.rows_written` | counts index rows too: one 6-statement commit writes **13** rows (1 mission + 4 checkpoint + 2 each for four indexed children) | write-quota math must use 13, not 6 |

Known L2 blind spots, stated rather than papered over: local D1 is miniflare's SQLite, so this run
cannot prove remote replica routing, read-your-writes across colos, D1's remote retry/`overloaded`
behaviour, or the account-level daily quotas.

## 6. Atomicity and rollback

Proven by T5 twice: a `CHECK` violation in S2 and a `NOT NULL` violation in S6 each abort the D1 batch,
and the post-failure dump shows the mission still at `revision 0`, `commit_token 'seed-token'`, and
**zero** rows in `checkpoints`, `mission_transitions`, `decisions`, `memory_records`, `evidence_refs`.
The failing statement's error is surfaced as `D1_ERROR: … SQLITE_CONSTRAINT`, so a caller can
distinguish a constraint failure from a predicate miss (`changes = 0`, no error).

## 7. Concurrency and replay

- **T2 (sequential stale writer):** A commits at expected 5 → revision 6. B at expected 5 gets six
  zeros and `conflict` with `current_revision: 6`; revision stays 6, one checkpoint, one transition.
- **T2 concurrent (8 writers, same revision, distinct units):** exactly one commits; revision 6;
  one checkpoint; one transition. The other seven leave `rows_written = 0`.
- **T6:** the loser's attempted transition, two decisions, memory rows and evidence row all land as
  `changes = 0`; the tables after the loss are identical to the tables after the win.
- **T3/T10:** a new invocation with a new token and the same key resolves to `replay_ok` at the
  recorded revision, adds nothing, and keeps the first token on the checkpoint row.
- **T4:** the same key with a different payload is `invariant_violation` naming `payload_digest`; the
  stored `payload_sha256` and every count are unchanged.
- **T9:** eight simultaneous duplicate invocations produce exactly one commit; the others resolve to
  `replay_ok`/`conflict` against the real post-commit state; one revision step, one checkpoint, one row
  in each secondary table.

## 8. The T7 defect and its fix (AD-13)

**Reproduced (M1 rev 3 as written):** invocation A commits at rev 0 with token `tok-A`. A *new*
invocation retries at rev 1 with the same token `tok-A` (a caller bug, a replayed request, or a
mis-derived token). Result:

```
changes [1, 0, 1, 1, 1, 0]   outcome invariant_violation "fence_defect"
revision 1 → 2               checkpoints 1 (A's), transitions 2, decisions 2, memory 2
```

S1 advances the revision (it has no token-novelty guard), the fence in S2 is satisfied because S1 just
wrote `tok-A`, `UNIQUE(commit_token)` then makes `ON CONFLICT DO NOTHING` swallow the checkpoint, while
S3–S5 insert (their keys/timestamps differ) and S6 is swallowed by its natural key. The mission is now
at revision 2 with side effects and no checkpoint for the unit — exactly the state M1 §5.6 says must be
impossible. No amount of retrying repairs it.

**Fix (verified):** a `commit_tokens` registry — S1 gains
`AND NOT EXISTS (SELECT 1 FROM commit_tokens WHERE commit_token = ?)` and S7 inserts the token under the
same fence. With it: the reuse produces seven zeros, `conflict`, revision stays 1, and every count is
unchanged. A token minted on `mis_other` is likewise refused on `mis_spike`, while the mission that
actually minted it commits normally. A lone S2 with an unrelated token writes nothing.

**T8 addendum:** a checkpoint without a successful CAS is unreachable inside the protocol (the fence
needs `mission_id + revision + token` of the same invocation, and S1 must have just written them); when
attempted directly it writes 0 rows. Stale revision, future revision and a duplicate checkpoint are all
refused without side effects.

## 9. Free-tier budget and the CPU measurement limit

Official figures (fetched 2026-12-05): Workers Free — 10 ms CPU per invocation, 128 MB memory, 50
subrequests ([Workers limits](https://developers.cloudflare.com/workers/platform/limits/)); D1 Free —
5 million rows read/day, 100,000 rows written/day, 5 GB total, 10 databases
([D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/)). D1 `batch()` runs the
statements in order in one SQLite transaction and commits them together; a failed statement means none
of the changes take effect ([D1 Database API](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch)).

Measured cost of one unit commit at L2: **6 D1 statements, 13 rows written, 497-byte canonical
payload, 64-hex digest**. Replays and lost races cost **0 rows written** (every losing statement
reports `rows_written = 0`), so retry-heavy recovery does not consume write quota. 100,000 rows/day ÷
13 ≈ **7,692 unit commits per day** at the free tier if nothing else writes, minus reads and DDL.

**CPU: unresolved.** `performance.now()`, wall-clock time and local `meta.duration` (integer
milliseconds, observed 0–1 ms per statement) are not Worker CPU time. Only `wrangler tail`/analytics on
a deployed Worker reports real CPU, which needs the remote account this mission does not have. The
`6 ms` design target therefore stays *provisional — not measured*.

## 10. Decision

D1 is **trustworthy for NeuroMesh persistence at L2, under the corrected protocol**:

1. `batch()` is atomic, ordered and rolls back completely — verified, not assumed.
2. The CAS + per-invocation token fence makes concurrent writers safe: one winner, zero loser side
   effects.
3. Cross-invocation replay is correct and idempotent, and a payload conflict is a hard
   `invariant_violation`.
4. The M1 rev-3 statement set is **not** sufficient (T7); AD-13 (`commit_tokens`, S7, the extra S1
   guard) is required and is now proven at L2.

Open items and their exact blockers:

- **L3 remote D1** — needs the account and explicit authorization; nothing remote was attempted.
- **Real CPU measurement** — needs a deployed Worker (`wrangler tail`), not available in this mission.
- **Multi-colo consistency** — unobservable locally; belongs to the L3 run.
- **Parameter ceiling** — a unit with more than ~90 bound writes must be split; the commit builder
  currently assumes one batch fits under 100 parameters per statement (each statement has its own
  limit, so this affects wide payloads, not statement count).
- **D1's remote retry guidance** (`overloaded`, `D1_ERROR` on commit) stays untested; the protocol is
  safe to retry because a retry resolves to `replay_ok`, but that is a design argument, not a
  measurement.

Regression and isolation evidence for this mission: `npx tsc --noEmit` exit 0 and `npx vitest run`
14 files / 70 tests passed (after the last code change); `tests/baseline.test.ts` (Phase 1 baseline
hashes) is part of that suite and passed; a `find -newermt` sweep over the workspace shows **0** files
outside `neuromesh/` modified during the run.
