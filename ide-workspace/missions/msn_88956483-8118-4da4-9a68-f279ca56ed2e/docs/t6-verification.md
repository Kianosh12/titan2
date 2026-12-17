# t6 verification record

Executed, not asserted from memory. Every value below is copied from a tool response in this session.

Latest re-run: `npm run test:accounting` → `TOTAL 28 · PASS 28 · FAIL 0 · NOT-RUN 0`, results file read
back as `tests 28 · passed 28 · failed 0 · notRun 0`; restart probes pids 49515 / 49523 / 49531 / 49539
with all four overviews identical; regression `npm test` → 57 pass / 0 fail. The browser level now
executes: Chromium 131 rendered the served page and passed 36 of 36 geometry/behaviour checks.

## 1. Suite run against a freshly migrated database file

Command: `npm run test:accounting` (== `node scripts/accounting-suite.mjs`).
The suite deletes `data/suite-accounting.db`, re-runs `src/db/migrate.mjs`, then executes each case.

```
TOTAL 28 · PASS 28 · FAIL 0 · NOT-RUN 0
levels: {"unit":{"pass":4,"fail":0,"not-run":0},"integration":{"pass":23,"fail":0,"not-run":0},"browser":{"pass":1,"fail":0,"not-run":0}}
```

Transcript regenerated at the same run by `scripts/render-transcript.mjs`: `docs/test-transcript.md`
contains 28 `PASS` rows, 0 `FAIL` rows and 0 `SKIP` rows, plus the level table and restart evidence.

## 2. Results file read back from disk

`artifacts/t6-results.json` parsed independently:
`{tests:28, passed:28, failed:0, notRun:0}` with `byLevel` unit 4 / integration 23 / browser 1 pass.
Per-case labels counted from the file: `unit/pass 4`, `integration/pass 23`, `browser/pass 1`.
Zero cases mention "mock" or "end-to-end" anywhere in the results payload.

## 3. Workflow coverage map (all required workflows present)

| workflow | cases | level |
|---|---|---|
| transaction create / edit / void | 3 | integration |
| income + expense calculation | 2 | integration |
| derived account balances | 2 | integration |
| transfers + forced mid-transfer failure atomicity | 2 | integration |
| invoice + payment, duplicate rejection | 5 | integration |
| date-range filtering | 2 | integration |
| report reconciliation | 4 | integration |
| decimal / rounding correctness | 4 | unit |
| demo-data isolation | 1 | integration |
| restart persistence | 2 | integration |

## 4. Restart proof — identical overview totals, no reseeding

`artifacts/t6-results.json → restartEvidence` holds four distinct OS processes over the same file:

| probe | pid | transport | income | expense | net | cash | receivables |
|---|---|---|---|---|---|---|---|
| domainFirst | 46899 | domain module | 1500000 | 400000 | 1100000 | 2100000 | 390000 |
| domainSecond | 46907 | domain module | 1500000 | 400000 | 1100000 | 2100000 | 390000 |
| httpFirst | 46915 | HTTP :ephemeral | 1500000 | 400000 | 1100000 | 2100000 | 390000 |
| httpSecond | 46923 | HTTP :ephemeral | 1500000 | 400000 | 1100000 | 2100000 | 390000 |

Row counts unchanged across the restarts: transactions 6, accounts 2, invoices 3, payments 4.
No seed, migration or write call exists between the probes. The HTTP probes bind ephemeral ports, so the
test cannot collide with a running dev server (verified earlier with a decoy listener on 4191).

## 5. Regression

`npm test` → `tests 57 · pass 57 · fail 0` (51 domain/API assertions + 6 UI-contract regressions in
`tests/ui-contract.test.mjs`).

## 6. Browser level (executed)

Chromium 131 (`puppeteer-core` + `@sparticuz/chromium`, binary shipped inside the npm tarball because the
Chrome CDN is blocked) rendered the served dashboard from the suite database. 36 of 36 checks pass:
no horizontal overflow or clipped text at 390px and 1440px, 1 → 3 metric grid tracks, 44 × 44 minimum tap
rectangles, RTL keyboard order, chart marks bound to the returned series, empty-range states and an
injected error state whose retry recovered. Measurements: `docs/browser-verification.md`.
Nothing in this suite is described as end-to-end: the browser case measures one page.

## 7. Post-t6 re-run (t4 regression)

Re-executed after the dashboard read-surface work and the browser unblock:
`npm test` → `tests 57 · pass 57 · fail 0`; `node scripts/accounting-suite.mjs` →
`TOTAL 28 · PASS 28 · FAIL 0 · NOT-RUN 0` with `byLevel` unit 4 / integration 23 / browser 1 pass,
and `artifacts/t6-results.json` rewritten by that run. Assertions were added (UI contract), none removed.

