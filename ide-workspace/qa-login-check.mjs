import puppeteer from 'puppeteer-core';
import chromium from '@sparticuz/chromium';

const URL_BASE = process.env.QA_URL || 'http://127.0.0.1:4373/login.html';
const out = { url: URL_BASE, checks: {}, consoleErrors: [], pageErrors: [] };

const exe = await chromium.executablePath();
const browser = await puppeteer.launch({
  executablePath: exe,
  args: [...chromium.args, '--no-sandbox', '--disable-dev-shm-usage'],
  headless: 'shell',
});

try {
  const page = await browser.newPage();
  page.on('console', (m) => { if (m.type() === 'error') out.consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => out.pageErrors.push(String(e)));

  // ---------- desktop viewport 1280 ----------
  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  const resp = await page.goto(URL_BASE, { waitUntil: 'networkidle2', timeout: 20000 });
  out.httpStatus = resp ? resp.status() : null;
  out.title = await page.title();

  const desktop = await page.evaluate(() => {
    const q = (s) => Array.from(document.querySelectorAll(s));
    const emailInputs = q('input[type="email"]');
    const userInputs = q('input[name="username"]');
    const passInputs = q('input[type="password"]');
    const submits = q('button[type="submit"], input[type="submit"]');
    const labels = q('label').map((l) => l.textContent.trim());
    const card = document.querySelector('.card, #login-card, form');
    const input = document.querySelector('form input');
    const cs = input ? getComputedStyle(input) : null;
    return {
      emailInputs: emailInputs.length,
      usernameNameInputs: userInputs.length,
      passwordInputs: passInputs.length,
      submitButtons: submits.length,
      submitText: submits[0] ? submits[0].textContent.trim() : null,
      labels,
      label1: labels[0] || null,
      label2: labels[1] || null,
      docDir: document.documentElement.getAttribute('dir'),
      docLang: document.documentElement.lang,
      bodyDirection: getComputedStyle(document.body).direction,
      styleSheets: document.styleSheets.length,
      inputBorderStyle: cs ? cs.borderTopStyle : null,
      inputBorderWidth: cs ? cs.borderTopWidth : null,
      cardWidth: card ? Math.round(card.getBoundingClientRect().width) : null,
      cardTag: card ? card.tagName + '.' + card.className : null,
      bodyTextLength: document.body.innerText.trim().length,
      forgot: (() => {
        const as = q('a').filter((a) => a.textContent.includes('فراموشی رمز عبور'));
        return as.length ? { count: as.length, href: as[0].getAttribute('href'), text: as[0].textContent.trim() } : { count: 0 };
      })(),
      pathname: location.pathname,
    };
  });
  out.checks.desktop = desktop;

  // ---------- empty submit ----------
  const before = await page.evaluate(() => location.pathname);
  await page.evaluate(() => {
    const form = document.querySelector('form');
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await new Promise((r) => setTimeout(r, 200));
  const after = await page.evaluate(() => {
    const errs = Array.from(document.querySelectorAll('.error, [role="alert"]'))
      .filter((el) => {
        const cs = getComputedStyle(el);
        const visible = cs.display !== 'none' && cs.visibility !== 'hidden' && el.getBoundingClientRect().height > 0;
        return visible && el.textContent.trim().length > 0;
      })
      .map((el) => el.textContent.trim());
    return {
      pathname: location.pathname,
      rootNodeCount: document.documentElement.childElementCount,
      visibleErrors: errs,
      persianErrorCount: errs.filter((t) => t.includes('وارد کنید') || t.includes('الزامی')).length,
      inputInvalidCount: document.querySelectorAll('input.invalid').length,
    };
  });
  out.checks.emptySubmit = { pathBefore: before, ...after, navigated: before !== after.pathname };

  // ---------- desktop screenshot ----------
  out.desktopScreenshot = 'screenshots/login-qa-desktop-1280.png';
  await page.screenshot({ path: out.desktopScreenshot, fullPage: false });

  // ---------- mobile viewport 375 ----------
  await page.setViewport({ width: 375, height: 720, deviceScaleFactor: 1 });
  await page.reload({ waitUntil: 'networkidle2' });
  const mobile = await page.evaluate(() => {
    const card = document.querySelector('.card, #login-card, form');
    return {
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      bodyScrollWidth: document.body.scrollWidth,
      cardWidth: card ? Math.round(card.getBoundingClientRect().width) : null,
      horizontalScroll: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  });
  out.checks.mobile375 = mobile;
  out.mobileScreenshot = 'screenshots/login-qa-mobile-375.png';
  await page.screenshot({ path: out.mobileScreenshot, fullPage: false });
} finally {
  await browser.close();
}

console.log(JSON.stringify(out, null, 2));
