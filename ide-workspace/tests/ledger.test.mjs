// tests/ledger.test.mjs — integration tests of the ledger services against real node:sqlite files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openDb, migrate } from '../src/db/migrate.mjs';
import { DomainError } from '../src/domain/errors.mjs';
import {
  createAccount, listAccounts, getAccount, accountActivity,
  createCategory, listCategories, archiveCategory,
  createParty, listParties,
  createTransaction, getTransaction, updateTransaction, voidTransaction, listTransactions,
  createTransfer, totals, OPERATIONS,
} from '../src/domain/ledger.mjs';

function freshDb() {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-'));
  const db = openDb(join(dir, 'test.db'));
  migrate(db);
  return { db, cleanup: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

const D = '2026-12-01';

function seed(db) {
  const bank = createAccount(db, { name: 'Main bank', kind: 'bank', openingBalance: 0 });
  const cash = createAccount(db, { name: 'Cash', kind: 'cash' });
  const catInc = createCategory(db, { name: 'Sales', type: 'income' });
  const catExp = createCategory(db, { name: 'Rent', type: 'expense' });
  const customer = createParty(db, { name: 'Acme', kind: 'customer' });
  return { bank, cash, catInc, catExp, customer };
}

test('transaction create/read/update keeps creation timestamp and all fields', () => {
  const { db, cleanup } = freshDb();
  try {
    const { bank, catInc, customer } = seed(db);
    const created = createTransaction(db, {
      type: 'income', occurredOn: D, description: 'Invoice 1', categoryId: catInc.id,
      partyId: customer.id, accountId: bank.id, amount: '1,000,000',
    });
    assert.equal(created.amount_minor, 1000000);
    assert.equal(created.status, 'posted');
    assert.ok(created.created_at);

    const read = getTransaction(db, created.id);
    assert.equal(read.description, 'Invoice 1');
    assert.equal(read.legs.length, 1);
    assert.equal(read.legs[0].amount_minor, 1000000);
    assert.equal(read.category.name, 'Sales');

    const updated = updateTransaction(db, created.id, { amount: '1,200,000' });
    assert.equal(updated.amount_minor, 1200000);
    assert.equal(updated.created_at, created.created_at, 'created_at must not change');
    assert.notEqual(updated.updated_at, undefined);
  } finally {
    cleanup();
  }
});

test('void keeps the row and no operation deletes financial data', () => {
  const { db, cleanup } = freshDb();
  try {
    const { bank } = seed(db);
    const tx = createTransaction(db, { type: 'expense', occurredOn: D, accountId: bank.id, amount: '50,000' });
    const voided = voidTransaction(db, tx.id);

    assert.equal(voided.status, 'void');
    const raw = db.prepare('SELECT COUNT(*) AS n FROM transactions WHERE id = ?').get(tx.id).n;
    assert.equal(raw, 1, 'voided row must still exist');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM transaction_legs WHERE transaction_id = ?').get(tx.id).n, 1);

    assert.ok(!OPERATIONS.some((op) => /delete|remove|destroy/i.test(op)), 'no delete operation may be exposed');
    assert.throws(() => updateTransaction(db, tx.id, { amount: '10' }), /voided/i);
  } finally {
    cleanup();
  }
});

test('voided transactions leave income/expense totals', () => {
  const { db, cleanup } = freshDb();
  try {
    const { bank } = seed(db);
    const tx = createTransaction(db, { type: 'income', occurredOn: D, accountId: bank.id, amount: '300,000' });
    assert.equal(totals(db).income_minor, 300000);
    voidTransaction(db, tx.id);
    assert.equal(totals(db).income_minor, 0);
    assert.equal(getAccount(db, bank.id).balance_minor, 0);
  } finally {
    cleanup();
  }
});

test('date range, combined filters and amount-descending sort', () => {
  const { db, cleanup } = freshDb();
  try {
    const { bank, catInc, catExp } = seed(db);
    createTransaction(db, { type: 'income', occurredOn: '2026-11-01', accountId: bank.id, categoryId: catInc.id, amount: '900,000' });
    createTransaction(db, { type: 'expense', occurredOn: '2026-11-02', accountId: bank.id, categoryId: catExp.id, amount: '100,000' });
    createTransaction(db, { type: 'expense', occurredOn: '2026-11-03', accountId: bank.id, categoryId: catExp.id, amount: '400,000', description: 'December rent' });

    const empty = listTransactions(db, { from: '2027-01-01', to: '2027-12-31' });
    assert.equal(empty.total, 0);
    assert.deepEqual(empty.items, []);

    const filtered = listTransactions(db, { type: 'expense', categoryId: catExp.id, from: '2026-11-01', to: '2026-11-30' });
    assert.equal(filtered.total, 2);
    assert.ok(filtered.items.every((r) => r.type === 'expense' && r.category_id === catExp.id));

    const searched = listTransactions(db, { search: 'December' });
    assert.equal(searched.total, 1);

    const sorted = listTransactions(db, { sort: 'amount_desc' });
    const amounts = sorted.items.map((r) => r.amount_minor);
    for (let i = 1; i < amounts.length; i += 1) assert.ok(amounts[i - 1] >= amounts[i], 'must be non-increasing');
  } finally {
    cleanup();
  }
});

test('account balance is derived from postings and equals an independent SQL sum', () => {
  const { db, cleanup } = freshDb();
  try {
    const bank = createAccount(db, { name: 'Main bank', kind: 'bank', openingBalance: '500,000' });
    const catInc = createCategory(db, { name: 'Sales', type: 'income' });
    const catExp = createCategory(db, { name: 'Rent', type: 'expense' });
    createTransaction(db, { type: 'income', occurredOn: D, accountId: bank.id, categoryId: catInc.id, amount: '1,000,000' });
    createTransaction(db, { type: 'expense', occurredOn: D, accountId: bank.id, categoryId: catExp.id, amount: '400,000' });

    const account = getAccount(db, bank.id);
    assert.equal(account.balance_minor, 1100000);

    const sqlSum = db
      .prepare(
        `SELECT a.opening_balance_minor + COALESCE(SUM(l.amount_minor), 0) AS v
         FROM accounts a LEFT JOIN transaction_legs l ON l.account_id = a.id
         LEFT JOIN transactions t ON t.id = l.transaction_id AND t.status = 'posted'
         WHERE a.id = ?`,
      )
      .get(bank.id).v;
    assert.equal(account.balance_minor, sqlSum);

    const activity = accountActivity(db, bank.id);
    assert.equal(activity.length, 2);
    assert.equal(activity.filter((a) => a.amount_minor > 0).length, 1);
    assert.equal(activity.filter((a) => a.amount_minor < 0).length, 1);
  } finally {
    cleanup();
  }
});

test('transfer moves both accounts and never counts as income or expense', () => {
  const { db, cleanup } = freshDb();
  try {
    const a = createAccount(db, { name: 'A', kind: 'bank', openingBalance: '600,000' });
    const b = createAccount(db, { name: 'B', kind: 'cash' });
    const before = totals(db);

    const transfer = createTransfer(db, { fromAccountId: a.id, toAccountId: b.id, amount: '250,000', occurredOn: D });
    assert.equal(transfer.type, 'transfer');

    assert.equal(getAccount(db, a.id).balance_minor, 350000);
    assert.equal(getAccount(db, b.id).balance_minor, 250000);

    const after = totals(db);
    assert.equal(after.income_minor, before.income_minor);
    assert.equal(after.expense_minor, before.expense_minor);
    assert.equal(after.net_minor, before.net_minor);

    const legs = db.prepare('SELECT SUM(amount_minor) AS s FROM transaction_legs WHERE transaction_id = ?').get(transfer.id).s;
    assert.equal(legs, 0, 'transfer legs must net to zero');
  } finally {
    cleanup();
  }
});

test('invalid transfers are rejected without moving money', () => {
  const { db, cleanup } = freshDb();
  try {
    const a = createAccount(db, { name: 'A', kind: 'bank', openingBalance: '600,000' });
    const b = createAccount(db, { name: 'B', kind: 'cash' });

    const beforeCount = db.prepare('SELECT COUNT(*) AS n FROM transaction_legs').get().n;

    assert.throws(
      () => createTransfer(db, { fromAccountId: a.id, toAccountId: a.id, amount: '1000', occurredOn: D }),
      (err) => err instanceof DomainError && err.field === 'toAccountId',
    );
    assert.throws(
      () => createTransfer(db, { fromAccountId: b.id, toAccountId: a.id, amount: '1', occurredOn: D }),
      (err) => err instanceof DomainError && err.code === 'INSUFFICIENT_FUNDS',
    );
    assert.throws(
      () => createTransfer(db, { fromAccountId: a.id, toAccountId: b.id, amount: '999,999', occurredOn: D }),
      (err) => err instanceof DomainError && err.code === 'INSUFFICIENT_FUNDS',
    );

    assert.equal(getAccount(db, a.id).balance_minor, 600000);
    assert.equal(getAccount(db, b.id).balance_minor, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM transaction_legs').get().n, beforeCount);
  } finally {
    cleanup();
  }
});

test('a forced mid-transfer failure leaves no orphan leg or orphan transaction', () => {
  const { db, cleanup } = freshDb();
  try {
    const a = createAccount(db, { name: 'A', kind: 'bank', openingBalance: '600,000' });
    const b = createAccount(db, { name: 'B', kind: 'cash' });

    // Force the second leg insert to fail at the storage layer.
    db.exec(`CREATE TRIGGER fail_second_leg BEFORE INSERT ON transaction_legs
             WHEN NEW.amount_minor > 0 AND NEW.account_id = ${b.id}
             BEGIN SELECT RAISE(ABORT, 'forced failure'); END;`);

    assert.throws(
      () => createTransfer(db, { fromAccountId: a.id, toAccountId: b.id, amount: '250,000', occurredOn: D }),
      /forced failure/,
    );
    db.exec('DROP TRIGGER fail_second_leg');

    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE type='transfer'").get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM transaction_legs').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM transfers').get().n, 0);
    assert.equal(getAccount(db, a.id).balance_minor, 600000);
    assert.equal(getAccount(db, b.id).balance_minor, 0);
  } finally {
    cleanup();
  }
});

test('invalid financial input is rejected with a field error and inserts nothing', () => {
  const { db, cleanup } = freshDb();
  try {
    const { bank } = seed(db);
    const before = db.prepare('SELECT COUNT(*) AS n FROM transactions').get().n;

    assert.throws(
      () => createTransaction(db, { type: 'income', occurredOn: D, accountId: bank.id, amount: '0' }),
      (e) => e instanceof DomainError && e.field === 'amount',
    );
    assert.throws(
      () => createTransaction(db, { type: 'income', occurredOn: D, accountId: bank.id, amount: 'abc' }),
      (e) => e instanceof DomainError && e.field === 'amount' && e.code === 'INVALID_AMOUNT',
    );
    assert.throws(
      () => createTransaction(db, { type: 'income', occurredOn: D, amount: '1000' }),
      (e) => e instanceof DomainError && e.field === 'accountId',
    );
    assert.throws(
      () => createTransaction(db, { type: 'income', occurredOn: '12/01/2026', accountId: bank.id, amount: '1000' }),
      (e) => e instanceof DomainError && e.field === 'occurredOn',
    );

    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM transactions').get().n, before);
  } finally {
    cleanup();
  }
});

test('categories and parties are referenced by id; archiving keeps history readable', () => {
  const { db, cleanup } = freshDb();
  try {
    const { bank, catInc, customer } = seed(db);
    const tx = createTransaction(db, {
      type: 'income', occurredOn: D, accountId: bank.id, categoryId: catInc.id, partyId: customer.id, amount: '10,000',
    });
    assert.equal(getTransaction(db, tx.id).category_id, catInc.id);
    assert.equal(getTransaction(db, tx.id).party_id, customer.id);

    archiveCategory(db, catInc.id);
    const selectable = listCategories(db, { activeOnly: true }).map((c) => c.id);
    assert.ok(!selectable.includes(catInc.id), 'archived category must not be selectable');
    assert.equal(getTransaction(db, tx.id).category.name, 'Sales', 'existing reference still renders its name');

    assert.throws(
      () => createTransaction(db, { type: 'income', occurredOn: D, accountId: bank.id, categoryId: 99999, amount: '1000' }),
      (e) => e instanceof DomainError && e.code === 'UNKNOWN_CATEGORY',
    );
    assert.equal(listParties(db, { kind: 'customer' }).length, 1);
  } finally {
    cleanup();
  }
});

test('create, update and void append three ordered audit entries for that record', () => {
  const { db, cleanup } = freshDb();
  try {
    const { bank } = seed(db);
    const tx = createTransaction(db, { type: 'expense', occurredOn: D, accountId: bank.id, amount: '20,000' });
    updateTransaction(db, tx.id, { amount: '25,000' });
    voidTransaction(db, tx.id);

    const rows = db
      .prepare("SELECT action, occurred_at FROM audit_log WHERE entity='transaction' AND entity_id=? ORDER BY id")
      .all(tx.id);
    assert.deepEqual(rows.map((r) => r.action), ['create', 'update', 'void']);
    assert.ok(rows.every((r) => typeof r.occurred_at === 'string' && r.occurred_at.length >= 20));
    for (let i = 1; i < rows.length; i += 1) {
      assert.ok(rows[i - 1].occurred_at <= rows[i].occurred_at, 'audit timestamps must be monotonic');
    }
  } finally {
    cleanup();
  }
});
