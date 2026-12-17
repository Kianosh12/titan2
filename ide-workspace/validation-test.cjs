// Executed behavioural test of the shipped login.html validation script.
// Runs the page's real inline script in a Node VM with a minimal DOM stub and
// drives the real submit handler; every result below is observed, not assumed.
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const html = fs.readFileSync('login.html', 'utf8');
const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
if (!scriptMatch) throw new Error('no inline script found');
const code = scriptMatch[1];

function El(id) {
  this.id = id;
  this.value = '';
  this.textContent = '';
  this.hidden = false;
  this.attrs = {};
  this.listeners = {};
}
El.prototype.setAttribute = function (k, v) { this.attrs[k] = String(v); };
El.prototype.getAttribute = function (k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; };
El.prototype.removeAttribute = function (k) { delete this.attrs[k]; };
El.prototype.addEventListener = function (t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); };
El.prototype.focus = function () { document.activeElement = this; };

const ids = ['login-form', 'identifier', 'password', 'identifier-error', 'password-error', 'status', 'demo-notice'];
const nodes = {};
ids.forEach((id) => { nodes[id] = new El(id); });

const document = {
  activeElement: null,
  getElementById: (id) => nodes[id] || null,
};

const sandbox = { document, String, console };
vm.createContext(sandbox);
vm.runInContext(code, sandbox, { filename: 'login.html#inline-script' });

const form = nodes['login-form'];
const idEl = nodes['identifier'];
const pwEl = nodes['password'];
const idErr = nodes['identifier-error'];
const pwErr = nodes['password-error'];
const statusEl = nodes['status'];

assert.ok(form.listeners.submit && form.listeners.submit.length === 1, 'submit handler must be registered');

function submit(idValue, pwValue) {
  // reset to a clean page state between cases
  idEl.value = idValue;
  pwEl.value = pwValue;
  idErr.textContent = ''; idErr.hidden = true;
  pwErr.textContent = ''; pwErr.hidden = true;
  statusEl.textContent = ''; statusEl.hidden = true;
  idEl.attrs = {}; pwEl.attrs = {};
  document.activeElement = null;
  let prevented = false;
  form.listeners.submit[0]({ preventDefault: () => { prevented = true; } });
  return {
    prevented,
    idError: idErr.hidden ? null : idErr.textContent,
    pwError: pwErr.hidden ? null : pwErr.textContent,
    identifierAriaInvalid: idEl.getAttribute('aria-invalid'),
    passwordAriaInvalid: pwEl.getAttribute('aria-invalid'),
    visibleErrors: [idErr, pwErr].filter((n) => !n.hidden && n.textContent.length > 0).length,
    success: statusEl.hidden ? null : statusEl.textContent,
    focused: document.activeElement ? document.activeElement.id : null,
  };
}

const persian = /[\u0600-\u06FF]/;
const results = {};

// 1) both empty
results.empty = submit('', '');
assert.strictEqual(results.empty.prevented, true, 'empty submit must be prevented');
assert.strictEqual(results.empty.identifierAriaInvalid, 'true');
assert.strictEqual(results.empty.passwordAriaInvalid, 'true');
assert.ok(results.empty.visibleErrors >= 2, 'two visible errors expected');
assert.ok(persian.test(results.empty.idError) && persian.test(results.empty.pwError));
assert.strictEqual(results.empty.focused, 'identifier', 'focus moves to first invalid field');
assert.strictEqual(results.empty.success, null);

// 2) too short username (2) and password (7)
results.tooShort = submit('ab', '1234567');
assert.strictEqual(results.tooShort.prevented, true);
assert.ok(results.tooShort.idError.includes('۳'), 'username min-length message (Persian digit)');
assert.ok(results.tooShort.pwError.includes('۸'), 'password min-length message (Persian digit)');
assert.notStrictEqual(results.tooShort.idError, results.tooShort.pwError, 'messages must differ');
assert.strictEqual(results.tooShort.visibleErrors, 2);
assert.strictEqual(results.tooShort.success, null);

// 3) disallowed character in username (space and @)
results.illegalSpace = submit('ab cd', '12345678');
assert.strictEqual(results.illegalSpace.prevented, true);
assert.strictEqual(results.illegalSpace.identifierAriaInvalid, 'true');
assert.ok(persian.test(results.illegalSpace.idError));
assert.ok(results.illegalSpace.idError !== results.tooShort.idError, 'character message differs from length message');
assert.strictEqual(results.illegalSpace.pwError, null);

results.illegalAt = submit('user@site', '12345678');
assert.strictEqual(results.illegalAt.identifierAriaInvalid, 'true');
assert.strictEqual(results.illegalAt.pwError, null);

// 4) Persian username accepted (with Persian digits and ZWNJ)
results.persianUser = submit('کاربر۱۲۳', 'گذرواژه۱۲۳');
assert.strictEqual(results.persianUser.idError, null);
assert.strictEqual(results.persianUser.pwError, null);
assert.strictEqual(results.persianUser.identifierAriaInvalid, 'false');

// 5) valid input -> no errors and visible Persian success feedback
results.valid = submit('user_01', 'secret123');
assert.strictEqual(results.valid.prevented, true);
assert.strictEqual(results.valid.visibleErrors, 0);
assert.strictEqual(results.valid.success === null, false, 'success feedback must be visible');
assert.ok(persian.test(results.valid.success));

// 6) over-long username (33 chars)
results.tooLong = submit('a'.repeat(33), 'secret123');
assert.strictEqual(results.tooLong.identifierAriaInvalid, 'true');
assert.ok(results.tooLong.idError.includes('۳۲'), 'username max-length message (Persian digits)');

// 7) the shipped scripts never call a network or storage API (static fact, re-checked)
const networkRefs = (html.match(/\bfetch\s*\(|XMLHttpRequest|localStorage|sessionStorage|document\.cookie/g) || []).length;
assert.strictEqual(networkRefs, 0, 'no network or storage API may be referenced');

console.log(JSON.stringify({
  status: 'PASS',
  executedScriptBytes: code.length,
  cases: Object.keys(results).length,
  networkOrStorageApiReferences: networkRefs,
  results,
}, null, 2));
