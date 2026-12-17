const pw = require('./bridge/node_modules/playwright-core');
const path = require('path');
const fs = require('fs');
const { chromium } = pw;

(async () => {
  const exe = '/vercel/sandbox/.mini/pw-browsers/chromium-1248/chrome-linux64/chrome';
  const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const file = 'file://' + '/vercel/sandbox/repo/login-form-mxikndx2.html';
  const results = [];
  const outDir = '/vercel/sandbox/repo/screenshots';
  fs.mkdirSync(outDir, { recursive: true });

  for (const [label, width, height] of [['desktop', 1440, 900], ['mobile', 375, 812]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    await page.goto(file, { waitUntil: 'load' });

    const metrics = await page.evaluate(() => {
      const card = document.querySelector('.card').getBoundingClientRect();
      const submit = document.getElementById('submitBtn').getBoundingClientRect();
      const cs = getComputedStyle(document.querySelector('.card'));
      return {
        scrollW: document.documentElement.scrollWidth,
        clientW: document.documentElement.clientWidth,
        card: { w: Math.round(card.width), left: Math.round(card.left) },
        submitVisible: submit.width > 0 && submit.height > 0,
        formControls: document.querySelectorAll('form input, form button').length,
        backdrop: cs.backdropFilter || cs.webkitBackdropFilter || ''
      };
    });
    results.push({ label, width, ...metrics, overflow: metrics.scrollW > metrics.clientW, errors });

    await page.screenshot({ path: path.join(outDir, `login-form-mxikndx2-${label}.png`), fullPage: true });

    // invalid submit -> errors
    await page.click('#submitBtn');
    await page.waitForTimeout(100);
    const invalid = await page.evaluate(() => ({
      emailErr: document.getElementById('emailError').textContent,
      pwErr: document.getElementById('passwordError').textContent,
      emailVisible: getComputedStyle(document.getElementById('emailError')).display !== 'none',
      pwVisible: getComputedStyle(document.getElementById('passwordError')).display !== 'none'
    }));
    results.push({ label: label + '-invalid', ...invalid });

    // valid submit -> success
    await page.fill('#email', 'user@example.com');
    await page.fill('#password', 'correct-horse');
    await page.click('#submitBtn');
    await page.waitForTimeout(100);
    const valid = await page.evaluate(() => {
      const st = document.getElementById('status');
      return { text: st.textContent, shown: getComputedStyle(st).display !== 'none', cls: st.className };
    });
    results.push({ label: label + '-valid', ...valid });
    await page.screenshot({ path: path.join(outDir, `login-form-mxikndx2-${label}-success.png`), fullPage: true });

    await page.close();
  }
  await browser.close();
  console.log(JSON.stringify(results, null, 2));
})().catch((e) => { console.error('ERROR', e); process.exit(1); });
