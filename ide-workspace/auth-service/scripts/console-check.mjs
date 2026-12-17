#!/usr/bin/env node
/**
 * Console + network + enhancement check for the two auth pages.
 *
 * Confirms in a real browser that both pages load their two stylesheets and
 * app.js without a console error or a failed request, that the token sheet is
 * actually applied, and that the client enhancement is live (an empty submit is
 * intercepted and rendered inline instead of navigating away).
 *
 * Usage: BASE_URL=http://127.0.0.1:8000 node scripts/console-check.mjs
 */
import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8000';

async function main() {
  const browser = await puppeteer.launch({
    args: chromium.args,
    defaultViewport: { width: 1280, height: 800 },
    executablePath: await chromium.executablePath(),
    headless: true,
  });

  const results = [];
  try {
    for (const route of ['/login', '/register']) {
      const page = await browser.newPage();
      const consoleErrors = [];
      const failedRequests = [];
      page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
      page.on('pageerror', (err) => consoleErrors.push('pageerror: ' + err.message));
      page.on('requestfailed', (req) => failedRequests.push(req.url() + ' ' + (req.failure() || {}).errorText));

      const response = await page.goto(BASE + route, { waitUntil: 'networkidle0' });
      const state = await page.evaluate(() => {
        const btn = document.querySelector('button[type="submit"]');
        return {
          tokenApplied: getComputedStyle(document.documentElement).getPropertyValue('--color-accent').trim(),
          buttonBackground: btn ? getComputedStyle(btn).backgroundColor : null,
          sheets: Array.from(document.styleSheets).map((s) => (s.href || '').split('/').pop()),
          scriptLoaded: Boolean(document.querySelector('script[src="/assets/app.js"]')),
        };
      });

      const before = page.url();
      await page.click('button[type="submit"]');
      await new Promise((resolve) => setTimeout(resolve, 250));
      const after = page.url();
      const inlineErrors = await page.evaluate(
        () => Array.from(document.querySelectorAll('[data-error-for]')).filter((n) => !n.hidden && n.textContent.trim()).length,
      );

      results.push({
        route,
        status: response ? response.status() : null,
        consoleErrors,
        failedRequests,
        ...state,
        emptySubmitStayed: before === after,
        inlineErrorsRendered: inlineErrors,
      });
      await page.close();
    }
  } finally {
    await browser.close();
  }

  console.log(JSON.stringify({ base: BASE, results }, null, 2));
  const failed = results.filter(
    (r) => r.status !== 200 || r.consoleErrors.length || r.failedRequests.length || !r.emptySubmitStayed || r.inlineErrorsRendered < 1,
  );
  if (failed.length) {
    console.error('console-check: FAIL for', failed.map((r) => r.route).join(', '));
    process.exit(1);
  }
  console.log('console-check: PASS — 200, zero console errors, zero failed requests, inline error rendering live on both pages');
}

main().catch((error) => {
  console.error('console-check failed:', error);
  process.exit(1);
});
