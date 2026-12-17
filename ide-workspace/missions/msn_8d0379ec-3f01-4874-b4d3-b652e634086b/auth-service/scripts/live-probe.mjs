#!/usr/bin/env node
/* Compact live probe: HTTP status, console errors, dir, labels, autocomplete,
   overflow and per-input viewport containment for both surfaces at both widths. */
import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8000';
const browser = await puppeteer.launch({
  args: chromium.args,
  defaultViewport: null,
  executablePath: await chromium.executablePath(),
  headless: true,
});

for (const width of [360, 1280]) {
  for (const route of ['/login', '/register']) {
    const page = await browser.newPage();
    await page.setViewport({ width, height: 800 });
    const consoleErrors = [];
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    const res = await page.goto(BASE + route, { waitUntil: 'networkidle0' });
    const out = await page.evaluate(() => ({
      dir: document.documentElement.dir,
      heading: document.querySelector('h1').textContent.trim(),
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      submitButton: Boolean(document.querySelector('button[type="submit"]')),
      inputs: Array.from(document.querySelectorAll('input')).map((i) => {
        const r = i.getBoundingClientRect();
        return {
          id: i.id,
          autocomplete: i.getAttribute('autocomplete'),
          labelResolved: Boolean(document.querySelector('label[for="' + i.id + '"]')),
          rectInsideViewport: r.left >= 0 && r.right <= window.innerWidth + 0.5,
          width: Math.round(r.width),
        };
      }),
    }));
    console.log(JSON.stringify({ route, width, status: res.status(), consoleErrors, ...out }));
    await page.close();
  }
}
await browser.close();
