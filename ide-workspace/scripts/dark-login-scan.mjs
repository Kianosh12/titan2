import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const ROOT = process.cwd();
const PORT = 4791;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };

const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
  if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end('nf'); }
  res.writeHead(200, { 'content-type': MIME[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
});
await new Promise(r => server.listen(PORT, '127.0.0.1', r));

const targets = [
  'login.html', 'login-fa.html', 'index.html',
  'public/login.html', 'public/login-fa.html', 'public/login-glass.html',
  'public/green-login.html', 'public/dashboard-lite.html',
];

const executablePath = fs.existsSync('/opt/pw-browsers/chromium-1248/chrome-linux64/chrome')
  ? '/opt/pw-browsers/chromium-1248/chrome-linux64/chrome' : undefined;

const browser = await puppeteer.launch({ executablePath, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });

const rows = [];
for (const t of targets) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  await page.goto(`http://127.0.0.1:${PORT}/${t}`, { waitUntil: 'networkidle0' });
  const data = await page.evaluate(() => {
    const cs = el => el ? getComputedStyle(el) : null;
    const lum = c => {
      const m = c.match(/[\d.]+/g); if (!m) return null;
      const [r, g, b] = m.slice(0, 3).map(Number).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const form = document.querySelector('form');
    const box = form ? (form.closest('main,section,div[class*=card],div[class*=panel],div[class*=login]') || form) : null;
    const b = cs(document.body), bx = box ? cs(box) : null;
    const inp = document.querySelector('input[type=password]');
    const ic = inp ? cs(inp) : null;
    const btn = document.querySelector('button[type=submit],button');
    const bc = btn ? cs(btn) : null;
    const L1 = b ? lum(b.backgroundColor) : null, L2 = bx ? lum(bx.backgroundColor) : null;
    const ratio = (L1 != null && L2 != null) ? (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05) : null;
    return {
      colorScheme: b ? b.colorScheme : null,
      bodyBg: b ? b.backgroundColor : null,
      bodyColor: b ? b.color : null,
      boxTag: box ? box.tagName + (box.id ? '#' + box.id : '') : null,
      boxBg: bx ? bx.backgroundColor : null,
      boxColor: bx ? bx.color : null,
      inputBg: ic ? ic.backgroundColor : null,
      inputColor: ic ? ic.color : null,
      btnBg: bc ? bc.backgroundColor : null,
      btnColor: bc ? bc.color : null,
      contrastBodyVsBox: ratio ? Number(ratio.toFixed(2)) : null,
      hasThemeToggle: !!document.querySelector('[data-theme],[id*=theme],[class*=theme-toggle],[class*=toggle]'),
    };
  });
  rows.push({ file: t, ...data, errors: errs });
  if (t === 'public/login-glass.html' || t === 'public/dashboard-lite.html' || t === 'login.html') {
    await page.screenshot({ path: `evidence/dark-${t.replace(/[\/]/g, '_')}.png`, fullPage: true });
  }
  await page.close();
}

await browser.close();
server.close();
console.log(JSON.stringify(rows, null, 2));
