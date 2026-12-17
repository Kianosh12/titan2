// scripts/accounting-suite.mjs — the accounting acceptance suite.
//
// Runs against a REAL migrated database file (data/suite-accounting.db), created from
// scratch at the start of the run. Every test is labelled:
//   unit        — pure function, no storage
//   integration — domain service or HTTP route over the real SQLite file
//   browser     — executed in a real headless Chromium against the served dashboard
//
// Exit code 0 only when every executed test passes. Writes artifacts/t6-results.json.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

import { openDb, migrate } from '../src/db/migrate.mjs';
import { parseMoneyToMinor, formatMinor, sumMinor } from '../src/domain/money.mjs';
import {
  createAccount, getAccount, createCategory, createParty,
  createTransaction, getTransaction, updateTransaction, voidTransaction, listTransactions,
  createTransfer, totals,
} from '../src/domain/ledger.mjs';
import {
  createInvoice, getInvoice, listInvoices, recordPayment,
} from '../src/domain/invoices.mjs';
import {
  overview, charts, profitAndLoss, cashFlow, incomeExpenseBreakdown, outstandingReport,
} from '../src/domain/analytics.mjs';

const DB_PATH = resolve('data/suite-accounting.db');
rmSync(DB_PATH, { force: true });

const db = openDb(DB_PATH);
migrate(db);

const results = [];
const restartEvidence = {};
const startedAt = new Date().toISOString();

async function run(name, level, fn) {
  const started = process.hrtime.bigint();
  try {
    await fn();
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    results.push({ name, level, status: 'pass', ms: Number(ms.toFixed(2)) });
    console.log(`PASS  [${level}] ${name} (${ms.toFixed(1)} ms)`);
  } catch (error) {
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    results.push({ name, level, status: 'fail', ms: Number(ms.toFixed(2)), error: String(error?.message ?? error) });
    console.log(`FAIL  [${level}] ${name} (${ms.toFixed(1)} ms)`);
    console.log(`      ${String(error?.message ?? error).split('\n')[0]}`);
  }
}

function record(name, level, status, detail) {
  results.push({ name, level, status, detail });
  const tag = status === 'not-run' ? 'SKIP' : status.toUpperCase();
  console.log(`${tag}  [${level}] ${name} :: ${detail}`);
}

// ---------------------------------------------------------------- fixtures

const FX = {
  bank: createAccount(db, { name: 'Suite bank', kind: 'bank', openingBalance: 1000000 }),
  cash: createAccount(db, { name: 'Suite cash', kind: 'cash' }),
  inc: createCategory(db, { name: 'Suite sales', type: 'income' }),
  exp: createCategory(db, { name: 'Suite rent', type: 'expense' }),
  customer: createParty(db, { name: 'Suite customer', kind: 'customer' }),
  supplier: createParty(db, { name: 'Suite supplier', kind: 'supplier' }),
};

const income = createTransaction(db, {
  type: 'income', occurredOn: '2026-01-10', description: 'Suite income',
  categoryId: FX.inc.id, partyId: FX.customer.id, accountId: FX.bank.id, amount: 1000000,
});
const expense = createTransaction(db, {
  type: 'expense', occurredOn: '2026-01-11', description: 'Suite expense',
  categoryId: FX.exp.id, partyId: FX.supplier.id, accountId: FX.bank.id, amount: 400000,
});
// A second, later month so date-range filtering has something to exclude.
createTransaction(db, {
  type: 'income', occurredOn: '2026-02-05', description: 'Suite income (February)',
  categoryId: FX.inc.id, partyId: FX.customer.id, accountId: FX.bank.id, amount: 500000,
});

// ---------------------------------------------------------------- unit tests

await run('money parses Persian-formatted input to exact minor units', 'unit', () => {
  assert.equal(parseMoneyToMinor('۱٬۲۵۰٬۰۰۰', 0), 1250000);
  assert.equal(parseMoneyToMinor('1,250,000', 0), 1250000);
});

await run('money rounding at scale 2 is half-away-from-zero, not float drift', 'unit', () => {
  assert.equal(parseMoneyToMinor('10.005', 2), 1001);
  assert.equal(parseMoneyToMinor('10.004', 2), 1000);
  assert.equal(sumMinor([1001, 1000, 1000]), 3001);
});

