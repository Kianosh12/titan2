import puppeteer from 'puppeteer-core';

const EXEC = '/opt/pw-browsers/chromium-1248/chrome-linux64/chrome';
const URL = 'http://127.0.0.1:5173/login.html';
const out = {};

const browser = await puppeteer.launch({ executablePath: EXEC, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });

const p1 = await browser.newPage();
await p1.setViewport({ width: 1280, height: 800 });
const consoleErrors = [];
p1.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
p1.on('pageerror', (e) => consoleErrors.push(String(e)));
const reqs = [];
const res = await p1.goto(URL, { waitUntil: 'networkidle2' });
out.desktop = {
  httpStatus: res.status(),
  readyState: await p1.evaluate(() => document.readyState),
  noOverflow: await p1.evaluate(() => document.documentElement.scrollWidth === document.documentElement.clientWidth),
  crossOriginResources: await p1.evaluate(() => performance.getEntriesByType('resource').map((r) => r.name).filter((u) => !u.startsWith(location.origin))),
};
await p1.screenshot({ path: 'login-1280.png' });
p1.on('request', (r) => { if (['fetch', 'xhr', 'beacon', 'document', 'other'].includes(r.resourceType())) reqs.push({ type: r.resourceType(), url: r.url() }); });

out.validSubmit = await p1.evaluate(async () => {
  const b = document.getElementById('submit');
  const s = document.getElementById('status');
  const before = { disabled: b.disabled, statusHidden: s.hidden };
  document.getElementById('identifier').value = 'user@example.com';
  document.getElementById('password').value = 'PwCanary-9f3aZq';
  b.click();
  const during = { disabled: b.disabled, statusHidden: s.hidden, statusText: s.textContent };
  await new Promise((r) => setTimeout(r, 1000));
  return {
    before, during,
    after: { disabled: b.disabled, statusHidden: s.hidden, statusText: s.textContent, live: document.getElementById('live').textContent, ariaAtomic: document.getElementById('live').getAttribute('aria-atomic') },
    href: location.href,
    storage: JSON.stringify({ ls: Object.entries(localStorage), ss: Object.entries(sessionStorage), cookie: document.cookie }),
    canaryInBody: document.body.innerText.includes('PwCanary-9f3aZq'),
    claimsLogin: /logged in|signed in|وارد شد/.test(document.body.innerText),
  };
});
out.submitRequests = reqs;
out.consoleErrors = consoleErrors;
await p1.close();

const p2 = await browser.newPage();
await p2.setViewport({ width: 375, height: 667, isMobile: true, hasTouch: true });
const res2 = await p2.goto(URL, { waitUntil: 'networkidle2' });
out.phone = await p2.evaluate(() => {
  const boxes = [...document.querySelectorAll('input, button')].map((el) => { const r = el.getBoundingClientRect(); return { id: el.id, left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width), h: Math.round(r.height) }; });
  return {
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    noHorizontalOverflow: document.documentElement.scrollWidth === document.documentElement.clientWidth,
    bodyScrollHeight: document.body.scrollHeight,
    innerHeight: window.innerHeight,
    fits: document.body.scrollHeight <= 2 * window.innerHeight,
    controls: boxes,
    allInsideViewport: boxes.every((b) => b.left >= 0 && b.right <= 375 && b.w > 0 && b.h > 0),
    crossOriginResources: performance.getEntriesByType('resource').map((r) => r.name).filter((u) => !u.startsWith(location.origin)),
    dir: document.documentElement.dir,
    lang: document.documentElement.lang,
  };
});
out.phone.httpStatus = res2.status();
await p2.screenshot({ path: 'login-375.png' });
await p2.close();

await browser.close();
console.log(JSON.stringify(out, null, 2));
