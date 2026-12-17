const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require(path.join(__dirname, 'node_modules/jsdom'));

const FILE = '/vercel/sandbox/repo/login-form-mxik9xcj.html';
const html = fs.readFileSync(FILE, 'utf8');

const consoleErrors = [];
const vc = new VirtualConsole();
vc.on('jsdomError', (e) => consoleErrors.push('jsdomError: ' + e.message));
vc.on('error', (...a) => consoleErrors.push('console.error: ' + a.join(' ')));

const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc });
const { window } = dom;
const doc = window.document;

const results = [];
const check = (name, cond, detail = '') => results.push({ name, ok: !!cond, detail });

const form = doc.getElementById('loginForm');
const email = doc.getElementById('email');
const pw = doc.getElementById('password');
const emailErr = doc.getElementById('emailError');
const pwErr = doc.getElementById('passwordError');
const status = doc.getElementById('status');
const toggle = doc.getElementById('togglePassword');

check('form#loginForm exists', !!form);
check('email input type=email', email && email.type === 'email');
check('password input type=password', pw && pw.type === 'password');
check('submit button', !!doc.querySelector('button[type="submit"]'));
check('aria-live status region', status && status.getAttribute('aria-live') === 'polite');
check('labels bound to inputs', [...doc.querySelectorAll('label')].every((l) => {
  const f = l.getAttribute('for');
  return !f || !!doc.getElementById(f);
}));

const submit = () => form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));

// empty submit -> both errors
submit();
check('empty submit shows email error', emailErr.textContent.length > 0 && emailErr.classList.contains('show'), emailErr.textContent);
check('empty submit shows password error', pwErr.textContent.length > 0, pwErr.textContent);
check('empty submit shows no success', !status.className.includes('ok'), status.className);

// bad email
email.value = 'nope';
submit();
check('invalid email blocked', /valid email/i.test(emailErr.textContent), emailErr.textContent);
check('no success on invalid', !status.textContent.includes('Signed in'));

// short password
email.value = 'user@example.com';
pw.value = 'short';
submit();
check('short password blocked', /at least/i.test(pwErr.textContent), pwErr.textContent);

// valid
pw.value = 'correct-horse';
submit();
check('valid submit shows success', /Signed in/i.test(status.textContent) && status.className.includes('ok'), status.textContent);
check('valid submit clears errors', emailErr.textContent === '' && pwErr.textContent === '');

// toggle
toggle.dispatchEvent(new window.Event('click', { bubbles: true }));
check('toggle reveals password', pw.type === 'text' && toggle.getAttribute('aria-pressed') === 'true');
toggle.dispatchEvent(new window.Event('click', { bubbles: true }));
check('toggle restores password', pw.type === 'password');

// self-containment
check('no external <script src>', !/<script[^>]+src=/i.test(html));
check('no external <link href>', !/<link[^>]+href=/i.test(html));
check('no fetch/XHR/localStorage', !/fetch\s*\(|XMLHttpRequest|localStorage|sessionStorage/.test(html));
check('has @media responsive rules', /@media/.test(html));
check('no console errors', consoleErrors.length === 0, consoleErrors.join(' | '));

const failed = results.filter((r) => !r.ok);
const report = { file: FILE, bytes: html.length, total: results.length, passed: results.length - failed.length, failed: failed.length, results };
console.log(JSON.stringify(report, null, 2));
process.exit(failed.length ? 1 : 0);
