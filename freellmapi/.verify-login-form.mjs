import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const file = 'login-form.html';
const html = fs.readFileSync(file, 'utf8');
const failures = [];
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  if (!cond) failed.push(name);
};
let failed = 0;

// --- structure ---
const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true });
const { document } = dom.window;

check('has <form>', !!document.querySelector('form'));
check('email input', !!document.querySelector('input[type="email"]'));
check('password input', !!document.querySelector('input[type="password"]'));
check('submit button', !!document.querySelector('button[type="submit"]'));
check('labels present', document.querySelectorAll('label').length >= 2);
check('no inline styles (uses <style>)', document.querySelectorAll('[style]').length === 0);
check('has viewport meta', !!document.querySelector('meta[name="viewport"]'));

// behaviour: validation errors
const form = document.getElementById('loginForm');
const email = document.getElementById('email');
const pass = document.getElementById('password');
const emailErr = document.getElementById('emailError');
const passErr = document.getElementById('passwordError');
const status = document.getElementById('status');

form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
check('empty submit blocks + errors', emailErr.classList.contains('show') && passwordError.textContent.length > 0);

email.value = 'not-an-email';
email.dispatchEvent(new w.Event('input', { bubbles: true }));
form.dispatchEvent(new w.Event('submit', { bubbles: true }));
check('invalid email shows error', emailErr.textContent.toLowerCase().includes('valid'));

email.value = 'user@example.com';
email.dispatchEvent(new w.Event('input', { bubbles: true }));
passwordInput.value = 'secret123';
passwordInput.dispatchEvent(new w.Event('input', { bubbles: true }));
form.dispatchEvent(new w.Event('submit', { bubbles: true }));
check('valid submit shows success', status.className.includes('success') && /success/i.test(status.textContent));

// password toggle
toggle.click();
check('toggle reveals password', passwordInput.type === 'text');

// no network calls
check('no network/storage calls', !/fetch|XMLHttpRequest|localStorage|sessionStorage/.test(scriptText));

const n = results.filter(Boolean).length;
console.log(failed.length ? `FAIL ${failed.length} check(s):\n - ` + failed.join('\n - ') : 'all checks passed');
process.exit(failed.length ? 1 : 0);
