#!/usr/bin/env node
/**
 * Real-browser UI audit for the two auth surfaces.
 *
 * Drives headless Chromium (puppeteer-core + @sparticuz/chromium) against the
 * running server and MEASURES the rendered DOM at 360x800 and 1280x800:
 * document direction, Persian heading, label association, autocomplete tokens,
 * horizontal overflow, input rects inside the viewport, computed text contrast
 * for every visible text run, input-border and focus-ring contrast, the primary
 * button's hue, and the rendered error state after a real invalid submit.
 *
 * Usage: BASE_URL=http://127.0.0.1:8000 node scripts/ui-audit.mjs
 * Writes evidence/ui-audit.json and evidence/screenshots/*.png
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';

import { probeErrorState, probePage } from './probe-page.mjs';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8000';
const OUT = 'evidence';
const SHOTS = path.join(OUT, 'screenshots');
const PAGES = [
  { name: 'login', path: '/login' },
  { name: 'register', path: '/register' },
];
const VIEWPORTS = [
  { name: 'phone', width: 360, height: 800 },
  { name: 'desktop', width: 1280, height: 800 },
];

async function main() {
  await fs.mkdir(SHOTS, { recursive: true });

  const browser = await puppeteer.launch({
    args: [...chromium.args, '--font-render-hinting=none'],
    defaultViewport: null,
    executablePath: await chromium.executablePath(),
    headless: true,
  });

  const report = {
    base: BASE,
    generatedAt: new Date().toISOString(),
    viewports: [],
    errorState: null,
    screenshots: [],
  };

  try {
    for (const viewport of VIEWPORTS) {
      const results = [];
      for (const pageDef of PAGES) {
        const page = await browser.newPage();
        await page.setViewport({ width: viewport.width, height: viewport.height, deviceScaleFactor: 1 });
        await page.goto(BASE + pageDef.path, { waitUntil: 'networkidle0' });
        const measured = await page.evaluate(probePage);
        results.push({ page: pageDef.name, ...measured });

        const shot = path.join(SHOTS, `${pageDef.name}-${viewport.width}.png`);
        await page.screenshot({ path: shot });
        report.screenshots.push(shot);
        await page.close();
      }
      report.viewports.push({ name: viewport.name, width: viewport.width, height: viewport.height, pages: results });
    }

    // Rendered error state: submit the login form empty and capture what a user sees.
    const page = await browser.newPage();
    await page.setViewport({ width: 360, height: 800, deviceScaleFactor: 1 });
    await page.goto(BASE + '/login', { waitUntil: 'networkidle0' });
    await page.click('button[type="submit"]');
    await new Promise((resolve) => setTimeout(resolve, 300));
    report.errorState = await page.evaluate(probeErrorState);
    const shot = path.join(SHOTS, 'login-error-360.png');
    await page.screenshot({ path: shot });
    report.screenshots.push(shot);
    await page.close();

    // A real server-side rejection (wrong password shape) must be rendered truthfully.
    const serverPage = await browser.newPage();
    await serverPage.setViewport({ width: 360, height: 800, deviceScaleFactor: 1 });
    await serverPage.goto(BASE + '/login', { waitUntil: 'networkidle0' });
    await serverPage.type('#login-email', 'not-an-account@example.com');
    await serverPage.type('#login-password', 'wrong-password-1');
    await serverPage.click('button[type="submit"]');
    await new Promise((resolve) => setTimeout(resolve, 900));
    report.serverRejection = await serverPage.evaluate(probeErrorState);
    const rejectionShot = path.join(SHOTS, 'login-server-rejection-360.png');
    await serverPage.screenshot({ path: rejectionShot });
    report.screenshots.push(rejectionShot);
    await serverPage.close();
  } finally {
    await browser.close();
  }

  await fs.writeFile(path.join(OUT, 'ui-audit.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error('ui-audit failed:', error);
  process.exit(1);
});
