import puppeteer from 'puppeteer-core';
import chromium from '@sparticuz/chromium';

const browser = await puppeteer.launch({
  executablePath: await chromium.executablePath(),
  args: [...chromium.args, '--no-sandbox', '--disable-dev-shm-usage'],
  defaultViewport: { width: 1280, height: 1000 },
});
const page = await browser.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('requestfailed', (r) => errors.push('reqfail: ' + r.url()));

await page.goto('http://127.0.0.1:4188/', { waitUntil: 'networkidle0' });
await page.waitForFunction(() => document.querySelectorAll('#rows tr').length > 1);

const desktop = await page.evaluate(() => ({
  status: document.getElementById('status').textContent,
  kpis: ['students','active','courses','profs','gpa','cap'].map((k) => document.getElementById('k-'+k).textContent.trim()),
  facultyBars: document.querySelectorAll('#chart-faculty rect').length,
  termBars: document.querySelectorAll('#chart-terms rect').length,
  facultyLabels: [...document.querySelectorAll('#chart-faculty text')].map(t => t.textContent).slice(0, 12),
  rows: document.querySelectorAll('#rows tr').length,
  count: document.getElementById('count').textContent,
  facultyOptions: document.querySelectorAll('#faculty option').length,
  firstRow: [...document.querySelectorAll('#rows tr')[0].children].map(td => td.textContent.trim()),
  chips: [...new Set([...document.querySelectorAll('#rows .chip')].map(c => c.className))],
  hScroll: document.documentElement.scrollWidth > document.documentElement.clientWidth,
}));

// search filter through the API
await page.type('#q', 'فرهادی');
await new Promise(r => setTimeout(r, 700));
const searched = await page.evaluate(() => ({
  rows: document.querySelectorAll('#rows tr').length,
  count: document.getElementById('count').textContent,
  allMatch: [...document.querySelectorAll('#rows tr')].every(tr => tr.textContent.includes('فرهادی')),
}));

// faculty filter
await page.evaluate(() => { document.getElementById('q').value = ''; });
await page.select('#faculty', 'med');
await new Promise(r => setTimeout(r, 700));
const filtered = await page.evaluate(() => ({
  rows: document.querySelectorAll('#rows tr').length,
  count: document.getElementById('count').textContent,
  faculties: [...new Set([...document.querySelectorAll('#rows tr')].map(tr => tr.children[2].textContent.trim()))],
}));

// empty state
await page.type('#q', 'zzz-no-such-student');
await new Promise(r => setTimeout(r, 700));
const empty = await page.evaluate(() => document.querySelector('#rows').textContent.trim());

await page.screenshot({ path: 'artifacts/university-dashboard.png', fullPage: true });

// mobile
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
await page.evaluate(() => { document.getElementById('q').value = ''; document.getElementById('faculty').value = ''; document.getElementById('q').dispatchEvent(new Event('input')); });
await new Promise(r => setTimeout(r, 700));
const mobile = await page.evaluate(() => {
  const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
  const card = document.querySelector('.kpis .card').getBoundingClientRect();
  return { overflowPx: overflow, cardWidth: Math.round(card.width), rows: document.querySelectorAll('#rows tr').length };
});
await page.screenshot({ path: 'artifacts/university-mobile.png', fullPage: false });

console.log(JSON.stringify({ desktop, searched, filtered, empty, mobile, errors }, null, 1));
await browser.close();
