const puppeteer = require('puppeteer-core');
(async () => {
  const b = await puppeteer.launch({ executablePath: '/opt/pw-browsers/chromium-1248/chrome-linux64/chrome', args: ['--no-sandbox','--disable-dev-shm-usage'] });
  const p = await b.newPage();
  const errs = []; p.on('console', m => { if (m.type()==='error') errs.push(m.text()); }); p.on('pageerror', e => errs.push(String(e)));
  const r = await p.goto('http://127.0.0.1:8081/index.html', { waitUntil: 'networkidle2' });
  const visible = await p.evaluate(() => document.body.innerText.replace(/\s+/g,' ').trim());
  console.log(JSON.stringify({ title: await p.title(), httpStatus: r.status(), visibleText: visible, consoleErrors: errs }, null, 1));
  await b.close();
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
