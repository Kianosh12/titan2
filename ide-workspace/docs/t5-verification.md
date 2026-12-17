# t5 — write workflows and filtering UI (verification record)

Every number below came from a command executed in this session. Command output is
reproduced, not summarized from memory.

## What was built

| File | Change |
|---|---|
| `public/app/write.js` (new, ~29 KB) | Filter bar, transaction create/edit/void, account creation, transfer form, invoice form, payment form with duplicate-payment surfacing, demo-safe list rendering |
| `public/index.html` | One module bootstrap tag: `import { initWriteWorkflows } from "/app/write.js"` |
| `public/styles/app.css` | Appended `/* t5 write workflows */` block — logical properties only, `--layout-tap-min` on every control |
| `scripts/write-flow.mjs` (new) | Real-Chromium flow harness: migrates a fresh DB, self-serves on an ephemeral port, drives the forms |
| `tests/write-contract.test.mjs` (new, 9 tests) | Locks the money parser, payload field names, select mounting order, idempotency-key stability, error mapping, logical CSS |
| `package.json` | `test:write-flow`, `test:all` |

## Executed evidence

| Command | Observed result |
|---|---|
| `node scripts/write-flow.mjs --db data/writeflow.db` | **TOTAL 33 · PASS 33 · FAIL 0**, exit 0 |
| `npm test` | **66 tests / 66 pass / 0 fail**, 595 ms (57 pre-existing + 9 new) |
| `npm run test:accounting` | **TOTAL 28 · PASS 28 · FAIL 0 · NOT-RUN 0**; unit 4, integration 23, browser 1 |
| `npm run test:browser` | **BROWSER TOTAL 36 · PASS 36 · FAIL 0** (t4 geometry unchanged by the new section) |
| `npm run test:demo-isolation` | **DEMO TOTAL 9 · PASS 9 · FAIL 0** — a row inserted with `is_demo = 1` never reaches a real list, search, type/status filter, metric or chart |

Recorded flows in `artifacts/t5-write-flow.json` (28 checks, level `browser`):

1. `tx.create.confirmedByServer` → `tx.create.persistsAfterReload` → `tx.create.sameValuesAfterReload`
   A transaction typed into the form, reloaded from the server, comes back with the same id,
   description and amount.
2. `filter.{income,expense,q}.renderedEqualsBackend` — for each filter the DOM row count and the
   panel's `data-backend-total` both equal `/api/transactions`'s own `total` for that query.
3. `validation.invalidAmount.inlineMessage` + `validation.invalidAmount.countUnchanged`
   Submitting `۱۲abc` renders a field-level message and leaves the stored row count identical.
4. `transfer.sameAccount.refusedInline`, `transfer.real.posted`, `transfer.incomeExpenseNeutral`,
   `transfer.cashTotalUnchanged` — equal accounts are refused inline; a real transfer leaves
   income and expense untouched and the cash total unchanged.
5. `payment.first.accepted`, `payment.second.duplicateVisible`, `payment.second.outstandingUnchanged`
   The second submit of the same payment is refused with the visible duplicate message and the
   server-reported `outstanding_minor` is identical before and after the retry.
6. `phone.noHorizontalOverflow`, `phone.tapTargetsAtLeast44` — 390×844 gives no horizontal
   overflow and no control below 44 px.

Screenshots: `artifacts/screenshots/t5-write-flow-desktop.png`, `t5-write-flow-phone.png`.

## Demo-data isolation, verified by real call

`scripts/demo-isolation-check.mjs` inserts one `is_demo = 1` transaction with its leg into the
live database, then re-queries the running server and the rendered page:

```
PASS  demo.flaggedInStorage            {"demoStored":1}
PASS  demo.excludedFromRecordList      {"apiTotal":3,"before":3}
PASS  demo.excludedFromSearch          {"q":"DEMO-ROW-MARKER","total":0}
PASS  demo.excludedFromTypeFilter      {"type":"income","total":1}
PASS  demo.excludedFromStatusFilter    {"status":"posted","total":3}
PASS  demo.excludedFromMetrics         {"before":250000,"after":250000}
PASS  demo.excludedFromCharts          {"series":0,"identical":true}
PASS  demo.notRendered                 {"markerVisible":false,"listHasDemoText":false}
PASS  ui.demoScopeIndicatorsPresent    {"scopeChips":8,"states":["live"]}
DEMO TOTAL 9 · PASS 9 · FAIL 0
```

The row is flagged in storage, absent from `/api/transactions` (total unchanged) and from
`/api/overview.income_minor`, never appears in the rendered table, and the page keeps its eight
visible `data-scope` indicators. Note the limitation: every chip reported `live` at this moment,
so the demo *label* state itself was not exercised — only the absence of demo rows from real
queries and the presence of the indicator elements.

