# Browser verification (measured, not asserted)

## Why this file exists

Earlier in the build the dashboard was described as "written but not measured": the sandbox
had no Chromium (`playwright` and `puppeteer` both absent) and the `browser_navigate` /
`browser_screenshot` tools refused loopback (`blocked_destination: blocked private/reserved
address '127.0.0.1'`). The CSS existed; nothing had rendered it.

That gap is now closed with a real headless browser driving the real served page.

## How the browser was obtained

| Step | Command | Result |
|---|---|---|
| `agent-browser` install | `npx -y agent-browser@0.45.0 install` | failed: Chrome-for-Testing JSON fetch blocked by the egress proxy |
| npm registry reachable | `npm view agent-browser version` | `0.45.0` — registry works, the CDN does not |
| browser that ships inside an npm tarball | `npm i -D @sparticuz/chromium@131 puppeteer-core@23` | installed, chromium binary extracted to `/tmp/chromium` |
| launch proof | headless launch + `setContent('<h1>ok</h1>')` + read back | `exec /tmp/chromium`, `title ok` |

`@sparticuz/chromium` packages the browser binary **inside the npm package**, so no external
download is needed. `puppeteer-core` supplies the CDP driver without its own download step.

## Command

```bash
cd /tmp/freepi-workspace && node scripts/browser-geometry.mjs --db data/accounting.db
```

`scripts/browser-geometry.mjs` either attaches to `BASE_URL` or starts its own server on an
ephemeral port against `--db` (default `data/accounting.db`), so it can never collide with a
dev server. The accounting suite invokes it with its own fixture database.

Last executed run: **BROWSER TOTAL 36 · PASS 36 · FAIL 0**, exit `0`.
Evidence files:

- `artifacts/t4-browser-geometry.json` (suite database, written by `npm run test:accounting`)
- `artifacts/t4-browser-geometry-demo.json` (seeded demo database)
- `artifacts/screenshots/dashboard-phone.png` (390 × 844, DPR 2, full page)
- `artifacts/screenshots/dashboard-desktop.png` (1440 × 900, full page)
- `artifacts/screenshots/dashboard-empty-range.png`
- `artifacts/screenshots/dashboard-error-state.png`

## Measured geometry

| Measurement | 390px | 1440px |
|---|---|---|
| `documentElement.scrollWidth` / viewport | 390 / 390 — no horizontal overflow | 1440 / 1440 — no horizontal overflow |
| metric grid tracks | 1 track, `358px` | 3 tracks, `384px 384px 384px` |
| metric cards rendered | 6 | 6 |
| charts rendered | 4 | 4 |
| transaction / invoice rows | 8 / 4 (equal to `/api/transactions?limit=8` and `/api/invoices`) | 8 / 4 |
| clipped elements (`scrollWidth > clientWidth`) | 0 | 0 |
| elements painted outside the viewport | 0 | 0 |
| smallest interactive rectangle | 44 × 44 | 44 × 44 |
| keyboard stops measured (RTL order) | 14, no right-to-left violation | 14, no violation |
| stacked table cells with visible field label | 51 of 51 (`td::before` from `data-label`), wrapper scroll 0 | n/a — `display: table-cell` |
| `dir` / computed `direction` / `lang` | `rtl` / `rtl` / `fa` | `rtl` / `rtl` / `fa` |

Metric values were read from the DOM and compared digit-for-digit (Persian → ASCII) with
`/api/overview`: all six cards matched `income_minor`, `expense_minor`, `net_profit_minor`,
`cash_balance_minor`, `receivables_minor`, `payables_minor`. No card contains a literal.

Chart marks are bound to the returned series: income-vs-expense `rect` count = 2 × months,
cash-flow `rect` count = months, profit-trend `circle` count = months, distribution `rect`
count = 2 × categories, with every chart exposing `aria-labelledby` title + description and a
visible text summary.

## Behaviour measured in the browser

- **Empty date range** (`2031-01-01 … 2031-01-31`): the range form was filled and submitted;
  `#charts-scope` and `#transactions-scope` went to `empty`, the charts section showed the
  explicit "برای این بازه نموداری وجود ندارد" notice, the transactions table rendered an empty
  state with **zero rows** (not zero-filled rows), and range-independent sections (accounts,
  invoices) stayed live — which is the contract, since invoices are not date-scoped.
- **Error + retry**: `/api/reports/*` requests were aborted at the network layer; the reports
  section rendered `role="alert"` with code, message and `HTTP` status plus a "تلاش دوباره"
  button. After re-enabling the network and clicking that button in the page, the same section
  recovered: `offlineChips 0`, `alerts 0`, `liveChips 8`.
- Console errors during normal load: none.

## Three real defects this measurement found and fixed

1. **Broken query string.** `withRange('/api/transactions?limit=8', range)` produced
   `/api/transactions?limit=8?from=…`, so the server answered `500 datatype mismatch` and the
   transactions section showed an error instead of the table. `withRange` now merges into the
   existing query (`public/app/api.js`); regression tests in `tests/ui-contract.test.mjs`.
2. **Section render received the container as its payload.** `loadSection` called
   `render(container, payload)` while every section declares `render: (payload) => …`. Overview
   cards rendered `undefined`, the reports section threw
   `TypeError: Cannot read properties of undefined (reading 'income')` and showed an error state,
   and the charts section reported a false "empty". `state.js` now calls `render(payload)`, and a
   static contract test locks the arity.
3. **Sub-44px tap targets.** `.button--small` forced `min-block-size: 36px` (refresh button and
   every account "activity" button) and the skip link was 43px. Both now use
   `var(--layout-tap-min)`; the audit re-measures the smallest rectangle as 44 × 44.

## Boundary that remains

- `look_at_image` returned `HTTP 403` for every attempt on the saved PNGs, so **no vision model
  reviewed the screenshots**. The claims above are DOM/geometry measurements and file sizes, not
  an aesthetic judgement. The PNGs are on disk for a human or a tool with vision access.
- Only Chromium 131 was exercised. Firefox/Safari were not available, so their rendering of the
  logical-property CSS is unverified.
- The browser level still measures **one page**, not a multi-page journey; nothing here is
  labelled end-to-end.
