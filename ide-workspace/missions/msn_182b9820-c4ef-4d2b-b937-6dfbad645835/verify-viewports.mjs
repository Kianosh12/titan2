import fs from 'node:fs';
import path from 'node:path';
import puppeteer from '/tmp/freepi-workspace/node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js';

function findChrome() {
  const roots = [
    path.join(process.env.HOME || '/root', '.cache', 'puppeteer'),
    '/root/.cache/puppeteer',
    '/usr/bin', '/usr/local/bin', '/opt'
  ];
  const names = new Set(['chrome', 'chrome-headless-shell', 'chromium', 'chromium-browser', 'headless_shell']);
  const out = [];
  const walk = (dir, depth) => {
    if (depth < 0 || out.length) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length) return;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, depth - 1);
      else if (names.has(e.name)) out.push(p);
      else if (/^(chrome|chrome-headless-shell|headless_shell)$/.test(e.name)) out.push(p);
    }
  };
  for (const r of roots) { walk(r, 4); if (out.length) break; }
  return out[0] || null;
}

const exe = process.env.CHROME_PATH || findChrome();
if (!exe) { console.log(JSON.stringify({ error: 'no-chromium-found' })); process.exit(1); }

const url = 'http://127.0.0.1:5173/login.html';
const browser = await puppeteer.launch({ executablePath: exe, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const results = [];
for (const vp of [{ w: 1280, h: 800 }, { w: 375, h: 812 }]) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.setViewport({ width: vp.w, height: vp.h, deviceScaleFactor: 1 });
  await page.goto(url, { waitUntil: 'load' });
  const data = await page.evaluate(() => {
    const de = document.documentElement;
    const card = document.querySelector('.card').getBoundingClientRect();
    const btn = document.querySelector('.submit').getBoundingClientRect();
    const lab = document.querySelector('label[for=username]').getBoundingClientRect();
    const inp = document.getElementById('username').getBoundingClientRect();
    return {
      innerWidth: window.innerWidth,
      scrollWidth: de.scrollWidth,
      clientWidth: de.clientWidth,
      cardWidth: card.width,
      cardCenterDelta: Math.abs((card.left + card.width / 2) - window.innerWidth / 2),
      buttonHeight: btn.height,
      inputHeight: inp.height,
      labelInputLeftDiff: Math.abs(lab.left - inp.left),
      labelInputRightDiff: Math.abs(lab.right - inp.right),
      horizontalOverflow: de.scrollWidth > de.clientWidth
    };
  });
  results.push({ viewport: vp, ...data, consoleErrors: errors });
  if (vp.w === 1280) await page.screenshot({ path: 'screenshots/login-desktop-1280x800.png' });
  else await page.screenshot({ path: 'screenshots/login-mobile-375x812.png', fullPage: true });
  await page.close();
}
await browser.close();
console.log(JSON.stringify({ chrome: exe, results }, null, 2));
