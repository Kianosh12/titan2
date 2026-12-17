// Verification harness for login-fa.html
// Serves the workspace over HTTP on loopback, then drives headless Chromium
// through puppeteer-core and asserts every acceptance criterion.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import chromium from '@sparticuz/chromium';

const ROOT = process.cwd();
const PORT = Number(process.env.QA_PORT || 4388);
const FILE = 'login-fa.html';
const BASE = `http://127.0.0.1:${PORT}`;
const URL = `${BASE}/${FILE}`;

const out = {
  url: URL,
  filePath: path.join(ROOT, FILE),
  httpStatus: null,
  consoleErrors: [],
  pageErrors: [],
  requests: [],
  static: {},
  dom: {},
  emptySubmit: {},
  invalidSubmit: {},
  validSubmit: {},
  layout: {},
  screenshot: null,
  criteria: {},
};

// ---------------- static (file content) checks ----------------
const raw = fs.readFileSync(path.join(ROOT, FILE), 'utf8');
const styleBlocks = [...raw.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]);
const cssRules = styleBlocks
  .join('\n')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('}')
  .filter((chunk) => /\{/.test(chunk) && chunk.split('{')[0].trim().length > 0).length;
out.static = {
  bytes: raw.length,
  hasPreventDefault: raw.includes('preventDefault()'),
  submitHandler: /addEventListener\(\s*'submit'/.test(raw),
  hasFetch: /\bfetch\s*\(/.test(raw),
  hasXHR: /XMLHttpRequest/.test(raw),
  hasAxios: /axios/i.test(raw),
  externalScriptSrc: [...raw.matchAll(/<script[^>]*\ssrc=/gi)].length,
  externalStylesheetLink: [...raw.matchAll(/<link[^>]*rel=["']?stylesheet/gi)].length,
  allLinkTags: [...raw.matchAll(/<link[^>]*>/gi)].length,
  hasAtImport: /@import/i.test(raw),
  styleBlockCount: styleBlocks.length,
  cssRuleCount: cssRules,
  hasDirRtl: /<html[^>]*\sdir=["']rtl["']/i.test(raw),
};

// ---------------- static file server ----------------
const MIME = { '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.css': 'text/css; charset=utf-8' };
const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  const safe = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
  const target = path.join(ROOT, safe === '/' ? 'index.html' : safe);
  if (!target.startsWith(ROOT) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
    return;
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(target)] || 'application/octet-stream' });
  fs.createReadStream(target).pipe(res);
});

await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));
out.server = { listening: true, base: BASE };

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
  page.on('request', (r) => out.requests.push(r.url()));

  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  const resp = await page.goto(URL, { waitUntil: 'networkidle2', timeout: 30000 });
  out.httpStatus = resp ? resp.status() : null;
  out.title = await page.title();

  // ---------------- DOM / a11y / RTL ----------------
  out.dom = await page.evaluate(() => {
    const q = (s) => Array.from(document.querySelectorAll(s));
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
    };
    const persian = /[\u0600-\u06FF]/;
    const submit = document.querySelector('button[type="submit"], input[type="submit"]');
    const form = document.querySelector('form');
    const identifier = document.querySelector('input#identifier');
    const password = document.querySelector('input[type="password"]');
    const labels = q('label').map((l) => l.textContent.trim());
    return {
      formCount: q('form').length,
      totalInputs: q('input').length,
      identifierInputs: q('input#identifier').length,
      identifierType: identifier ? identifier.type : null,
      passwordInputs: q('input[type="password"]').length,
      submitControls: q('button[type="submit"], input[type="submit"]').length,
      submitText: submit ? submit.textContent.trim() : null,
      submitTextHasPersian: submit ? persian.test(submit.textContent) : false,
      labels,
      labelsAllPersian: labels.length > 0 && labels.every((t) => persian.test(t)),
      titleHasPersian: persian.test(document.title),
      htmlDir: document.documentElement.getAttribute('dir'),
      bodyDirection: getComputedStyle(document.body).direction,
      externalScripts: q('script[src]').length,
      externalStylesheets: q('link[rel="stylesheet"]').length,
      inlineStyleSheets: q('style').length,
      boxes: {
        form: box(form),
        identifier: box(identifier),
        password: box(password),
        submit: box(submit),
      },
      boxedNonZero: ['form', 'identifier', 'password', 'submit'].every((k) => {
        const b = { form: box(form), identifier: box(identifier), password: box(password), submit: box(submit) }[k];
        return b && b.width > 0 && b.height > 0;
      }),
      styleRuleCountInBrowser: Array.from(document.styleSheets).reduce((n, ss) => {
        try { return n + ss.cssRules.length; } catch { return n; }
      }, 0),
    };
  });

  // ---------------- container width / centring ----------------
  out.layout = await page.evaluate(() => {
    const card = document.querySelector('#login-card');
    const cs = getComputedStyle(card);
    const r = card.getBoundingClientRect();
    return {
      selector: '#login-card',
      widthComputed: cs.width,
      width: Math.round(r.width * 100) / 100,
      marginLeft: parseFloat(cs.marginLeft),
      marginRight: parseFloat(cs.marginRight),
      marginDiff: Math.abs(parseFloat(cs.marginLeft) - parseFloat(cs.marginRight)),
      viewportWidth: window.innerWidth,
      gapLeft: Math.round(r.left),
      gapRight: Math.round(window.innerWidth - r.right),
    };
  });

  const hrefBefore = await page.evaluate(() => window.location.href);

  // ---------------- 1) empty submit ----------------
  await page.evaluate(() => document.querySelector('form').requestSubmit(document.querySelector('button[type="submit"]')));
  await new Promise((r) => setTimeout(r, 250));
  out.emptySubmit = await page.evaluate(() => ({
    identifierError: (document.querySelector('#identifier-error') || {}).textContent || '',
    passwordError: (document.querySelector('#password-error') || {}).textContent || '',
    passwordFieldStillPresent: !!document.querySelector('input[type="password"]'),
    identifierAriaInvalid: document.querySelector('#identifier').getAttribute('aria-invalid'),
    passwordAriaInvalid: document.querySelector('#password').getAttribute('aria-invalid'),
    successHidden: document.querySelector('#success-message').hidden,
    href: window.location.href,
  }));

  // ---------------- 2) invalid identifier 'abc' ----------------
  await page.evaluate(() => {
    document.querySelector('#identifier').value = 'abc';
    document.querySelector('#password').value = 'secret123';
    document.querySelector('form').requestSubmit(document.querySelector('button[type="submit"]'));
  });
  await new Promise((r) => setTimeout(r, 250));
  out.invalidSubmit = await page.evaluate(() => {
    const id = document.querySelector('#identifier');
    return {
      identifierError: (document.querySelector('#identifier-error') || {}).textContent || '',
      identifierAriaInvalid: id.getAttribute('aria-invalid'),
      identifierValue: id.value,
      passwordError: (document.querySelector('#password-error') || {}).textContent || '',
      successHidden: document.querySelector('#success-message').hidden,
      borderColor: getComputedStyle(id).borderTopColor,
      href: window.location.href,
    };
  });

  // ---------------- 3) valid identifier + 6-char password ----------------
  await page.evaluate(() => {
    document.querySelector('#identifier').value = 'user@example.com';
    document.querySelector('#password').value = 'abc123';
    document.querySelector('form').requestSubmit(document.querySelector('button[type="submit"]'));
  });
  await new Promise((r) => setTimeout(r, 250));
  out.validSubmit = await page.evaluate(() => {
    const s = document.querySelector('#success-message');
    const r = s.getBoundingClientRect();
    return {
      successText: s.textContent.trim(),
      successVisible: !s.hidden && r.height > 0,
      identifierError: (document.querySelector('#identifier-error') || {}).textContent || '',
      passwordError: (document.querySelector('#password-error') || {}).textContent || '',
      identifierAriaInvalid: document.querySelector('#identifier').getAttribute('aria-invalid'),
      passwordAriaInvalid: document.querySelector('#password').getAttribute('aria-invalid'),
      href: window.location.href,
    };
  });

  out.hrefBefore = hrefBefore;
  out.hrefAfter = out.validSubmit.href;

  // ---------------- screenshot ----------------
  const shotPath = 'screenshots/login-fa-1280.png';
  await page.screenshot({ path: shotPath, fullPage: false });
  out.screenshot = { path: shotPath, bytes: fs.statSync(shotPath).size };

  // mobile screenshot for width behaviour
  await page.setViewport({ width: 390, height: 780, deviceScaleFactor: 1 });
  await page.goto(URL, { waitUntil: 'networkidle2' });
  out.layoutMobile = await page.evaluate(() => {
    const r = document.querySelector('#login-card').getBoundingClientRect();
    return {
      viewportWidth: window.innerWidth,
      cardWidth: Math.round(r.width),
      gapLeft: Math.round(r.left),
      gapRight: Math.round(window.innerWidth - r.right),
      horizontalScroll: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  });
  const shotMobile = 'screenshots/login-fa-390.png';
  await page.screenshot({ path: shotMobile, fullPage: false });
  out.screenshotMobile = { path: shotMobile, bytes: fs.statSync(shotMobile).size };
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
}

