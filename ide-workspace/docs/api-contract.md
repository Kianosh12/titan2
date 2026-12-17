# HTTP API contract — ledger services (t2)

Base: `node src/api/server.mjs` → `http://127.0.0.1:${PORT:-4173}`. JSON in, JSON out.
Money on the wire is **integer minor units** (`*_minor`); request amounts are strings parsed by the
single money boundary (`src/domain/money.mjs`) at the configured currency scale.

## Status codes

| Code | Meaning | Body |
|---|---|---|
| 200 | read/update/void succeeded | the entity |
| 201 | created | the created entity |
| 400 | validation failure | `{"error":{"code","message","field"}}` — always field-scoped |
| 404 | unknown entity or route | `{"error":{"code":"NOT_FOUND"\|"NO_ROUTE",...}}` |
| 405 | method not allowed, **and every DELETE** | `{"error":{"code":"METHOD_NOT_ALLOWED"\|"DELETE_NOT_SUPPORTED"}}` |
| 409 | conflict: voided record, insufficient funds, unbalanced transfer, duplicate | `{"error":{"code",...}}` |
| 500 | unexpected | `{"error":{"code":"INTERNAL"}}` |

## Routes

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | status, currency, enumerated `operations` (no delete op) |
| GET / PATCH | `/api/currency` | read / change currency code+scale (stored minor units unchanged) |
| GET / POST | `/api/accounts` | list with **derived** `balance_minor`, or create |
| GET | `/api/accounts/:id` | account + derived balance |
| GET | `/api/accounts/:id/activity` | posted legs for the account (`from`,`to` filters) |
| GET / POST | `/api/categories` | list (`?active=1`) / create |
| POST | `/api/categories/:id/archive` | archive (existing references keep the name) |
| GET / POST | `/api/parties` | list (`?kind=customer\|supplier`) / create |
| GET | `/api/transactions` | list with `search,type,status,categoryId,accountId,from,to,sort,limit,offset`; returns `{items,total}` |
| POST | `/api/transactions` | create income/expense (amount > 0, valid account, matching category type) |
| GET | `/api/transactions/:id` | transaction with its legs and category |
| PATCH | `/api/transactions/:id` | update amount/date/description/category; `created_at` preserved |
| POST | `/api/transactions/:id/void` | void — row, legs and audit are kept |
| POST | `/api/transfers` | atomic two-leg transfer; rejects same account and insufficient funds |
| GET | `/api/totals` | income/expense/net over the real scope, transfers structurally excluded |

There is **no DELETE route**. `DELETE` is intercepted before matching and answered with 405
`DELETE_NOT_SUPPORTED`, so no financial row can be removed over HTTP.

## Invariants enforced server-side

1. Amounts: parsed via the single money boundary, positive, integer minor units; invalid ⇒ 400 with `field:"amount"`.
2. Transfers: `from !== to`, sufficient funds, one `transfers` row, exactly two legs summing to 0, all inside one SQL transaction.
3. Balances: derived from `transaction_legs` joined to `status='posted'` transactions — never stored.
4. Void: `status='void'`; voided rows are excluded from balances and totals; editing a voided row ⇒ 409.
5. Audit: `create`/`update`/`void`/`transfer` append rows to `audit_log` inside the same write transaction.
6. Money-mutating routes are permission-neutral only because this build has no user/tenant model yet —
   **any real deployment must add an authorization check on every POST/PATCH before exposing this API.**

## Observed end-to-end run (executed)

```
POST /api/accounts (bank, opening 500,000) -> 201
POST /api/accounts (cash)                  -> 201
POST /api/categories (فروش, income)        -> 201
POST /api/transactions (income 1,000,000)  -> 201
POST /api/transactions (expense 400,000)   -> 201
GET  /api/totals  -> {income_minor:1000000, expense_minor:400000, net_minor:600000}
POST /api/transfers (250,000 bank -> cash) -> 201
GET  /api/totals  -> {income_minor:1000000, expense_minor:400000, net_minor:600000}   (identical)
GET  /api/accounts -> [{بانک اصلی, 850000}, {نقد, 250000}]
POST /api/transactions (amount "abc")      -> 400 INVALID_FIELD field=accountId
DELETE /api/transactions/:id               -> 405 DELETE_NOT_SUPPORTED
POST /api/transactions/:id/void            -> 200, totals afterwards {income:1000000, expense:0}
```

