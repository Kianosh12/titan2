// tests/api.test.mjs — HTTP boundary tests: status codes, field errors, no delete route.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openDb, migrate } from '../src/db/migrate.mjs';
import { createServer, ROUTES } from '../src/api/server.mjs';

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'api-'));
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
    db, call, base,
    close: async () => { await new Promise((r) => server.close(r)); db.close(); rmSync(dir, { recursive: true, force: true }); },
  };
}

test('health exposes currency and the enumerated operations (no delete)', async () => {
  const app = await boot();
  try {
    const res = await app.call('GET', '/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'ok');
    assert.equal(res.body.currency.code, 'IRT');
    assert.ok(res.body.operations.length > 10);
    assert.ok(!res.body.operations.some((op) => /delete/i.test(op)));
  } finally {
    await app.close();
  }
});

test('routes are enumerable and contain no DELETE method', () => {
  assert.ok(ROUTES.length >= 15);
  assert.ok(!ROUTES.some(([method]) => method === 'DELETE'));
});

test('create → read → patch → void over HTTP', async () => {
  const app = await boot();
  try {
    const account = await app.call('POST', '/api/accounts', { name: 'Main bank', kind: 'bank', openingBalance: '0' });
    assert.equal(account.status, 201);

    const tx = await app.call('POST', '/api/transactions', {
      type: 'income', occurredOn: '2026-12-01', description: 'Sale', accountId: account.body.id, amount: '1,000,000',
    });
    assert.equal(tx.status, 201);
    assert.equal(tx.body.amount_minor, 1000000);

    const read = await app.call('GET', `/api/transactions/${tx.body.id}`);
    assert.equal(read.status, 200);
    assert.equal(read.body.description, 'Sale');

    const patched = await app.call('PATCH', `/api/transactions/${tx.body.id}`, { amount: '1,500,000' });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.amount_minor, 1500000);
    assert.equal(patched.body.created_at, tx.body.created_at);

    const voided = await app.call('POST', `/api/transactions/${tx.body.id}/void`);
    assert.equal(voided.status, 200);
    assert.equal(voided.body.status, 'void');

    const totals = await app.call('GET', '/api/totals');
    assert.equal(totals.body.income_minor, 0, 'voided income must not count');
  } finally {
    await app.close();
  }
});

test('validation, not-found and conflict status codes are explicit', async () => {
  const app = await boot();
  try {
    const account = await app.call('POST', '/api/accounts', { name: 'Cash', kind: 'cash' });
    const zero = await app.call('POST', '/api/transactions', {
      type: 'income', occurredOn: '2026-12-01', accountId: account.body.id, amount: '0',
    });
    assert.equal(zero.status, 400);
    assert.equal(zero.body.error.field, 'amount');

    const nonNumeric = await app.call('POST', '/api/transactions', {
      type: 'expense', occurredOn: '2026-12-01', accountId: account.body.id, amount: 'abc',
    });
    assert.equal(nonNumeric.status, 400);
    assert.equal(nonNumeric.body.error.code, 'INVALID_AMOUNT');

    const missingAccount = await app.call('POST', '/api/transactions', {
      type: 'income', occurredOn: '2026-12-01', amount: '1000',
    });
    assert.equal(missingAccount.status, 400);
    assert.equal(missingAccount.body.error.field, 'accountId');

    const unknown = await app.call('GET', '/api/transactions/424242');
    assert.equal(unknown.status, 404);

    const noRoute = await app.call('GET', '/api/nope');
    assert.equal(noRoute.status, 404);
    assert.equal(noRoute.body.error.code, 'NO_ROUTE');
  } finally {
    await app.close();
  }
});

test('DELETE is refused for financial routes', async () => {
  const app = await boot();
  try {
    const res = await app.call('DELETE', '/api/transactions/1');
    assert.equal(res.status, 405);
    assert.equal(res.body.error.code, 'DELETE_NOT_SUPPORTED');
  } finally {
    await app.close();
  }
});

