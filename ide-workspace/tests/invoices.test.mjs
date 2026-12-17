// tests/invoices.test.mjs — invoice lifecycle, derived status, overpayment and idempotency.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openDb, migrate } from '../src/db/migrate.mjs';
import { DomainError } from '../src/domain/errors.mjs';
import { createAccount, createParty } from '../src/domain/ledger.mjs';
import { createInvoice, getInvoice, listInvoices, recordPayment, voidInvoice } from '../src/domain/invoices.mjs';

function freshDb() {
  const dir = mkdtempSync(join(tmpdir(), 'inv-'));
  const db = openDb(join(dir, 'test.db'));
  migrate(db);
  return { db, cleanup: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

const base = (db) => ({
  customer: createParty(db, { name: 'Acme', kind: 'customer' }),
  account: createAccount(db, { name: 'Bank', kind: 'bank', openingBalance: '0' }),
});

test('invoice total is the exact minor-unit sum of its lines', () => {
  const { db, cleanup } = freshDb();
  try {
    const { customer } = base(db);
    const inv = createInvoice(db, {
      partyId: customer.id, issueDate: '2026-12-01', dueDate: '2026-12-31', number: 'INV-100',
      lines: [{ description: 'Design', amount: '300,000' }, { description: 'Build', amount: '700,500' }],
    });
    assert.equal(inv.total_minor, 1000500);
    assert.equal(inv.status, 'unpaid');
    assert.equal(inv.derived_status, 'unpaid');
    assert.equal(inv.due_date, '2026-12-31');
    assert.equal(inv.party_id, customer.id);
    assert.equal(inv.lines.length, 2);
    assert.equal(inv.outstanding_minor, 1000500);
  } finally {
    cleanup();
  }
});

test('half payment then remainder: partially_paid -> paid, outstanding reaches zero', () => {
  const { db, cleanup } = freshDb();
  try {
    const { customer } = base(db);
    const inv = createInvoice(db, {
      partyId: customer.id, issueDate: '2026-12-01', dueDate: '2026-12-31', number: 'INV-101',
      lines: [{ description: 'Retainer', amount: '1,000,000' }],
    });

    const half = recordPayment(db, inv.id, { amount: '500,000', idempotencyKey: 'pay-1' });
    assert.equal(half.derived_status, 'partially_paid');
    assert.equal(half.paid_minor, 500000);
    assert.equal(half.outstanding_minor, 500000);

    const rest = recordPayment(db, inv.id, { amount: '500,000', idempotencyKey: 'pay-2' });
    assert.equal(rest.derived_status, 'paid');
    assert.equal(rest.outstanding_minor, 0);
    assert.equal(rest.status, 'paid');
  } finally {
    cleanup();
  }
});

test('overpayment is rejected and leaves the outstanding balance unchanged', () => {
  const { db, cleanup } = freshDb();
  try {
    const { customer } = base(db);
    const inv = createInvoice(db, {
      partyId: customer.id, issueDate: '2026-12-01', dueDate: '2026-12-31', number: 'INV-102',
      lines: [{ description: 'Line', amount: '100,000' }],
    });
    assert.throws(
      () => recordPayment(db, inv.id, { amount: '150,000', idempotencyKey: 'over-1' }),
      (err) => err instanceof DomainError && err.code === 'OVERPAYMENT' && err.field === 'amount',
    );
    const after = getInvoice(db, inv.id);
    assert.equal(after.outstanding_minor, 100000);
    assert.equal(after.paid_minor, 0);
  } finally {
    cleanup();
  }
});

test('the same idempotency key cannot settle an invoice twice', () => {
  const { db, cleanup } = freshDb();
  try {
    const { customer } = base(db);
    const inv = createInvoice(db, {
      partyId: customer.id, issueDate: '2026-12-01', dueDate: '2026-12-31', number: 'INV-103',
      lines: [{ description: 'Line', amount: '200,000' }],
    });

    recordPayment(db, inv.id, { amount: '200,000', idempotencyKey: 'same-key' });
    assert.throws(
      () => recordPayment(db, inv.id, { amount: '200,000', idempotencyKey: 'same-key' }),
      (err) => err instanceof DomainError && err.code === 'DUPLICATE_PAYMENT',
    );
    const row = db.prepare('SELECT COUNT(*) AS n FROM payments WHERE invoice_id = ?').get(inv.id);
    assert.equal(row.n, 1);

    // The database itself, not only the service, refuses the duplicate.
    assert.throws(
      () =>
        db
          .prepare('INSERT INTO payments (invoice_id, amount_minor, idempotency_key, paid_at, created_at) VALUES (?,?,?,?,?)')
          .run(inv.id, 200000, 'same-key', '2026-12-05', '2026-12-05T00:00:00.000Z'),
      /UNIQUE constraint failed/,
    );
  } finally {
    cleanup();
  }
});

test('missing idempotency key is rejected explicitly', () => {
  const { db, cleanup } = freshDb();
  try {
    const { customer } = base(db);
    const inv = createInvoice(db, {
      partyId: customer.id, issueDate: '2026-12-01', dueDate: '2026-12-31', number: 'INV-104',
      lines: [{ description: 'Line', amount: '50,000' }],
    });
    assert.throws(
      () => recordPayment(db, inv.id, { amount: '10,000' }),
      (err) => err instanceof DomainError && err.field === 'idempotencyKey',
    );
  } finally {
    cleanup();
  }
});

test('invalid invoices are rejected with field errors and insert nothing', () => {
  const { db, cleanup } = freshDb();
  try {
    const { customer } = base(db);
    const before = db.prepare('SELECT COUNT(*) AS n FROM invoices').get().n;
    assert.throws(
      () => createInvoice(db, { partyId: customer.id, issueDate: '2026-12-01', dueDate: '2026-12-31', lines: [] }),
      (e) => e instanceof DomainError && e.field === 'lines',
    );
    assert.throws(
      () => createInvoice(db, {
        partyId: customer.id, issueDate: '2026-12-31', dueDate: '2026-12-01',
        lines: [{ description: 'x', amount: '1000' }],
      }),
      (e) => e instanceof DomainError && e.field === 'dueDate',
    );
    assert.throws(
      () => createInvoice(db, {
        partyId: customer.id, issueDate: '2026-12-01', dueDate: '2026-12-31',
        lines: [{ description: 'x', amount: '0' }],
      }),
      (e) => e instanceof DomainError && /INVALID_AMOUNT/.test(e.code),
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM invoices').get().n, before);
  } finally {
    cleanup();
  }
});

test('voided invoice refuses payments and is excluded from outstanding listings', () => {
  const { db, cleanup } = freshDb();
  try {
    const { customer } = base(db);
    const inv = createInvoice(db, {
      partyId: customer.id, issueDate: '2026-12-01', dueDate: '2026-12-31', number: 'INV-105',
      lines: [{ description: 'Line', amount: '80,000' }],
    });
    voidInvoice(db, inv.id);
    assert.throws(
      () => recordPayment(db, inv.id, { amount: '10,000', idempotencyKey: 'void-1' }),
      (e) => e instanceof DomainError && e.code === 'VOIDED_INVOICE',
    );
    assert.equal(listInvoices(db, { status: 'unpaid' }).items.length, 0);
  } finally {
    cleanup();
  }
});