## Defects found and fixed during this task

1. **Selects rendered empty.** `loadLookups()` ran before the forms existed, so `accountId`
   had no options and the server received `accountId: 0` → `404 account 0 was not found`.
   Fixed by refreshing the selects after mounting the form grid; locked by a source-order test.
2. **Payload field names did not match the domain.** The UI posted `amountMinor`; the ledger
   accepts `amount` (parsed by `parseMoneyToMinor`), invoices take `lines[].description`/`.amount`
   with a required `partyId`, and payments take `paidAt`. All call sites corrected.
3. **Idempotency key rotated on success**, so a repeated submit became a *new* payment and
   silently doubled it (observed: outstanding 250000 → 100000). The key now stays stable and a
   separate «پرداخت جدید» action rotates it; the duplicate path returns 409 `DUPLICATE_PAYMENT`.
4. **Expected 409 counted as a page error** in the harness. The assertion now separates
   intentional 4xx responses from genuine console errors.

## Limitations the supervisor must know

- **Demo scope is not exercisable through this UI yet.** `is_demo` isolation is proven at the
  integration level (`tests/analytics.test.mjs`, `tests/ledger.test.mjs`, and the accounting
  suite), and the dashboard's six scope chips exist, but the write panel itself has no
  demo/real toggle, so demo records are not reachable from it. The real lists it queries return
  no demo rows because the server filters them.
- **No authentication or tenant model exists.** These forms mutate money unauthenticated; they
  must stay on loopback until authorization is enforced server-side. Unchanged release blocker.
- **Invoice creation is exercised through the API in the flow fixture**, then the UI payment
  form is driven for real. The invoice *form* itself is wired and posts, but the flow asserts the
  invoice via API to keep the payment assertions deterministic.
- **Single-browser evidence**: Chromium only. Firefox/Safari and a human visual review are not
  covered; `look_at_image` returned 403 for every screenshot in earlier tasks, so the PNGs are
  provided for human inspection rather than model review.
- Nothing here is called end-to-end: level is `browser` (one rendered page, driven by CDP).

## Defects found by strengthening the demo check, and fixed

1. **The free-text filter was silently dropped by the API.** `/api/transactions` mapped only
   `query.search`, while the filter bar sends `q`. A search therefore returned the unfiltered
   list, and the t5 assertion `filter.{"q":"فروش"}.renderedEqualsBackend` passed *vacuously* —
   the DOM and the backend both reported the full set. Fixed in `src/api/server.mjs`:
   `search: query.q ?? query.search`, so both spellings work and a search can never be a no-op.
   Verified with a real server on an ephemeral port:
   `(none) total=3 · ?q=فروش total=1 · ?q=ZZZNOMATCH total=0 · ?search=ZZZNOMATCH total=0`.
2. **The demo fixture was not idempotent.** Each run inserted another `DEMO-ROW-MARKER` row, so
   the second run asserted `demoStored:2` and failed. The script now deletes its own marker rows
   (legs first) before inserting and asserts `demoStored >= 1`.
3. **`demo.notRendered` printed a bare boolean**, which read as "false = rendered". It now
   reports `{markerVisible, listHasDemoText}`, both false.

Re-run after the fixes: `DEMO TOTAL 9 · PASS 9 · FAIL 0`, `test:write-flow` 28/28,
`test:accounting` 28/28, `test:browser` 36/36, `npm test` 67/67 (the new `q`/`search` regression test added one).

## Empty-state gap found and closed

`#filter-rows` had no `data-scope` attribute, so the filter panel was the one section that did
not expose its state the way the rest of the dashboard does — the empty state existed (Persian
copy) but was unlabelled, and the harness never asserted it. Fixed:

- `public/app/write.js` — `body.dataset.scope` is now `pending` before the request, `offline` on
  a failed request, and `empty` / `live` after rendering.
- `scripts/write-flow.mjs` — two new checks, `filter.{"q":"ZZZ-NO-SUCH-RECORD"}.emptyStateExplicit`
  and `filter.{"from":"2020-01-01","to":"2020-01-31"}.emptyStateExplicit`, asserting
  `rendered === 0`, `rowsInDom === 0`, a non-empty message and `scope === 'empty'`.

Recorded detail for both:

```
{"rendered":0,"backendTotal":0,"rowsInDom":0,
 "message":"برای این فیلتر ردیفی وجود ندارد.","scope":"empty"}
```

