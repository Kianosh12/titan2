# t4 verification record — executed in this session

## 1. Test suites actually run (terminal_exec, exit codes observed)

### `npm --prefix /tmp/freepi-workspace test`
```
ℹ tests 57 · pass 57 · fail 0 · cancelled 0 · skipped 0
exit_code 0 · duration_ms 716
```
Includes the six UI-contract regressions that lock the t4 fixes (query-string merge,
`render(payload)` arity, no physical left/right spacing, 44px tap token).

### `npm --prefix /tmp/freepi-workspace run test:accounting`
```
TOTAL 28 · PASS 28 · FAIL 0 · NOT-RUN 0
levels: {"unit":{"pass":4,"fail":0,"not-run":0},
         "integration":{"pass":23,"fail":0,"not-run":0},
         "browser":{"pass":1,"fail":0,"not-run":0}}
results written to artifacts/t6-results.json
wrote docs/test-transcript.md (64 lines)
exit_code 0 · duration_ms 10220
```
The `browser` level is a real Chromium render of the served page (9278.7 ms), not a stub.

## 2. Independent browser measurement (not the suite path)

`terminal_exec` → `node -e "process.chdir('/tmp/freepi-workspace'); import('.../scripts/browser-geometry.mjs')"`
```
self-served http://127.0.0.1:18478 from data/accounting.db
BROWSER TOTAL 36 · PASS 36 · FAIL 0
```
36 checks, exit_code 0, duration_ms 10382. Passing checks cover, per viewport:

| check | 390px | 1440px |
|---|---|---|
| `rtl-direction` (`dir` + computed `direction` = rtl) | PASS | PASS |
| `persian-lang` (`lang="fa"`) | PASS | PASS |
| `no-horizontal-overflow` | PASS | PASS |
| `no-clipped-text` | PASS | PASS |
| `nothing-offscreen` | PASS | PASS |
| `six-metric-cards` | PASS | PASS |
| grid tracks | `metric-grid-1-col` PASS | `metric-grid-3-cols` PASS |
| `four-charts-with-summary` (title + desc + visible summary) | PASS | PASS |
| `charts-bind-returned-series` (mark counts = series lengths) | PASS | PASS |
| `transactions-rows-match-api` / `invoices-rows-match-api` | PASS | PASS |
| `tap-targets-44` | PASS | PASS |
| `stacked-tables-labelled` / `tables-not-stacked` | PASS | PASS |
| `metric-values-equal-api` (Persian digits → ASCII vs `/api/overview`) | PASS | PASS |
| `rtl-focus-order` (keyboard order non-increasing in x within a row) | PASS | PASS |
| `no-console-errors` | PASS | PASS |

State checks, also executed: `empty-range:range-scoped-sections-empty`,
`empty-range:explicit-empty-state`, `error-state:alert-with-retry`,
`error-state:retry-recovers` — all PASS. Screenshots for phone, desktop, empty range and
error state are written to `/tmp/freepi-workspace/artifacts/screenshots/`.

## 2b. Runtime test_run (native runner, not shell)

`test_run` kind=`tests`, argv `["npm","--prefix","/tmp/freepi-workspace","test"]`:
```
passed: true · exit_code: 0 · duration_ms: 595 · timed_out: false
argv executed as: ["npm","test","--","--run"]
ℹ tests 57 · pass 57 · fail 0 · cancelled 0
```
Same 57 assertions as the shell run above, reported by the runtime's own runner.

## 3. Server boundary checks (terminal_exec)

- API server started detached from the project directory (pid 50718), seeded demo database.
- `browser_navigate http://127.0.0.1:4173/` → **blocked**: `blocked_destination: blocked
  private/reserved address '127.0.0.1'`. `dev_server_status` → `state: stopped`, no preview URL,
  and the preview server serves the mission root, not the project tree. So the harness browser
  tools cannot open this loopback page; the Chromium evidence above comes from the project's own
  driver process instead. That is a harness limitation, reported rather than worked around.

## 4. Contract position (unchanged by t4)

- No `/api` route added, removed or reshaped; the 30 published routes and envelopes are intact.
- Static assets are served outside `/api` behind a `PUBLIC_DIR` prefix guard; unknown paths still
  return the standard envelope (`404 NO_ROUTE`).
- `DELETE` remains globally refused with `405 DELETE_NOT_SUPPORTED`; the static handler answers
  `GET`/`HEAD` only and 405 otherwise. No silent-delete path was introduced.
- Validation/status contract intact: `400` + `field`, `404`, `405`, `409`
  (`DUPLICATE_PAYMENT`, `OVERPAYMENT`, `INSUFFICIENT_FUNDS`, `VOIDED_INVOICE`,
  `DUPLICATE_INVOICE_NUMBER`), `500` unexpected only. Empty date range stays a `200` with echoed
  `period` and zeroed range-scoped aggregates — the reason the UI shows `empty`, not an error.

## 5. Permission gate — still absent, still blocking release

There is no authentication, tenant or session model; money-mutating endpoints are unauthenticated.
I did not add a cosmetic gate. This is the outstanding blocker before exposing the service beyond
loopback, and it must be closed server-side (not in the view layer).
