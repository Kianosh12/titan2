# NeuroMesh M2.0 — D1 test results (raw, generated)

Generated from `spike/d1/last-run.json` by a run of `tests/d1-spike/run-d1-spike.mjs`. Every line below is a check the runner asserted against a live response from `wrangler dev` serving the local D1 database; nothing here is transcribed by hand.

Environment:
```json
{
  "base_url": "http://127.0.0.1:8790",
  "wrangler": [
    "Your Worker has access to the following bindings:",
    "Binding                             Resource         Mode",
    "env.DB (neuromesh-m2-d1-spike)      D1 Database      local",
    "[wrangler:warn] Unable to fetch the `Request.cf` object! Falling back to a default placeholder...",
    "Error: getaddrinfo EAI_AGAIN workers.cloudflare.com",
    "    at GetAddrInfoReqWrap.onlookupall [as oncomplete] (node:dns:123:26)",
    "⎔ Starting local server...",
    "[wran"
  ],
  "compatibility_date": "2026-11-17",
  "database": "neuromesh-m2-d1-spike (local, .wrangler/state/v3/d1)",
  "remote": "not used (--remote never passed)",
  "started_at": "2026-12-05T20:34:06.070Z",
  "wall_ms": 378
}
```

Totals: **68 passed, 0 failed** over 68 assertions.

## probes

- **PASS** — UPDATE ... WHERE revision = expected reports changes=1 on hit
  ```json
  {"ok":true,"meta":{"changes":1,"last_row_id":1,"changed_db":true,"rows_written":1,"duration":0}}
  ```
- **PASS** — same UPDATE on a stale revision reports changes=0
  ```json
  {"ok":true,"meta":{"changes":0,"last_row_id":1,"changed_db":false,"rows_written":0,"duration":0}}
  ```
- **PASS** — changes() executes but always reports 0 in its own statement
  ```json
  {"ok":true,"meta":{"changes":0,"last_row_id":1,"changed_db":false,"rows_written":0,"duration":0}}
  ```
- **PASS** — UPDATE ... RETURNING is supported
  ```json
  {"ok":true,"meta":{"changes":1,"last_row_id":1,"changed_db":true,"rows_written":1,"duration":0}}
  ```
- **PASS** — BEGIN is rejected (no explicit transactions)
  ```json
  {"ok":false,"error":"D1_ERROR: To execute a transaction, please use the state.storage.transaction() or state.storage.transactionSync() APIs instead of the SQL BEGIN TRANSACTION or SAVEPOINT statements. The JavaScript API is safer because it will automatically roll back on exceptions, and because it interacts correctly with Durable Objects' automatic atomic write coalescing."}
  ```
- **PASS** — SAVEPOINT is rejected
  ```json
  {"ok":false,"error":"D1_ERROR: To execute a transaction, please use the state.storage.transaction() or state.storage.transactionSync() APIs instead of the SQL BEGIN TRANSACTION or SAVEPOINT statements. The JavaScript API is safer because it will automatically roll back on exceptions, and because it interacts correctly with Durable Objects' automatic atomic write coalescing."}
  ```
- **PASS** — PRAGMA is not exposed
  ```json
  {"ok":false,"error":"D1_ERROR: not authorized: SQLITE_AUTH"}
  ```
- **PASS** — 101 bound parameters rejected
  ```json
  {"ok":false,"error":"D1_ERROR: too many SQL variables at offset 207: SQLITE_ERROR"}
  ```
- **PASS** — 100 bound parameters accepted
  ```json
  {"ok":true,"meta":{"changes":0,"last_row_id":1,"changed_db":false,"rows_written":0,"duration":0}}
  ```
- **PASS** — a failing statement rolls the whole batch back
  ```json
  {"error":"D1_ERROR: NOT NULL constraint failed: evidence_refs.hash: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_NOTNULL)","before_counts":{"checkpoints":0,"transitions":0,"decisions":0,"memory":0,"evidence":0,"commit_tokens":0},"before_counts_revision":1,"after":{"mission":{"mission_id":"mis_spike","revision":1,"commit_token":"seed-token","state":"running","next_unit_index":0,"plan_version":1,"updated_at":"2026-12-05T00:00:00Z"},"counts":{"checkpoints":0,"transitions":0,"decisions":0,"memory":0,"evidence":0,"commit_tokens":0},"checkpoints":[],"transitions":[]}}
  ```
