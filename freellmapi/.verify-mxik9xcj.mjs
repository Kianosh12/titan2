import fs from 'node:fs';
import { JSDOM, ResourceLoader, VirtualConsole } from 'jsdom';

const FILE = 'login-form-mxik9xcj.html';
const html = fs.readFileSync(FILE, 'utf8');
const results = [];
const rec = (c, p, d = '') => results.push({ check: c, pass: !!p, detail: d });

class CountingLoader extends ResourceLoader {
  constructor() { super(); this.requests = []; }
  fetch(url) { this.requests.push(url); return null; }
}
const loader = new CountingLoader();
const errors = [];
const vc = new VirtualConsole();
vc.on('jsdomError', (e) => errors.push('jsdomError: ' + e.message));
vc.on('error', (...a) => errors.push('console.error: ' + a.join(' ')));

const dom = new JSDOM(html, {
  runScripts: 'dangerously', resources: loader,
  url: 'http://localhost/login-form-mxik9xcj.html',
  pretendToBeVisual: true, virtualConsole: vc,
});
const w = dom.window, doc = w.document;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// structure
const form = doc.getElementById('loginForm');
rec('form element present', !!form);
const email = doc.getElementById('email');
const pw = doc.getElementById('password');
rec('email input type=email', email && email.type === 'email', email && email.type);
rec('password input type=password', pw && pw.type === 'password', pw && pw.type);
rec('every input labelled', Array.from(doc.querySelectorAll('input')).every((i) => i.labels && i.labels.length > 0),
  JSON.stringify(Array.from(doc.querySelectorAll('label')).map((l) => l.textContent.trim())));
const sub = doc.querySelector('button[type="submit"]');
rec('submit button with text', sub && sub.textContent.trim().length > 0, sub && sub.textContent.trim());
rec('has <style> (CSS)', doc.querySelectorAll('style').length > 0);
rec('has inline <script> (JS)', doc.querySelectorAll('script').length > 0);
rec('no external resources', loader.requests.length === 0, JSON.stringify(loader.requests));
rec('no console errors on load', errors.length === 0, JSON.stringify(errors));

const submit = () => form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
const txt = (id) => (doc.getElementById(id).textContent || '').trim();
const cls = (id) => doc.getElementById(id).className;

// empty submit
email.value = ''; pw.value = '';
submit();
rec('empty submit -> email error', txt('emailError').length > 0, JSON.stringify(txt('emailError')));
rec('empty submit -> password error', txt('passwordError').length > 0, JSON.stringify(txt('passwordError')));
rec('empty submit -> no success', !cls('status').includes('ok'), cls('status'));

// bad email
email.value = 'abc'; pw.value = 'secret123';
submit();
rec('invalid email message', /valid email/i.test(txt('emailError')), JSON.stringify(txt('emailError')));

// short password
email.value = 'user@example.com'; pw.value = '123';
submit();
rec('short password rejected', /at least/i.test(txt('passwordError')), JSON.stringify(txt('passwordError')));

// valid
email.value = 'user@example.com'; pw.value = 'secret123';
submit();
await wait(600);
rec('valid submit -> success and cleared errors',
  cls('status').includes('ok') && txt('status').length > 0 && txt('emailError') === '' && txt('passwordError') === '',
  JSON.stringify({ status: txt('status'), email: txt('emailError'), pw: txt('passwordError') }));

// toggle
const toggle = doc.getElementById('togglePassword');
toggle.dispatchEvent(new w.Event('click', { bubbles: true }));
rec('toggle shows password', pw.type === 'text' && toggle.getAttribute('aria-pressed') === 'true', pw.type);
toggle.dispatchEvent(new w.Event('click', { bubbles: true }));
rec('toggle hides password', pw.type === 'password', pw.type);

// no persistence / network
const ls = JSON.stringify(Object.fromEntries(Object.entries(w.localStorage)));
const ss = JSON.stringify(Object.fromEntries(Object.entries(w.sessionStorage)));
rec('no credentials persisted', !ls.includes('secret123') && !ss.includes('secret123') && !String(doc.cookie).includes('secret123'),
  JSON.stringify({ ls, ss, cookie: doc.cookie }));
rec('no network calls', loader.requests.length === 0, JSON.stringify(loader.requests));
rec('no fetch/XHR in source', !/fetch\s*\(|XMLHttpRequest/.test(html));
rec('no external src/href', !/(?:src|href)\s*=\s*["']https?:/i.test(html));
rec('no console errors after interactions', errors.length === 0, JSON.stringify(errors));

const failed = results.filter((r) => !r.pass);
console.log(JSON.stringify({ file: FILE, total: results.length, passed: results.length - failed.length, failed: failed.length, results }, null, 2));
process.exit(failed.length ? 1 : 0);
