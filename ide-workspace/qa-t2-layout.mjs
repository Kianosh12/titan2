import puppeteer from 'puppeteer-core';
import chromium from '@sparticuz/chromium';

const url = 'http://127.0.0.1:8080/login.html';
const browser = await puppeteer.launch({
  args: chromium.args,
  executablePath: await chromium.executablePath(),
  headless: 'shell',
});
const page = await browser.newPage();
const consoleErrors = [];
page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', e => consoleErrors.push('pageerror: ' + e.message));

const out = { url };

await page.setViewport({ width: 1280, height: 800 });
await page.goto(url, { waitUntil: 'networkidle0' });
out.desktop = await page.evaluate(() => {
  const card = document.querySelector('main.card') || document.querySelector('form').parentElement;
  const r = card.getBoundingClientRect();
  return { viewport: innerWidth, cardWidth: Math.round(r.width * 100) / 100, cardTag: card.tagName + '.' + card.className, scrollWidth: document.documentElement.scrollWidth };
});

await page.setViewport({ width: 375, height: 812, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
await page.reload({ waitUntil: 'networkidle0' });
out.mobile375 = await page.evaluate(() => {
  const card = document.querySelector('main.card') || document.querySelector('form').parentElement;
  return {
    viewport: innerWidth,
    innerWidth,
    docScrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    bodyScrollWidth: document.body.scrollWidth,
    horizontalScroll: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    cardWidth: Math.round(card.getBoundingClientRect().width * 100) / 100,
  };
});
out.consoleErrors = consoleErrors;
console.log(JSON.stringify(out, null, 2));
await browser.close();
