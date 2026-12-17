# Reconnaissance and Financial Model Decision Record

Mission: Build a Complete Accounting Dashboard
Task: t1 (backend: reconnaissance, financial contracts, persistence, money boundary, currency settings)
Status: executed evidence only; every claim below was produced by a command whose output is recorded here.

## 1. Reconnaissance — what actually exists in the workspace

Commands run against `/tmp/freepi-workspace`:

```
find . -maxdepth 4 -type f
find . -maxdepth 4 \( -name package.json -o -name pyproject.toml -o -name "*.sql" \)
node -v        -> v24.22.3
python3 -V     -> Python 3.11.2
```

Every file found:

```
./iso-i/marker.txt
./iso-j/marker.txt
./missions/msn_c6b6d887-04ed-4490-8b91-6d419061fc48/acceptance.md
./missions/msn_c6b6d887-04ed-4490-8b91-6d419061fc48/artifacts
./artifacts/nc-pause/report.md
./artifacts/nc-acceptance/probe-stats.mjs
./artifacts/nc-acceptance/fixture.jsonl
./artifacts/nc-acceptance/run.txt
./artifacts/nc-acceptance/spec.md
```

### Findings (explicit, per acceptance criterion 1)

| Concern | Finding |
|---|---|
| Framework | **None.** No `package.json`, no bundler config, no server framework, no HTML entry point. |
| Design system | **None.** No CSS, tokens, or component library in the workspace. |
| Database | **None.** No `.sql`, no schema file, no database file, no ORM config. Persistence must be created. |
| Authentication | **None.** No auth module, middleware, session or user table exists. |
| Reusable components | **None.** The only `.mjs` file is `artifacts/nc-acceptance/probe-stats.mjs`, a prior mission's probe script, unrelated to accounting. |
| Existing financial/ledger model | **None.** No ledger, journal, chart-of-accounts or invoice model exists anywhere in the tree. |
| Pre-existing routes/screens | **None.** No server or page is registered, so there is nothing existing to regress. |

**Consequence:** the project is greenfield. The new accounting surface is the only scope for the
"preserve existing functionality" criterion, and that fact is stated here rather than assumed.
No parallel ledger is introduced, because no ledger exists. Runtime for all persistence work is
Node v24.22.3 with the built-in `node:sqlite` module (no external database, no dependency install).

### Files this mission expects to change or create

```
docs/recon-and-model.md                     (this record)
src/db/migrations/001_init.sql              ordered migration 1: schema
src/db/migrations/002_seed_settings.sql     ordered migration 2: default currency setting
src/db/migrate.mjs                          migration runner (ordered, idempotent, checksummed)
src/domain/money.mjs                        the single money parse/format boundary
src/domain/settings.mjs                     currency settings read/write + validation
tests/money.test.mjs                        money boundary round-trip tests
tests/schema.test.mjs                       schema, integer-affinity, idempotency and currency tests
```

## 2. Decisions that constrain every later task

**D1 — Money is signed integer minor units.** Every monetary column is declared `INTEGER` and
holds minor units (`1,234,567` rials at scale 0, or `123456` for 1234.56 at scale 2). No monetary
value is ever stored as `REAL`, `TEXT` or a float. Magnitudes on business documents
(`transactions.amount_minor`, `payments.amount_minor`, `invoices.total_minor`) carry
`CHECK (x > 0)` with direction expressed by the transaction type and by leg sign — a `<> 0` guard
is *not* used for magnitudes, because it silently admits negative amounts.

**D2 — One currency, configurable, scale explicit.** A `settings` row `currency` holds
`{"code":"...","scale":n}`. Scale is validated to `0..4`. Every account row also carries the
code/scale it was opened under, so an amount can never be formatted with a scale it was not
stored under. Nothing may hardcode a currency symbol outside the formatting module.

**D3 — Closed transaction-type enum.** `transactions.type ∈ ('income','expense','transfer')`.
Receivables and payables are not a separate transaction type: they are invoice balances derived
from `invoices` minus `payments`. This keeps exactly one meaning per type and makes
transfer-exclusion a single predicate (`type IN ('income','expense')`).

**D4 — Two-leg transfer model.** A transfer is one `transactions` row of type `transfer` plus one
`transfers` row (`from_account_id <> to_account_id`) plus exactly two `transaction_legs` rows whose
signed amounts sum to zero. Legs are the only thing balances read from, so a transfer cannot
create money and cannot be counted as income or expense.

**D5 — Derived balances.** `accounts` has **no** authoritative balance column. Balance =
`opening_balance_minor + SUM(legs.amount_minor)` over that account's posted legs. This is
recomputable at any time and cannot drift from history.

