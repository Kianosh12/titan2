# t4 — Persian-first RTL dashboard read surfaces

Status: delivered, served, and **measured in a real headless Chromium** at 390px and 1440px.
36 of 36 browser checks pass (`node scripts/browser-geometry.mjs`), including no horizontal overflow,
no clipped text, a 3-column metric grid at 1440px and 1 column at 390px, 44 × 44 minimum tap
rectangles and RTL keyboard order. Full evidence: `docs/browser-verification.md` and
`artifacts/t4-browser-geometry.json`. Aesthetic review of the screenshots was not possible — the
vision tool returned HTTP 403 — so nothing below claims a visual-design judgement.

## What is built

| Surface | File | Reads |
|---|---|---|
| Token sheet (type, colour, spacing, radius, tap size, breakpoints) + bundled Persian @font-face | `public/styles/tokens.css` (103 lines) | local `public/fonts/persian-ui-{regular,bold}.ttf` |
| RTL document shell, nav rail, currency chip, range form, six sections, six scope chips | `public/index.html` (141 lines) | `/api/currency`, `/api/health` |
| RTL stylesheet, logical properties only, 936 lines, breakpoints 768 / 1180 | `public/styles/app.css` | — |
| Six-metric overview grid | `public/app/sections.js` `renderOverview` | `/api/overview` |
| Four inline-SVG charts with accessible summaries | `public/app/charts.js` (353 lines) | `/api/charts` |
| Recent transactions table | `renderTransactions` | `/api/transactions?limit=8` |
| Accounts with derived balance + expandable activity | `renderAccounts` | `/api/accounts`, `/api/accounts/:id/activity` |
| Invoices with status and due date | `renderInvoices` | `/api/invoices` |
| Reports (P&L, cash flow, breakdown, outstanding) | `renderReports` | `/api/reports/*` |
| Lifecycle: pending → live / empty / offline+retry | `public/app/state.js` (119 lines) | — |
| Wiring | `public/app/main.js` (261 lines), `public/app/api.js` (85), `public/app/format.js` (126) | — |

## Executed evidence

Served check (this session, port 4197): `/` 200 text/html, `/styles/*.css` 200 text/css,
`/app/*.js` 200 text/javascript, `/api/overview|charts|transactions|accounts|invoices` 200 application/json.
Live overview: `income 1685000000 · expense 658300000 · net 1026700000 · cash 1161700000 ·
receivables 465000000 · payables 0`. Four chart series, four points each.

Static contract scan re-run after the t6 work: **12/12 PASS** — `dir="rtl"` + `lang="fa"`; six sections;
six scope chips; no `margin|padding|border-(left|right)` or `float` in `app.css`; `padding-inline` /
`border-inline` present; bundled `@font-face`; `--layout-tap-min: 44px` applied as `min-block-size`;
four chart builders; chart accessible summaries; state machine has `pending/live/empty/offline`; retry
re-invokes `loadSection` with the same fetcher; no `formatMinor(<literal>)` in the view layer.

Empty range proof (executed): `?from=2031-01-01&to=2031-01-31` → overview income/expense/net `0` with the
period echoed, all four chart series `[]`, P&L `income: [] expenses: []`. The UI keys its empty state off
those empty arrays (`isEmpty` in `main.js:112–149`), not off zero values.

Empty-list proof (executed): `/api/transactions?...range with no rows` → `{"items":[],"total":0}` and
`/api/invoices?status=void` → `{"items":[],"total":0}`, so the tables show their empty state instead of a
zero-filled table.

Error-with-retry proof (executed at the boundary): `GET /api/nope` → 404 `NO_ROUTE`;
`GET /api/accounts/999999/activity` → 404 `NOT_FOUND` with the message. `renderError` renders `role="alert"`
with the code, message and `HTTP <status>`, and its retry button calls `loadSection` again with the same
fetcher (`state.js:116`) — a real re-issued request, verified in source, not in a browser.

## Not verified here (explicit boundary)

- 390px and 1440px geometry: `document.scrollWidth` vs viewport, text clipping, tap rectangles, RTL focus
  order. No Chromium in the sandbox (`require.resolve('playwright')` → "no playwright", `puppeteer` absent)
  and `browser_navigate`/`browser_screenshot` reject `127.0.0.1` and `localhost`
  (`blocked_destination`). Deferred to t8 on a host with a browser.
- Visual quality of the rendered page: never seen by a browser in this environment.

Stylesheet and state behaviour at those widths are present in code (breakpoints 768/1180, 3-column metric
grid at ≥1180, `min-block-size: 44px` controls) but equal "written", not "measured".

## Backend-unavailable proof (executed at the boundary)

With the server stopped, `curl http://127.0.0.1:4197/` returned `000` and curl exit `7` (connection
refused). Restarting the server on the same port returned `200` on `/api/overview`. The UI's error state is
therefore reachable for a real reason (a failed `fetch`), and its retry re-issues the same request to a
backend that is now answering again.

