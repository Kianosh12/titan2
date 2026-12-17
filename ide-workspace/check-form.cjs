const puppeteer = require('puppeteer-core');
(async () => {
  const browser = await puppeteer.launch({
    executablePath: '/opt/pw-browsers/chromium-1248/chrome-linux64/chrome',
    args: ['--no-sandbox', '--disable-dev-shm-usage']
  });
  const page = await browser.newPage();
  const errs = [];
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', e => errs.push(String(e)));
  const resp = await page.goto('http://127.0.0.1:8081/index.html', { waitUntil: 'load' });
  const info = await page.evaluate(() => ({
    title: document.title,
    forms: document.querySelectorAll('form').length,
    inputs: document.querySelectorAll('form input,form textarea,form select').length,
    submit: document.querySelectorAll('form button[type=submit]').length,
    unlabeled: [...document.querySelectorAll('form input,form textarea')]
      .filter(el => !document.querySelector('label[for="' + el.id + '"]') && !el.getAttribute('aria-label')).length,
    dir: getComputedStyle(document.body).direction,
    lang: document.documentElement.lang,
    submitLabel: document.querySelector('form button[type=submit]').textContent.trim()
  }));
  await page.click('form button[type=submit]');
  const empty = await page.evaluate(() => ({
    errors: document.querySelectorAll('.error-message').length,
    summaryVisible: !document.getElementById('error-summary').hidden,
    feedbackHidden: document.getElementById('feedback').hidden,
    successInFeedback: /موفق/.test(document.getElementById('feedback').textContent)
  }));
  await page.type('#full-name', 'رضا کریمی');
  await page.type('#email', 'reza@example.com');
  await page.type('#message', 'سلام، پیام آزمایشی');
  await page.click('form button[type=submit]');
  const valid = await page.evaluate(() => {
    const fb = document.getElementById('feedback');
    const t = fb.textContent;
    return {
      errors: document.querySelectorAll('.error-message').length,
      feedbackHidden: fb.hidden,
      success: /موفق/.test(t),
      nameRepeated: t.includes('رضا کریمی'),
      emailRepeated: t.includes('reza@example.com'),
      messageRepeated: t.includes('سلام، پیام آزمایشی')
    };
  });
  console.log(JSON.stringify({ httpStatus: resp.status(), info, empty, valid, consoleErrors: errs }, null, 1));
  await browser.close();
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