- **PASS** — FOREIGN KEY is enforced by D1
  ```json
  {"ok":false,"error":"D1_ERROR: FOREIGN KEY constraint failed: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_FOREIGNKEY)"}
  ```
- **PASS** — a parent row with a child cannot be deleted
  ```json
  {"ok":false,"error":"D1_ERROR: FOREIGN KEY constraint failed: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_FOREIGNKEY)"}
  ```
- **PASS** — PRAGMA foreign_keys reads 1 and cannot be switched off
  ```json
  {"read":[{"foreign_keys":1}],"off":{"ok":true,"value":[{"foreign_keys":1}]}}
  ```
- **PASS** — batch statements run in array order (S2 before S1 misses the fence)
  ```json
  {"changes":[0,1,1],"mission":{"revision":1,"commit_token":"tok-order"},"checkpoints":0,"transitions":1}
  ```

## T1

- **PASS** — all six statements report changes=1
  ```json
  [{"success":true,"changes":1,"last_row_id":1,"rows_written":1,"duration":0},{"success":true,"changes":1,"last_row_id":1,"rows_written":4,"duration":0},{"success":true,"changes":1,"last_row_id":1,"rows_written":2,"duration":0},{"success":true,"changes":1,"last_row_id":1,"rows_written":2,"duration":0},{"success":true,"changes":1,"last_row_id":1,"rows_written":2,"duration":0},{"success":true,"changes":1,"last_row_id":1,"rows_written":2,"duration":0}]
  ```
- **PASS** — classified ok at revision 1
  ```json
  {"outcome":"ok","revision":1,"changes":[1,1,1,1,1,1]}
  ```
- **PASS** — mission revision advanced exactly once
  ```json
  {"mission_id":"mis_spike","revision":1,"commit_token":"d9a5a03f-cfa1-4d90-81db-bce027bd2656","state":"running","next_unit_index":4,"plan_version":1,"updated_at":"2026-12-05T00:00:01Z"}
  ```
- **PASS** — mission carries the invocation token
  ```json
  {"mission_id":"mis_spike","revision":1,"commit_token":"d9a5a03f-cfa1-4d90-81db-bce027bd2656","state":"running","next_unit_index":4,"plan_version":1,"updated_at":"2026-12-05T00:00:01Z"}
  ```
- **PASS** — exactly one checkpoint at revision 1
  ```json
  [{"idempotency_key":"d0d32eb59aee4fbdb1df57732258b4827eb2dec4ceffe0fb102bc4648311b6d0","commit_token":"d9a5a03f-cfa1-4d90-81db-bce027bd2656","unit_index":3,"revision":1,"payload_sha256":"27af78fc7fcbca5345d60e833202008a1c5b913f5df75f39c72471f595ccee80","payload_bytes":497}]
  ```
- **PASS** — secondary tables each hold exactly one row
  ```json
  {"checkpoints":1,"transitions":1,"decisions":1,"memory":1,"evidence":1,"commit_tokens":0}
  ```

## T2

- **PASS** — first writer commits
  ```json
  {"outcome":"ok","revision":6,"changes":[1,1,1,1,1,1]}
  ```
- **PASS** — stale writer is a conflict with zero changes
  ```json
  {"raw":[{"success":true,"changes":0,"last_row_id":1,"rows_written":0,"duration":0},{"success":true,"changes":0,"last_row_id":1,"rows_written":0,"duration":1},{"success":true,"changes":0,"last_row_id":1,"rows_written":0,"duration":0},{"success":true,"changes":0,"last_row_id":1,"rows_written":0,"duration":0},{"success":true,"changes":0,"last_row_id":1,"rows_written":0,"duration":0},{"success":true,"changes":0,"last_row_id":1,"rows_written":0,"duration":0}],"outcome":{"outcome":"conflict","current_revision":6,"changes":[0,0,0,0,0,0]}}
  ```