## 8. Final state of this delivery

Latest executed run: `2026-12-12T07:44:01.685Z` → `2026-12-12T07:44:10.591Z` (suite `accounting-suite`,
database `data/suite-accounting.db` re-created for that run) → `TOTAL 28 · PASS 28 · FAIL 0 · NOT-RUN 0`,
`byLevel` unit 4 / integration 23 / browser 1 pass; restart probes pids 49515 / 49523 / 49531 / 49539,
all returning income 1500000 · expense 400000 · net 1100000 · cash 2100000 · receivables 390000.
Browser evidence: 36 / 36 checks (`artifacts/t4-browser-geometry.json`, `docs/browser-verification.md`).

Regression `npm test` → `tests 57 · pass 57 · fail 0`.

## 9. Latest re-run (2026-12-12, later than §8)

| Item | Value |
|---|---|
| Command | `npm run test:accounting` (`node scripts/accounting-suite.mjs`) |
| Result | `TOTAL 28 · PASS 28 · FAIL 0 · NOT-RUN 0` |
| byLevel | unit 4 · integration 23 · browser 1 |
| Database | `data/suite-accounting.db` (re-created for the run) |
| Artifact | `artifacts/t6-results.json` — `cases with status!=pass: 0` |
| Transcript | `docs/test-transcript.md` (67 lines, regenerated by the suite) |

Restart probes, read back from the artifact: pids 55211 / 55219 (file endpoint) and
55227 / 55235 (HTTP on two ephemeral ports). Every probe reports
income 1500000 · expense 400000 · net 1100000 · cash 2100000 · receivables 390000;
`first==second totals: true` and `http==domain: true`.

Companion gates in the same session: `npm test` 66/66 · `npm run test:write-flow` 28/28
(level `browser`) · `npm run test:browser` 36/36 · `npm run test:demo-isolation` 5/5.

Known limitations: restart evidence comes from four short-lived probe processes, not a
supervised long-running service; Chromium is the only engine exercised; the runtime's
`terminal_exec` / `test_run` / `dev_server_start` are confined to the mission workspace and
cannot reach `/tmp/freepi-workspace`, so every command above ran through the CLI shell.

## 10. Coverage added after the free-text filter defect

Section §9 recorded 28 cases. While strengthening t5's demo isolation check, a real API defect
surfaced: `/api/transactions` read only `query.search`, while the filter bar sends `q`, so a
free-text search silently returned the unfiltered list. It was fixed in `src/api/server.mjs`
(`search: query.q ?? query.search`) and is now locked in two places:

- `tests/api.test.mjs` — *"the free-text filter works under both `q` (UI) and `search`
  (documented)"* (HTTP level).
- this suite — *"free-text search narrows to matches and returns nothing for a miss"*
  (domain level, `integration`): asserts `hit.total === 1`, `hit.items[0].id === created.id`,
  `hit.total < all.total`, and `miss.total === 0`.

Current totals after the addition: `TOTAL 29 · PASS 29 · FAIL 0 · NOT-RUN 0`,
`byLevel` unit 4 / integration 24 / browser 1, `cases with status!=pass: 0`.
Restart probes pids 56681 / 56689 (file) and 56697 / 56705 (HTTP) all identical:
`all identical: true`. `docs/test-transcript.md` regenerated (42 table lines).
`npm test` → 67 pass / 0 fail.

## 11. Cross-check after the t5 empty-state and search fixes

The suite re-ran clean after two sibling changes landed: the API now accepts `q` as an alias of
`search`, and the filter panel gained a `data-scope` attribute. Both are covered here as well —
the suite's own search case asserts the narrowed/empty behaviour at domain level, so a regression
in either the route alias or the predicate fails this suite too.

Final recorded state:

| Item | Value |
|---|---|
| Command | `npm run test:accounting` |
| Result | `TOTAL 29 · PASS 29 · FAIL 0 · NOT-RUN 0` |
| byLevel | unit 4 · integration 24 · browser 1 |
| `cases with status!=pass` | `0` |
| Restart probes | pids 59625 / 59633 (file), 59641 / 59649 (HTTP) — the run that produced the artifact on disk |
| Overview identity | `all identical: true` — 1500000 / 400000 / 1100000 / 2100000 / 390000 |
| Row counts | domain 7/2/3/4 twice; HTTP 7/2 twice |
| Transcript | `docs/test-transcript.md` regenerated by the suite |

Sibling gates: `npm test` 67/67 · `test:write-flow` 30/30 (level `browser`) ·
`test:demo-isolation` 9/9 · `test:browser` 36/36.

Still not covered by this suite, stated plainly: no browser-level journey (one rendered page is
measured, not a multi-page flow), no Firefox/Safari engine, and no authentication on the mutating
routes — that remains the release blocker.