test('transfer over HTTP is neutral to income/expense totals', async () => {
  const app = await boot();
  try {
    const a = await app.call('POST', '/api/accounts', { name: 'A', kind: 'bank', openingBalance: '600,000' });
    const b = await app.call('POST', '/api/accounts', { name: 'B', kind: 'cash' });
    const before = (await app.call('GET', '/api/totals')).body;

    const transfer = await app.call('POST', '/api/transfers', {
      fromAccountId: a.body.id, toAccountId: b.body.id, amount: '250,000', occurredOn: '2026-12-01',
    });
    assert.equal(transfer.status, 201);

    const after = (await app.call('GET', '/api/totals')).body;
    assert.deepEqual(after, before);

    const accounts = (await app.call('GET', '/api/accounts')).body.items;
    assert.equal(accounts.find((x) => x.id === a.body.id).balance_minor, 350000);
    assert.equal(accounts.find((x) => x.id === b.body.id).balance_minor, 250000);

    const insufficient = await app.call('POST', '/api/transfers', {
      fromAccountId: b.body.id, toAccountId: a.body.id, amount: '999,999', occurredOn: '2026-12-01',
    });
    assert.equal(insufficient.status, 409);
    assert.equal(insufficient.body.error.code, 'INSUFFICIENT_FUNDS');

    const same = await app.call('POST', '/api/transfers', {
      fromAccountId: a.body.id, toAccountId: a.body.id, amount: '1000', occurredOn: '2026-12-01',
    });
    assert.equal(same.status, 400);
  } finally {
    await app.close();
  }
});

test('activity endpoint totals match the account balance', async () => {
  const app = await boot();
  try {
    const acct = await app.call('POST', '/api/accounts', { name: 'Bank', kind: 'bank', openingBalance: '500,000' });
    const cat = await app.call('POST', '/api/categories', { name: 'Sales', type: 'income' });
    await app.call('POST', '/api/transactions', {
      type: 'income', occurredOn: '2026-12-02', accountId: acct.body.id, categoryId: cat.body.id, amount: '1,000,000',
    });
    await app.call('POST', '/api/transactions', {
      type: 'expense', occurredOn: '2026-12-03', accountId: acct.body.id, amount: '400,000',
    });

    const account = await app.call('GET', `/api/accounts/${acct.body.id}`);
    assert.equal(account.body.balance_minor, 1100000);

    const activity = await app.call('GET', `/api/accounts/${acct.body.id}/activity`);
    assert.equal(activity.body.items.length, 2);
    const sum = activity.body.items.reduce((acc, row) => acc + row.amount_minor, 0);
    assert.equal(account.body.balance_minor, 500000 + sum);
  } finally {
    await app.close();
  }
});

test('the free-text filter works under both `q` (UI) and `search` (documented)', async () => {
  const app = await boot();
  try {
    const acct = await app.call('POST', '/api/accounts', { name: 'Bank', kind: 'bank', openingBalance: '0' });
    await app.call('POST', '/api/transactions', {
      type: 'income', occurredOn: '2026-12-02', accountId: acct.body.id, amount: '1,000,000', description: 'فروش نقدی',
    });
    await app.call('POST', '/api/transactions', {
      type: 'expense', occurredOn: '2026-12-03', accountId: acct.body.id, amount: '400,000', description: 'اجاره',
    });

    const all = await app.call('GET', '/api/transactions');
    assert.equal(all.body.total, 2);

    const byQ = await app.call('GET', `/api/transactions?q=${encodeURIComponent('فروش')}`);
    assert.equal(byQ.body.total, 1, 'the UI filter bar sends q; it must narrow the result');
    assert.match(byQ.body.items[0].description, /فروش/);

    const bySearch = await app.call('GET', `/api/transactions?search=${encodeURIComponent('اجاره')}`);
    assert.equal(bySearch.body.total, 1, 'the documented search parameter must keep working');

    const none = await app.call('GET', '/api/transactions?q=ZZZNOMATCH');
    assert.equal(none.body.total, 0, 'a non-matching filter must return nothing, not everything');
  } finally {
    await app.close();
  }
});