- **PASS** — revision advanced once (5 -> 6), not twice
  ```json
  {"mission_id":"mis_spike","revision":6,"commit_token":"tok-A","state":"running","next_unit_index":4,"plan_version":1,"updated_at":"2026-12-05T00:00:01Z"}
  ```
- **PASS** — no duplicate checkpoint or secondaries from the loser
  ```json
  {"checkpoints":1,"transitions":1,"decisions":1,"memory":1,"evidence":1,"commit_tokens":0}
  ```

## T2c

- **PASS** — exactly one of 8 concurrent writers commits
  ```json
  ["ok","conflict","conflict","conflict","conflict","conflict","conflict","conflict"]
  ```
- **PASS** — revision advanced exactly once
  ```json
  {"mission_id":"mis_spike","revision":6,"commit_token":"tok-race-0","state":"running","next_unit_index":4,"plan_version":1,"updated_at":"2026-12-05T00:00:01Z"}
  ```
- **PASS** — exactly one checkpoint row
  ```json
  {"checkpoints":1,"transitions":1,"decisions":0,"memory":0,"evidence":0,"commit_tokens":0}
  ```
- **PASS** — every loser left no side effect
  ```json
  {"checkpoints":1,"transitions":1,"decisions":0,"memory":0,"evidence":0,"commit_tokens":0}
  ```
- **PASS** — every losing batch reports rows_written = 0
  ```json
  [{"token":"tok-race-1","rows_written":0},{"token":"tok-race-2","rows_written":0},{"token":"tok-race-3","rows_written":0},{"token":"tok-race-4","rows_written":0},{"token":"tok-race-5","rows_written":0},{"token":"tok-race-6","rows_written":0},{"token":"tok-race-7","rows_written":0}]
  ```

## T3

- **PASS** — retry classifies as replay_ok
  ```json
  {"outcome":"replay_ok","revision":1,"token_of_record":"tok-A","checks":[{"check":"identity","ok":true},{"check":"payload_digest","ok":true},{"check":"stored_payload_corrupt","ok":true}],"changes":[0,0,0,0,0,0]}
  ```
- **PASS** — replay reports the committed revision (1)
  ```json
  {"outcome":"replay_ok","revision":1,"token_of_record":"tok-A","checks":[{"check":"identity","ok":true},{"check":"payload_digest","ok":true},{"check":"stored_payload_corrupt","ok":true}],"changes":[0,0,0,0,0,0]}
  ```
- **PASS** — revision did not advance on replay
  ```json
  {"mission_id":"mis_spike","revision":1,"commit_token":"tok-A","state":"running","next_unit_index":4,"plan_version":1,"updated_at":"2026-12-05T00:00:01Z"}
  ```
- **PASS** — secondary writes were not duplicated
  ```json
  {"checkpoints":1,"transitions":1,"decisions":1,"memory":1,"evidence":1,"commit_tokens":0}
  ```
- **PASS** — replay still points at the first token
  ```json
  {"idempotency_key":"d0d32eb59aee4fbdb1df57732258b4827eb2dec4ceffe0fb102bc4648311b6d0","commit_token":"tok-A","unit_index":3,"revision":1,"payload_sha256":"27af78fc7fcbca5345d60e833202008a1c5b913f5df75f39c72471f595ccee80","payload_bytes":497}
  ```

## T4

- **PASS** — mismatched payload is an invariant_violation
  ```json
  {"outcome":"invariant_violation","detail":"payload_digest","revision":1,"changes":[0,0,0]}
  ```
- **PASS** — the violation names the payload digest
  ```json
  {"outcome":"invariant_violation","detail":"payload_digest","revision":1,"changes":[0,0,0]}
  ```