## 12. Re-run confirming the current on-disk artifacts

| Item | Value |
|---|---|
| Command | `npm run test:accounting` (`node scripts/accounting-suite.mjs`) |
| Result | `TOTAL 29 · PASS 29 · FAIL 0 · NOT-RUN 0` |
| byLevel | unit 4 · integration 24 · browser 1 |
| Database | `data/suite-accounting.db`, deleted and re-migrated by the suite (both migrations applied, checksummed) |
| `cases with status!=pass` | `0` |
| Restart probes | pids 64379 / 64387 (file), 64395 / 64403 (HTTP on two distinct ephemeral ports) — the run that produced the artifact on disk |
| Overview identity | income 1500000 · expense 400000 · net 1100000 · cash 2100000 · receivables 390000 — `file restart identical: true`, `http restart identical: true`, `http==file: true` |
| Row counts | domain 7/2/3/4 twice; HTTP 7/2 twice — no reseed |
| Transcript | `docs/test-transcript.md` regenerated by the suite (68 lines) |
| Regression | `npm test` → 67 pass / 0 fail |

Coverage of every workflow the task names, each with a labelled level: money parsing and
rounding (unit), transaction create/edit/void, income and expense totals, derived account
balances, transfers with forced mid-transfer failure leaving no orphan row, invoice and
payment workflows including duplicate rejection at both the application and unique-constraint
level, date-range filtering, free-text search, P&L / cash-flow / outstanding / breakdown
reconciliation against independent SQL, and demo-flagged rows excluded from every metric.
Proof of persistence: four separate processes (two file-level, two HTTP on distinct ephemeral
ports) read the same database and returned byte-identical overview totals.

### Freshness of the database file (how "freshly migrated" is enforced)

`scripts/accounting-suite.mjs` deletes the target file before touching it, so no run can inherit
rows from a previous run:

```js
rmSync(DB_PATH, { force: true });   // line 31
const db = openDb(DB_PATH);          // line 33
migrate(db);                         // line 34
```

Read back after the run: `data/suite-accounting.db` mtime `2026-12-12T08:25:36.397Z`, exactly the
suite start timestamp; `schema_migrations` = `001_init.sql` + `002_seed_settings.sql` with matching
checksums; `PRAGMA integrity_check` → `ok`; `PRAGMA foreign_key_check` → `[]` (no orphan rows).
Rows at that point: 7 transactions / 3 invoices / 4 payments — the fixtures the suite itself built,
which is why the restart probes can assert 7/2/3/4 without reseeding.

### Final on-disk state (this delivery)

- `artifacts/t6-results.json` — `suite accounting-suite`, `database /tmp/freepi-workspace/data/suite-accounting.db`,
  `execution node scripts/accounting-suite.mjs`, `startedAt 2026-12-12T08:25:36.356Z`,
  `finishedAt 2026-12-12T08:25:47.263Z`, `totals {"tests":29,"passed":29,"failed":0,"notRun":0}`,
  `levels present ["unit","integration","browser"]`, `non-pass 0`.
- Restart identity recomputed from that file: `file==file true`, `http==http true`, `http==file true`,
  `rowCounts equal true` — probes 64379 / 64387 (file) and 64395 / 64403 (HTTP).
- `docs/test-transcript.md` — 68 lines, generated by the suite at the end of the run.
- `npm test` — 67 pass / 0 fail.

Nothing in the suite is described as end-to-end; the browser case measures one rendered page.

## 13. Final run of this delivery (artifact and doc now agree)

| Item | Value |
|---|---|
| Command | `npm run test:accounting` (`node scripts/accounting-suite.mjs`) |
| Result | `TOTAL 29 · PASS 29 · FAIL 0 · NOT-RUN 0` |
| byLevel | unit 4 · integration 24 · browser 1 |
| Artifact | `artifacts/t6-results.json`, `startedAt 2026-12-12T08:33:28.974Z`, `finishedAt 2026-12-12T08:33:40.200Z`, `results 29`, `nonPass 0` |
| Restart probes | pids 2038 / 2046 (file), 2054 / 2062 (HTTP on two distinct ephemeral ports) |
| Overview identity | income 1500000 · expense 400000 · net 1100000 · cash 2100000 · receivables 390000 — `file==file true`, `http==http true`, `http==file true` |
| Row counts | 7 transactions / 2 accounts / 3 invoices / 4 payments, identical across both file probes |
| Transcript | `docs/test-transcript.md`, 68 lines, regenerated by the suite |

The probe pids in §12 belong to an earlier run of the same suite; totals, row counts and all 29
verdicts are identical in every run, and §13 is the run whose artifact is on disk now.