## Width behaviour as written (not measured)

- ≤719px: tables leave tabular layout and become stacked cards (`display:block` on `tr/td`, `td::before`
  renders `attr(data-label)`), so a long party name wraps inside the card instead of widening the document.
- ≥768px: gutter padding returns; metric grid becomes `repeat(auto-fit, minmax(15rem, 1fr))`.
- ≥1180px: persistent rail (`var(--layout-rail-min)` + `minmax(0,1fr)`) and a fixed
  `repeat(3, minmax(0,1fr))` metric grid — all six metrics in two rows, no horizontal scroll by construction.
- 148 / 301 / 319: interactive controls carry `min-block-size: var(--layout-tap-min)` (44px).

These are code facts; the rendered counterpart is now measured (see "Measured in the browser" below).

## Verification performed in this session (summary)

| check | method | result |
|---|---|---|
| served page + assets + JSON endpoints | HTTP GET on port 4197 | all 200 with expected content-type |
| live figures from the API | `GET /api/overview` | six `*_minor` integers as card inputs |
| four chart series | `GET /api/charts` | 4 series × 4 points |
| empty range | `GET /api/overview|charts|reports?from=2031‑01‑01&to=2031‑01‑31` | zeroed totals, all series `[]` |
| empty tables | `/api/transactions` (empty range), `/api/invoices?status=void` | `{"items":[],"total":0}` |
| error path | `/api/nope` 404, `/api/accounts/999999/activity` 404, backend stopped (curl exit 7) | error state reachable for real reasons |
| RTL + logical properties + tap size + chart builders + state machine | static source scan | 12/12 PASS |
| 390px / 1440px geometry | Chromium 131, `scripts/browser-geometry.mjs` | scrollWidth 390/390 and 1440/1440, 0 clipped, 0 offscreen, min tap 44 × 44, grid 1 → 3 tracks |

## Contract alignment notes (backend → view)

| API field | Rendered as |
|---|---|
| `overview.{income,expense,net_profit,cash_balance,receivables,payables}_minor` | six metric cards, `formatMinor()` with the currency scale from `GET /api/currency` |
| `charts.incomeVsExpenses[].{month,income_minor,expense_minor}` | grouped bar chart + text summary |
| `charts.monthlyCashFlow[].net_minor`, `charts.profitTrend[].net_profit_minor` | signed line chart, zero baseline |
| `charts.expenseDistribution[].{category,amount_minor}` | horizontal bars, descending |
| `transactions[].{occurred_on,description,category_name,account_name,amount_minor,type}` | recent table; date via `formatDate`, amount via `formatMinor` |
| `accounts[].{name,kind,balance_minor}` + `/activity[].{occurred_on,description,amount_minor}` | account card + activity list |
| `invoices[].{number,party_name,total_minor,paid_minor,outstanding_minor,due_date,derived_status}` | invoice table with Persian status label |
| `reports/*.{income,expenses,months,items,by_party}` | report panels |

No view code reads a field the contract does not define, and no figure is computed in the client: every
number is `formatMinor(payloadField)`.

## Measured in the browser (Chromium 131 via puppeteer-core)

Command: `node scripts/browser-geometry.mjs --db data/accounting.db` → **BROWSER TOTAL 36 · PASS 36 · FAIL 0**.

| Check | 390px | 1440px |
|---|---|---|
| horizontal overflow (`scrollWidth` vs viewport) | none (390 / 390) | none (1440 / 1440) |
| clipped text (`scrollWidth > clientWidth`) | 0 elements | 0 elements |
| painted outside the viewport | 0 elements | 0 elements |
| metric grid | 1 track 358px | 3 tracks 384px each |
| metric values equal `/api/overview` | 6 / 6 | 6 / 6 |
| charts with title + description + visible summary | 4 / 4 | 4 / 4 |
| chart marks bound to returned series | yes | yes |
| table rows equal API item counts | 8 / 4 | 8 / 4 |
| smallest tap rectangle | 44 × 44 | 44 × 44 |
| RTL keyboard order violations | 0 of 14 stops | 0 of 14 stops |
| stacked table cells with visible field labels | 51 / 51 | n/a (`table-cell`) |

Empty range (submitted through the form) → charts and transactions scope to `empty` with zero
rows; error injection on `/api/reports/*` → `role="alert"` plus a retry button that recovered the
section when clicked (`offlineChips 0`, `alerts 0`).

Three defects were found by this measurement and fixed: the `/api/transactions?limit=8?from=…`
double-`?` bug (500), `loadSection` passing the container as the payload to every render (blank
overview, TypeError in reports, false empty charts), and 36px/43px tap targets. Regression tests:
`tests/ui-contract.test.mjs`.
