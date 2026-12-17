// tests/analytics.test.mjs — overview, charts and reports reconcile with direct SQL,
// and transfers never enter an income/expense figure.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openDb, migrate } from '../src/db/migrate.mjs';
import {
  createAccount, createCategory, createParty, createTransaction, createTransfer, getAccount,
} from '../src/domain/ledger.mjs';
import { createInvoice, recordPayment } from '../src/domain/invoices.mjs';
import {
  overview, charts, profitAndLoss, cashFlow, incomeExpenseBreakdown, outstandingReport,
  INCOME_EXPENSE_SCOPE,
} from '../src/domain/analytics.mjs';

function freshDb() {
  const dir = mkdtempSync(join(tmpdir(), 'an-'));
  const db = openDb(join(dir, 'test.db'));
  migrate(db);
  return { db, cleanup: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

function fixture(db) {
  const bank = createAccount(db, { name: 'Bank', kind: 'bank', openingBalance: '0' });
  const cash = createAccount(db, { name: 'Cash', kind: 'cash', openingBalance: '0' });
  const sales = createCategory(db, { name: 'Sales', type: 'income' });
  const rent = createCategory(db, { name: 'Rent', type: 'expense' });
  const customer = createParty(db, { name: 'Acme', kind: 'customer' });

  createTransaction(db, { type: 'income', occurredOn: '2026-11-10', accountId: bank.id, categoryId: sales.id, amount: '1,000,000' });
  createTransaction(db, { type: 'expense', occurredOn: '2026-11-20', accountId: bank.id, categoryId: rent.id, amount: '400,000' });
  createTransfer(db, { fromAccountId: bank.id, toAccountId: cash.id, amount: '250,000', occurredOn: '2026-11-25' });
  return { bank, cash, sales, rent, customer };
}

test('overview matches the fixture and independent SQL, with transfers excluded', () => {
  const { db, cleanup } = freshDb();
  try {
    const { bank, cash } = fixture(db);
    const o = overview(db);

    assert.equal(o.income_minor, 1000000);
    assert.equal(o.expense_minor, 400000);
    assert.equal(o.net_profit_minor, 600000);
    assert.equal(o.cash_balance_minor, getAccount(db, bank.id).balance_minor + getAccount(db, cash.id).balance_minor);

    const sqlIncome = db
      .prepare(`SELECT COALESCE(SUM(t.amount_minor),0) AS v FROM transactions t WHERE ${INCOME_EXPENSE_SCOPE} AND t.type='income'`)
      .get().v;
    const sqlExpense = db
      .prepare(`SELECT COALESCE(SUM(t.amount_minor),0) AS v FROM transactions t WHERE ${INCOME_EXPENSE_SCOPE} AND t.type='expense'`)
      .get().v;
    assert.equal(o.income_minor, sqlIncome);
    assert.equal(o.expense_minor, sqlExpense);

    const transferTotal = db.prepare("SELECT COALESCE(SUM(amount_minor),0) AS v FROM transactions WHERE type='transfer'").get().v;
    assert.equal(transferTotal, 250000, 'transfer exists');
    assert.notEqual(o.income_minor, 1000000 + 250000, 'transfer must not be added to income');
  } finally {
    cleanup();
  }
});

test('creating a transaction moves the affected metric by exactly that amount', () => {
  const { db, cleanup } = freshDb();
  try {
    const { bank } = fixture(db);
    const before = overview(db);
    createTransaction(db, { type: 'expense', occurredOn: '2026-11-30', accountId: bank.id, amount: '123,456' });
    const after = overview(db);
    assert.equal(after.expense_minor - before.expense_minor, 123456);
    assert.equal(after.income_minor, before.income_minor);
    assert.equal(after.net_profit_minor, before.net_profit_minor - 123456);
  } finally {
    cleanup();
  }
});

test('chart series carry one point per month, expense distribution sums to total expenses', () => {
  const { db, cleanup } = freshDb();
  try {
    const { bank, rent } = fixture(db);
    createTransaction(db, { type: 'expense', occurredOn: '2026-12-05', accountId: bank.id, categoryId: rent.id, amount: '50,000' });

    const c = charts(db, { from: '2026-11-01', to: '2026-12-31' });
    assert.deepEqual(c.incomeVsExpenses.map((p) => p.month), ['2026-11', '2026-12']);
    assert.equal(c.monthlyCashFlow.length, 2);
    assert.equal(c.profitTrend.length, 2);

    const distTotal = c.expenseDistribution.reduce((a, p) => a + p.amount_minor, 0);
    assert.equal(distTotal, overview(db).expense_minor);

    const transferMonths = db
      .prepare(`SELECT COUNT(*) AS n FROM transactions t WHERE ${INCOME_EXPENSE_SCOPE} AND t.type='transfer'`)
      .get().n;
    assert.equal(transferMonths, 0, 'transfers are structurally outside the income/expense predicate');
  } finally {
    cleanup();
  }
});

test('profit and loss equals independent SQL for the range', () => {
  const { db, cleanup } = freshDb();
  try {
    fixture(db);
    const pl = profitAndLoss(db, { from: '2026-11-01', to: '2026-11-30' });
    const sql = db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN t.type='income' THEN t.amount_minor ELSE 0 END),0) AS inc,
           COALESCE(SUM(CASE WHEN t.type='expense' THEN t.amount_minor ELSE 0 END),0) AS exp
         FROM transactions t WHERE ${INCOME_EXPENSE_SCOPE} AND t.occurred_on BETWEEN ? AND ?`,
      )
      .get('2026-11-01', '2026-11-30');
    assert.equal(pl.total_income_minor, sql.inc);
    assert.equal(pl.total_expenses_minor, sql.exp);
    assert.equal(pl.net_profit_minor, sql.inc - sql.exp);
    assert.equal(pl.net_profit_minor, 600000);

    const empty = profitAndLoss(db, { from: '2027-01-01', to: '2027-01-31' });
    assert.equal(empty.total_income_minor, 0);
    assert.equal(empty.total_expenses_minor, 0);
    assert.deepEqual(empty.income, []);
  } finally {
    cleanup();
  }
});

test('cash flow reports transfers as movements, never as inflow', () => {
  const { db, cleanup } = freshDb();
  try {
    fixture(db);
    const cf = cashFlow(db, { from: '2026-11-01', to: '2026-11-30' });
    const nov = cf.months.find((m) => m.month === '2026-11');
    assert.equal(nov.inflow_minor, 1000000);
    assert.equal(nov.outflow_minor, 400000);
    assert.equal(nov.net_minor, 600000);
    assert.equal(cf.transfers_as_movements.length, 1);
    assert.equal(cf.transfers_as_movements[0].amount_minor, 250000);
    assert.equal(nov.inflow_minor + nov.outflow_minor, 1400000, 'transfer is not folded into the flows');
  } finally {
    cleanup();
  }
});

test('outstanding balances equal invoice totals minus recorded payments', () => {
  const { db, cleanup } = freshDb();
  try {
    const { customer } = fixture(db);
    const inv = createInvoice(db, {
      partyId: customer.id, issueDate: '2026-11-01', dueDate: '2026-11-30', number: 'INV-900',
      lines: [{ description: 'Work', amount: '900,000' }],
    });
    recordPayment(db, inv.id, { amount: '300,000', idempotencyKey: 'k1' });

    const rep = outstandingReport(db);
    assert.equal(rep.receivables_minor, 600000);
    assert.equal(rep.payables_minor, 0);
    const row = rep.by_party.find((p) => p.party_id === customer.id);
    assert.equal(row.invoiced_minor, 900000);
    assert.equal(row.paid_minor, 300000);
    assert.equal(row.outstanding_minor, 600000);

    const o = overview(db);
    assert.equal(o.receivables_minor, 600000);
  } finally {
    cleanup();
  }
});

test('breakdown groups by type and category with counts', () => {
  const { db, cleanup } = freshDb();
  try {
    fixture(db);
    const b = incomeExpenseBreakdown(db, { from: '2026-11-01', to: '2026-11-30' });
    const income = b.items.find((i) => i.type === 'income');
    const expense = b.items.find((i) => i.type === 'expense');
    assert.equal(income.category, 'Sales');
    assert.equal(income.amount_minor, 1000000);
    assert.equal(income.transaction_count, 1);
    assert.equal(expense.category, 'Rent');
    assert.equal(expense.amount_minor, 400000);
  } finally {
    cleanup();
  }
});