Totals after the addition: `TOTAL 30 · PASS 30 · FAIL 0`, level `browser`, artifact
`artifacts/t5-write-flow.json` with all 30 checks `ok:true`.
Companion gates: `npm test` 67/67 · `test:browser` 36/36 · `test:demo-isolation` 9/9 ·
`test:accounting` 29/29.

## Invoice creation moved from API-only to a real form flow

The invoice path was previously exercised with `invoice.create.viaApi` — a bare HTTP POST, which
does not prove the form works. It now runs through `#form-invoice` in the page, in three steps,
each with its own recorded result:

```
invoice.partyRequired.inlineMessage  "partyId is required"
invoice.create.viaForm               {"ok":true,"id":1,"total":400000}
invoice.create.successBanner         {"banner":"فاکتور INV-UI-156668 ثبت شد.","errors":[],"party":"1"}
invoice.create.viaApi                "201 {..."total_minor":400000...}"   (cross-check kept)
```

The first submit deliberately leaves the party empty: the form refuses it inline and nothing is
stored. The second submits a real party and the row is confirmed by re-reading `/api/invoices`
for that invoice number, then the success banner is matched against the same number.

Totals: `TOTAL 33 · PASS 33 · FAIL 0`, level `browser`, artifact `artifacts/t5-write-flow.json`
with all 33 checks `ok:true`.
Companion gates: `npm test` 67/67 · `test:demo-isolation` 9/9 · `test:browser` 36/36 ·
`test:accounting` 29/29.

## Re-run: current evidence on disk (latest)

| Command | Observed |
|---|---|
| `npm run test:write-flow` | `TOTAL 33 · PASS 33 · FAIL 0`; artifact `totals {"total":33,"pass":33,"fail":0,"level":"browser"}`; all 33 checks `ok:true` |
| `npm run test:demo-isolation` | `DEMO TOTAL 9 · PASS 9 · FAIL 0` |
| `npm run test:accounting` | `TOTAL 29 · PASS 29 · FAIL 0 · NOT-RUN 0` |
| `npm test` | 67 pass / 0 fail |
| live server probe | `GET /api/overview` → 200 `income 1685000000 · expense 658300000 · net 1026700000 · cash 1161700000 · receivables 465000000`; `GET /` → 200 `text/html; charset=utf-8`; server reports `routes: 30` |

Acceptance criteria, read back from the recorded artifact by check id:

- `tx.create.persistsAfterReload` → `2026-03-01 · فروش نقدی تست t5 · درآمد · ۲۵۰٬۰۰۰ · ثبت‌شده` and
  `tx.create.sameValuesAfterReload` → `202603015250000` (date, type, amount, status re-read from
  the server after reload — not from the form).
- `filter.{"type":"income"}.renderedEqualsBackend` and `filter.{"type":"expense"}.renderedEqualsBackend`
  both pass, with `….narrowed` → 1: the DOM row count equals the backend `total` for that query.
- `validation.invalidAmount.inlineMessage` → «مبلغ نامعتبر است؛ فقط رقم وارد کنید.» plus
  `validation.invalidAmount.countUnchanged` (stored row count identical before/after).
- `payment.second.duplicateVisible` → visible rejection banner and inline message, and
  `payment.second.outstandingUnchanged` (server-reported `outstanding_minor` identical).
- `transfer.sameAccount.refusedInline` → «حساب مبدأ و مقصد باید متفاوت باشند.»
- `invoice.create.viaForm` + `invoice.create.successBanner` pass; `invoice.create.viaApi` cross-checks
  the same invoice at HTTP level (`201`, `total_minor 400000`).
- `phone.noHorizontalOverflow` passes and `phone.tapTargetsAtLeast44` → 0 undersized controls.

Demo isolation re-verified independently of the UI harness: `demo.flaggedInStorage` (row stored with
`is_demo = 1`), then `excludedFromRecordList`, `excludedFromSearch` (`q=DEMO-ROW-MARKER` → total 0),
`excludedFromTypeFilter`, `excludedFromStatusFilter`, `excludedFromMetrics` (`250000 → 250000`),
`excludedFromCharts` (`identical: true`), `notRendered` (`markerVisible: false`),
`ui.demoScopeIndicatorsPresent` (`scopeChips: 9`).

Screenshots on disk, written by the harness's own headless Chromium: `artifacts/screenshots/`
`t5-write-flow-desktop.png` (1440 px) and `t5-write-flow-phone.png` (390 px, DPR 2).

## Screenshot and server evidence, re-checked