- **PASS** — no revision, checkpoint or secondary row was added
  ```json
  {"mission":{"mission_id":"mis_spike","revision":1,"commit_token":"tok-A","state":"running","next_unit_index":4,"plan_version":1,"updated_at":"2026-12-05T00:00:01Z"},"counts":{"checkpoints":1,"transitions":1,"decisions":1,"memory":1,"evidence":1,"commit_tokens":0},"checkpoints":[{"idempotency_key":"d0d32eb59aee4fbdb1df57732258b4827eb2dec4ceffe0fb102bc4648311b6d0","commit_token":"tok-A","unit_index":3,"revision":1,"payload_sha256":"27af78fc7fcbca5345d60e833202008a1c5b913f5df75f39c72471f595ccee80","payload_bytes":497}],"transitions":[{"seq":1,"from_state":"created","to_state":"running","commit_token":"tok-A"}]}
  ```
- **PASS** — the stored payload digest is the original one
  ```json
  {"stored":"27af78fc7fcbca5345d60e833202008a1c5b913f5df75f39c72471f595ccee80","A":"27af78fc7fcbca5345d60e833202008a1c5b913f5df75f39c72471f595ccee80","B":"0ddaa88323aa9370d37696802a5668af2eff8f9d3ccdd3e3c331c29fb874d0af"}
  ```

## T5

- **PASS** — checkpoint constraint failure aborts the batch
  ```json
  {"threw":"D1_ERROR: CHECK constraint failed: length(payload_sha256) = 64: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_CHECK)"}
  ```
- **PASS** — S2 failure leaves revision, checkpoint and secondaries untouched
  ```json
  {"mission":{"mission_id":"mis_spike","revision":0,"commit_token":"seed-token","state":"created","next_unit_index":0,"plan_version":1,"updated_at":"2026-12-05T00:00:00Z"},"counts":{"checkpoints":0,"transitions":0,"decisions":0,"memory":0,"evidence":0,"commit_tokens":0},"checkpoints":[],"transitions":[]}
  ```
- **PASS** — secondary (S6) constraint failure aborts the batch
  ```json
  {"threw":"D1_ERROR: NOT NULL constraint failed: evidence_refs.hash: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_NOTNULL)"}
  ```
- **PASS** — S6 failure leaves revision, checkpoint and secondaries untouched
  ```json
  {"mission":{"mission_id":"mis_spike","revision":0,"commit_token":"seed-token","state":"created","next_unit_index":0,"plan_version":1,"updated_at":"2026-12-05T00:00:00Z"},"counts":{"checkpoints":0,"transitions":0,"decisions":0,"memory":0,"evidence":0,"commit_tokens":0},"checkpoints":[],"transitions":[]}
  ```

## T6

- **PASS** — losing writer is rejected
  ```json
  {"outcome":"conflict","current_revision":6,"changes":[0,0,0,0,0,0,0,0]}
  ```
- **PASS** — loser left no transition, decision, evidence or memory row
  ```json
  {"win":{"checkpoints":1,"transitions":1,"decisions":1,"memory":1,"evidence":1,"commit_tokens":0},"lose":{"checkpoints":1,"transitions":1,"decisions":1,"memory":1,"evidence":1,"commit_tokens":0}}
  ```
- **PASS** — evidence table holds only the winner row
  ```json
  {"checkpoints":1,"transitions":1,"decisions":1,"memory":1,"evidence":1,"commit_tokens":0}
  ```

## T7

- **PASS** — v3 as written: reusing a spent token still advances the revision (defect reproduced)
  ```json
  {"raw":[{"success":true,"changes":1,"last_row_id":1,"rows_written":1,"duration":0},{"success":true,"changes":0,"last_row_id":1,"rows_written":0,"duration":0},{"success":true,"changes":1,"last_row_id":2,"rows_written":2,"duration":0},{"success":true,"changes":1,"last_row_id":2,"rows_written":2,"duration":0},{"success":true,"changes":1,"last_row_id":2,"rows_written":2,"duration":0},{"success":true,"changes":0,"last_row_id":2,"rows_written":0,"duration":0}],"outcome":{"outcome":"invariant_violation","detail":"fence_defect counts=[1,0,1,1,1,0]","changes":[1,0,1,1,1,0]}}
  ```
- **PASS** — v3 as written: secondaries landed while the checkpoint insert was swallowed
  ```json
  {"checkpoints":1,"transitions":2,"decisions":2,"memory":2,"evidence":1,"commit_tokens":0}
  ```
