// Build reports/rate-report.pdf from reports/rate-report.html and check structure.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const ROOT = process.cwd();
const PORT = 4797;
const SRC = 'reports/rate-report.html';
const OUT = 'reports/rate-report.pdf';

const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
  if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end('nf'); }
  res.writeHead(200, { 'content-type': p.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
});
await new Promise(r => server.listen(PORT, '127.0.0.1', r));

const browser = await puppeteer.launch({
  executablePath: '/opt/pw-browsers/chromium-1248/chrome-linux64/chrome',
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage();
const consoleErrors = [];
page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', e => consoleErrors.push('pageerror: ' + e.message));

await page.emulateMediaType('print');
await page.setViewport({ width: 794, height: 1123 }); // A4 at 96dpi
await page.goto(`http://127.0.0.1:${PORT}/${SRC}`, { waitUntil: 'networkidle0' });

// geometry: nothing should overflow the printable page width
const geo = await page.evaluate(() => {
  const de = document.documentElement;
  const table = document.querySelector('table').getBoundingClientRect();
  const cards = [...document.querySelectorAll('ul, .note, .src, footer')].map(el => {
    const r = el.getBoundingClientRect();
    return { tag: el.tagName, right: +r.right.toFixed(1), left: +r.left.toFixed(1) };
  });
  return {
    scrollWidth: de.scrollWidth,
    clientWidth: de.clientWidth,
    contentHeight: Math.ceil(document.body.getBoundingClientRect().height),
    tableWidth: +table.width.toFixed(1),
    overflowX: de.scrollWidth - de.clientWidth,
    cardsOutOfBounds: cards.filter(c => c.left < -0.5 || c.right > de.clientWidth + 0.5),
  };
});

await page.pdf({
  path: OUT,
  format: 'A4',
  printBackground: true,
  margin: { top: '16mm', right: '15mm', bottom: '14mm', left: '15mm' },
  preferCSSPageSize: true,
});
await browser.close();
server.close();

const buf = fs.readFileSync(OUT);
const raw = buf.toString('latin1');
const pageCount = (raw.match(/\/Type\s*\/Page[^s]/g) || []).length;
const countField = (raw.match(/\/Count\s+(\d+)/g) || []).join(',');
const boxes = [...raw.matchAll(/\/MediaBox\s*\[([^\]]+)\]/g)].map(m => m[1].trim());
const out = {
  bytes: buf.length,
  startsWithPDF: raw.startsWith('%PDF-'),
  version: raw.slice(0, 8),
  pageObjects: pageCount,
  countFields: countField,
  mediaBoxes: [...new Set(boxes)],
  embeddedFontFiles: (raw.match(/\/FontFile2?3?/g) || []).length,
  hasDejaVu: /DejaVu/.test(raw),
  consoleErrors,
  geometry: geo,
};
console.log(JSON.stringify(out, null, 2));