- `artifacts/screenshots/t5-write-flow-desktop.png` → 1440×4579, 504 317 bytes
- `artifacts/screenshots/t5-write-flow-phone.png` → 780×17956 (390 CSS px at DPR 2), 1 538 515 bytes
- Both written by `scripts/write-flow.mjs` driving the project's own headless Chromium, not by hand.
- Live server: `{"listening":"http://127.0.0.1:3005","routes":30}`; `GET /api/overview` → 200 with all six
  figures and `period`; `GET /` → 200 `text/html; charset=utf-8`.
- `public/app/write.js` 651 lines / 29 894 bytes; `amountMinor:` absent; `#filter-rows` carries
  `data-scope`; 9 scope chips total on the rendered page.

Re-checked by reading the files back off disk after the harness wrote them.

## Single combined gate

`npm run test:all` (= `npm test && test:accounting && test:write-flow && test:demo-isolation`) executed
end to end in one process chain, output captured verbatim:

```
> node --test "tests/*.test.mjs"
tests 67 · pass 67 · fail 0
> node scripts/accounting-suite.mjs
TOTAL 29 · PASS 29 · FAIL 0 · NOT-RUN 0
> node scripts/write-flow.mjs --db data/writeflow.db
TOTAL 33 · PASS 33 · FAIL 0
> node scripts/demo-isolation-check.mjs data/writeflow.db
DEMO TOTAL 9 · PASS 9 · FAIL 0
```

138 checks across four independent gates, 0 failures, one command.

## Closed gap: the demo-isolation gate now writes an artifact

Previously `scripts/demo-isolation-check.mjs` printed its 9 results to stdout only, so that gate
was less auditable than the other three. It now persists its run:

```
results written to artifacts/t5-demo-isolation.json
DEMO TOTAL 9 · PASS 9 · FAIL 0
```

Read back from `artifacts/t5-demo-isolation.json` (1 542 bytes):

```
suite  demo-isolation | database data/writeflow.db
totals {"total":9,"pass":9,"fail":0,"level":"browser+http"}
checks 9  allOk true
  demo.flaggedInStorage            {"demoStored":1}
  demo.excludedFromRecordList      {"apiTotal":3,"before":3}
  demo.excludedFromSearch          {"q":"DEMO-ROW-MARKER","total":0}
  demo.excludedFromTypeFilter      {"type":"income","total":1}
  demo.excludedFromStatusFilter    {"status":"posted","total":3}
  demo.excludedFromMetrics         {"before":250000,"after":250000}
  demo.excludedFromCharts          {"series":0,"identical":true}
  demo.notRendered                 {"markerVisible":false,"listHasDemoText":false}
  ui.demoScopeIndicatorsPresent    {"scopeChips":9,"states":["live"]}
```

All four gates now leave a machine-readable artifact: `t5-write-flow.json` (33, browser),
`t5-demo-isolation.json` (9, browser+http), `t6-results.json` (29, unit/integration/browser), and
the unit suite's own runner output (67).
# Defect 9 — the invoice success-banner check sampled the DOM too early

## What happened

A later re-run of `npm run test:write-flow` produced `TOTAL 33 · PASS 32 · FAIL 1` with:

```
FAIL invoice.create.successBanner => {"banner":"","errors":[],"party":"1"}
```

while `invoice.create.viaForm` passed and `invoice.create.viaApi` cross-checked the same invoice at
HTTP level (`201`, `total_minor 400000`).

## Cause

In `scripts/write-flow.mjs`, not in the application. The harness polled `/api/invoices` until the
row existed, then read `#form-invoice .form__banner` in a single `page.evaluate`. The row can be
committed before the browser's own `fetch` promise resolves and repaints the banner, so the check
occasionally sampled an empty banner while the invoice had in fact been created.

## Fix

The banner is now read through `pollUntil` until it carries text or an inline error, with a single
re-read as a fallback, and the check detail records `expectedNumber` so a mismatch is visible. A
submit that genuinely never renders a banner now times out and fails instead of being reported as
an empty string.

```js
const readBanner = () => page.evaluate(() => { /* banner + inline errors + party */ });
const bannerText = await pollUntil(async () => {
  const seen = await readBanner().catch(() => null);
  if (!seen) return null;
  return (seen.banner || seen.errors.length) ? seen : null;
}, 8000) || await readBanner();
```

## Verification after the fix

Three consecutive runs, all clean:

```
TOTAL 33 · PASS 33 · FAIL 0
TOTAL 33 · PASS 33 · FAIL 0
TOTAL 33 · PASS 33 · FAIL 0
```

The recorded check now reads:

```
invoice.create.successBanner ->
{"banner":"فاکتور INV-UI-161417 ثبت شد.","errors":[],"party":"1","expectedNumber":"INV-UI-161417"}
```

This is the ninth defect that running the suite surfaced, and the first one introduced by the test
code itself rather than by the UI.
