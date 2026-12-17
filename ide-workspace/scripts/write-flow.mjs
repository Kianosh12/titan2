#!/usr/bin/env node
/**
 * t5 browser flow verification — drives the real dashboard in a real Chromium.
 *
 * Proves, against a freshly migrated database file and a real HTTP server:
 *   1. create transaction -> reload -> identical record and values
 *   2. filter -> rendered row count equals the backend-reported total
 *   3. invalid amount -> inline field message, stored count unchanged
 *   4. transfer with equal accounts -> inline refusal; real transfer keeps income flat
 *   5. payment submitted twice -> visible duplicate rejection, outstanding unchanged
 *
 * Usage: node scripts/write-flow.mjs [--db data/writeflow.db]
 * Writes artifacts/t5-write-flow.json
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';
import { startServer } from '../src/api/server.mjs';

const argvDb = process.argv.indexOf('--db');
const DB_PATH = argvDb > -1 ? process.argv[argvDb + 1] : 'data/writeflow.db';
const OUT = 'artifacts/t5-write-flow.json';
const results = { db: DB_PATH, startedAt: new Date().toISOString(), checks: [], notes: [] };

function check(id, ok, detail) {
  results.checks.push({ id, ok: Boolean(ok), detail: detail === undefined ? null : detail });
  return ok;
}

function note(text) { results.notes.push(text); }

async function apiPost(base, route, body) {
  const response = await fetch(base + route, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await response.json().catch(() => null);
  return { status: response.status, data };
}

async function apiGet(base, route) {
  const response = await fetch(base + route);
  return { status: response.status, data: await response.json().catch(() => null) };
}

const toAscii = (s) => String(s).replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0)).replace(/[^\d]/g, '');

async function pollUntil(fn, timeoutMs = 15000, intervalMs = 250) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return null;
}

async function main() {
  if (fs.existsSync(DB_PATH)) fs.rmSync(DB_PATH);
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  execFileSync(process.execPath, ['src/db/migrate.mjs', DB_PATH], { stdio: 'pipe' });
  check('db.migrated', fs.existsSync(DB_PATH), DB_PATH);

  const { server, url } = await startServer({ dbPath: DB_PATH, port: 0 });
  results.base = url;

  // Minimal real data through the public HTTP API only (no direct SQL writes).
  const accountA = await apiPost(url, '/api/accounts', { name: 'حساب نقدی', kind: 'cash', openingBalance: 1000000 });
  const accountB = await apiPost(url, '/api/accounts', { name: 'حساب بانکی', kind: 'bank', openingBalance: 500000 });
  check('api.account.create', accountA.status === 201 && accountB.status === 201, { a: accountA.status, b: accountB.status });
  const accA = accountA.data.id;
  const accB = accountB.data.id;
  const party = await apiPost(url, '/api/parties', { name: 'مشتری تست', kind: 'customer' });
  check('api.party.create', party.status === 201, party.status);
  const partyId = party.data && party.data.id;

  const expenseFixture = await apiPost(url, '/api/transactions', {
    type: 'expense', accountId: accA, amount: 50000, occurredOn: '2026-03-02', description: 'هزینه اجاره تست'
  });
  check('fixture.expense.created', expenseFixture.status === 201, expenseFixture.status);

  const executablePath = await chromium.executablePath();
  const browser = await puppeteer.launch({
    args: [...chromium.args, '--no-sandbox', '--disable-dev-shm-usage'],
    executablePath,
    headless: 'shell'
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  const consoleErrors = [];
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', (error) => consoleErrors.push(String(error)));

  await page.goto(url + '/', { waitUntil: 'networkidle2' });
  await page.waitForSelector('#write-section', { timeout: 15000 });
  await page.waitForFunction(() => {
    const node = document.getElementById('filter-count');
    return node && node.dataset.backendTotal !== undefined;
  }, { timeout: 15000 });
  check('ui.writeSection.rendered', true, await page.$eval('#write-section', (n) => n.querySelectorAll('form').length + ' forms'));
  await page.evaluate(() => document.querySelectorAll('#write-section details').forEach((d) => { d.open = true; }));
  check('ui.noConsoleErrors', consoleErrors.length === 0, consoleErrors.slice(0, 3));

  /* ---------- 1. create transaction, reload, compare ---------- */
  const description = 'فروش نقدی تست t5';
  await page.evaluate(({ description, accA }) => {
    const form = document.getElementById('form-transaction');
    form.elements.description.value = description;
    form.elements.type.value = 'income';
    form.elements.amount.value = '250000';
    form.elements.accountId.value = String(accA);
    form.elements.occurredOn.value = '2026-03-01';
  }, { description, accA });
  await page.evaluate(() => document.getElementById('form-transaction').requestSubmit());
  await page.waitForFunction(() => {
    const banner = document.querySelector('#form-transaction .form__banner');
    return banner && banner.dataset.kind === 'success';
  }, { timeout: 15000 });
  const createBanner = await page.$eval('#form-transaction .form__banner', (n) => ({ text: n.textContent, kind: n.dataset.kind }));
  const createdId = Number((createBanner.text.match(/(\d+)\s*$/) || [])[1]);
  check('tx.create.confirmedByServer', createBanner.kind === 'success' && Number.isInteger(createdId) && createdId > 0, createBanner);

  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForFunction(() => {
    const node = document.getElementById('filter-count');
    return node && node.dataset.backendTotal !== undefined;
  }, { timeout: 15000 });
  const afterReload = await page.evaluate((description) => {
    const rows = [...document.querySelectorAll('#filter-rows tr')];
    const row = rows.find((tr) => tr.textContent.includes(description));
    return row ? { text: row.textContent, id: row.getAttribute('data-id') } : null;
  }, description);
  check('tx.create.persistsAfterReload', Boolean(afterReload) && afterReload.id === String(createdId), afterReload && afterReload.text);
  const amountOnScreen = afterReload ? toAscii(afterReload.text.split('هزینه').join('')) : '';
  check('tx.create.sameValuesAfterReload', amountOnScreen.includes('250000'), amountOnScreen.slice(0, 80));

  /* ---------- 2. filters: rendered rows == backend total ---------- */
  for (const filter of [{ type: 'income' }, { type: 'expense' }, { q: 'فروش' }]) {
    const query = new URLSearchParams({ limit: '50', ...filter }).toString();
    const backend = await apiGet(url, '/api/transactions?' + query);
    await page.evaluate((type) => {
      const form = document.getElementById('form-filters');
      form.elements.type.value = type;
      form.elements.q.value = '';
      form.elements.status.value = '';
      form.elements.sort.value = 'occurred_on_desc';
    }, filter.type || '');
    if (filter.q) {
      await page.evaluate((q) => { document.getElementById('form-filters').elements.q.value = q; }, filter.q);
    }
    await page.evaluate(() => document.getElementById('form-filters').requestSubmit());
    await page.waitForFunction((expected) => {
      const node = document.getElementById('filter-count');
      return node && node.dataset.backendTotal === String(expected);
    }, { timeout: 15000 }, backend.data.total);
    const compact = await page.evaluate(() => ({
      rendered: Number(document.getElementById('filter-count').dataset.rendered),
      backendTotal: Number(document.getElementById('filter-count').dataset.backendTotal),
      rowsInDom: document.querySelectorAll('#filter-rows tr[data-id]').length
    }));
    check('filter.' + JSON.stringify(filter) + '.renderedEqualsBackend',
      compact.rendered === backend.data.total && compact.backendTotal === backend.data.total,
      { ui: compact, backend: backend.data.total });
    check('filter.' + JSON.stringify(filter) + '.narrowed',
      backend.data.total >= 1, backend.data.total);
  }

  /* ---------- 2b. empty filter state: explicit message, zero count ---------- */
  for (const filter of [{ q: 'ZZZ-NO-SUCH-RECORD' }, { from: '2020-01-01', to: '2020-01-31' }]) {
    await page.evaluate(() => {
      const form = document.getElementById('form-filters');
      form.elements.type.value = '';
      form.elements.q.value = '';
      form.elements.status.value = '';
      form.elements.from.value = '';
      form.elements.to.value = '';
    });
    await page.evaluate((f) => {
      const form = document.getElementById('form-filters');
      if (f.q) form.elements.q.value = f.q;
      if (f.from) { form.elements.from.value = f.from; form.elements.to.value = f.to; }
    }, filter);
    await page.evaluate(() => document.getElementById('form-filters').requestSubmit());
    await page.waitForFunction(() => Number(document.getElementById('filter-count').dataset.rendered) === 0, { timeout: 15000 });
    const empty = await page.evaluate(() => ({
      rendered: Number(document.getElementById('filter-count').dataset.rendered),
      backendTotal: Number(document.getElementById('filter-count').dataset.backendTotal),
      rowsInDom: document.querySelectorAll('#filter-rows tr[data-id]').length,
      message: (document.getElementById('filter-rows').textContent || '').trim().slice(0, 120),
      scope: document.getElementById('filter-rows').dataset.scope || null
    }));
    check('filter.' + JSON.stringify(filter) + '.emptyStateExplicit',
      empty.rendered === 0 && empty.rowsInDom === 0 && empty.message.length > 0 && empty.scope === 'empty',
      empty);
  }
  await page.evaluate(() => {
    const form = document.getElementById('form-filters');
    form.elements.q.value = ''; form.elements.from.value = ''; form.elements.to.value = '';
  });
  await page.evaluate(() => document.getElementById('form-filters').requestSubmit());
  await page.waitForFunction(() => Number(document.getElementById('filter-count').dataset.rendered) > 0, { timeout: 15000 });

  /* ---------- 3. invalid amount -> inline error, count unchanged ---------- */
  const beforeInvalid = (await apiGet(url, '/api/transactions?limit=1')).data.total;
  await page.evaluate(() => {
    const form = document.getElementById('form-transaction');
    form.elements.description.value = 'مبلغ نامعتبر';
    form.elements.amount.value = '۱۲abc';
  });
  await page.evaluate(() => document.getElementById('form-transaction').requestSubmit());
  await page.waitForFunction(() => {
    const slot = document.querySelector('#form-transaction [data-error="amount"]');
    return slot && slot.textContent.trim().length > 0;
  }, { timeout: 10000 });
  const inline = await page.$eval('#form-transaction [data-error="amount"]', (n) => n.textContent.trim());
  const afterInvalid = (await apiGet(url, '/api/transactions?limit=1')).data.total;
  check('validation.invalidAmount.inlineMessage', inline.length > 0, inline);
  check('validation.invalidAmount.countUnchanged', beforeInvalid === afterInvalid, { before: beforeInvalid, after: afterInvalid });

  /* ---------- 4. transfer: equal accounts refused, real transfer neutral ---------- */
  const overviewBefore = (await apiGet(url, '/api/overview')).data;
  await page.evaluate(({ accA }) => {
    const form = document.getElementById('form-transfer');
    form.elements.fromAccountId.value = String(accA);
    form.elements.toAccountId.value = String(accA);
    form.elements.amount.value = '10000';
  }, { accA });
  await page.evaluate(() => document.getElementById('form-transfer').requestSubmit());
  await page.waitForFunction(() => {
    const slot = document.querySelector('#form-transfer [data-error="toAccountId"]');
    return slot && slot.textContent.trim().length > 0;
  }, { timeout: 10000 });
  const sameAccountMessage = await page.$eval('#form-transfer [data-error="toAccountId"]', (n) => n.textContent.trim());
  check('transfer.sameAccount.refusedInline', sameAccountMessage.length > 0, sameAccountMessage);

  await page.evaluate(({ accA, accB }) => {
    const form = document.getElementById('form-transfer');
    form.elements.fromAccountId.value = String(accA);
    form.elements.toAccountId.value = String(accB);
    form.elements.amount.value = '100000';
  }, { accA, accB });
  await page.evaluate(() => document.getElementById('form-transfer').requestSubmit());
  await page.waitForFunction(() => {
    const banner = document.querySelector('#form-transfer .form__banner');
    return banner && banner.dataset.kind === 'success';
  }, { timeout: 15000 });
  const overviewAfter = (await apiGet(url, '/api/overview')).data;
  check('transfer.real.posted', true, overviewAfter.cash_balance_minor);
  check('transfer.incomeExpenseNeutral',
    overviewBefore.income_minor === overviewAfter.income_minor && overviewBefore.expense_minor === overviewAfter.expense_minor,
    { before: [overviewBefore.income_minor, overviewBefore.expense_minor], after: [overviewAfter.income_minor, overviewAfter.expense_minor] });
  check('transfer.cashTotalUnchanged', overviewBefore.cash_balance_minor === overviewAfter.cash_balance_minor,
    { before: overviewBefore.cash_balance_minor, after: overviewAfter.cash_balance_minor });

  /* ---------- 5. invoice created through the form, then duplicate payment ---------- */
  const uiInvoiceNumber = 'INV-UI-' + Date.now().toString().slice(-6);
  await page.waitForSelector('#form-invoice [name="partyId"]', { timeout: 15000 });
  await page.evaluate((number) => {
    const form = document.getElementById('form-invoice');
    form.elements.number.value = number;
    form.elements.amount.value = '400000';
    form.elements.partyId.value = '';           // deliberately leave the party empty first
  }, uiInvoiceNumber);
  await page.evaluate(() => document.getElementById('form-invoice').requestSubmit());
  const partyError = await pollUntil(async () => {
    const text = await page.evaluate(() => {
      const slot = document.querySelector('#form-invoice [data-error="partyId"]');
      return slot ? slot.textContent.trim() : '';
    }).catch(() => '');
    return text ? text : null;
  }, 8000);
  check('invoice.partyRequired.inlineMessage', Boolean(partyError), partyError || 'no inline message');

  await new Promise((r) => setTimeout(r, 400));           // let the rejected submit settle
  const chosenParty = await page.evaluate((number) => {
    const form = document.getElementById('form-invoice');
    const party = form.elements.partyId;
    const first = [...party.options].find((o) => o.value !== '');
    if (!first) return null;
    party.value = first.value;
    form.elements.number.value = number;
    form.elements.amount.value = '400000';
    return { value: party.value, label: first.textContent.trim() };
  }, uiInvoiceNumber);
  await page.evaluate(() => document.getElementById('form-invoice').requestSubmit());

  const uiInvoice = await pollUntil(async () => {
    const res = await apiGet(url, '/api/invoices?limit=200');
    const list = (res.data && (res.data.items || res.data)) || [];
    const found = list.find((row) => row.number === uiInvoiceNumber);
    return found ? { ok: true, id: found.id, total: found.total_minor } : null;
  });
  // The row can land in storage before the browser finishes painting the result, so read the
  // banner by polling the DOM rather than sampling once: a submit that never renders a banner
  // now times out and fails, instead of being reported as an empty string.
  const readBanner = () => page.evaluate(() => {
    const form = document.getElementById('form-invoice');
    const node = form.querySelector('.form__banner');
    const errors = [...form.querySelectorAll('[data-error]')]
      .map((n) => n.dataset.error + ':' + n.textContent.trim())
      .filter((t) => !t.endsWith(':'));
    return { banner: node ? node.textContent.trim() : '', errors, party: form.elements.partyId.value };
  });
  const bannerText = await pollUntil(async () => {
    const seen = await readBanner().catch(() => null);
    if (!seen) return null;
    return (seen.banner || seen.errors.length) ? seen : null;
  }, 8000) || await readBanner();

  check('invoice.create.viaForm', Boolean(uiInvoice && uiInvoice.id),
    uiInvoice || { chosenParty, state: bannerText });
  check('invoice.create.successBanner',
    bannerText.banner.includes(uiInvoiceNumber) && bannerText.errors.length === 0,
    { ...bannerText, expectedNumber: uiInvoiceNumber });

  /* ---------- 5. invoice + duplicate payment ---------- */
  const invoice = await apiPost(url, '/api/invoices', {
    number: 'INV-T5-001', partyId, issueDate: '2026-03-01', dueDate: '2026-03-20',
    lines: [{ description: 'خدمات', amount: 400000 }]
  });
  check('invoice.create.viaApi', invoice.status === 201, invoice.status + ' ' + JSON.stringify(invoice.data).slice(0, 160));
  if (invoice.status !== 201) {
    note('invoice creation contract mismatch — payment flow verified only if an invoice exists');
  }
  const invoiceId = invoice.data && invoice.data.id;

  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('#form-payment', { timeout: 15000 });
  await page.waitForFunction((id) => {
    const select = document.getElementById('form-payment').elements.invoiceId;
    return [...select.options].some((o) => o.value === String(id));
  }, { timeout: 15000 }, invoiceId);

  async function payOnce(label) {
    await page.evaluate(({ invoiceId }) => {
      const form = document.getElementById('form-payment');
      form.elements.invoiceId.value = String(invoiceId);
      form.elements.amount.value = '150000';
      form.elements.paidAt.value = '2026-03-05';
      form.elements.invoiceId.dispatchEvent(new Event('change'));
    }, { invoiceId });
    const outstandingBefore = await page.$eval('#form-payment [data-role="outstanding"]', (n) => n.textContent);
    await page.evaluate(() => document.getElementById('form-payment').requestSubmit());
    await new Promise((resolve) => setTimeout(resolve, 900));
    const state = await page.evaluate(() => {
      const banner = document.querySelector('#form-payment .form__banner');
      const slot = document.querySelector('#form-payment [data-error="amount"]');
      return {
        banner: banner ? banner.textContent.trim() : '',
        kind: banner ? banner.dataset.kind : '',
        inline: slot ? slot.textContent.trim() : '',
        outstanding: document.querySelector('#form-payment [data-role="outstanding"]').textContent
      };
    });
    return { label, outstandingBefore, ...state };
  }

  const first = await payOnce('first');
  const invoiceAfterFirst = invoiceId ? await apiGet(url, '/api/invoices/' + invoiceId) : { data: null };
  check('payment.first.accepted', /پرداخت ثبت شد/.test(first.banner), first.banner);
  note('first payment outstanding on screen: ' + first.outstanding + ' | server: ' + JSON.stringify(invoiceAfterFirst.data && invoiceAfterFirst.data.outstanding_minor));

  const outstandingBeforeSecond = invoiceAfterFirst.data ? invoiceAfterFirst.data.outstanding_minor : null;
  const second = await payOnce('second');
  const invoiceServer = invoiceId ? (await apiGet(url, '/api/invoices/' + invoiceId)).data : null;
  check('payment.second.duplicateVisible',
    /تکراری/.test(second.banner) || /تکراری/.test(second.inline),
    { banner: second.banner, inline: second.inline });
  check('payment.second.outstandingUnchanged',
    invoiceServer && outstandingBeforeSecond !== null && invoiceServer.outstanding_minor === outstandingBeforeSecond,
    { before: outstandingBeforeSecond, after: invoiceServer && invoiceServer.outstanding_minor });

  await page.screenshot({ path: 'artifacts/screenshots/t5-write-flow-desktop.png', fullPage: true });
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('#write-section', { timeout: 15000 });
  const phone = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    controlsUnder44: [...document.querySelectorAll('#write-section .control, #write-section .button')]
      .filter((n) => { const r = n.getBoundingClientRect(); return r.height > 0 && r.height < 44; }).length,
    forms: document.querySelectorAll('#write-section form').length
  }));
  check('phone.noHorizontalOverflow', phone.scrollWidth <= phone.clientWidth, phone);
  check('phone.tapTargetsAtLeast44', phone.controlsUnder44 === 0, phone.controlsUnder44);
  await page.screenshot({ path: 'artifacts/screenshots/t5-write-flow-phone.png', fullPage: true });

  // A 409 from the deliberate duplicate payment is the expected rejection, not a page error.
  const unexpectedErrors = consoleErrors.filter((text) => !/status of (400|409|422)/.test(text));
  results.expectedConsoleResponses = consoleErrors.length - unexpectedErrors.length;
  check('browser.noUnexpectedPageErrors', unexpectedErrors.length === 0, unexpectedErrors.slice(0, 3));

  await browser.close();
  server.close();

  results.finishedAt = new Date().toISOString();
  results.totals = {
    total: results.checks.length,
    pass: results.checks.filter((c) => c.ok).length,
    fail: results.checks.filter((c) => !c.ok).length,
    level: 'browser'
  };
  fs.writeFileSync(OUT, JSON.stringify(results, null, 2));
  for (const c of results.checks) console.log((c.ok ? 'PASS' : 'FAIL') + '  ' + c.id + (c.ok ? '' : '  :: ' + JSON.stringify(c.detail)));
  console.log('TOTAL ' + results.totals.total + ' · PASS ' + results.totals.pass + ' · FAIL ' + results.totals.fail);
  process.exit(results.totals.fail ? 1 : 0);
}

main().catch(async (error) => {
  results.error = String(error && error.stack ? error.stack : error);
  results.finishedAt = new Date().toISOString();
  results.totals = { total: results.checks.length, pass: results.checks.filter((c) => c.ok).length, fail: results.checks.filter((c) => !c.ok).length + 1, level: 'browser' };
  fs.mkdirSync('artifacts', { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(results, null, 2));
  console.error('ABORTED: ' + results.error);
  process.exit(1);
});
