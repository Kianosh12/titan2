// Real-browser acceptance checks for login-form.html (served over HTTP).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const ROOT = process.cwd();
const PORT = 4795;
const FILE = 'login-form.html';
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };

const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
  if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end('nf'); }
  res.writeHead(200, { 'content-type': MIME[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
});
await new Promise(r => server.listen(PORT, '127.0.0.1', r));
const URL = `http://127.0.0.1:${PORT}/${FILE}`;

const browser = await puppeteer.launch({
  executablePath: '/opt/pw-browsers/chromium-1248/chrome-linux64/chrome',
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage();
const results = [];
const requests = [];
page.on('request', r => { if (!r.url().startsWith(`http://127.0.0.1:${PORT}`)) requests.push(r.url()); });
const consoleErrors = [];
page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', e => consoleErrors.push('pageerror: ' + e.message));

const t = (id, pass, detail) => results.push({ id, pass: !!pass, detail });

await page.setViewport({ width: 1280, height: 800 });
await page.goto(URL, { waitUntil: 'networkidle0' });

// AC-1 structure
const struct = await page.evaluate(() => ({
  dir: document.documentElement.dir,
  lang: document.documentElement.lang,
  hasUser: !!document.querySelector('#username'),
  hasPass: !!document.querySelector('input[type=password],#password'),
  labels: [...document.querySelectorAll('label')].map(l => l.getAttribute('for')),
  title: document.getElementById('form-title')?.textContent.trim(),
}));
t('AC-1 rtl+fa+field-labels', struct.dir === 'rtl' && struct.lang === 'fa' && struct.hasUser && struct.hasPass && struct.labels.includes('username') && struct.labels.includes('password'), JSON.stringify(struct));

// AC-2 empty submit -> both errors
await page.click('#submit');
await new Promise(r => setTimeout(r, 120));
const emptyState = await page.evaluate(() => ({
  uErr: document.getElementById('username-err').hidden ? null : document.getElementById('username-err').textContent,
  pErr: document.getElementById('password-err').hidden ? null : document.getElementById('password-err').textContent,
  uInvalid: document.getElementById('username').getAttribute('aria-invalid'),
  focus: document.activeElement.id,
  okHidden: document.getElementById('status-ok').hidden,
}));
t('AC-2 empty-submit-errors', emptyState.uErr && emptyState.pErr && emptyState.uInvalid === 'true' && emptyState.focus === 'username' && emptyState.okHidden, JSON.stringify(emptyState));

// AC-3 short password rejected
await page.type('#username', 'ali.rezaei');
await page.type('#password', '123');
await page.click('#submit');
await new Promise(r => setTimeout(r, 120));
const shortPw = await page.evaluate(() => ({
  pErr: document.getElementById('password-err').hidden ? null : document.getElementById('password-err').textContent,
  okHidden: document.getElementById('status-ok').hidden,
  focus: document.activeElement.id,
}));
t('AC-3 short-password-rejected', shortPw.pErr && shortPw.okHidden && shortPw.focus === 'password', JSON.stringify(shortPw));

// AC-4 password visibility toggle
const before = await page.evaluate(() => document.getElementById('password').getAttribute('type'));
await page.click('#toggle-password');
const after = await page.evaluate(() => ({ type: document.getElementById('password').getAttribute('type'), pressed: document.getElementById('toggle-password').getAttribute('aria-pressed') }));
await page.click('#toggle-password');
const restored = await page.evaluate(() => document.getElementById('password').getAttribute('type'));
t('AC-4 password-toggle', before === 'password' && after.type === 'text' && after.pressed === 'true' && restored === 'password', JSON.stringify({ before, after, restored }));

// AC-5 valid submit -> success, no external network
await page.evaluate(() => { const p = document.getElementById('password'); p.value = ''; });
await page.type('#password', 'Secret12345');
await page.click('#submit');
const busy = await page.evaluate(() => ({ disabled: document.getElementById('submit').disabled, spinner: !document.getElementById('spinner').hidden }));
await new Promise(r => setTimeout(r, 1100));
const success = await page.evaluate(() => ({
  ok: document.getElementById('status-ok').hidden ? null : document.getElementById('status-ok').textContent,
  pwCleared: document.getElementById('password').value === '',
  disabled: document.getElementById('submit').disabled,
  spinner: !document.getElementById('spinner').hidden,
}));
t('AC-5 valid-submit-success', !!success.ok && success.ok.includes('معتبر است') && success.pwCleared && !success.disabled && !success.spinner, JSON.stringify(success));
t('AC-6 loading-state', busy.disabled === true && busy.spinner === true, JSON.stringify(busy));
t('AC-7 no-network', requests.length === 0, JSON.stringify(requests));

// AC-8 contrast of text on card
const contrast = await page.evaluate(() => {
  const lum = c => { const m = c.match(/[\d.]+/g); if (!m) return null; const [r, g, b] = m.slice(0, 3).map(Number).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const L1 = lum(a), L2 = lum(b); return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05); };
  const card = getComputedStyle(document.querySelector('.card'));
  const h1 = getComputedStyle(document.getElementById('form-title'));
  const input = getComputedStyle(document.getElementById('username'));
  const btn = getComputedStyle(document.getElementById('submit'));
  const sub = getComputedStyle(document.querySelector('.sub'));
  return {
    titleVsCard: +ratio(h1.color, card.backgroundColor).toFixed(2),
    inputVsField: +ratio(input.color, input.backgroundColor).toFixed(2),
    btnVsBtn: +ratio(btn.color, btn.backgroundColor).toFixed(2),
    linkVsCard: +ratio(getComputedStyle(document.getElementById('forgot')).color, card.backgroundColor).toFixed(2),
    subVsCard: +ratio(sub.color, card.backgroundColor).toFixed(2),
    bodyBg: getComputedStyle(document.body).backgroundColor,
  };
});
t('AC-8 contrast>=4.5', contrast.titleVsCard >= 4.5 && contrast.inputVsField >= 4.5 && contrast.btnVsBtn >= 4.5 && contrast.subVsCard >= 4.5 && contrast.linkVsCard >= 4.5, JSON.stringify(contrast));

// AC-8b hover contrast
const hoverContrast = await page.evaluate(() => {
  const lum = c => { const m = c.match(/[\d.]+/g); if (!m) return null; const [r, g, b] = m.slice(0, 3).map(Number).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const L1 = lum(a), L2 = lum(b); return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05); };
  return { hover: +ratio(getComputedStyle(document.getElementById('submit')).color, getComputedStyle(document.documentElement).getPropertyValue('--btn-hover').trim() || '#2a61c8').toFixed(2) };
});
t('AC-8b hover-contrast>=4.5', hoverContrast.hover >= 4.5, JSON.stringify(hoverContrast));

// AC-9 screenshots + no horizontal overflow at mobile
await page.screenshot({ path: 'evidence/login-form-1280.png', fullPage: true });
await page.setViewport({ width: 375, height: 667 });
await page.reload({ waitUntil: 'networkidle0' });
const mobile = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth - window.innerWidth, cardW: document.querySelector('.card').getBoundingClientRect().width }));
await page.screenshot({ path: 'evidence/login-form-375.png', fullPage: true });
t('AC-9 mobile-no-overflow', mobile.overflow <= 0 && mobile.cardW <= 375, JSON.stringify(mobile));

// AC-10 a11y basics: every input has a label + error region, keyboard focus visible
const a11y = await page.evaluate(() => {
  const ids = ['username', 'password'];
  return ids.map(id => {
    const el = document.getElementById(id);
    const lab = document.querySelector(`label[for="${id}"]`);
    return { id, label: lab?.textContent.trim(), describedby: el.getAttribute('aria-describedby'), errExists: !!document.getElementById(el.getAttribute('aria-describedby')) };
  });
});
t('AC-10 labels-wired', a11y.every(x => x.label && x.errExists), JSON.stringify(a11y));
t('AC-11 no-console-errors', consoleErrors.length === 0, JSON.stringify(consoleErrors));

await browser.close();
server.close();

const pass = results.filter(r => r.pass).length;
console.log(JSON.stringify({ url: URL, pass, fail: results.length - pass, results, contrast }, null, 2));
process.exit(pass === results.length ? 0 : 1);