- **PASS** — token_fence: reused token cannot commit
  ```json
  {"raw":[{"success":true,"changes":0,"last_row_id":1,"rows_written":0,"duration":0},{"success":true,"changes":0,"last_row_id":1,"rows_written":0,"duration":0},{"success":true,"changes":0,"last_row_id":1,"rows_written":0,"duration":0},{"success":true,"changes":0,"last_row_id":1,"rows_written":0,"duration":0},{"success":true,"changes":0,"last_row_id":1,"rows_written":0,"duration":0},{"success":true,"changes":0,"last_row_id":1,"rows_written":0,"duration":0},{"success":true,"changes":0,"last_row_id":1,"rows_written":0,"duration":0}],"outcome":{"outcome":"conflict","current_revision":1,"changes":[0,0,0,0,0,0,0]}}
  ```
- **PASS** — token_fence: revision and rows unchanged after token reuse
  ```json
  {"mission":{"mission_id":"mis_spike","revision":1,"commit_token":"tok-A","state":"running","next_unit_index":4,"plan_version":1,"updated_at":"2026-12-05T00:00:01Z"},"counts":{"checkpoints":1,"transitions":1,"decisions":1,"memory":1,"evidence":1,"commit_tokens":1},"checkpoints":[{"idempotency_key":"143e8d555ff7a6866e38af6c996b20d6b11225a208f029daeebd4daae305bac4","commit_token":"tok-A","unit_index":3,"revision":1,"payload_sha256":"27af78fc7fcbca5345d60e833202008a1c5b913f5df75f39c72471f595ccee80","payload_bytes":497}],"transitions":[{"seq":1,"from_state":"created","to_state":"running","commit_token":"tok-A"}]}
  ```
- **PASS** — token_fence: a token minted on another mission is not accepted here
  ```json
  {"raw":[{"success":true,"changes":0,"last_row_id":1,"rows_written":0,"duration":0},{"success":true,"changes":0,"last_row_id":1,"rows_written":0,"duration":0},{"success":true,"changes":0,"last_row_id":1,"rows_written":0,"duration":0},{"success":true,"changes":0,"last_row_id":1,"rows_written":0,"duration":0},{"success":true,"changes":0,"last_row_id":1,"rows_written":0,"duration":0},{"success":true,"changes":0,"last_row_id":1,"rows_written":0,"duration":0},{"success":true,"changes":0,"last_row_id":1,"rows_written":0,"duration":0}],"outcome":{"outcome":"conflict","current_revision":0,"changes":[0,0,0,0,0,0,0]}}
  ```
- **PASS** — token_fence: the foreign mission committed normally
  ```json
  {"raw":[{"success":true,"changes":1,"last_row_id":2,"rows_written":1,"duration":0},{"success":true,"changes":1,"last_row_id":1,"rows_written":4,"duration":0},{"success":true,"changes":1,"last_row_id":1,"rows_written":2,"duration":0},{"success":true,"changes":1,"last_row_id":1,"rows_written":2,"duration":0},{"success":true,"changes":1,"last_row_id":1,"rows_written":2,"duration":0},{"success":true,"changes":1,"last_row_id":1,"rows_written":2,"duration":0},{"success":true,"changes":1,"last_row_id":1,"rows_written":2,"duration":0}],"outcome":{"outcome":"ok","revision":1,"changes":[1,1,1,1,1,1,1]}}
  ```
- **PASS** — checkpoint insert with an unrelated token writes nothing
  ```json
  [{"changes":0}]
  ```

## T8

- **PASS** — stale revision is rejected
  ```json
  {"outcome":"conflict","current_revision":1,"changes":[0,0,0,0,0,0]}
  ```
- **PASS** — future revision is rejected
  ```json
  {"outcome":"conflict","current_revision":1,"changes":[0,0,0,0,0,0]}
  ```
- **PASS** — stale/future attempts changed nothing
  ```json
  {"mission":{"mission_id":"mis_spike","revision":1,"commit_token":"tok-seed","state":"running","next_unit_index":1,"plan_version":1,"updated_at":"2026-12-05T00:00:00Z"},"counts":{"checkpoints":0,"transitions":0,"decisions":0,"memory":0,"evidence":0,"commit_tokens":0},"checkpoints":[],"transitions":[]}
  ```
