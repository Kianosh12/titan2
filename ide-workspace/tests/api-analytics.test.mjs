// tests/api-analytics.test.mjs — invoice, payment, overview, chart and report endpoints over HTTP.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openDb, migrate } from '../src/db/migrate.mjs';
import { createServer, ROUTES } from '../src/api/server.mjs';

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'api3-'));
  const db = openDb(join(dir, 'api.db'));
  migrate(db);
  const server = createServer({ db });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return {
    call,
    close: async () => { await new Promise((r) => server.close(r)); db.close(); rmSync(dir, { recursive: true, force: true }); },
  };
}

test('analytics routes exist and no DELETE route is registered', () => {
  const paths = ROUTES.map(([, p]) => p);
  for (const p of [
    '/api/overview', '/api/charts', '/api/reports/profit-and-loss', '/api/reports/cash-flow',
    '/api/reports/breakdown', '/api/reports/outstanding', '/api/invoices', '/api/invoices/:id',
    '/api/invoices/:id/payments',
  ]) {
    assert.ok(paths.includes(p), `${p} is registered`);
  }
  assert.ok(!ROUTES.some(([m]) => m === 'DELETE'));
});

test('invoice -> partial payment -> paid, with duplicate and overpayment rejected over HTTP', async () => {
  const app = await boot();
  try {
    const party = await app.call('POST', '/api/parties', { name: 'Acme', kind: 'customer' });
    const inv = await app.call('POST', '/api/invoices', {
      partyId: party.body.id, issueDate: '2026-12-01', dueDate: '2026-12-31', number: 'INV-1',
      lines: [{ description: 'A', amount: '400,000' }, { description: 'B', amount: '600,000' }],
    });
    assert.equal(inv.status, 201);
    assert.equal(inv.body.total_minor, 1000000);
    assert.equal(inv.body.derived_status, 'unpaid');

    const half = await app.call('POST', `/api/invoices/${inv.body.id}/payments`, { amount: '500,000', idempotencyKey: 'k-1' });
    assert.equal(half.status, 201);
    assert.equal(half.body.derived_status, 'partially_paid');
    assert.equal(half.body.outstanding_minor, 500000);

    const dup = await app.call('POST', `/api/invoices/${inv.body.id}/payments`, { amount: '500,000', idempotencyKey: 'k-1' });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.code, 'DUPLICATE_PAYMENT');

    const over = await app.call('POST', `/api/invoices/${inv.body.id}/payments`, { amount: '900,000', idempotencyKey: 'k-2' });
    assert.equal(over.status, 409);
    assert.equal(over.body.error.code, 'OVERPAYMENT');

    const rest = await app.call('POST', `/api/invoices/${inv.body.id}/payments`, { amount: '500,000', idempotencyKey: 'k-3' });
    assert.equal(rest.body.derived_status, 'paid');
    assert.equal(rest.body.outstanding_minor, 0);

    const read = await app.call('GET', `/api/invoices/${inv.body.id}`);
    assert.equal(read.status, 200);
    assert.equal(read.body.payments.length, 2);

    const list = await app.call('GET', '/api/invoices?status=paid');
    assert.equal(list.body.items.length, 1);
  } finally {
    await app.close();
  }
});

test('overview, charts and reports return minor-unit integers that reconcile', async () => {
  const app = await boot();
  try {
    const bank = await app.call('POST', '/api/accounts', { name: 'Bank', kind: 'bank', openingBalance: '0' });
    const cash = await app.call('POST', '/api/accounts', { name: 'Cash', kind: 'cash' });
    const sales = await app.call('POST', '/api/categories', { name: 'Sales', type: 'income' });
    const party = await app.call('POST', '/api/parties', { name: 'Acme', kind: 'customer' });

    await app.call('POST', '/api/transactions', { type: 'income', occurredOn: '2026-11-10', accountId: bank.body.id, categoryId: sales.body.id, amount: '1,000,000' });
    await app.call('POST', '/api/transactions', { type: 'expense', occurredOn: '2026-11-20', accountId: bank.body.id, amount: '400,000' });
    await app.call('POST', '/api/transfers', { fromAccountId: bank.body.id, toAccountId: cash.body.id, amount: '250,000', occurredOn: '2026-11-25' });

    const inv = await app.call('POST', '/api/invoices', {
      partyId: party.body.id, issueDate: '2026-11-01', dueDate: '2026-11-30', number: 'INV-7',
      lines: [{ description: 'Work', amount: '900,000' }],
    });
    await app.call('POST', `/api/invoices/${inv.body.id}/payments`, { amount: '300,000', idempotencyKey: 'p-1' });

    const ov = await app.call('GET', '/api/overview');
    assert.equal(ov.status, 200);
    assert.equal(ov.body.income_minor, 1000000);
    assert.equal(ov.body.expense_minor, 400000);
    assert.equal(ov.body.net_profit_minor, 600000);
    assert.equal(ov.body.receivables_minor, 600000);
    assert.equal(ov.body.payables_minor, 0);

    const ch = await app.call('GET', '/api/charts?from=2026-11-01&to=2026-11-30');
    assert.equal(ch.body.incomeVsExpenses.length, 1);
    const distSum = ch.body.expenseDistribution.reduce((a, x) => a + x.amount_minor, 0);
    assert.equal(distSum, ov.body.expense_minor);

    const pl = await app.call('GET', '/api/reports/profit-and-loss?from=2026-11-01&to=2026-11-30');
    assert.equal(pl.body.net_profit_minor, 600000);

    const cf = await app.call('GET', '/api/reports/cash-flow?from=2026-11-01&to=2026-11-30');
    assert.equal(cf.body.months[0].inflow_minor, 1000000);
    assert.equal(cf.body.transfers_as_movements[0].amount_minor, 250000);

    const bd = await app.call('GET', '/api/reports/breakdown?from=2026-11-01&to=2026-11-30');
    assert.ok(bd.body.items.length >= 2);

    const os = await app.call('GET', '/api/reports/outstanding');
    assert.equal(os.body.receivables_minor, 600000);

    const empty = await app.call('GET', '/api/overview?from=2027-01-01&to=2027-12-31');
    assert.equal(empty.body.income_minor, 0);
    assert.equal(empty.body.expense_minor, 0);
  } finally {
    await app.close();
  }
});
