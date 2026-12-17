// tests/schema.test.mjs — integration tests against a real migrated node:sqlite database file.
// Proves: integer column affinity for money, integer read-back, payment idempotency constraint,
// derived-balance availability, and the configurable currency setting.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openDb, migrate } from '../src/db/migrate.mjs';
import { getCurrency, setCurrency } from '../src/domain/settings.mjs';
import { formatMinor } from '../src/domain/money.mjs';

const MONETARY_COLUMNS = {
  accounts: ['opening_balance_minor'],
  transactions: ['amount_minor'],
  transaction_legs: ['amount_minor'],
  transfers: ['amount_minor'],
  invoices: ['total_minor'],
  invoice_lines: ['amount_minor'],
  payments: ['amount_minor'],
};

function freshDb() {
  const dir = mkdtempSync(join(tmpdir(), 'acct-'));
  const path = join(dir, 'test.db');
  const db = openDb(path);
  migrate(db);
  return { db, path, dir, cleanup: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

const NOW = '2026-12-12T00:00:00.000Z';

function seedParty(db, name = 'Acme') {
  return Number(
    db
      .prepare("INSERT INTO parties (name, kind, created_at, updated_at) VALUES (?, 'customer', ?, ?)")
      .run(name, NOW, NOW).lastInsertRowid,
  );
}

test('migrations apply in order and are idempotent', () => {
  const { db, cleanup } = freshDb();
  try {
    const names = db.prepare('SELECT name FROM schema_migrations ORDER BY name').all().map((r) => r.name);
    assert.deepEqual(names, ['001_init.sql', '002_seed_settings.sql', '003_auth.sql']);
    const second = migrate(db);
    assert.deepEqual(second.applied, []);
    assert.equal(second.skipped.length, 3);
  } finally {
    cleanup();
  }
});

test('every monetary column is declared INTEGER and reads back as an integer', () => {
  const { db, cleanup } = freshDb();
  try {
    for (const [table, columns] of Object.entries(MONETARY_COLUMNS)) {
      const info = db.prepare(`PRAGMA table_info(${table})`).all();
      assert.ok(info.length > 0, `${table} exists`);
      for (const col of columns) {
        const found = info.find((c) => c.name === col);
        assert.ok(found, `${table}.${col} exists`);
        assert.equal(String(found.type).toUpperCase(), 'INTEGER', `${table}.${col} is INTEGER`);
      }
    }

    const accountId = Number(
      db
        .prepare(
          `INSERT INTO accounts (name, kind, currency_code, currency_scale, opening_balance_minor, created_at, updated_at)
           VALUES ('Main bank','bank','IRT',0,500000,?,?)`,
        )
        .run(NOW, NOW).lastInsertRowid,
    );
    const row = db.prepare('SELECT opening_balance_minor FROM accounts WHERE id = ?').get(accountId);
    assert.equal(typeof row.opening_balance_minor, 'number');
    assert.equal(Number.isInteger(row.opening_balance_minor), true);
    assert.equal(row.opening_balance_minor, 500000);
  } finally {
    cleanup();
  }
});

test('schema rejects non-positive magnitudes and same-account transfers', () => {
  const { db, cleanup } = freshDb();
  try {
    assert.throws(
      () =>
        db
          .prepare(
            "INSERT INTO transactions (type, occurred_on, amount_minor, created_at, updated_at) VALUES ('income','2026-12-01',-5,?,?)",
          )
          .run(NOW, NOW),
      /CHECK constraint failed/,
    );
    const acc = Number(
      db
        .prepare(
          `INSERT INTO accounts (name, kind, currency_code, currency_scale, created_at, updated_at)
           VALUES ('Cash','cash','IRT',0,?,?)`,
        )
        .run(NOW, NOW).lastInsertRowid,
    );
    const tx = Number(
      db
        .prepare(
          "INSERT INTO transactions (type, occurred_on, amount_minor, created_at, updated_at) VALUES ('transfer','2026-12-01',1000,?,?)",
        )
        .run(NOW, NOW).lastInsertRowid,
    );
    assert.throws(
      () =>
        db
          .prepare('INSERT INTO transfers (transaction_id, from_account_id, to_account_id, amount_minor, created_at) VALUES (?,?,?,?,?)')
          .run(tx, acc, acc, 1000, NOW),
      /CHECK constraint failed/,
    );
  } finally {
    cleanup();
  }
});

test('duplicate payment is rejected by the database, not only by application code', () => {
  const { db, cleanup } = freshDb();
  try {
    const partyId = seedParty(db);
    const invoiceId = Number(
      db
        .prepare(
          `INSERT INTO invoices (number, party_id, issue_date, due_date, total_minor, created_at, updated_at)
           VALUES ('INV-1', ?, '2026-12-01','2026-12-31',250000,?,?)`,
        )
        .run(partyId, NOW, NOW).lastInsertRowid,
    );
    const ins = db.prepare(
      'INSERT INTO payments (invoice_id, amount_minor, idempotency_key, paid_at, created_at) VALUES (?,?,?,?,?)',
    );
    ins.run(invoiceId, 250000, 'key-1', NOW, NOW);
    assert.throws(() => ins.run(invoiceId, 250000, 'key-1', NOW, NOW), /UNIQUE constraint failed/);
    const count = db.prepare('SELECT COUNT(*) AS n FROM payments WHERE invoice_id = ?').get(invoiceId).n;
    assert.equal(count, 1);
    const paid = db.prepare('SELECT SUM(amount_minor) AS s FROM payments WHERE invoice_id = ?').get(invoiceId).s;
    assert.equal(paid, 250000);
  } finally {
    cleanup();
  }
});

test('currency setting is configurable while stored minor units are unchanged', () => {
  const { db, cleanup } = freshDb();
  try {
    assert.deepEqual(getCurrency(db), { code: 'IRT', scale: 0 });

    const accountId = Number(
      db
        .prepare(
          `INSERT INTO accounts (name, kind, currency_code, currency_scale, opening_balance_minor, created_at, updated_at)
           VALUES ('Bank','bank','IRT',0,1234567,?,?)`,
        )
        .run(NOW, NOW).lastInsertRowid,
    );
    const before = db.prepare('SELECT opening_balance_minor AS v FROM accounts WHERE id = ?').get(accountId).v;
    assert.equal(formatMinor(before, { scale: getCurrency(db).scale, digits: 'latin' }), '1,234,567');

    setCurrency(db, { code: 'USD', scale: 2 });
    const currency = getCurrency(db);
    assert.deepEqual(currency, { code: 'USD', scale: 2 });

    const after = db.prepare('SELECT opening_balance_minor AS v FROM accounts WHERE id = ?').get(accountId).v;
    assert.equal(after, before, 'stored minor units must not change when currency changes');
    assert.equal(formatMinor(after, { scale: currency.scale, digits: 'latin' }), '12,345.67');

    assert.throws(() => setCurrency(db, { code: 'XY', scale: 2 }), /currency code/);
    assert.throws(() => setCurrency(db, { code: 'USD', scale: 9 }), /scale/);
  } finally {
    cleanup();
  }
});

test('balances are derivable from legs and a transfer nets to zero', () => {
  const { db, cleanup } = freshDb();
  try {
    const mk = (name, opening) =>
      Number(
        db
          .prepare(
            `INSERT INTO accounts (name, kind, currency_code, currency_scale, opening_balance_minor, created_at, updated_at)
             VALUES (?, 'bank', 'IRT', 0, ?, ?, ?)`,
          )
          .run(name, opening, NOW, NOW).lastInsertRowid,
      );
    const a = mk('A', 600000);
    const b = mk('B', 0);
    const tx = Number(
      db
        .prepare(
          "INSERT INTO transactions (type, occurred_on, amount_minor, created_at, updated_at) VALUES ('transfer','2026-12-01',250000,?,?)",
        )
        .run(NOW, NOW).lastInsertRowid,
    );
    db.prepare('INSERT INTO transfers (transaction_id, from_account_id, to_account_id, amount_minor, created_at) VALUES (?,?,?,?,?)')
      .run(tx, a, b, 250000, NOW);
    const leg = db.prepare('INSERT INTO transaction_legs (transaction_id, account_id, amount_minor, created_at) VALUES (?,?,?,?)');
    leg.run(tx, a, -250000, NOW);
    leg.run(tx, b, 250000, NOW);

    const balance = (id) =>
      db
        .prepare(
          `SELECT a.opening_balance_minor + COALESCE((
             SELECT SUM(l.amount_minor) FROM transaction_legs l
             JOIN transactions t ON t.id = l.transaction_id
             WHERE l.account_id = a.id AND t.status = 'posted'), 0) AS v
           FROM accounts a WHERE a.id = ?`,
        )
        .get(id).v;

    assert.equal(balance(a), 350000);
    assert.equal(balance(b), 250000);
    const net = db.prepare('SELECT SUM(amount_minor) AS s FROM transaction_legs WHERE transaction_id = ?').get(tx).s;
    assert.equal(net, 0);
    const incomeTotal = db
      .prepare("SELECT COALESCE(SUM(amount_minor),0) AS s FROM transactions WHERE type = 'income'").get().s;
    assert.equal(incomeTotal, 0, 'transfer must not register as income');
  } finally {
    cleanup();
  }
});