- **PASS** — the real commit at the current revision succeeds
  ```json
  {"outcome":"ok","revision":2,"changes":[1,1,1,1,1,1]}
  ```
- **PASS** — duplicate checkpoint attempt is replay_ok, not a second row
  ```json
  {"outcome":"replay_ok","revision":2,"token_of_record":"tok-D","checks":[{"check":"identity","ok":true},{"check":"payload_digest","ok":true},{"check":"stored_payload_corrupt","ok":true}],"changes":[0,0,0,0,0,0]}
  ```
- **PASS** — checkpoint without a successful CAS writes nothing
  ```json
  [{"changes":0}]
  ```
- **PASS** — final revision is 2 with consistent rows
  ```json
  {"mission_id":"mis_spike","revision":2,"commit_token":"tok-D","state":"running","next_unit_index":4,"plan_version":1,"updated_at":"2026-12-05T00:00:01Z"}
  ```

## T9

- **PASS** — exactly one real commit among 8 duplicate invocations
  ```json
  {"oks":1,"replays":7,"conflicts":0}
  ```
- **PASS** — every other invocation resolved to replay_ok or conflict
  ```json
  {"oks":1,"replays":7,"conflicts":0}
  ```
- **PASS** — one revision step and one checkpoint
  ```json
  {"mission":{"mission_id":"mis_spike","revision":1,"commit_token":"tok-dup-0","state":"running","next_unit_index":4,"plan_version":1,"updated_at":"2026-12-05T00:00:01Z"},"counts":{"checkpoints":1,"transitions":1,"decisions":1,"memory":1,"evidence":1,"commit_tokens":0},"checkpoints":[{"idempotency_key":"d0d32eb59aee4fbdb1df57732258b4827eb2dec4ceffe0fb102bc4648311b6d0","commit_token":"tok-dup-0","unit_index":3,"revision":1,"payload_sha256":"27af78fc7fcbca5345d60e833202008a1c5b913f5df75f39c72471f595ccee80","payload_bytes":497}],"transitions":[{"seq":1,"from_state":"created","to_state":"running","commit_token":"tok-dup-0"}]}
  ```
- **PASS** — no duplicate invocation wrote a row
  ```json
  [0,0,0,0,0,0,0]
  ```
- **PASS** — no duplicated secondary row
  ```json
  {"checkpoints":1,"transitions":1,"decisions":1,"memory":1,"evidence":1,"commit_tokens":0}
  ```

## T10

- **PASS** — the original invocation committed
  ```json
  {"outcome":"ok","revision":1,"changes":[1,1,1,1,1,1]}
  ```
- **PASS** — recovery reads the mission back from D1 at revision 1
  ```json
  {"mission_id":"mis_spike","revision":1,"state":"running"}
  ```
- **PASS** — recovery retry is replay_ok
  ```json
  {"outcome":"replay_ok","revision":1,"token_of_record":"tok-A","checks":[{"check":"identity","ok":true},{"check":"payload_digest","ok":true},{"check":"stored_payload_corrupt","ok":true}],"changes":[0,0,0,0,0,0]}
  ```
- **PASS** — recovery applied nothing twice
  ```json
  {"mission":{"mission_id":"mis_spike","revision":1,"commit_token":"tok-A","state":"running","next_unit_index":4,"plan_version":1,"updated_at":"2026-12-05T00:00:01Z"},"counts":{"checkpoints":1,"transitions":1,"decisions":1,"memory":1,"evidence":1,"commit_tokens":0},"checkpoints":[{"idempotency_key":"d0d32eb59aee4fbdb1df57732258b4827eb2dec4ceffe0fb102bc4648311b6d0","commit_token":"tok-A","unit_index":3,"revision":1,"payload_sha256":"27af78fc7fcbca5345d60e833202008a1c5b913f5df75f39c72471f595ccee80","payload_bytes":497}],"transitions":[{"seq":1,"from_state":"created","to_state":"running","commit_token":"tok-A"}]}
  ```
