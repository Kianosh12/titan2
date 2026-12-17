# t4 — dashboard read surfaces: state and verification notes

## Served
- `npm run serve` (default PORT 4173) and PORT=4180/4191/4192/4195 all returned 200.
- `/` 200 text/html; `/styles/tokens.css` + `/styles/app.css` 200 text/css;
  `/app/{api,format,state,charts,sections,main}.js` 200 text/javascript.
- Static files are served outside `/api` with a `startsWith(PUBLIC_DIR)` traversal guard.

## Every displayed figure comes from a response
- Six metric cards read `income_minor, expense_minor, net_profit_minor, cash_balance_minor,
  receivables_minor, payables_minor` from `GET /api/overview` and pass them through
  `formatMinor()` unchanged; no literal amounts remain in the view layer.
- Four charts are built only from the series in `GET /api/charts`
  (`incomeVsExpenses`, `monthlyCashFlow`, `profitTrend`, `expenseDistribution`),
  each exposing an accessible summary derived from the same array.
- Tables read `/api/transactions`, `/api/accounts` (+ `/api/accounts/:id/activity`),
  `/api/invoices`; reports read `/api/reports/{profit-and-loss,cash-flow,breakdown,outstanding}`.

## Per-section states (no global spinner)
`loadSection()` in `public/app/state.js` drives one section at a time:
chip `pending` -> skeleton (`role="status"`, `aria-live="polite"`) -> `live` | `empty`
(`isEmpty(payload)`) | `offline` + `renderError` (`role="alert"`) whose retry button
re-invokes `loadSection` with the same fetcher (state.js:116) — a real re-issued request.
Chip labels: در حال بارگذاری / داده زنده / بدون داده / قطع ارتباط.
Scope chips present: currency-chip, scope-chip, overview-scope, charts-scope,
transactions-scope and one per remaining section.

## Empty range proof
`GET /api/overview?from=2031-01-01&to=2031-01-31` -> income/expense/net 0 with the period echoed;
`GET /api/charts` for the same range -> all four series `[]` (rendered as empty states, not zero bars).

## RTL / token sheet
- `<html lang="fa" dir="rtl">`; `tokens.css` holds the type/accent/spacing/radius tokens and the
  bundled `@font-face` (persian-ui-regular/bold, local files, `font-display: swap`).
- `app.css` uses logical properties only; breakpoints 768px (auto-fit metric grid) and 1180px
  (persistent rail + 3-column metric grid); `--layout-tap-min: 44px` applied via `min-block-size`.
- `:focus-visible` styling present in both sheets.

## Boundary
The sandbox has no headless Chromium (`require.resolve('playwright')` -> "no playwright") and the
browser tools reject loopback (`blocked_destination: blocked private/reserved address '127.0.0.1'`),
so 390px/1440px rendered geometry (scrollWidth, clipping, tap rectangles) is NOT measured here.
It is reported unverified and deferred to t8 rather than asserted.