// ---------------- criteria ----------------
const c = out.criteria;
c.http200 = out.httpStatus === 200;
c.exactlyOneIdentifier = out.dom.identifierInputs === 1;
c.exactlyOnePassword = out.dom.passwordInputs === 1;
c.exactlyOneSubmitWithText = out.dom.submitControls === 1 && !!out.dom.submitText && out.dom.submitText.length > 0;
c.nonZeroBoxes = out.dom.boxedNonZero === true;
c.rtl = out.dom.htmlDir === 'rtl' && out.dom.bodyDirection === 'rtl';
c.persianButtonAndLabels = out.dom.submitTextHasPersian === true && out.dom.labelsAllPersian === true;
c.emptySubmitError = out.emptySubmit.identifierError.trim().length > 0 && out.emptySubmit.passwordFieldStillPresent === true;
c.invalidIdentifierRejected = out.invalidSubmit.identifierError.trim().length > 0 && out.invalidSubmit.identifierAriaInvalid === 'true';
c.validSubmitSuccess =
  out.validSubmit.successText.trim().length > 0 &&
  out.validSubmit.successVisible === true &&
  out.validSubmit.href === out.hrefBefore;
c.urlUnchanged = out.validSubmit.href === out.hrefBefore && out.emptySubmit.href === out.hrefBefore && out.invalidSubmit.href === out.hrefBefore;
c.noNetworkCalls = out.static.hasFetch === false && out.static.hasXHR === false && out.static.hasAxios === false;
c.noExternalAssets = out.static.externalScriptSrc === 0 && out.static.externalStylesheetLink === 0 && out.static.allLinkTags === 0 && out.static.hasAtImport === false;
c.inlineStyleAtLeast5Rules = out.static.styleBlockCount >= 1 && out.static.cssRuleCount >= 5;
c.preventDefaultPresent = out.static.hasPreventDefault === true && out.static.submitHandler === true;
c.widthInRange = out.layout.width >= 280 && out.layout.width <= 560;
c.centered = out.layout.marginDiff <= 2 && Math.abs(out.layout.gapLeft - out.layout.gapRight) <= 2;
c.zeroConsoleErrors = out.consoleErrors.length === 0 && out.pageErrors.length === 0;
c.screenshotCaptured = !!out.screenshot && out.screenshot.bytes > 0;
c.noExternalRequests =
  out.requests.every((u) => u.startsWith(BASE)) &&
  out.requests.every((u) => u === URL);

out.allPassed = Object.values(c).every(Boolean);
console.log(JSON.stringify(out, null, 2));
