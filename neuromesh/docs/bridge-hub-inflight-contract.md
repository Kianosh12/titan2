# bridge-hub: the real inflight and cancellation contract

Scope: `freellmapi/cloudflare/src/bridge-hub.ts` at SHA-256
`a50f2cba0403d65f55e222942fcef4a510b2a4d329d81b11b93728ff64c5dd84`.
(Stage 6.2 re-pin: the only change is the forward-body type gaining the
mission `session` field, `{key, id?}`, which the handler already forwarded
verbatim. The inflight, cancellation and release behaviour below is unchanged
from the previously certified `6b89be28…` content.)
This note separates what the code guarantees from a claim that was withdrawn
(governance `retractions[0]`: per-request "isolate" support is **not** a property
of this file).

## Wire protocol (as implemented)

| Frame | Direction | Fields |
|---|---|---|
| `hello` | bridge → hub | capability announcement, `models`, workspace metadata |
| `execute` | hub → bridge | `id`, `prompt`, `model` (nullable), `deadline_ts` |
| `cancel` | hub → bridge | `id` — drop a request that has not been dispatched |
| `response` | bridge → hub | `ok`, `text?`, `model?`, `usage?`, `error?`, `error_code?` |
| `inflight` | bridge → hub | `id`, `inflight`, `queued` |
| `query_inflight` | hub → bridge | `id`; the reply resolves `inflight + queued` |
| `module` / `fs` / `runtime` | hub → bridge | module, filesystem and runtime operations |
| `ping` / `pong` | both | liveness |

HTTP surface: `POST /forward`, `POST /cancel`, `POST /fs`, `POST /module`,
`POST /runtime`, `GET /status`.

## What is guaranteed

1. **`inflight` on the hub is `this.pending.size`** — every forwarded request of
   every family that is still waiting for a bridge reply. `GET /status` reports
   that number.
2. **The bridge's own count is separate.** `/cancel` polls `query_inflight`,
   whose reply is `inflight + queued` as reported by the bridge (`:184`), and
   returns `-1` when the bridge does not answer within 3 s (`:370-392`). `-1`
   means "unreadable", never "idle".
3. **Cancellation covers undelivered work only.** `POST /cancel {task_id}`
   rejects every pending forward of that task locally, sends `cancel` for each
   id, then waits for the bridge count to reach 0 or `wait_ms` (default 8000,
   capped at 30000). It answers `{released, inflight, dropped}` where
   `released` is true only when the count reached 0. A turn the CLI is already
   executing is not aborted by this protocol; its reply is dropped.
4. **Forward request lifetime is not a task budget.** `timeout_ms` bounds one
   HTTP long-poll (default 240 s, 5 s–600 s); expiry is 504 and the caller
   re-issues. Task state lives outside the request.
5. **Model forwarding is real.** `execute` carries `model` (`:455`). The hub
   first validates it against `/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/` and refuses
   anything else with 400 (`:422-433`), because the value is typed into the
   CLI's own TUI.
6. **No per-request isolation.** Every request shares one tmux session and one
   signed-in CLI conversation (`.mlai/ARCHITECTURE.md`, "FreePI CLI session
   model"). There is no `isolate` field, frame or code path:
   `grep -n isolate freellmapi/cloudflare/src/bridge-hub.ts` returns nothing.

## Known stale comments (recorded, not fixed here)

Decision A keeps the content byte-identical, so these contradictions are
recorded rather than edited:

- `:16-20` still says "`model` is deliberately NOT forwarded … 400 on a `model`
  field". The handler at `:422-433` validates and forwards it.
- `:9` lists `execute` as `{type, id, prompt, deadline_ts}`, omitting `model`.

Both predate model routing. Fixing them is a separate, approvable change.

Enforced by `neuromesh/tests/bridge-hub-contract.test.ts`.
