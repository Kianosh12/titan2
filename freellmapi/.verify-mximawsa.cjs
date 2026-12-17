const fs = require('fs');
const { JSDOM } = require('jsdom');

const file = process.argv[2] || '/vercel/sandbox/repo/freellmapi/login-form-mximawsa.html';
const html = fs.readFileSync(file, 'utf8');
const errors = [];
const vc = new (require('jsdom').VirtualConsole)();
vc.on('jsdomError', e => errors.push(String(e.message || e)));
const dom = new JSDOM(html, { runScripts: 'dangerously', url: 'http://localhost/', pretendToBeVisual: true, virtualConsole: vc });
const { window } = dom;
const doc = window.document;

const results = [];
const check = (name, cond, extra='') => results.push({ name, pass: !!cond, extra });
const $ = (id) => doc.getElementById(id);

check('has <title>', /<title>[^<]+<\/title>/.test(html));
check('form#loginForm exists', !!$('loginForm') && $('loginForm').tagName === 'FORM');
check('email input type=email', !!$('email') && $('email').type === 'email');
check('email has <label for>', !!doc.querySelector('label[for="email"]'));
check('password input type=password', !!$('password') && $('password').type === 'password');
check('password has <label for>', !!doc.querySelector('label[for="password"]'));
check('submit button (type=submit)', !!$('submitBtn') && $('submitBtn').type === 'submit');
check('remember-me checkbox', !!$('remember') && $('remember').type === 'checkbox');
check('forgot-password link', !!$('forgot'));
check('password visibility toggle', !!$('togglePass'));
check('error nodes role=alert', $('emailError').getAttribute('role') === 'alert' && $('passwordError').getAttribute('role') === 'alert');
check('status aria-live', $('status').getAttribute('aria-live') === 'polite');
check('no external src/href assets', !/(?:src|href)=["']https?:/i.test(html));
check('inline <style>', /<style>/.test(html));
check('inline <script>', /<script>/.test(html));
check('responsive @media rule', /@media[^{]*max-width/.test(html));

const fire = (el, type) => el.dispatchEvent(new window.Event(type, { bubbles: true }));
const submit = () => { const ev = new window.Event('submit', { bubbles: true, cancelable: true }); $('loginForm').dispatchEvent(ev); return ev.defaultPrevented; };

const prevented = submit();
check('empty submit is prevented', prevented === true);
check('empty submit -> email error shown', $('emailError').classList.contains('show') && $('emailError').textContent.length > 0, $('emailError').textContent);
check('empty submit -> password error shown', $('passwordError').classList.contains('show') && $('passwordError').textContent.length > 0, $('passwordError').textContent);
check('empty submit -> fail status', $('status').classList.contains('fail'), $('status').textContent);

$('email').value = 'not-an-email'; $('password').value = 'secret123';
fire($('email'), 'input');
check('bad email flagged inline', $('email').classList.contains('invalid') && $('emailError').classList.contains('show'), $('emailError').textContent);
submit();
check('bad email blocks submit', $('status').classList.contains('fail'));

$('email').value = 'user@example.com'; $('password').value = 'abc';
fire($('password'), 'input');
check('short password flagged', $('password').classList.contains('invalid'), $('passwordError').textContent);
submit();
check('short password blocks submit', $('status').classList.contains('fail'));

const before = $('password').type;
$('togglePass').click();
check('toggle password -> text', before === 'password' && $('password').type === 'text');
check('toggle sets aria-pressed', $('togglePass').getAttribute('aria-pressed') === 'true');
$('togglePass').click();
check('toggle back to password', $('password').type === 'password');

$('email').value = 'user@example.com'; $('password').value = 'secret123';
fire($('email'), 'input'); fire($('password'), 'input');
submit();
check('valid input clears errors', !$('email').classList.contains('invalid') && !$('password').classList.contains('invalid'));

setTimeout(() => {
  check('valid submit reaches success state', $('status').classList.contains('ok'), $('status').textContent);
  check('button re-enabled after submit', $('submitBtn').disabled === false);
  check('button label restored', $('submitBtn').textContent.trim() === 'Sign in', $('submitBtn').textContent);
  $('forgot').click();
  check('forgot link shows demo notice', $('status').classList.contains('ok') && $('status').textContent.length > 0, $('status').textContent);
  check('no runtime JS errors', errors.length === 0, errors.join(' | '));

  let failed = 0;
  for (const r of results) { if (!r.pass) failed++; console.log((r.pass ? 'PASS  ' : 'FAIL  ') + r.name + (!r.pass && r.extra ? '  <-- ' + r.extra : '')); }
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}, 900);
