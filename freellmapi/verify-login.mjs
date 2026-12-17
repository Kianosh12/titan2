import fs from 'node:fs';
import { JSDOM, ResourceLoader, VirtualConsole } from 'jsdom';

const html = fs.readFileSync('login.html', 'utf8');
const results = [];
const record = (check, pass, detail) => results.push({ check, pass, detail });

class CountingLoader extends ResourceLoader {
  constructor() { super(); this.requests = []; }
  fetch(url, options) { this.requests.push(url); return null; }
}
const loader = new CountingLoader();
const consoleErrors = [];
const virtualConsole = new VirtualConsole();
virtualConsole.on('jsdomError', (e) => consoleErrors.push('jsdomError: ' + e.message));
virtualConsole.on('error', (...a) => consoleErrors.push('console.error: ' + a.join(' ')));

const dom = new JSDOM(html, {
  runScripts: 'dangerously',
  resources: loader,
  url: 'http://localhost/login.html',
  pretendToBeVisual: true,
  virtualConsole,
});
const { window } = dom;
const doc = window.document;

// 1. DOM structure
const inputs = doc.querySelectorAll('input');
record('exactly two input elements', inputs.length === 2, `count=${inputs.length}`);
const emailInput = doc.getElementById('emailInput');
const passwordInput = doc.getElementById('passwordInput');
record('email/username input present with type="email"', !!emailInput && emailInput.type === 'email', `type=${emailInput && emailInput.type}`);
record('password input present with type="password"', !!passwordInput && passwordInput.type === 'password', `type=${passwordInput && passwordInput.type}`);
const labelsBound = Array.from(inputs).every((el) => el.labels && el.labels.length > 0);
const labelTexts = Array.from(doc.querySelectorAll('label')).map((l) => l.textContent.trim());
record('every input has an associated label', labelsBound, JSON.stringify(labelTexts));
const submitBtn = doc.querySelector('button[type="submit"]');
record('submit button exists with non-empty text', !!submitBtn && submitBtn.textContent.trim().length > 0, `text=${submitBtn && JSON.stringify(submitBtn.textContent.trim())}`);
record('no external resources requested at load', loader.requests.length === 0, JSON.stringify(loader.requests));
record('no console errors at load', consoleErrors.length === 0, JSON.stringify(consoleErrors));

const submit = () => {
  const form = doc.getElementById('loginForm');
  form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
};
const txt = (id) => (doc.getElementById(id).textContent || '').trim();

// 2. empty submit
emailInput.value = ''; passwordInput.value = '';
submit();
const emptyEmailErr = txt('emailError');
const emptyPwErr = txt('passwordError');
record('empty submit shows email/username error', emptyEmailErr.length > 0, JSON.stringify(emptyEmailErr));
record('empty submit shows password error', emptyPwErr.length > 0, JSON.stringify(emptyPwErr));
record('empty submit shows no success message', !doc.getElementById('formStatus').classList.contains('success'), `statusText=${JSON.stringify(txt('formStatus'))}`);

// 3. invalid email "abc"
emailInput.value = 'abc'; passwordInput.value = 'secret123';
emailInput.dispatchEvent(new window.Event('input', { bubbles: true }));
submit();
const invalidEmailErr = txt('emailError');
record('invalid email "abc" shows email-specific error', /valid email/i.test(invalidEmailErr), JSON.stringify(invalidEmailErr));
record('invalid email shows no success message', !doc.getElementById('formStatus').classList.contains('success'), `statusText=${JSON.stringify(txt('formStatus'))}`);

// 4. valid input
emailInput.value = 'user@example.com';
emailInput.dispatchEvent(new window.Event('input', { bubbles: true }));
submit();
const status = doc.getElementById('formStatus');
record('valid input shows success message', status.classList.contains('success') && txt('formStatus').length > 0, JSON.stringify(txt('formStatus')));
record('valid input clears field errors', txt('emailError') === '' && txt('passwordError') === '', `email=${JSON.stringify(txt('emailError'))} pw=${JSON.stringify(txt('passwordError'))}`);

// 5. no persistence / no network
const ls = JSON.stringify(Object.fromEntries(Object.entries(window.localStorage)));
const ss = JSON.stringify(Object.fromEntries(Object.entries(window.sessionStorage)));
const cookie = window.document.cookie;
record('password not stored in localStorage', !ls.includes('secret123'), `localStorage=${ls}`);
record('password not stored in sessionStorage', !ss.includes('secret123'), `sessionStorage=${ss}`);
record('password not stored in cookies', !String(cookie).includes('secret123'), `cookie=${JSON.stringify(cookie)}`);
record('no network request triggered by submissions', loader.requests.length === 0, JSON.stringify(loader.requests));
record('no console errors after interactions', consoleErrors.length === 0, JSON.stringify(consoleErrors));

// 6. static self-containment
record('no external script/link src', !/(src|href)\s*=\s*["']https?:/i.test(html), 'scanned html');
record('no fetch/XHR in file', !/fetch\s*\(|XMLHttpRequest/i.test(html), 'scanned html');
const lineCount = html.split('\n').length;
record('file under 200 lines', lineCount < 200, `lines=${lineCount}`);

const failed = results.filter((r) => !r.pass);
console.log(JSON.stringify({ total: results.length, passed: results.length - failed.length, failed: failed.length, results }, null, 2));
process.exit(failed.length === 0 ? 0 : 1);
