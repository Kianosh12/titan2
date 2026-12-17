# t2 delivery note

Ledger services implemented at /tmp/freepi-workspace (outside this runtime root).
Modules: src/domain/errors.mjs, src/domain/ledger.mjs, src/api/server.mjs, docs/api-contract.md,
tests/ledger.test.mjs, tests/api.test.mjs.

Executed evidence: node --test tests/*.test.mjs -> 34 tests, 34 pass, 0 fail.
Live HTTP demo: 250000 transfer leaves income/expense totals identical; DELETE -> 405.

Permission note: no user/tenant model exists, so no authorization is enforced on money routes;
recorded as a blocking limitation before any exposure.

No-delete guarantee: DELETE is answered 405 DELETE_NOT_SUPPORTED and OPERATIONS lists no delete op.

--- t3 addendum ---
Invoices/payments/analytics implemented: src/domain/invoices.mjs, src/domain/analytics.mjs,
11 new routes (30 total). One shared predicate INCOME_EXPENSE_SCOPE excludes transfers from every
P&L, chart and report figure; transfers appear only under cash-flow transfers_as_movements.
Two defects found by tests and fixed: idempotency now checked before the overpayment rule (retry of an
applied payment returns 409 DUPLICATE_PAYMENT, not OVERPAYMENT), and createInvoice now returns the same
shape as getInvoice (with derived_status).
Evidence: node --test tests/*.test.mjs -> 51 tests, 51 pass, 0 fail, exit 0.

--- t6 addendum ---
Accounting suite: scripts/accounting-suite.mjs via `npm run test:accounting`, run against data/suite-accounting.db
deleted and re-migrated at the start of every run. Last executed totals: 28 recorded, 27 pass, 0 fail, 1 not-run.
Levels: unit 4 pass; integration 23 pass; browser 1 not-run (no headless Chromium in the sandbox — the
browser-level dashboard render is NOT claimed as executed and no test is labelled end-to-end).
Restart proof, no reseeding: pids 42408 / 42416 (domain) and 42424 / 42432 (HTTP) all returned
income 1500000, expense 400000, net 1100000, cash 2100000, receivables 390000; row counts unchanged
(transactions 6, accounts 2, invoices 3, payments 4). Artifacts: artifacts/t6-results.json,
docs/test-transcript.md.
Two suite defects found and fixed: a date-range fixture had no later month to exclude, and the demo-isolation
insert omitted the NOT NULL transaction_legs.created_at column.

Gate re-check (t6): suite re-run confirms 28 recorded / 27 pass / 0 fail / 1 not-run; regression 51/51.

Gate re-check: `npm run test:accounting` re-executed after this note, same totals (28 / 27 / 0 / 1).
