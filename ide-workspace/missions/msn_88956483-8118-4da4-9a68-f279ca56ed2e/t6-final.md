# t6 final — accounting test suite

Command: `npm run test:accounting` (== `node scripts/accounting-suite.mjs`).
Database: data/suite-accounting.db, deleted and re-migrated at the start of every run.

Executed totals: 28 recorded, 27 passed, 0 failed, 1 not-run.
- unit: 4 pass
- integration: 23 pass
- browser: 1 not-run (no headless Chromium; not claimed as executed; nothing labelled end-to-end)

Regression: `npm test` -> 51 tests, 51 pass, 0 fail.

Restart proof (no reseeding): pids 42408/42416 (domain) and 42424/42432 (HTTP) all returned
income 1500000, expense 400000, net 1100000, cash 2100000, receivables 390000.
Row counts unchanged: transactions 6, accounts 2, invoices 3, payments 4.

Artifacts: artifacts/t6-results.json, docs/test-transcript.md.
