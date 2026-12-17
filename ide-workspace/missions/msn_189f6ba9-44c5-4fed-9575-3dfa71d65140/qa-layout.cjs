const crypto = require('crypto');
const puppeteer = require('/tmp/freepi-workspace/node_modules/puppeteer-core');
const URL_ = 'http://127.0.0.1:5173/login.html';
const EXEC = '/opt/pw-browsers/chromium-1248/chrome-linux64/chrome';
(async () => {
  const body = await (await fetch(URL_)).text();
  const servedSha = crypto.createHash('sha256').update(body).digest('hex');
  const browser = await puppeteer.launch({ executablePath: EXEC, headless: true, args: ['--no-sandbox','--disable-dev-shm-usage'] });
  const report = { servedUrl: URL_, servedBytes: Buffer.byteLength(body), servedSha256: servedSha, results: {} };
  let allPass = true;
  for (const vp of [{n:'375',w:375,h:667},{n:'1280',w:1280,h:800}]) {
    const page = await browser.newPage();
    await page.setViewport({ width: vp.w, height: vp.h, isMobile: vp.w < 500, hasTouch: vp.w < 500, deviceScaleFactor: 1 });
    const errs = [];
    page.on('console', m => { if (m.type()==='error') errs.push(m.text()); });
    page.on('pageerror', e => errs.push(String(e)));
    const res = await page.goto(URL_, { waitUntil: 'networkidle2' });
    const m = await page.evaluate(() => {
      const de = document.documentElement;
      return {
        innerWidth: innerWidth, innerHeight: innerHeight,
        scrollWidth: de.scrollWidth, clientWidth: de.clientWidth,
        bodyScrollHeight: document.body.scrollHeight,
        controls: [...document.querySelectorAll('input,button')].map(el => {
          const r = el.getBoundingClientRect();
          return { id: el.id, tag: el.tagName.toLowerCase(),
            left:+r.left.toFixed(2), right:+r.right.toFixed(2), top:+r.top.toFixed(2), bottom:+r.bottom.toFixed(2),
            width:+r.width.toFixed(2), height:+r.height.toFixed(2) };
        })
      };
    });
    const png = `/tmp/freepi-workspace/missions/msn_189f6ba9-44c5-4fed-9575-3dfa71d65140/screenshots/qa-${vp.n}.png`;
    await page.screenshot({ path: png });
    const eq = m.scrollWidth === m.clientWidth;
    const inside = m.controls.every(c => c.left >= 0 && c.right <= vp.w);
    const nonZero = m.controls.every(c => c.width > 0 && c.height > 0);
    const pass = eq && inside && nonZero && errs.length === 0;
    if (!pass) allPass = false;
    report.results[vp.n] = { viewport:`${vp.w}x${vp.h}`, httpStatus: res.status(), measured: m,
      criteria: { scrollWidth_equals_clientWidth: eq, controls_inside_viewport: inside, controls_nonZeroSize: nonZero, noConsoleErrors: errs.length===0 },
      pass, screenshot: png, consoleErrors: errs };
    await page.close();
  }
  await browser.close();
  report.overall = allPass ? 'PASS' : 'FAIL';
  console.log(JSON.stringify(report, null, 2));
  process.exit(allPass ? 0 : 1);
})().catch(e => { console.error('HARNESS_FAIL', e && e.message); process.exit(2); });