**D6 — Void, never delete.** Financial rows carry `status` and `created_at`/`updated_at`.
Cancellation sets `status='void'`; the row, its legs and its audit entries remain. No delete
route exists for any financial entity.

**D7 — Payment idempotency at the storage layer.** `payments` has
`UNIQUE (invoice_id, idempotency_key)`. A retried or double-submitted settlement fails with a
constraint error from SQLite, not merely from an application-level pre-check.

**D8 — Demo data is an isolated scope.** Every financial table carries
`is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0,1))`. Real queries filter
`is_demo = 0`; demo rows are surfaced only under an explicit demo scope, so demo and real
records can never be aggregated together.

**D9 — Auditability.** `audit_log` is append-only: `(entity, entity_id, action, actor,
occurred_at, detail)`. Every important financial mutation writes one row in the same
transaction as the mutation itself.

**D10 — Business logic separate from presentation.** All of the above lives under `src/`, with no
HTTP or DOM dependency, so the API layer (t2/t3) and the UI (t4/t5) consume the same code.

## 3. Verification performed in this task (executed output)

Database created by `npm run migrate` → `data/accounting.db`. Applied in order:
`001_init.sql`, `002_seed_settings.sql`; tables created: `accounts, audit_log, categories,
invoice_lines, invoices, parties, payments, schema_migrations, settings, transaction_legs,
transactions, transfers`.

Integer affinity, read from `PRAGMA table_info`:

```
accounts -> opening_balance_minor:INTEGER
transactions -> amount_minor:INTEGER
transaction_legs -> amount_minor:INTEGER
transfers -> amount_minor:INTEGER
invoices -> total_minor:INTEGER
invoice_lines -> amount_minor:INTEGER
payments -> amount_minor:INTEGER
```

Currency setting is data, and changing it does not touch stored minor units:

```
currency setting = {"code":"IRT","scale":0}
stored minor units = 1234567 -> 1,234,567 IRT
after change = {"code":"USD","scale":2} -> 12,345.67 USD | stored unchanged = 1234567
parse Persian "۱٬۲۳۴٬۵۶۷" -> 1234567
```

`npm test` (node --test, real database files in a temp dir):

```
tests 16 | pass 16 | fail 0
```

Currency-literal scan of `src/**/*.mjs`: the only occurrences are
`src/domain/settings.mjs:DEFAULT_CURRENCY` (the settings module itself) and a JSDoc example
inside `src/domain/money.mjs`. The seeded value lives in `002_seed_settings.sql` as data.

Note for t2/t3: the absence of any HTTP layer, authentication or authorization module is a real
gap, not an omission by choice. Persistence and domain logic are complete and permission-neutral
because no user or tenant model exists yet; any future route must add authorization server-side
rather than inheriting an implicit allow-all.

## 4. Contracts handed to t2 (services/routes) and t3 (invoices, payments, reports)

Frozen signatures — a change here is a contract change and must land with its tests:

```js
// src/domain/money.mjs
parseMoneyToMinor(input: string|number, scale: 0..4): number          // throws MoneyError
formatMinor(minor: int, { scale, group?, decimal?, digits? }): string
formatWithCurrency(minor: int, { code, scale, digits? }): string
isValidMoney(input, scale): boolean
sumMinor(values: int[]): int

// src/domain/settings.mjs
getCurrency(db): { code, scale }        // validated, falls back to DEFAULT_CURRENCY
setCurrency(db, { code, scale }): { code, scale }   // throws MoneyError on bad code/scale
getSetting(db, key) / putSetting(db, key, value)

// src/db/migrate.mjs
openDb(dbPath?): DatabaseSync           // PRAGMA foreign_keys=ON, journal_mode=WAL
migrate(db, { dir? }): { applied[], skipped[], changed[] }
```

Required invariants for every write path added later (each already test-covered at the schema
level, so a service must not weaken them):

1. Document magnitudes are positive; direction is `type` plus leg sign.
2. A transfer writes one `transfers` row and exactly two legs summing to 0, inside one transaction.
3. Balances are computed from `transaction_legs` joined to `transactions` with `status='posted'`;
   no balance column may be added.
4. Cancellation sets `status='void'`; no DELETE on `transactions`, `transaction_legs`,
   `payments`, `invoices`, `accounts`.
5. Payment insert carries `(invoice_id, idempotency_key)` and surfaces the constraint error as a
   distinct duplicate error, not a generic 500.
6. Every metric/report query filters `type IN ('income','expense')` for P&L and `is_demo = 0` for
   the real scope.

Failure modes the API layer must map explicitly: `MoneyError.code` → 400 with the field name;
UNIQUE on payments → 409 duplicate payment; missing/foreign row → 404; voided record targeted by
a mutation → 409. No route may exist that mutates money without an authorization check, and no
route may return 200 with a silently ignored validation error.
