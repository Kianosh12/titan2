// Automated suite for login.html — drives the real page over HTTP with headless Chromium.
// Run: node --test tests/login.test.mjs     (LOGIN_URL overrides the default dev-server URL)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import chromium from '@sparticuz/chromium';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGE = path.join(ROOT, 'login.html');

// LOGIN_URL may point at an already-running server (e.g. the workspace dev server);
// otherwise the suite serves login.html itself over HTTP on an ephemeral port.
let LOGIN_URL = process.env.LOGIN_URL || '';
let server;

// Strings asserted here are read from login.html (MESSAGES block).
const MSG = {
  emailEmpty: 'ایمیل را وارد کنید.',
  emailInvalid: 'قالب ایمیل درست نیست. نمونهٔ درست: name@example.com',
  passwordEmpty: 'رمز عبور را وارد کنید.',
  passwordShort: 'رمز عبور باید دست‌کم ۶ نویسه باشد.',
  success: 'ورود با موفقیت ثبت شد. این یک تأیید محلی است و اطلاعاتی به سرور فرستاده نشد.',
};

let browser;
let page;
let requests = [];
let navCount = 0;

async function readState() {
  return page.evaluate(() => {
    const read = (id) => {
      const n = document.getElementById(id);
      if (!n) return null;
      const visible = !n.hidden && getComputedStyle(n).display !== 'none' && n.getBoundingClientRect().height > 0;
      return { text: n.textContent.trim(), visible };
    };
    return {
      emailError: read('email-error'),
      passwordError: read('password-error'),
      success: read('login-success'),
      emailInvalid: document.getElementById('email').getAttribute('aria-invalid'),
      passwordInvalid: document.getElementById('password').getAttribute('aria-invalid'),
      url: location.href,
      readyState: document.readyState,
    };
  });
}

async function setValues(email, password) {
  await page.evaluate((e, p) => {
    const ei = document.getElementById('email');
    const pi = document.getElementById('password');
    ei.value = e;
    pi.value = p;
    ei.dispatchEvent(new Event('input', { bubbles: true }));
    pi.dispatchEvent(new Event('input', { bubbles: true }));
  }, email, password);
}

async function submit() {
  await page.click('#submit-button');
  await new Promise((r) => setTimeout(r, 50));
}

test.before(async () => {
  if (!LOGIN_URL) {
    server = http.createServer((req, res) => {
      const url = decodeURIComponent((req.url || '/').split('?')[0]);
      const file = path.join(ROOT, url === '/' ? 'login.html' : url);
      fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return; }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(data);
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    LOGIN_URL = `http://127.0.0.1:${server.address().port}/login.html`;
  }
  browser = await puppeteer.launch({
    args: [...chromium.args, '--no-sandbox', '--disable-dev-shm-usage'],
    executablePath: await chromium.executablePath(),
    headless: 'shell',
  });
  page = await browser.newPage();
  page.on('request', (r) => requests.push(r.url()));
  page.on('framenavigated', (f) => { if (f === page.mainFrame()) navCount += 1; });
  const res = await page.goto(LOGIN_URL, { waitUntil: 'load' });
  assert.equal(res.status(), 200, `login.html must be served over HTTP with 200, got ${res.status()}`);
});

test.after(async () => {
  if (browser) await browser.close();
  if (server) await new Promise((resolve) => server.close(resolve));
});

test('document is Persian and right-to-left', async () => {
  const doc = await page.evaluate(() => ({
    dir: document.documentElement.getAttribute('dir'),
    lang: document.documentElement.getAttribute('lang'),
    charset: document.characterSet,
    heading: document.querySelector('h1').textContent.trim(),
  }));
  assert.equal(doc.dir, 'rtl');
  assert.equal(doc.lang, 'fa');
  assert.equal(doc.charset, 'UTF-8');
  assert.match(doc.heading, /[\u0600-\u06FF]/);
});

test('email and password fields carry Persian labels and are editable', async () => {
  const f = await page.evaluate(() => {
    const label = (id) => (document.querySelector(`label[for="${id}"]`) || { textContent: '' }).textContent.trim();
    return {
      emailCount: document.querySelectorAll('input[type="email"]').length,
      passCount: document.querySelectorAll('input[type="password"]').length,
      emailLabel: label('email'),
      passLabel: label('password'),
    };
  });
  assert.equal(f.emailCount, 1);
  assert.equal(f.passCount, 1);
  assert.equal(f.emailLabel, 'ایمیل');
  assert.equal(f.passLabel, 'رمز عبور');
  await setValues('probe@example.com', 'abc123');
  const rt = await page.evaluate(() => ({
    e: document.getElementById('email').value,
    p: document.getElementById('password').value,
  }));
  assert.deepEqual(rt, { e: 'probe@example.com', p: 'abc123' });
});

test('empty submit shows both Persian errors and does not navigate', async () => {
  await setValues('', '');
  const urlBefore = page.url();
  const navBefore = navCount;
  await submit();
  const s = await readState();
  assert.equal(s.emailError.text, MSG.emailEmpty);
  assert.equal(s.passwordError.text, MSG.passwordEmpty);
  assert.equal(s.emailInvalid, 'true');
  assert.equal(s.passwordInvalid, 'true');
  assert.equal(s.url, urlBefore, 'URL must not change on submit');
  assert.equal(navCount, navBefore, 'no navigation may occur');
  assert.equal(s.readyState, 'complete');
});

test('malformed email "abc" is rejected and a valid email is accepted', async () => {
  await setValues('abc', 'abc123');
  await submit();
  let s = await readState();
  assert.equal(s.emailError.text, MSG.emailInvalid);
  assert.equal(s.emailInvalid, 'true');

  await setValues('name@example.com', 'abc123');
  s = await readState();
  assert.equal(s.emailError.text, '');
  assert.notEqual(s.emailInvalid, 'true');
});

test('password shorter than 6 characters is rejected', async () => {
  await setValues('name@example.com', 'abc12');
  await submit();
  const s = await readState();
  assert.equal(s.passwordError.text, MSG.passwordShort);
  assert.equal(s.passwordInvalid, 'true');
});

test('correcting both fields clears all error text', async () => {
  await setValues('name@example.com', 'abc123');
  const s = await readState();
  assert.equal(s.emailError.text, '');
  assert.equal(s.passwordError.text, '');
  const visibleErrors = await page.evaluate(() => [...document.querySelectorAll('[id$="-error"]')]
    .filter((n) => n.textContent.trim() !== '' && getComputedStyle(n).display !== 'none').length);
  assert.equal(visibleErrors, 0);
});

test('valid submit shows the Persian success element with no network request or navigation', async () => {
  await setValues('name@example.com', 'abc123');
  const urlBefore = page.url();
  const navBefore = navCount;
  const reqBefore = requests.length;
  await submit();
  const s = await readState();
  assert.equal(s.success.text, MSG.success);
  assert.equal(s.success.visible, true);
  assert.equal(requests.length, reqBefore, 'valid submit must not issue network requests');
  assert.equal(s.url, urlBefore, 'URL must not change on valid submit');
  assert.equal(navCount, navBefore, 'no navigation may occur on valid submit');
});
