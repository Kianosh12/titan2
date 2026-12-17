// t1 verification: real headless-Chromium evidence for login.html over HTTP.
import puppeteer from 'puppeteer-core';
import chromium from '@sparticuz/chromium';

const URL_BASE = process.env.LOGIN_URL || 'http://127.0.0.1:4180/login.html';
const out = { url: URL_BASE, checks: [], failures: [] };

function check(name, pass, observed) {
  out.checks.push({ name, pass: !!pass, observed });
  if (!pass) out.failures.push(name);
}

const browser = await puppeteer.launch({
  args: [...chromium.args, '--no-sandbox', '--disable-dev-shm-usage'],
  executablePath: await chromium.executablePath(),
  headless: 'shell',
});

try {
  const page = await browser.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  const requests = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  page.on('request', (r) => requests.push(r.url()));

  const response = await page.goto(URL_BASE, { waitUntil: 'load' });
  check('http_200', response.status() === 200, { status: response.status() });

  // --- document level ---
  const doc = await page.evaluate(() => ({
    dir: document.documentElement.getAttribute('dir'),
    lang: document.documentElement.getAttribute('lang'),
    charset: document.characterSet,
    heading: (document.querySelector('h1') || {}).textContent || '',
    title: document.title,
    ufffd: (document.body.innerText.match(/\uFFFD/g) || []).length,
    persianInHeading: /[\u0600-\u06FF]/.test((document.querySelector('h1') || {}).textContent || ''),
  }));
  check('dir_rtl', doc.dir === 'rtl', doc.dir);
  check('lang_fa', doc.lang === 'fa', doc.lang);
  check('charset_utf8', doc.charset === 'UTF-8', doc.charset);
  check('persian_heading', doc.persianInHeading, doc.heading);
  check('no_replacement_chars', doc.ufffd === 0, doc.ufffd);

  // --- fields + labels + editability ---
  const fields = await page.evaluate(() => {
    const email = document.querySelectorAll('input[type="email"]');
    const pass = document.querySelectorAll('input[type="password"]');
    const labelFor = (el) => {
      const l = el.id ? document.querySelector(`label[for="${el.id}"]`) : null;
      return l ? l.textContent.trim() : (el.getAttribute('aria-label') || '');
    };
    const box = (el) => { const r = el.getBoundingClientRect(); return { w: r.width, h: r.height }; };
    return {
      emailCount: email.length,
      passCount: pass.length,
      emailLabel: email[0] ? labelFor(email[0]) : '',
      passLabel: pass[0] ? labelFor(pass[0]) : '',
      emailBox: email[0] ? box(email[0]) : null,
      passBox: pass[0] ? box(pass[0]) : null,
    };
  });
  const isPersian = (s) => /[\u0600-\u06FF]/.test(s);
  check('one_email_one_password', fields.emailCount === 1 && fields.passCount === 1, { email: fields.emailCount, password: fields.passCount });
  check('persian_labels', isPersian(fields.emailLabel) && isPersian(fields.passLabel), { email: fields.emailLabel, password: fields.passLabel });
  check('labels_nonempty_and_boxes', fields.emailLabel.length > 0 && fields.passLabel.length > 0 &&
    fields.emailBox.w > 0 && fields.emailBox.h > 0 && fields.passBox.w > 0 && fields.passBox.h > 0,
    { emailBox: fields.emailBox, passBox: fields.passBox });

  const typed = await page.evaluate(() => {
    const e = document.querySelector('input[type="email"]');
    const p = document.querySelector('input[type="password"]');
    e.value = 'probe@example.com'; p.value = 'abc123';
    return { e: e.value, p: p.value };
  });
  check('fields_accept_values', typed.e === 'probe@example.com' && typed.p === 'abc123', typed);

  const state = () => page.evaluate(() => {
    const read = (id) => {
      const n = document.getElementById(id);
      const cs = getComputedStyle(n);
      const visible = !n.hidden && cs.display !== 'none' && n.getBoundingClientRect().height > 0;
      return { text: n.textContent.trim(), visible };
    };
    const e = document.getElementById('email');
    const p = document.getElementById('password');
    const s = document.getElementById('login-success');
    const errorNodes = [...document.querySelectorAll('[id$="-error"]')]
      .filter((n) => n.textContent.trim() !== '' && !n.hidden && getComputedStyle(n).display !== 'none');
    return {
      emailError: read('email-error'),
      passwordError: read('password-error'),
      success: { text: s.textContent.trim(), visible: !s.hidden && s.textContent.trim() !== '' },
      emailInvalid: e.getAttribute('aria-invalid'),
      passwordInvalid: p.getAttribute('aria-invalid'),
      emailDescribedBy: e.getAttribute('aria-describedby'),
      passwordDescribedBy: p.getAttribute('aria-describedby'),
      role: document.getElementById('email-error').getAttribute('role'),
      ariaLive: document.getElementById('email-error').getAttribute('aria-live'),
      visibleErrorCount: errorNodes.length,
      url: location.href,
      readyState: document.readyState,
      successIsErrorNode: errorNodes.includes(s),
    };
  });

  const submit = async () => {
    await page.click('#submit-button');
    await new Promise((r) => setTimeout(r, 60));
  };

  const emptyForm = await page.evaluate(() => {
    const f = document.getElementById('login-form');
    f.reset();
    return true;
  });
  const beforeUrl = page.url();
  const requestsBefore = requests.length;
  await submit();
  const afterEmpty = await state();
  check('empty_two_errors', afterEmpty.visibleErrorCount === 2 && afterEmpty.emailError.text !== '' && afterEmpty.passwordError.text !== '',
    { count: afterEmpty.visibleErrorCount, email: afterEmpty.emailError.text, password: afterEmpty.passwordError.text });
  check('empty_persian_errors', isPersian(afterEmpty.emailError.text) && isPersian(afterEmpty.passwordError.text),
    { email: afterEmpty.emailError.text, password: afterEmpty.passwordError.text });
  check('empty_aria_invalid', afterEmpty.emailInvalid === 'true' && afterEmpty.passwordInvalid === 'true',
    { email: afterEmpty.emailInvalid, password: afterEmpty.passwordInvalid });
  check('empty_no_navigation', page.url() === beforeUrl && afterEmpty.readyState === 'complete',
    { before: beforeUrl, after: page.url(), readyState: afterEmpty.readyState });
  check('aria_wiring', afterEmpty.emailDescribedBy === 'email-error' && afterEmpty.passwordDescribedBy === 'password-error' &&
    ['alert'].includes(afterEmpty.role) && ['polite', 'assertive'].includes(afterEmpty.ariaLive),
    { emailDescribedBy: afterEmpty.emailDescribedBy, passwordDescribedBy: afterEmpty.passwordDescribedBy, role: afterEmpty.role, ariaLive: afterEmpty.ariaLive });

  // malformed email
  await page.evaluate(() => { document.getElementById('password').value = 'abc123'; });
  await page.type('#email', 'abc').catch(() => {});
  await page.evaluate(() => { document.getElementById('email').value = 'abc'; });
  await submit();
  const afterBadEmail = await state();
  check('abc_rejected', afterBadEmail.emailError.text !== '' && isPersian(afterBadEmail.emailError.text) && afterBadEmail.emailInvalid === 'true',
    { text: afterBadEmail.emailError.text, invalid: afterBadEmail.emailInvalid });

  // valid email clears email error
  await page.evaluate(() => {
    const e = document.getElementById('email');
    e.value = 'name@example.com';
    e.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await new Promise((r) => setTimeout(r, 40));
  const afterFixEmail = await state();
  check('valid_email_accepted_and_cleared', afterFixEmail.emailError.text === '' && afterFixEmail.emailInvalid !== 'true',
    { text: afterFixEmail.emailError.text, invalid: afterFixEmail.emailInvalid });

  // short password (5 chars)
  await page.evaluate(() => { document.getElementById('password').value = 'abc12'; });
  await submit();
  const afterShort = await state();
  check('short_password_rejected', afterShort.passwordError.text !== '' && isPersian(afterShort.passwordError.text) && afterShort.passwordInvalid === 'true',
    { text: afterShort.passwordError.text, invalid: afterShort.passwordInvalid });

  // correcting password clears it
  await page.evaluate(() => {
    const p = document.getElementById('password');
    p.value = 'abc123';
    p.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await new Promise((r) => setTimeout(r, 40));
  const afterFixPassword = await state();
  check('correction_clears_all_errors', afterFixPassword.passwordError.text === '' && afterFixPassword.emailError.text === '' &&
    afterFixPassword.visibleErrorCount === 0,
    { password: afterFixPassword.passwordError.text, email: afterFixPassword.emailError.text, count: afterFixPassword.visibleErrorCount });

  // valid submit
  const requestsBeforeValid = requests.length;
  await submit();
  const afterValid = await state();
  const requestsDuringValid = requests.length - requestsBeforeValid;
  check('success_shown_on_valid_submit', afterValid.success.visible && isPersian(afterValid.success.text) && !afterValid.successIsErrorNode,
    { text: afterValid.success.text, visible: afterValid.success.visible });
  check('valid_submit_no_extra_requests', requestsDuringValid === 0, { requests: requestsDuringValid });
  check('valid_submit_url_unchanged', page.url() === beforeUrl, { before: beforeUrl, after: page.url() });

  // --- responsive ---
  const layout = async (width) => {
    await page.setViewport({ width, height: 800 });
    await new Promise((r) => setTimeout(r, 80));
    return page.evaluate((w) => {
      const els = [document.getElementById('email'), document.getElementById('password'), document.getElementById('submit-button')];
      const boxes = els.map((el) => { const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), left: Math.round(r.left), right: Math.round(r.right) }; });
      return {
        width: w,
        boxes,
        inside: boxes.every((b) => b.w > 0 && b.h > 0 && b.left >= -1 && b.right <= w + 1),
        scrollWidth: document.scrollingElement.scrollWidth,
        dir: document.documentElement.getAttribute('dir'),
      };
    }, width);
  };
  const at375 = await layout(375);
  check('layout_375', at375.inside && at375.scrollWidth <= 375 + 1, at375);
  const at1280 = await layout(1280);
  check('layout_1280', at1280.inside && at1280.scrollWidth <= 1280 + 1 && at1280.dir === 'rtl', at1280);

  // --- screenshots (invalid + valid states, both widths) ---
  await page.setViewport({ width: 375, height: 800 });
  await page.evaluate(() => { document.getElementById('email').value = ''; document.getElementById('password').value = ''; });
  await submit();
  await page.screenshot({ path: 'evidence/login-375-invalid.png', fullPage: true });
  await page.setViewport({ width: 1280, height: 900 });
  await new Promise((r) => setTimeout(r, 80));
  await page.evaluate(() => {
    document.getElementById('email').value = 'name@example.com';
    document.getElementById('password').value = 'abc123';
  });
  await submit();
  await page.screenshot({ path: 'evidence/login-1280-valid.png', fullPage: true });

  check('no_console_errors', consoleErrors.length === 0, consoleErrors);
  check('no_page_errors', pageErrors.length === 0, pageErrors);

  out.requestCount = requests.length;
  out.requests = requests;
} finally {
  await browser.close();
}

out.passed = out.checks.filter((c) => c.pass).length;
out.total = out.checks.length;
console.log(JSON.stringify(out, null, 2));
process.exit(out.failures.length === 0 ? 0 : 1);
