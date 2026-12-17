#!/usr/bin/env node
/**
 * Real-browser geometry + behaviour audit for the dashboard.
 *
 * Drives a real headless Chromium (puppeteer-core + @sparticuz/chromium) against a
 * running server and MEASURES the rendered result at phone and desktop widths:
 * horizontal overflow, clipped text, metric grid columns, tap rectangles, RTL focus
 * order, chart accessibility, and the per-section loading/empty/error+retry states.
 *
 * Usage: BASE_URL=http://127.0.0.1:4199 node scripts/browser-geometry.mjs
 * Writes artifacts/t4-browser-geometry.json and artifacts/screenshots/*.png
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';

// Either point it at a running server (BASE_URL=...) or let it start its own in-process
// server on an ephemeral port against --db (default: the seeded demo database).
const argvDbIndex = process.argv.indexOf('--db');
const DB_PATH = argvDbIndex > -1 ? process.argv[argvDbIndex + 1] : 'data/accounting.db';
const BASE = process.env.BASE_URL || null;
const OUT_DIR = 'artifacts';
const SHOT_DIR = path.join(OUT_DIR, 'screenshots');
const VIEWPORTS = [
  { name: 'phone', width: 390, height: 844, deviceScaleFactor: 2 },
  { name: 'desktop', width: 1440, height: 900, deviceScaleFactor: 1 },
];

const MONEY_FIELDS = [
  'income_minor',
  'expense_minor',
  'net_profit_minor',
  'cash_balance_minor',
  'receivables_minor',
  'payables_minor',
];

/** Convert Persian/Arabic-Indic digits to ASCII and strip separators. */
const toAsciiDigits = (s) =>
  String(s)
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.codePointAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/g, (d) => String(d.codePointAt(0) - 0x0660))
    .replace(/[^\d-]/g, '');

const results = { base: BASE || '(self-served)', db: DB_PATH, startedAt: new Date().toISOString(), viewports: [], api: {}, checks: [] };

function check(id, ok, detail) {
  results.checks.push({ id, ok: Boolean(ok), detail });
  return ok;
}

