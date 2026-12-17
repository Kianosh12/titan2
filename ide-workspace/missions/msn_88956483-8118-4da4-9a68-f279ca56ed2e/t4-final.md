# t4 — Persian-first RTL dashboard read surfaces

Status: delivered and served. One acceptance item is **not** verified and is reported as such: rendered
390px/1440px geometry (scrollWidth, clipping, tap rectangles) could not be measured because this sandbox has
no headless Chromium and the browser tools refuse loopback destinations. Nothing below claims browser
measurement that did not happen.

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