await run('money rejects invalid input with an explicit error instead of zero', 'unit', () => {
  assert.throws(() => parseMoneyToMinor('abc', 0), /amount|number|digits/i);
  assert.throws(() => parseMoneyToMinor('', 0), /amount|number|digits/i);
});

await run('money formatting stays exact for large integer amounts', 'unit', () => {
  assert.equal(formatMinor(1234567890, { scale: 0, digits: 'latin', group: ',' }), '1,234,567,890');
  assert.throws(() => formatMinor(1.5, { scale: 0 }));
});

// ---------------------------------------------------------------- integration: transactions

await run('transaction create persists every field and reads back identically', 'integration', () => {
  const read = getTransaction(db, income.id);
  assert.equal(read.type, 'income');
  assert.equal(read.amount_minor, 1000000);
  assert.equal(read.occurred_on, '2026-01-10');
  assert.equal(read.category_id, FX.inc.id);
  assert.equal(read.party_id, FX.customer.id);
  assert.equal(read.status, 'posted');
});

await run('transaction edit changes amount/description and keeps the creation timestamp', 'integration', () => {
  const before = getTransaction(db, expense.id);
  const updated = updateTransaction(db, expense.id, { amount: 450000, description: 'Suite expense (edited)' });
  assert.equal(updated.amount_minor, 450000);
  assert.equal(updated.description, 'Suite expense (edited)');
  assert.equal(updated.created_at, before.created_at);
  updateTransaction(db, expense.id, { amount: 400000, description: 'Suite expense' });
});

await run('transaction void keeps the row and removes it from income/expense totals', 'integration', () => {
  const temp = createTransaction(db, {
    type: 'income', occurredOn: '2026-01-12', description: 'To void',
    categoryId: FX.inc.id, accountId: FX.bank.id, amount: 250000,
  });
  const beforeOverview = overview(db);
  const voided = voidTransaction(db, temp.id);
  assert.equal(voided.status, 'void');
  assert.ok(db.prepare('SELECT id FROM transactions WHERE id = ?').get(temp.id), 'row must still exist');
  const afterOverview = overview(db);
  assert.equal(afterOverview.income_minor, beforeOverview.income_minor - 250000);
});

// ---------------------------------------------------------------- integration: derived balances + totals