/* ------------------------------------------------------------------ in-page audit */
function auditPage({ selectors }) {
  const rect = (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  };
  // Elements hidden with the visually-hidden pattern (1px box + clip) are painted nowhere,
  // so they must not count as clipped or offscreen content.
  const isPainted = (el) => {
    let node = el;
    while (node && node.nodeType === 1) {
      const cs = getComputedStyle(node);
      if (cs.visibility === 'hidden' || cs.display === 'none' || cs.opacity === '0') return false;
      if (cs.clipPath && cs.clipPath !== 'none' && /inset\(50%|circle\(0/.test(cs.clipPath)) return false;
      const r = node.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) return false;
      node = node.parentElement;
    }
    return true;
  };
  const isVisible = (el) => {
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || cs.opacity === '0') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && isPainted(el);
  };
  const pathOf = (el) => {
    const bits = [];
    let node = el;
    while (node && node.nodeType === 1 && bits.length < 4) {
      const id = node.id ? `#${node.id}` : '';
      const cls = node.classList.length ? `.${[...node.classList].slice(0, 2).join('.')}` : '';
      bits.unshift(`${node.tagName.toLowerCase()}${id}${cls}`);
      node = node.parentElement;
    }
    return bits.join('>');
  };

  const vw = document.documentElement.clientWidth;
  const docScrollWidth = document.documentElement.scrollWidth;

  // Elements that overflow their own box (i.e. content visibly clipped or spilling).
  const clipped = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!isVisible(el)) continue;
    const cs = getComputedStyle(el);
    const clipsX = cs.overflowX !== 'visible';
    if (clipsX && el.scrollWidth > el.clientWidth + 1) {
      clipped.push({ sel: pathOf(el), scrollWidth: el.scrollWidth, clientWidth: el.clientWidth });
    }
  }

  // Elements whose painted box escapes the viewport horizontally.
  const offscreen = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!isVisible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right > vw + 1 || r.left < -1) {
      offscreen.push({ sel: pathOf(el), left: Math.round(r.left), right: Math.round(r.right) });
    }
  }

  const metricsGrid = document.querySelector(selectors.metrics);
  const gridStyle = metricsGrid ? getComputedStyle(metricsGrid) : null;
  const gridColumns = gridStyle
    ? gridStyle.gridTemplateColumns.split(/\s+/).filter((t) => t && t !== 'none' && !t.startsWith('repeat('))
    : [];

  const cards = [...document.querySelectorAll(selectors.metricCard)].map((card) => ({
    label: card.querySelector(selectors.metricLabel)?.textContent.trim() ?? '',
    valueText: card.querySelector(selectors.metricValue)?.textContent.trim() ?? '',
    rect: rect(card),
  }));

  const labelledByText = (svg) => {
    const ids = (svg.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
    return ids.map((id) => document.getElementById(id)?.textContent ?? '').join(' ').trim();
  };
  const charts = [...document.querySelectorAll(selectors.chart)].map((svg) => {
    const card = svg.closest('article, figure, .chart-card');
    const label =
      svg.getAttribute('aria-label') || labelledByText(svg) || svg.querySelector('title')?.textContent || '';
    return {
      id: svg.id || svg.parentElement?.id || '(no id)',
      heading: card?.querySelector('h3, figcaption')?.textContent.trim() ?? '',
      role: svg.getAttribute('role') || '(none)',
      labelledBy: svg.getAttribute('aria-labelledby') || null,
      hasAriaLabel: Boolean(label && label.trim().length > 3),
      summary: label.trim().slice(0, 200),
      rects: svg.querySelectorAll('rect').length,
      circles: svg.querySelectorAll('circle').length,
      marks: svg.querySelectorAll('rect, path, circle, line, polyline, polygon').length,
    };
  });

  const tableRows = (sel) => document.querySelectorAll(`${sel} tbody tr`).length;

  const interactive = [...document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])')]
    .filter(isVisible)
    .map((el) => ({ sel: pathOf(el), ...rect(el), tag: el.tagName.toLowerCase() }));

  const fontChecks = {
    base: getComputedStyle(document.body).fontFamily,
    bundledLoaded: document.fonts ? document.fonts.check('16px "Persian UI"') : null,
    vazirLoaded: document.fonts ? document.fonts.check('16px "Vazirmatn"') : null,
  };

  // Stacked-table behaviour at phone width: every cell must name its own field and the
  // wrapper must not need horizontal scrolling.
  const tableWraps = [...document.querySelectorAll('.table-wrap')];
  const cells = [...document.querySelectorAll('.table tbody td')];
  const stackedTables = {
    applies: window.matchMedia('(max-width: 719px)').matches,
    cells: cells.length,
    withLabelAttr: cells.filter((td) => td.dataset.label).length,
    withPseudoLabel: cells.filter((td) => {
      const content = getComputedStyle(td, '::before').content;
      return content && content !== 'none' && content !== 'normal';
    }).length,
    wrappingOverflow: tableWraps.filter((wrap) => wrap.scrollWidth > wrap.clientWidth + 1).length,
    tableDisplay: cells.length ? getComputedStyle(cells[0]).display : '(no cells)',
  };

  const painted = [...document.querySelectorAll('svg, canvas')].filter(isVisible);

  return {
    dir: document.documentElement.getAttribute('dir'),
    lang: document.documentElement.getAttribute('lang'),
    compatDirection: getComputedStyle(document.documentElement).direction,
    viewportWidth: vw,
    docScrollWidth,
    horizontalOverflow: docScrollWidth > vw + 1,
    clipped,
    offscreen,
    gridColumns: { count: gridColumns.length, tracks: gridColumns },
    cards,
    charts,
    paintedVisualizations: painted.length,
    tables: {
      transactions: tableRows(selectors.transactionsTable),
      invoices: tableRows(selectors.invoicesTable),
      accounts: tableRows(selectors.accountsList),
    },
    stackedTables,
    interactive,
    smallTapTargets: interactive.filter((el) => el.h < 44 || el.w < 44),
    fontChecks,
    scopeChips: [...document.querySelectorAll('[data-scope]')].map((c) => ({
      id: c.id,
      scope: c.getAttribute('data-scope'),
      text: c.textContent.trim(),
    })),
    emptyNotices: [...document.querySelectorAll(selectors.emptyNotice)].map((n) => n.textContent.trim()),
  };
}

/* ---------------------------------------------------------------------- focus order */
async function focusOrder(page, steps = 14) {
  await page.evaluate(() => {
    document.querySelector('[data-focus-start], a, button')?.focus();
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  });
  const trail = [];
  for (let i = 0; i < steps; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await page.keyboard.press('Tab');
    // eslint-disable-next-line no-await-in-loop
    const info = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const r = el.getBoundingClientRect();
      return {
        tag: el.tagName.toLowerCase(),
        id: el.id || null,
        text: (el.getAttribute('aria-label') || el.textContent || el.getAttribute('name') || '').trim().slice(0, 40),
        x: Math.round(r.x),
        y: Math.round(r.y),
      };
    });
    if (!info) break;
    trail.push(info);
  }
  return trail;
}

