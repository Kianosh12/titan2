import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';

const EXEC = '/opt/pw-browsers/chromium-1248/chrome-linux64/chrome';
const URL = 'http://127.0.0.1:5173/login.html';
const out = {};

for (const d of ['screenshots']) mkdirSync(d, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: EXEC,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

// ---------- desktop (1280) : structure + valid submit + network ----------
const p1 = await browser.newPage();
await p1.setViewport({ width: 1280, height: 800 });
const consoleErrors = [];
p1.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
p1.on('pageerror', (e) => consoleErrors.push(String(e)));

const submitRequests = [];
const res = await p1.goto(URL, { waitUntil: 'networkidle2' });
out.desktop = {
  httpStatus: res.status(),
  readyState: await p1.evaluate(() => document.readyState),
  scrollWidthEqualsClientWidth: await p1.evaluate(
    () => document.documentElement.scrollWidth === document.documentElement.clientWidth),
  crossOriginResources: await p1.evaluate(() =>
    performance.getEntriesByType('resource')
      .map((r) => r.name)
      .filter((u) => !u.startsWith(location.origin))),
};

await p1.screenshot({ path: 'screenshots/login-1280.png' });

p1.on('request', (req) => {
  if (['fetch', 'xhr', 'beacon', 'document', 'other'].includes(req.resourceType())) {
    submitRequests.push({ type: req.resourceType(), url: req.url() });
  }
});

const interaction = await p1.evaluate(async () => {
  const idEl = document.getElementById('identifier');
  const pwEl = document.getElementById('password');
  const btn = document.getElementById('submit');
  const status = document.getElementById('status');
  const live = document.getElementById('live');
  idEl.value = 'user@example.com';
  pwEl.value = 'PwCanary-9f3aZq';
  const t0 = {
    disabled: btn.disabled,
    statusHidden: status.hidden,
    statusText: status.textContent,
  };
  btn.click();
  const during = {
    disabled: btn.disabled,
    statusHidden: status.hidden,
    statusText: status.textContent,
    live: live.textContent,
  };
  const immediate = { disabled: btn.disabled, statusHidden: status.hidden };
  await new Promise((r) => setTimeout(r, 1000));
  return {
    beforeClick: t0,
    afterClickImmediate: immediate,
    during,
    after1200ms: {
      disabled: btn.disabled,
      statusHidden: status.hidden,
      statusText: status.textContent,
      live: live.textContent,
      href: location.href,
      local: JSON.stringify({ ls: Object.entries(localStorage), ss: Object.entries(sessionStorage) }),
      cookie: document.cookie,
      bodyText: document.body.innerText,
      claimsLogin: /logged in|signed in|وارد شد[ه]*اید|وارد شدید|حساب شما ساخته/.test(document.body.innerText),
      canaryInBody: document.body.innerText.includes('PwCanary-9f3aZq'),
      canaryInHref: location.href.includes('PwCanary-9f3aZq'),
    },
  };
});
out.validSubmit = interaction;
out.submitRequests = submitRequests;
out.consoleErrors = consoleErrors;
await p1.close();

// ---------- phone (375) : layout + screenshot ----------
const p2 = await browser.newPage();
await p2.setViewport({ width: 375, height: 667, isMobile: true, hasTouch: true });
const res2 = await p2.goto(URL, { waitUntil: 'networkidle2' });
out.phone = await p2.evaluate(() => {
  const boxes = [...document.querySelectorAll('input, button')].map((el) => {
    const r = el.getBoundingClientRect();
    return { id: el.id, left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width), h: Math.round(r.height) };
  });
  return {
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    noHorizontalOverflow: document.documentElement.scrollWidth === document.documentElement.clientWidth,
    bodyScrollHeight: document.body.scrollHeight,
    innerHeight: window.innerHeight,
    fitsTwoScreens: document.body.scrollHeight <= 2 * window.innerHeight,
    controls: boxes,
    allInsideViewport: boxes.every((b) => b.left >= 0 && b.right <= 375 && b.w > 0 && b.h > 0),
    crossOriginResources: performance.getEntriesByType('resource').map((r) => r.name).filter((u) => !u.startsWith(location.origin)),
    dir: document.documentElement.dir,
    lang: document.documentElement.lang,
  };
});
out.phone.httpStatus = res2.status();
await p2.screenshot({ path: 'screenshots/login-375.png' });
await p2.close();

await browser.close();
console.log(JSON.stringify(out, null, 2));
