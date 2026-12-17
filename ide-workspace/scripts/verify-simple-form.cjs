const puppeteer = require('/tmp/freepi-workspace/node_modules/puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: '/opt/pw-browsers/chromium-1248/chrome-linux64/chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage();
  const errors = [];
  const failed = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e && e.message)));
  page.on('requestfailed', (r) => failed.push(r.url()));

  const resp = await page.goto('http://127.0.0.1:4173/index.html', { waitUntil: 'load' });
  const status = resp.status();

  const shape = await page.evaluate(() => {
    const q = (s) => document.querySelector(s);
    const labeled = [...document.querySelectorAll('input,textarea')].every((el) => {
      const lab = document.querySelector('label[for="' + el.id + '"]');
      return (lab && lab.textContent.trim()) || el.getAttribute('placeholder');
    });
    return {
      title: document.title,
      hasForm: !!q('form'),
      inputs: document.querySelectorAll('form input').length,
      textareas: document.querySelectorAll('form textarea').length,
      editableCount: [...document.querySelectorAll('form input, form textarea')]
        .filter((e) => !e.disabled && !e.readOnly).length,
      allLabeled: labeled,
      submitLabel: q('button[type=submit]').textContent.trim(),
      bodyTextStart: document.body.innerText.replace(/\s+/g, ' ').slice(0, 120),
      persian: /[\u0600-\u06FF]/.test(document.body.innerText),
    };
  });

  const fill = await page.evaluate(() => {
    const set = (id, v) => {
      const el = document.getElementById(id);
      el.value = v;
      return el.value;
    };
    return {
      name: set('name', 'علی رضایی'),
      email: set('email', 'ali@example.com'),
      message: set('message', 'سلام، این یک پیام آزمایشی است.'),
    };
  });

  const beforeUrl = page.url();
  const submit = await page.evaluate(() => {
    document.getElementById('f').dispatchEvent(new Event('submit', { cancelable: true }));
    const box = document.getElementById('result');
    return {
      url: location.href,
      resultVisible: getComputedStyle(box).display !== 'none',
      resultText: box.textContent.trim(),
      bodyText: document.body.innerText.replace(/\s+/g, ' '),
    };
  });
  const afterUrl = page.url();

  await page.screenshot({ path: '/tmp/freepi-workspace/screenshots/form-simple-after-submit.png', fullPage: true });
  await browser.close();

  const out = {
    httpStatus: status,
    ...shape,
    filledValues: fill,
    urlBeforeSubmit: beforeUrl,
    urlAfterSubmit: afterUrl,
    urlUnchanged: beforeUrl === afterUrl,
    postSubmit: submit,
    consoleErrors: errors,
    consoleErrorCount: errors.length,
    failedRequests: failed,
    failedRequestCount: failed.length,
    echoedName: submit.resultText.includes('علی رضایی'),
    echoedMessage: submit.resultText.includes('این یک پیام آزمایشی است'),
    hasPersianConfirmation: /پیام شما ثبت شد/.test(submit.resultText),
    allChecks: null,
  };
  out.allChecks = {
    http200: status === 200,
    hasForm: shape.hasForm,
    exactly3Controls: shape.inputs === 2 && shape.textareas === 1 && shape.editableCount === 3,
    allLabeled: shape.allLabeled,
    valuesRetained: fill.name === 'علی رضایی' && fill.email === 'ali@example.com' && fill.message.includes('آزمایشی'),
    urlUnchanged: out.urlUnchanged,
    confirmationVisible: submit.resultVisible && out.hasPersianConfirmation,
    echoesNameAndMessage: out.echoedName && out.echoedMessage,
    zeroConsoleErrors: errors.length === 0,
    zeroFailedRequests: failed.length === 0,
    persianUi: shape.persian,
  };
  console.log(JSON.stringify(out, null, 2));
})();