/* ------------------------------------------------------------------------- main */
async function run() {
  await fs.mkdir(SHOT_DIR, { recursive: true });
  let base = BASE;
  let ownServer = null;
  if (!base) {
    const { startServer } = await import('../src/api/server.mjs');
    ownServer = await startServer({ dbPath: DB_PATH, port: 0 });
    base = ownServer.url;
    results.base = base;
    console.log(`self-served ${base} from ${DB_PATH}`);
  }
  try {
    await auditServer(base, ownServer);
  } finally {
    if (ownServer) await new Promise((resolve) => ownServer.server.close(resolve));
  }
}

async function auditServer(base, ownServer) {
  const apiOverview = await (await fetch(`${base}/api/overview`)).json();
  const apiCharts = await (await fetch(`${base}/api/charts`)).json();
  const apiTx = await (await fetch(`${base}/api/transactions?limit=8`)).json();
  const apiInvoices = await (await fetch(`${base}/api/invoices`)).json();
  results.api = {
    overview: apiOverview,
    chartSeries: Object.fromEntries(
      Object.entries(apiCharts).map(([k, v]) => [k, Array.isArray(v) ? v.length : Array.isArray(v?.points) ? v.points.length : null]),
    ),
    transactions: apiTx.items?.length ?? 0,
    invoices: apiInvoices.items?.length ?? 0,
  };

  const selectors = {
    metrics: '#overview-body ul.metrics',
    metricCard: 'li.metric',
    metricLabel: '.metric__label',
    metricValue: '.metric__value',
    chart: '#charts-body svg[role="img"], #charts-body svg',
    transactionsTable: '#transactions-body table',
    invoicesTable: '#invoices-body table',
    accountsList: '#accounts-body li.account',
    emptyNotice: '.state, [role="status"] p.state__title',
  };

  const browser = await puppeteer.launch({
    args: chromium.args,
    executablePath: await chromium.executablePath(),
    headless: true,
  });

  try {
    for (const vp of VIEWPORTS) {
      const page = await browser.newPage();
      await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: vp.deviceScaleFactor });
      const consoleErrors = [];
      page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
      page.on('pageerror', (e) => consoleErrors.push(String(e)));

      await page.goto(`${base}/`, { waitUntil: 'networkidle2' });
      await page.waitForFunction(() => document.querySelectorAll('[data-scope="live"]').length >= 5, { timeout: 15000 });
      await new Promise((r) => setTimeout(r, 350));

      const audit = await page.evaluate(auditPage, { selectors });
      audit.viewport = vp.name;
      audit.consoleErrors = consoleErrors;
      audit.focusTrail = await focusOrder(page);
      await page.screenshot({ path: path.join(SHOT_DIR, `dashboard-${vp.name}.png`), fullPage: true });
      results.viewports.push(audit);

      const p = (id, ok, detail) => check(`${vp.name}:${id}`, ok, detail);
      p('rtl-direction', audit.dir === 'rtl' && audit.compatDirection === 'rtl', { dir: audit.dir, computed: audit.compatDirection });
      p('persian-lang', audit.lang === 'fa', audit.lang);
      p('no-horizontal-overflow', !audit.horizontalOverflow, {
        docScrollWidth: audit.docScrollWidth,
        viewportWidth: audit.viewportWidth,
      });
      p('no-clipped-text', audit.clipped.length === 0, audit.clipped.slice(0, 4));
      p('nothing-offscreen', audit.offscreen.length === 0, audit.offscreen.slice(0, 4));
      p('six-metric-cards', audit.cards.length === 6, audit.cards.length);
      p(
        vp.name === 'desktop' ? 'metric-grid-3-cols' : 'metric-grid-1-col',
        vp.name === 'desktop' ? audit.gridColumns.count === 3 : audit.gridColumns.count === 1,
        audit.gridColumns,
      );
      const seriesTotal = Object.values(results.api.chartSeries).reduce((a, b) => a + (b ?? 0), 0);
      const chartsScope = audit.scopeChips.find((c) => c.id === 'charts-scope');
      if (seriesTotal === 0) {
        p(
          'charts-empty-state-instead-of-blank-chart',
          audit.charts.length === 0 && chartsScope?.scope === 'empty',
          { charts: audit.charts.length, scope: chartsScope },
        );
      } else {
        p(
          'four-charts-with-summary',
          audit.charts.length === 4 && audit.charts.every((c) => c.hasAriaLabel && c.marks > 0),
          audit.charts,
        );
      }
      // Each chart's drawn marks must equal the series length the API returned.
      const n = results.api.chartSeries;
      const binding = audit.charts.map((c) => {
        let expected = null;
        if (c.heading.includes('درآمد در برابر هزینه')) expected = { rects: 2 * n.incomeVsExpenses };
        else if (c.heading.includes('جریان نقدی')) expected = { rects: n.monthlyCashFlow };
        else if (c.heading.includes('روند سود')) expected = { circles: n.profitTrend };
        else if (c.heading.includes('توزیع هزینه')) expected = { rects: 2 * n.expenseDistribution };
        const ok =
          expected !== null &&
          Object.entries(expected).every(([mark, count]) => c[mark] === count);
        return { heading: c.heading, rects: c.rects, circles: c.circles, expected, ok };
      });
      if (seriesTotal > 0) p('charts-bind-returned-series', binding.length === 4 && binding.every((b) => b.ok), binding);
      p('transactions-rows-match-api', audit.tables.transactions === results.api.transactions, {
        rendered: audit.tables.transactions,
        api: results.api.transactions,
      });
      p('invoices-rows-match-api', audit.tables.invoices === results.api.invoices, {
        rendered: audit.tables.invoices,
        api: results.api.invoices,
      });
      p('tap-targets-44', audit.smallTapTargets.length === 0, audit.smallTapTargets.slice(0, 6));
      const st = audit.stackedTables;
      if (st.applies) {
        p(
          'stacked-tables-labelled',
          st.cells > 0 &&
            st.withLabelAttr === st.cells &&
            st.withPseudoLabel === st.cells &&
            st.wrappingOverflow === 0,
          st,
        );
      } else {
        p('tables-not-stacked', st.tableDisplay === 'table-cell', st);
      }
      p('no-console-errors', consoleErrors.length === 0, consoleErrors.slice(0, 4));

      // Metric values must equal the API figures, digit-for-digit after normalisation.
      const apiValuePairs = audit.cards.map((card) => {
        const digits = toAsciiDigits(card.valueText);
        const match = MONEY_FIELDS.find((f) => String(apiOverview[f]) === digits);
        return { label: card.label, rendered: card.valueText, digits, matchedField: match ?? null };
      });
      p('metric-values-equal-api', apiValuePairs.every((pair) => pair.matchedField), apiValuePairs);

      // RTL focus order: for stops sharing a row, x must not increase.
      let rtlOrderOk = true;
      const violations = [];
      for (let i = 1; i < audit.focusTrail.length; i += 1) {
        const prev = audit.focusTrail[i - 1];
        const cur = audit.focusTrail[i];
        if (Math.abs(cur.y - prev.y) < 8 && cur.x > prev.x + 4) {
          rtlOrderOk = false;
          violations.push({ prev, cur });
        }
      }
      p('rtl-focus-order', rtlOrderOk, { stops: audit.focusTrail.length, violations: violations.slice(0, 3) });

      await page.close();
    }

    /* --------------------------------------------- empty date range renders empty state */
    const emptyPage = await browser.newPage();
    await emptyPage.setViewport({ width: 1440, height: 900 });
    await emptyPage.goto(`${base}/`, { waitUntil: 'networkidle2' });
    await emptyPage.waitForFunction(() => document.querySelectorAll('[data-scope="live"]').length >= 5);
    await emptyPage.evaluate(() => {
      const from = document.querySelector('#range-from');
      const to = document.querySelector('#range-to');
      const form = document.querySelector('#range-form');
      const set = (el, value) => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      set(from, '2031-01-01');
      set(to, '2031-01-31');
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await emptyPage.waitForFunction(
      () =>
        document.querySelectorAll('#charts-scope[data-scope="empty"], #transactions-scope[data-scope="empty"]').length === 2,
      { timeout: 15000 },
    );
    const emptyAudit = await emptyPage.evaluate(auditPage, { selectors });
    await emptyPage.screenshot({ path: path.join(SHOT_DIR, 'dashboard-empty-range.png'), fullPage: true });
    results.emptyRange = {
      emptyChipCount: emptyAudit.scopeChips.filter((c) => c.scope === 'empty').length,
      chipScopes: Object.fromEntries(emptyAudit.scopeChips.map((c) => [c.id, c.scope])),
      transactionRows: emptyAudit.tables.transactions,
      invoiceRows: emptyAudit.tables.invoices,
      cards: emptyAudit.cards.map((c) => c.valueText),
      emptyNotices: emptyAudit.emptyNotices.slice(0, 4),
    };
    // Invoices are not date-range scoped, so they legitimately keep their rows; the
    // range-scoped tables and charts must go empty instead of rendering zero-filled rows.
    check(
      'empty-range:range-scoped-sections-empty',
      emptyAudit.tables.transactions === 0 &&
        emptyAudit.scopeChips.some((c) => c.id === 'charts-scope' && c.scope === 'empty') &&
        emptyAudit.scopeChips.some((c) => c.id === 'transactions-scope' && c.scope === 'empty') &&
        emptyAudit.tables.invoices === results.api.invoices,
      results.emptyRange,
    );
    check(
      'empty-range:explicit-empty-state',
      emptyAudit.scopeChips.filter((c) => c.scope === 'empty').length >= 2 &&
        emptyAudit.scopeChips.some((c) => c.id === 'charts-scope' && c.scope === 'empty'),
      results.emptyRange,
    );
    await emptyPage.close();

    /* ------------------------------------- error state + working retry (real interception) */
    const errPage = await browser.newPage();
    await errPage.setViewport({ width: 1440, height: 900 });
    let blockReports = true;
    await errPage.setRequestInterception(true);
    errPage.on('request', (req) => {
      if (blockReports && /\/api\/reports\//.test(req.url())) req.abort('failed');
      else req.continue();
    });
    await errPage.goto(`${base}/`, { waitUntil: 'networkidle2' });
    await errPage.waitForFunction(() => document.querySelectorAll('[data-scope="offline"]').length >= 1, { timeout: 15000 });
    const errState = await errPage.evaluate(() => {
      const alerts = [...document.querySelectorAll('[role="alert"]')];
      const retry = [...document.querySelectorAll('[role="alert"] button, .state--error button')];
      return {
        alerts: alerts.map((a) => a.textContent.trim().slice(0, 90)),
        retryButtons: retry.map((b) => b.textContent.trim()),
        liveChips: document.querySelectorAll('[data-scope="live"]').length,
        offlineChips: document.querySelectorAll('[data-scope="offline"]').length,
      };
    });
    await errPage.screenshot({ path: path.join(SHOT_DIR, 'dashboard-error-state.png'), fullPage: true });
    check('error-state:alert-with-retry', errState.alerts.length >= 1 && errState.retryButtons.length >= 1, errState);

    blockReports = false;
    const retried = await errPage.evaluate(() => {
      const btn = document.querySelector('[role="alert"] button, .state--error button');
      if (!btn) return false;
      btn.click();
      return true;
    });
    let recovered = false;
    try {
      await errPage.waitForFunction(() => document.querySelectorAll('[data-scope="offline"]').length === 0, { timeout: 15000 });
      recovered = true;
    } catch {
      recovered = false;
    }
    const afterRetry = await errPage.evaluate(() => ({
      liveChips: document.querySelectorAll('[data-scope="live"], [data-scope="empty"]').length,
      offlineChips: document.querySelectorAll('[data-scope="offline"]').length,
      alerts: document.querySelectorAll('[role="alert"]').length,
    }));
    results.retry = { clicked: retried, recovered, afterRetry };
    check('error-state:retry-recovers', retried && recovered, results.retry);
    await errPage.close();
  } finally {
    await browser.close();
  }

  results.finishedAt = new Date().toISOString();
  results.totals = {
    checks: results.checks.length,
    passed: results.checks.filter((c) => c.ok).length,
    failed: results.checks.filter((c) => !c.ok).length,
  };
  await fs.writeFile(path.join(OUT_DIR, 't4-browser-geometry.json'), JSON.stringify(results, null, 2));

  for (const c of results.checks) {
    console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.id}${c.ok ? '' : `  ${JSON.stringify(c.detail)}`}`);
  }
  console.log(`\nBROWSER TOTAL ${results.totals.checks} · PASS ${results.totals.passed} · FAIL ${results.totals.failed}`);
  process.exitCode = results.totals.failed === 0 ? 0 : 1;
}

run().catch((err) => {
  console.error('browser-geometry crashed:', err);
  process.exitCode = 2;
});
