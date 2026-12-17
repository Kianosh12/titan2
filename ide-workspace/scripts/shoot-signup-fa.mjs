import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';
const b = await puppeteer.launch({args: chromium.args, executablePath: await chromium.executablePath(), headless: true});
const p = await b.newPage();
for (const w of [375, 1280]) {
  await p.setViewport({width: w, height: w === 375 ? 812 : 900, deviceScaleFactor: 1});
  await p.goto('http://127.0.0.1:8099/signup-fa.html', {waitUntil: 'networkidle0'});
  await new Promise(r => setTimeout(r, 150));
  await p.screenshot({path: `artifacts/screenshots/signup-fa-${w}.png`, fullPage: true});
}
// state shot: errors + success
await p.setViewport({width: 1280, height: 900, deviceScaleFactor: 1});
await p.goto('http://127.0.0.1:8099/signup-fa.html', {waitUntil: 'networkidle0'});
await p.click('#submit-btn');
await new Promise(r => setTimeout(r, 200));
await p.screenshot({path: 'artifacts/screenshots/signup-fa-errors.png', fullPage: true});
await p.type('#full-name', 'سارا محمدی');
await p.type('#contact', 'sara@example.com');
await p.type('#password', 'secret12345');
await p.click('#submit-btn');
await new Promise(r => setTimeout(r, 200));
await p.screenshot({path: 'artifacts/screenshots/signup-fa-success.png', fullPage: true});
await b.close();
console.log('shots done');
