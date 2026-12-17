# t6 final — accounting test suite

Status: delivered and **fully executed**. Rerun with `npm run test:accounting`; the suite recreates the
database, runs every case, prints a labelled per-test transcript, rewrites `artifacts/t6-results.json`
and regenerates `docs/test-transcript.md` from that file.

Verification in this session: `npm run test:accounting` → **TOTAL 28 · PASS 28 · FAIL 0 · NOT-RUN 0**
(exit 0) and `npm test` → **57 tests, 57 pass, 0 fail** against the freshly re-migrated database file.

Command: `npm run test:accounting` (== `node scripts/accounting-suite.mjs`).
Database: `data/suite-accounting.db`, deleted and re-migrated at the start of every run.

Executed totals: 28 recorded, 28 passed, 0 failed, 0 not-run.
- unit: 4 pass
- integration: 23 pass
- browser: 1 pass — a real headless Chromium (131) rendered the served dashboard and measured it

Regression: `npm test` → 57 tests, 57 pass, 0 fail (51 domain/API assertions + 6 new UI-contract
regressions in `tests/ui-contract.test.mjs`).

Restart proof (no reseeding): pids 49515 / 49523 (domain) and 49531 / 49539 (HTTP) all returned
income 1500000, expense 400000, net 1100000, cash 2100000, receivables 390000.
Row counts unchanged: transactions 6, accounts 2, invoices 3, payments 4.
No seeding, migration or write occurred between those probes; each probe was a separate OS process
over the same file (verified by distinct pids, not by trusting the log).

Classification: 4 unit (money boundary only, no storage) · 23 integration (real migrated SQLite file,
independent SQL cross-checks) · 1 browser-level that actually rendered the page in Chromium
(`scripts/browser-geometry.mjs`: 36 of 36 geometry/behaviour checks pass). No test is labelled
end-to-end, because the browser case measures one rendered page, not a multi-page user journey.
Result file read back from disk: `artifacts/t6-results.json` carries totals
`{tests:28, passed:28, failed:0, notRun:0}` and byLevel `{unit 4 pass, integration 23 pass, browser 1 pass}`.

Artifacts: `artifacts/t6-results.json`, `docs/test-transcript.md` (generated from the last run by
`scripts/render-transcript.mjs`), `docs/t6-verification.md` (executed verification record),
`docs/browser-verification.md` (browser measurements, three defects found and fixed),
`artifacts/screenshots/*.png` (390px, 1440px, empty range, error state).

Coverage map: create/edit/void (3), income+expense totals (2), derived balances (2), transfers +
forced-failure atomicity (2), invoice/payment + duplicate rejection (5), date-range filtering (2),
report reconciliation (4), decimal/rounding (4 unit), demo isolation (1), restart persistence (2),
browser rendering + geometry + states (1).

## How the browser level became executable

The environment blocks Chrome-for-Testing downloads and the browser tools refuse loopback, so the run
uses `puppeteer-core` with `@sparticuz/chromium`, which ships the Chromium binary **inside its npm
tarball** — the npm registry is reachable even though the CDN is not. The suite records the case as
`not-run` automatically if those packages are absent, so no environment can silently claim a pass.

## Defects found by execution (all fixed, all regression-tested)

1. Date-range fixture had no later month to exclude → added a 2026-02-05 income row.
2. Demo-isolation insert omitted the NOT NULL `transaction_legs.created_at`.
3. HTTP restart test bound fixed ports 4191/4192 → unhandled `EADDRINUSE`; both probes now bind
   ephemeral port `0` (re-verified with a decoy server occupying 4191).
4. Frontend `withRange` produced `/api/transactions?limit=8?from=…` → `500 datatype mismatch`; now
   merged into one query string, with a unit regression test.
5. `loadSection` passed the container as the render payload, so the overview showed blanks, reports
   threw `TypeError: … reading 'income'` and charts reported a false empty; now `render(payload)`.
6. `.button--small` and the skip link were 36px/43px tall; both now use the 44px tap token.

## Reproduce

```bash
cd /tmp/freepi-workspace
npm install           # puppeteer-core + @sparticuz/chromium (dev only)
npm run migrate
npm run test:accounting   # 28 recorded, 28 pass, transcript + results regenerated
npm test                  # 57 pass
npm run test:browser      # 36 browser checks against the demo database
```
