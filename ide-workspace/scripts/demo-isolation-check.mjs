// Real-call proof that demo rows are stored with the flag, never reach real queries,
// and never render — while the UI keeps its visible demo scope indicators.
import { DatabaseSync } from 'node:sqlite';
import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';
import { startServer } from '../src/api/server.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DB = process.argv[2] || 'data/writeflow.db';
const read = new DatabaseSync(DB);
const realBefore = read.prepare('SELECT COUNT(*) c FROM transactions WHERE is_demo = 0').get().c;
read.close();

const { server, url } = await startServer({ dbPath: DB, port: 0 });
const overviewBefore = await (await fetch(url + '/api/overview')).json();
const chartsBefore = await (await fetch(url + '/api/charts')).json();
const listBefore = await (await fetch(url + '/api/transactions?limit=200')).json();

const db = new DatabaseSync(DB);
const ts = new Date().toISOString();
// Fixture hygiene: remove this script's own previous marker rows so repeated runs
// assert the same thing instead of accumulating demo rows.
db.prepare("DELETE FROM transaction_legs WHERE transaction_id IN (SELECT id FROM transactions WHERE description = 'DEMO-ROW-MARKER')").run();
db.prepare("DELETE FROM transactions WHERE description = 'DEMO-ROW-MARKER'").run();
const accountId = db.prepare('SELECT id FROM accounts ORDER BY id LIMIT 1').get().id;
const info = db.prepare(`INSERT INTO transactions (type, occurred_on, description, amount_minor, is_demo, created_at, updated_at)
  VALUES ('income','2026-03-09','DEMO-ROW-MARKER',999999,1,?,?)`).run(ts, ts);
db.prepare('INSERT INTO transaction_legs (transaction_id, account_id, amount_minor, created_at) VALUES (?,?,?,?)')
  .run(Number(info.lastInsertRowid), accountId, 999999, ts);
const demoStored = db.prepare('SELECT COUNT(*) c FROM transactions WHERE is_demo = 1').get().c;
db.close();

const listAfter = await (await fetch(url + '/api/transactions?limit=200')).json();
const overviewAfter = await (await fetch(url + '/api/overview')).json();
// Every real query path must stay free of the demo row: free-text search, a type
// filter, a status filter and the chart series are four independent predicates.
const searchAfter = await (await fetch(url + '/api/transactions?limit=200&q=' + encodeURIComponent('DEMO-ROW-MARKER'))).json();
const typeAfter = await (await fetch(url + '/api/transactions?limit=200&type=income')).json();
const statusAfter = await (await fetch(url + '/api/transactions?limit=200&status=posted')).json();
const chartsAfter = await (await fetch(url + '/api/charts')).json();

const browser = await puppeteer.launch({ args: [...chromium.args, '--no-sandbox'], executablePath: await chromium.executablePath(), headless: 'shell' });
const page = await browser.newPage();
await page.goto(url + '/', { waitUntil: 'networkidle2' });
await new Promise((r) => setTimeout(r, 1200));
const dom = await page.evaluate(() => ({
  scopeChips: document.querySelectorAll('[data-scope]').length,
  states: [...new Set([...document.querySelectorAll('[data-scope]')].map((n) => n.dataset.scope))],
  markerVisible: document.body.textContent.includes('DEMO-ROW-MARKER'),
  listHasDemoText: [...document.querySelectorAll('#filter-rows tr')].some((tr) => tr.textContent.includes('DEMO-ROW-MARKER'))
}));
await browser.close();
server.close();

const leaked = (b) => (b.items || []).some((t) => /DEMO-ROW-MARKER/.test(t.description || ''));
const chartsSame = JSON.stringify(chartsBefore) === JSON.stringify(chartsAfter);
const checks = [
  ['demo.flaggedInStorage', demoStored >= 1, { demoStored }],
  ['demo.excludedFromRecordList', !leaked(listAfter) && listAfter.total === listBefore.total, { apiTotal: listAfter.total, before: listBefore.total }],
  ['demo.excludedFromSearch', !leaked(searchAfter) && searchAfter.total === 0, { q: 'DEMO-ROW-MARKER', total: searchAfter.total }],
  ['demo.excludedFromTypeFilter', !leaked(typeAfter), { type: 'income', total: typeAfter.total }],
  ['demo.excludedFromStatusFilter', !leaked(statusAfter), { status: 'posted', total: statusAfter.total }],
  ['demo.excludedFromMetrics', overviewAfter.income_minor === overviewBefore.income_minor && overviewAfter.expense_minor === overviewBefore.expense_minor, { before: overviewBefore.income_minor, after: overviewAfter.income_minor }],
  ['demo.excludedFromCharts', chartsSame && !JSON.stringify(chartsAfter).includes('999999'), { series: (chartsAfter.series || []).length, identical: chartsSame }],
  ['demo.notRendered', dom.markerVisible === false && dom.listHasDemoText === false, { markerVisible: dom.markerVisible, listHasDemoText: dom.listHasDemoText }],
  ['ui.demoScopeIndicatorsPresent', dom.scopeChips >= 6, { scopeChips: dom.scopeChips, states: dom.states }]
];
for (const [id, ok, detail] of checks) console.log((ok ? 'PASS' : 'FAIL') + '  ' + id + '  ' + JSON.stringify(detail));
const fails = checks.filter((c) => !c[1]).length;

// Persist the run so this gate is as auditable as the other three.
mkdirSync(resolve('artifacts'), { recursive: true });
writeFileSync(
  resolve('artifacts/t5-demo-isolation.json'),
  JSON.stringify({
    suite: 'demo-isolation',
    database: DB,
    finishedAt: new Date().toISOString(),
    totals: { total: checks.length, pass: checks.length - fails, fail: fails, level: 'browser+http' },
    checks: checks.map(([id, ok, detail]) => ({ id, ok, detail })),
  }, null, 2) + '\n',
);
console.log('results written to artifacts/t5-demo-isolation.json');
console.log('DEMO TOTAL ' + checks.length + ' · PASS ' + (checks.length - fails) + ' · FAIL ' + fails);
process.exit(fails ? 1 : 0);
