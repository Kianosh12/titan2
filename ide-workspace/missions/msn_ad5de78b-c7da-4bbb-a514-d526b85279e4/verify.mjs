import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';
const url = 'http://127.0.0.1:8771/index.html';
const b = await puppeteer.launch({args: chromium.args, executablePath: await chromium.executablePath(), headless: true});
const p = await b.newPage();
const errors = [];
p.on('console', m => { if (m.type()==='error') errors.push(m.text()); });
p.on('pageerror', e => errors.push(String(e)));
await p.setViewport({width:390,height:844});
const res = await p.goto(url, {waitUntil:'networkidle2'});
const out = {};
out.status = res.status();
out.title = await p.title();
out.formCount = await p.$$eval('form', els => els.length);
out.inputs = await p.evaluate(() => Array.from(document.querySelectorAll('input')).map(i => ({id:i.id, type:i.type, required:i.required, label: document.querySelector(`label[for="${i.id}"]`)?.textContent.trim() || null, describedby: i.getAttribute('aria-describedby')})));
out.direction = await p.evaluate(() => getComputedStyle(document.documentElement).direction);
out.labelsFa = await p.evaluate(() => ({id: document.querySelector('label[for="identifier"]')?.textContent.trim(), pass: document.querySelector('label[for="password"]')?.textContent.trim(), btn: document.querySelector('button[type="submit"]')?.textContent.trim()}));
// submit empty
await p.click('button[type="submit"]');
await new Promise(r=>setTimeout(r,150));
out.emptySubmit = await p.evaluate(() => ({
  idInvalid: document.getElementById('identifier').getAttribute('aria-invalid'),
  passInvalid: document.getElementById('password').getAttribute('aria-invalid'),
  idErrorVisible: !document.getElementById('identifier-error').hidden,
  idErrorText: document.getElementById('identifier-error').textContent.trim(),
  idDescribedby: document.getElementById('identifier').getAttribute('aria-describedby'),
  focusId: document.activeElement.id,
  statusHidden: document.getElementById('form-status').hidden
}));
// fill id only, submit -> password error focus moves
await p.type('#identifier','ali');
await p.click('button[type="submit"]');
await new Promise(r=>setTimeout(r,100));
out.secondSubmit = await p.evaluate(() => ({
  idInvalid: document.getElementById('identifier').getAttribute('aria-invalid'),
  passInvalid: document.getElementById('password').getAttribute('aria-invalid'),
  passErrorText: document.getElementById('password-error').textContent.trim(),
  focusId: document.activeElement.id
}));
// mobile overflow
out.mobileOverflow = await p.evaluate(() => ({scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth}));
await p.setViewport({width:1280,height:800});
await p.reload({waitUntil:'networkidle2'});
out.desktopOverflow = await p.evaluate(() => ({scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth}));
out.consoleErrors = errors;
await p.screenshot({path:'missions/msn_ad5de78b-c7da-4bbb-a514-d526b85279e4/evidence-mobile.png'});
await p.setViewport({width:1280,height:800});
await p.screenshot({path:'missions/msn_ad5de78b-c7da-4bbb-a514-d526b85279e4/evidence-desktop.png'});
console.log(JSON.stringify(out, null, 2));
await b.close();