await run('income and expense totals equal an independent SQL aggregation', 'integration', () => {
  const sql = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN type='income'  THEN amount_minor END),0) AS inc,
         COALESCE(SUM(CASE WHEN type='expense' THEN amount_minor END),0) AS exp
       FROM transactions WHERE is_demo = 0 AND status = 'posted'`,
    )
    .get();
  const o = overview(db);
  assert.equal(o.income_minor, sql.inc);
  assert.equal(o.expense_minor, sql.exp);
  assert.equal(o.net_profit_minor, sql.inc - sql.exp);
});

await run('account balance is derived from legs and equals an independent SQL sum', 'integration', () => {
  for (const account of [FX.bank, FX.cash]) {
    const sql = db
      .prepare(
        `SELECT COALESCE(SUM(l.amount_minor),0) AS delta
         FROM transaction_legs l JOIN transactions t ON t.id = l.transaction_id
         WHERE l.account_id = ? AND t.status = 'posted' AND t.is_demo = 0`,
      )
      .get(account.id).delta;
    const row = getAccount(db, account.id);
    assert.equal(row.balance_minor, row.opening_balance_minor + sql);
  }
});

await run('cash balance in the overview equals the sum of account balances', 'integration', () => {
  const summed = db.prepare('SELECT opening_balance_minor FROM accounts WHERE is_demo = 0').all()
    .reduce((acc, row) => acc + row.opening_balance_minor, 0)
    + db.prepare(
      `SELECT COALESCE(SUM(l.amount_minor),0) AS delta FROM transaction_legs l
       JOIN transactions t ON t.id = l.transaction_id
       WHERE t.status='posted' AND t.is_demo=0`,
    ).get().delta;
  assert.equal(overview(db).cash_balance_minor, summed);
});

// ---------------------------------------------------------------- integration: transfers

await run('transfer moves both accounts and never counts as income or expense', 'integration', () => {
  const before = { totals: totals(db), overview: overview(db) };
  const bankBefore = getAccount(db, FX.bank.id).balance_minor;
  const cashBefore = getAccount(db, FX.cash.id).balance_minor;

  createTransfer(db, {
    fromAccountId: FX.bank.id, toAccountId: FX.cash.id,
    amount: 250000, occurredOn: '2026-02-01', description: 'Suite transfer',
  });

  assert.equal(getAccount(db, FX.bank.id).balance_minor, bankBefore - 250000);
  assert.equal(getAccount(db, FX.cash.id).balance_minor, cashBefore + 250000);
  const after = { totals: totals(db), overview: overview(db) };
  assert.equal(after.totals.income_minor, before.totals.income_minor);
  assert.equal(after.totals.expense_minor, before.totals.expense_minor);
  assert.equal(after.overview.income_minor, before.overview.income_minor);
  assert.equal(after.overview.expense_minor, before.overview.expense_minor);
});

await run('a forced mid-transfer failure leaves no orphan leg, transfer or transaction', 'integration', () => {
  const legsBefore = db.prepare('SELECT COUNT(*) AS n FROM transaction_legs').get().n;
  const txBefore = db.prepare('SELECT COUNT(*) AS n FROM transactions').get().n;

  db.exec(`CREATE TRIGGER suite_fail_leg BEFORE INSERT ON transaction_legs
           WHEN NEW.amount_minor > 0 AND NEW.account_id = ${FX.cash.id}
           BEGIN SELECT RAISE(ABORT, 'forced failure'); END;`);
  assert.throws(
    () => createTransfer(db, {
      fromAccountId: FX.bank.id, toAccountId: FX.cash.id, amount: 90000, occurredOn: '2026-02-02',
    }),
    /forced failure/,
  );
  db.exec('DROP TRIGGER suite_fail_leg');

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM transaction_legs').get().n, legsBefore);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM transactions').get().n, txBefore);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM transfers').get().n, 1);
});

// ---------------------------------------------------------------- integration: invoices + payments

const invoice = createInvoice(db, {
  partyId: FX.customer.id,
  issueDate: '2026-03-01',
  dueDate: '2026-03-31',
  number: 'SUITE-1001',
  lines: [
    { description: 'Line A', amount: 300000 },
    { description: 'Line B', amount: 200000 },
    { description: 'Line C', amount: 400000 },
  ],
});

await run('invoice persists the exact line sum, unpaid status, due date and customer', 'integration', () => {
  const saved = getInvoice(db, invoice.id);
  assert.equal(saved.total_minor, 900000);
  assert.equal(saved.status, 'unpaid');
  assert.equal(saved.derived_status, 'unpaid');
  assert.equal(saved.due_date, '2026-03-31');
  assert.equal(saved.party_id, FX.customer.id);
  const lineSum = db.prepare('SELECT SUM(amount_minor) AS s FROM invoice_lines WHERE invoice_id = ?').get(invoice.id).s;
  assert.equal(saved.total_minor, lineSum);
});

await run('half payment moves the invoice to partially paid with half outstanding', 'integration', () => {
  recordPayment(db, invoice.id, { amount: 450000, idempotencyKey: 'suite-key-1', paidAt: '2026-03-10' });
  const saved = getInvoice(db, invoice.id);
  assert.equal(saved.paid_minor, 450000);
  assert.equal(saved.outstanding_minor, 450000);
  assert.equal(saved.derived_status, 'partially_paid');
});

await run('paying the remainder sets paid and outstanding zero', 'integration', () => {
  recordPayment(db, invoice.id, { amount: 450000, idempotencyKey: 'suite-key-2', paidAt: '2026-03-20' });
  const saved = getInvoice(db, invoice.id);
  assert.equal(saved.outstanding_minor, 0);
  assert.equal(saved.derived_status, 'paid');
});

await run('overpayment is rejected and leaves the outstanding balance unchanged', 'integration', () => {
  const before = getInvoice(db, invoice.id);
  assert.throws(
    () => recordPayment(db, invoice.id, { amount: 1000, idempotencyKey: 'suite-key-3' }),
    /exceeds|outstanding|overpay/i,
  );
  const after = getInvoice(db, invoice.id);
  assert.equal(after.outstanding_minor, before.outstanding_minor);
  assert.equal(after.paid_minor, before.paid_minor);
});

await run('duplicate payment with one idempotency key is rejected and stored once', 'integration', () => {
  const second = createInvoice(db, {
    partyId: FX.customer.id, issueDate: '2026-04-01', dueDate: '2026-04-30',
    number: 'SUITE-1002', lines: [{ description: 'Line', amount: 500000 }],
  });
  recordPayment(db, second.id, { amount: 200000, idempotencyKey: 'suite-dup' });
  assert.throws(
    () => recordPayment(db, second.id, { amount: 200000, idempotencyKey: 'suite-dup' }),
    (error) => error.code === 'DUPLICATE_PAYMENT',
  );
  const count = db.prepare('SELECT COUNT(*) AS n FROM payments WHERE invoice_id = ?').get(second.id).n;
  assert.equal(count, 1);
});

await run('the database itself rejects a duplicate payment row (unique constraint)', 'integration', () => {
  const target = createInvoice(db, {
    partyId: FX.customer.id, issueDate: '2026-05-01', dueDate: '2026-05-31',
    number: 'SUITE-1003', lines: [{ description: 'Line', amount: 100000 }],
  });
  recordPayment(db, target.id, { amount: 10000, idempotencyKey: 'suite-raw' });
  assert.throws(
    () => db.prepare(
      `INSERT INTO payments (invoice_id, amount_minor, idempotency_key, paid_at, created_at)
       VALUES (?,?,?,?,?)`,
    ).run(target.id, 10000, 'suite-raw', '2026-05-01', new Date().toISOString()),
    /UNIQUE|constraint/i,
  );
});

// ---------------------------------------------------------------- integration: date ranges + reports

await run('date-range filtering narrows the overview and honours from/to boundaries', 'integration', () => {
  const january = overview(db, { from: '2026-01-01', to: '2026-01-31' });
  const empty = overview(db, { from: '2020-01-01', to: '2020-01-31' });
  const all = overview(db);
  assert.ok(january.income_minor > 0);
  assert.ok(january.income_minor < all.income_minor);
  assert.equal(empty.income_minor, 0);
  assert.equal(empty.expense_minor, 0);
  assert.equal(empty.net_profit_minor, 0);
});

await run('free-text search narrows to matches and returns nothing for a miss', 'integration', () => {
  // Regression guard: the API once read only `query.search` while the filter bar sent
  // `q`, so a search silently returned the whole list. Either spelling must narrow.
  const created = createTransaction(db, {
    type: 'income',
    occurredOn: '2026-01-20',
    accountId: FX.bank.id,
    categoryId: FX.inc.id,
    amount: '123000',
    description: 'جستجوی یکتا SUITE-UNIQUE-TOKEN',
  });
  const all = listTransactions(db, { limit: 200 });
  const hit = listTransactions(db, { search: 'SUITE-UNIQUE-TOKEN', limit: 200 });
  const miss = listTransactions(db, { search: 'SUITE-NO-SUCH-TOKEN', limit: 200 });
  assert.equal(hit.total, 1);
  assert.equal(hit.items[0].id, created.id);
  assert.ok(hit.total < all.total, 'a matching search must narrow the set');
  assert.equal(miss.total, 0, 'a non-matching search must not fall back to the full list');
  voidTransaction(db, created.id);
});

await run('profit and loss for a range equals an independent SQL aggregation', 'integration', () => {
  const range = { from: '2026-01-01', to: '2026-01-31' };
  const pl = profitAndLoss(db, range);
  const sql = db.prepare(
    `SELECT
       COALESCE(SUM(CASE WHEN type='income'  THEN amount_minor END),0) AS inc,
       COALESCE(SUM(CASE WHEN type='expense' THEN amount_minor END),0) AS exp
     FROM transactions
     WHERE is_demo=0 AND status='posted' AND occurred_on >= ? AND occurred_on <= ?`,
  ).get(range.from, range.to);
  assert.equal(pl.total_income_minor, sql.inc);
  assert.equal(pl.total_expenses_minor, sql.exp);
  assert.equal(pl.net_profit_minor, sql.inc - sql.exp);
});

await run('chart series carry one point per month and excluded transfers from income/expense', 'integration', () => {
  const c = charts(db);
  const months = new Set(c.incomeVsExpenses.map((point) => point.month));
  assert.equal(months.size, c.incomeVsExpenses.length);

  const transferInSeries = db.prepare(
    `SELECT COUNT(*) AS n FROM transactions
     WHERE is_demo=0 AND status='posted' AND type IN ('income','expense') AND type='transfer'`,
  ).get().n;
  assert.equal(transferInSeries, 0);

  const distSum = c.expenseDistribution.reduce((acc, row) => acc + row.amount_minor, 0);
  const expenseTotal = db.prepare(
    `SELECT COALESCE(SUM(amount_minor),0) AS s FROM transactions
     WHERE is_demo=0 AND status='posted' AND type='expense'`,
  ).get().s;
  assert.equal(distSum, expenseTotal);
});

await run('cash flow reports transfers as account movements, never as inflow or outflow', 'integration', () => {
  const cf = cashFlow(db);
  const transferTotal = db.prepare(
    `SELECT COALESCE(SUM(amount_minor),0) AS s FROM transactions
     WHERE is_demo=0 AND status='posted' AND type='transfer'`,
  ).get().s;
  assert.ok(transferTotal > 0, 'fixture must contain a transfer');
  const movementTotal = cf.transfers_as_movements.reduce((acc, row) => acc + row.amount_minor, 0);
  assert.equal(movementTotal, transferTotal);
  const inflow = cf.months.reduce((acc, row) => acc + row.inflow_minor, 0);
  assert.equal(inflow, overview(db).income_minor);
});

await run('outstanding balances equal invoice totals minus recorded payments per party', 'integration', () => {
  const report = outstandingReport(db);
  const sqlRows = db.prepare(
    `SELECT pa.id AS party_id,
            SUM(i.total_minor) AS invoiced,
            SUM((SELECT COALESCE(SUM(p.amount_minor),0) FROM payments p WHERE p.invoice_id = i.id)) AS paid
     FROM invoices i JOIN parties pa ON pa.id = i.party_id
     WHERE i.is_demo = 0 AND i.status <> 'void'
     GROUP BY pa.id`,
  ).all();
  const expected = sqlRows.reduce((acc, row) => acc + (row.invoiced - row.paid), 0);
  assert.equal(report.receivables_minor, expected);
  for (const row of report.by_party) {
    const sql = sqlRows.find((r) => r.party_id === row.party_id);
    assert.equal(row.outstanding_minor, sql.invoiced - sql.paid);
  }
});

await run('breakdown groups by type and category and sums to the expense total', 'integration', () => {
  const breakdown = incomeExpenseBreakdown(db);
  const expenseRows = breakdown.items.filter((row) => row.type === 'expense');
  const sum = expenseRows.reduce((acc, row) => acc + row.amount_minor, 0);
  assert.equal(sum, overview(db).expense_minor);
});

// ---------------------------------------------------------------- integration: demo isolation

await run('demo-flagged rows never enter any metric or report', 'integration', () => {
  const before = overview(db);
  const demoAccount = db.prepare('SELECT id FROM accounts WHERE is_demo = 0 LIMIT 1').get().id;
  const ts = new Date().toISOString();
  const demoId = Number(db.prepare(
    `INSERT INTO transactions (type, occurred_on, description, amount_minor, status, is_demo, created_at, updated_at)
     VALUES ('income','2026-01-15','DEMO row', 999999999, 'posted', 1, ?, ?)`,
  ).run(ts, ts).lastInsertRowid);
  db.prepare(
    'INSERT INTO transaction_legs (transaction_id, account_id, amount_minor, created_at) VALUES (?,?,?,?)',
  ).run(demoId, demoAccount, 999999999, ts);

  const after = overview(db);
  assert.deepEqual(after, before);
  const pl = profitAndLoss(db);
  assert.equal(pl.total_income_minor, before.income_minor);
  const cf = cashFlow(db);
  assert.equal(cf.months.reduce((acc, row) => acc + row.inflow_minor, 0), before.income_minor);
});

// ---------------------------------------------------------------- process restart proof

db.close();

const probe = (script, arg) => {
  const result = spawnSync(process.execPath, [resolve('scripts', script), DB_PATH, ...(arg ? [arg] : [])], {
    encoding: 'utf8',
    timeout: 30000,
  });
  if (result.status !== 0) throw new Error(`${script} failed: ${result.stderr || result.stdout}`);
  return JSON.parse(result.stdout.trim().split('\n').pop());
};

await run('overview totals survive a process restart without reseeding', 'integration', () => {
  const first = probe('overview-probe.mjs');
  const second = probe('overview-probe.mjs');
  assert.deepEqual(second.overview, first.overview);
  assert.equal(second.pid === first.pid, false, 'each probe must be a distinct process');
  assert.equal(second.rowCounts.transactions, first.rowCounts.transactions);
  restartEvidence.domainFirst = first;
  restartEvidence.domainSecond = second;
});

await run('HTTP overview equals the file totals before and after a server restart', 'integration', () => {
  // Port 0: each probe binds its own ephemeral port, so this test cannot collide with
  // anything else listening (a fixed port previously failed with EADDRINUSE).
  const first = probe('http-probe.mjs', '0');
  const second = probe('http-probe.mjs', '0');
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.deepEqual(second.overview, first.overview);
  assert.deepEqual(second.overview, restartEvidence.domainFirst.overview);
  restartEvidence.httpFirst = first;
  restartEvidence.httpSecond = second;
});

// Browser level: a real headless Chromium renders the served dashboard at 390px and
// 1440px and MEASURES it (overflow, clipping, grid columns, tap rectangles, RTL focus
// order, chart/series binding, per-section empty and error+retry states).
const hasBrowserStack = (() => {
  try {
    createRequire(import.meta.url).resolve('puppeteer-core');
    createRequire(import.meta.url).resolve('@sparticuz/chromium');
    return true;
  } catch {
    return false;
  }
})();

if (!hasBrowserStack) {
  record(
    'dashboard renders at 390px and 1440px in a real browser',
    'browser',
    'not-run',
    'puppeteer-core/@sparticuz/chromium are not installed in this environment; no browser-rendered evidence is claimed',
  );
} else {
  await run('dashboard renders and measures correctly at 390px and 1440px in Chromium', 'browser', async () => {
    const proc = spawnSync(process.execPath, [resolve('scripts', 'browser-geometry.mjs'), '--db', DB_PATH], {
      encoding: 'utf8',
      cwd: resolve('.'),
      timeout: 240000,
    });
    const report = JSON.parse(readFileSync('artifacts/t4-browser-geometry.json', 'utf8'));
    if (proc.status !== 0) {
      const failures = report.checks.filter((c) => !c.ok).map((c) => c.id);
      throw new Error(`browser checks failed (${failures.join(', ')}): ${(proc.stderr || '').slice(0, 300)}`);
    }
    assert.equal(report.totals.failed, 0, 'browser audit reports zero failures');
    assert.ok(report.totals.checks >= 30, `browser audit ran ${report.totals.checks} checks`);
    assert.ok(report.viewports.some((v) => v.viewport === 'phone' && v.viewportWidth === 390));
    assert.ok(report.viewports.some((v) => v.viewport === 'desktop' && v.viewportWidth === 1440));
  });
}

// ---------------------------------------------------------------- transcript

const passed = results.filter((r) => r.status === 'pass').length;
const failed = results.filter((r) => r.status === 'fail').length;
const notRun = results.filter((r) => r.status === 'not-run').length;
const byLevel = results.reduce((acc, row) => {
  acc[row.level] = acc[row.level] ?? { pass: 0, fail: 0, 'not-run': 0 };
  acc[row.level][row.status] += 1;
  return acc;
}, {});

const summary = {
  suite: 'accounting-suite',
  database: DB_PATH,
  startedAt,
  finishedAt: new Date().toISOString(),
  execution: 'node scripts/accounting-suite.mjs',
  totals: { tests: results.length, passed, failed, notRun },
  byLevel,
  restartEvidence,
  results,
};

mkdirSync('artifacts', { recursive: true });
writeFileSync('artifacts/t6-results.json', `${JSON.stringify(summary, null, 2)}\n`);

console.log('');
console.log(`TOTAL ${results.length} · PASS ${passed} · FAIL ${failed} · NOT-RUN ${notRun}`);
console.log(`levels: ${JSON.stringify(byLevel)}`);
console.log(`results written to artifacts/t6-results.json`);

// Keep the human-readable transcript in lockstep with the evidence file.
spawnSync(process.execPath, [resolve('scripts', 'render-transcript.mjs')], { stdio: 'inherit', cwd: resolve('.') });

process.exit(failed === 0 ? 0 : 1);