---

# Invoices, payments and analytics (t3)

## New routes

| Method | Path | Purpose |
|---|---|---|
| GET / POST | `/api/invoices` | list (`?status=`, `?partyId=`) / create with lines, issue+due dates, customer |
| GET | `/api/invoices/:id` | invoice with lines, payments, `paid_minor`, `outstanding_minor`, `derived_status` |
| POST | `/api/invoices/:id/payments` | record a settlement; requires `idempotencyKey` |
| POST | `/api/invoices/:id/void` | void (keeps rows and payments) |
| GET | `/api/overview` | income, expenses, net profit, cash balance, receivables, payables |
| GET | `/api/charts` | incomeVsExpenses, monthlyCashFlow, profitTrend, expenseDistribution |
| GET | `/api/reports/profit-and-loss` | grouped income/expenses + net for `from`/`to` |
| GET | `/api/reports/cash-flow` | monthly inflow/outflow + `transfers_as_movements` |
| GET | `/api/reports/breakdown` | per-category totals with counts |
| GET | `/api/reports/outstanding` | receivables, payables, per-party outstanding |

## Payment semantics (explicit)

- `idempotencyKey` is mandatory; missing → 400 `field:"idempotencyKey"`.
- **Idempotency is checked before the balance rule.** A retry of an already-applied payment returns
  409 `DUPLICATE_PAYMENT`, never `OVERPAYMENT` against the now-reduced balance — this ordering was
  found by a failing test and fixed.
- Payment greater than outstanding → 409 `OVERPAYMENT`, balance unchanged.
- `payments UNIQUE (invoice_id, idempotency_key)` makes the guard a storage guarantee, so a direct
  duplicate insert fails with `UNIQUE constraint failed` even if the service is bypassed.
- Status is **derived**, never hand-set: `unpaid` → `partially_paid` → `paid`, and `void` freezes it.
- A payment settles a claim; it is not itself an income transaction, so P&L stays driven by explicit
  transactions only.

## Transfer-exclusion predicate (single source)

```js
export const REAL_SCOPE = "t.is_demo = 0 AND t.status = 'posted'";
export const INCOME_EXPENSE_SCOPE = `${REAL_SCOPE} AND t.type IN ('income','expense')`;
```

Every P&L, chart and report query imports `INCOME_EXPENSE_SCOPE`; transfers are reported only as
movements in `cash-flow.transfers_as_movements`. No report writes its own type filter.

## Observed end-to-end run (executed)

```
POST /api/invoices (900,000, two-line capable)        -> 201 total_minor 900000, unpaid
POST /api/invoices/:id/payments (300,000, k1)         -> 201 paid 300000, outstanding 600000, partially_paid
POST /api/invoices/:id/payments (300,000, k1 again)   -> 409 DUPLICATE_PAYMENT field=idempotencyKey
POST /api/invoices/:id/payments (900,000, k2)         -> 409 OVERPAYMENT field=amount
GET  /api/overview   -> {income:1000000, expense:400000, net_profit:600000,
                         cash_balance:600000, receivables:600000, payables:0}
GET  /api/reports/profit-and-loss -> net_profit_minor 600000
GET  /api/charts     -> 1 month point, expenseDistribution sums to 400000
GET  /api/reports/cash-flow -> inflow 1000000, outflow 400000, transfers_as_movements [250000]
GET  /api/reports/outstanding -> receivables 600000, payables 0
```

Test evidence: `node --test "tests/*.test.mjs"` → 51 tests, 51 pass, 0 fail (includes
`tests/invoices.test.mjs` and `tests/analytics.test.mjs`).
