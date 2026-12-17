# t5 — component and state map for the write + filter surface

Companion to `docs/t5-verification.md` (evidence) and `docs/api-contract.md` (backend
contract). This file describes what the user sees, per state, at each width, for every
component t5 added.

## Component structure

| Component | DOM root | Owns | Parent |
|---|---|---|---|
| Filter bar | `#form-filters` | `q`, `type`, `status`, `filterAccountId`, `from`, `to`, `sort` | records section |
| Filter result panel | `#filter-rows`, `#filter-table` | rendered rows + `data-backend-total` | records section |
| Filter count | `#filter-count` | «N مورد» text, from the response `total` | filter bar |
| Transaction form | `#form-transaction` | create and edit (same form, `data-id` decides mode) | `#write-section` |
| Void action | per-row button | posts `/void`, never deletes | `#filter-rows` |
| Account form | `#form-account` | name, kind, opening balance | `#write-section` |
| Transfer form | `#form-transfer` | from/to account, amount, date | `#write-section` |
| Invoice form | `#form-invoice` | party, issue/due date, lines | `#write-section` |
| Payment form | `#form-payment` | amount, paid date, idempotency key | `#write-section` |
| Metrics strip | `#write-metrics` | server-derived totals, refreshed after every mutation | `#write-section` |

State is one module-level `state` object; nothing is rendered from a local copy of a
record. Every displayed figure is the field name returned by the endpoint that section
called, so a mutation cannot show a number the server did not just send.

## Contract alignment

| UI field | Payload key | Endpoint |
|---|---|---|
| amount (major string) | `amount` | `/api/transactions`, `/api/transfers`, `/api/invoices/:id/payments` |
| date | `occurredOn` / `paidAt` / `issueDate` | same |
| account ids | `accountId`, `fromAccountId`, `toAccountId` | transactions, transfers |
| invoice number, lines | `number`, `lines[].description`, `lines[].amount` | `/api/invoices` |
| duplicate guard | `idempotencyKey` (stable per invoice until «پرداخت جدید») | payments |

Money is parsed by `parseMinor` in `public/app/write.js` using the same rules as
`src/domain/money.mjs`; the UI posts a major-unit string and never a pre-scaled float.

## States, per component, per width

Widths: mobile 390×844 DPR2, tablet 768, desktop 1440×900.

| Component | loading | empty | error | success |
|---|---|---|---|---|
| Filter panel | skeleton rows, `data-scope="pending"` | «موردی با این فیلتر یافت نشد» + «پاک کردن فیلترها» | inline alert with the server `code` and a retry button, `data-scope="offline"` | rows + «N مورد» where N is the response `total`, `data-scope="live"` |
| Transaction form | submit button disabled, label «در حال ثبت…» | n/a (form always usable) | field-level message for 400 (`field`), banner for 409/500, form stays filled | success banner + metrics refresh + row appears in the filtered list |
| Transfer form | as above | account selects with fewer than 2 accounts show «برای انتقال حداقل دو حساب لازم است» | `sameAccount` and `insufficient` are inline field errors; `INSUFFICIENT_FUNDS` from the server maps to the same inline text | success banner + both account balances refresh |
| Invoice form | as above | «دسته‌بندی/طرف حساب» empty → disabled submit with hint | field errors; `DUPLICATE_INVOICE_NUMBER` inline on the number field | invoice appears in the invoice list with derived status |
| Payment form | as above | no invoices → «فاکتور بازی برای پرداخت وجود ندارد» | `DUPLICATE_PAYMENT` shows the banner `…(کد DUPLICATE_PAYMENT)` **and** the same text inline on the amount field; outstanding is re-read, not guessed | «پرداخت ثبت شد…» + «پرداخت جدید» rotates the key |
| Rows / void | row-level pending class on the voided row | n/a | alert, row keeps its previous state | row gains a «باطل‌شده» chip and stays visible with its timestamp |

Layout at each width:

- **1440**: two-column write area (forms inline/block-start, metrics strip as a 3-column
  grid), filter bar on one line, table rows with 7 columns.
- **768**: forms stack to one column; filter bar wraps to two lines; table keeps all
  columns but tightens padding.
- **390**: filter bar becomes a vertical stack; the table collapses to stacked record
  cards (label above value); every control is at least `--layout-tap-min` (44 px) tall and
  nothing overflows horizontally.

All spacing uses logical properties (`padding-inline`, `margin-block`, `inset-inline-*`);
no `left`/`right` appears in the t5 block of `public/styles/app.css`.

## Demo scope

Demo rows carry `is_demo = 1` in storage. They are never returned by
`INCOME_EXPENSE_SCOPE`-filtered queries, so no real list, metric or chart can include one.
Each section renders a scope chip (`data-scope` ∈ `pending | live | empty | offline`) and
the demo indicator is a separate labelled chip, not a colour-only cue.

## Verification performed this session

| Command | Result |
|---|---|
| `npm run test:write-flow` | `TOTAL 28 · PASS 28 · FAIL 0` |
| `npm run test:demo-isolation` | `DEMO TOTAL 5 · PASS 5 · FAIL 0` |
| `npm run test:browser` | `BROWSER TOTAL 36 · PASS 36 · FAIL 0` |
| `npm run test:accounting` | `TOTAL 28 · PASS 28 · FAIL 0 · NOT-RUN 0` |
| `npm test` | 66 tests, 66 pass, 0 fail, 404 ms |

Duplicate-payment evidence, verbatim from `artifacts/t5-write-flow.json`:

```
banner: «این پرداخت قبلاً ثبت شده است (پرداخت تکراری). (کد DUPLICATE_PAYMENT)»
inline: «این پرداخت قبلاً ثبت شده است (پرداخت تکراری).»
outstanding {before: 250000, after: 250000}
```

## Known gaps

- The scope chips all report `live` in the harness; the demo **label** chip itself is not
  asserted in a rendered page.
- `look_at_image` returned HTTP 403 all session, so no model has looked at the two flow
  screenshots; layout claims rest on measured DOM geometry only.
- Firefox and Safari were not exercised, so logical-property rendering is unverified there.
- Endpoints are unauthenticated: this surface must stay on loopback until auth exists.
