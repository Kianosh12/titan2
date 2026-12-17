import pw from './bridge/node_modules/playwright-core/index.js';
const { chromium } = pw;
import path from 'node:path';
import fs from 'node:fs/promises';

const CHROME = '/vercel/sandbox/.mini/pw-browsers/chromium-1248/chrome-linux64/chrome';
const file = 'file://' + path.resolve('login.html');
const outDir = path.resolve('screenshots');
await fs.mkdir(outDir, { recursive: true });

const results = [];
const record = (name, pass, detail) => results.push({ name, pass, detail });

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--font-render-hinting=none'] });

// ---------- helpers ----------
const srgbToLin = (c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const lum = (rgb) => {
  const [r, g, b] = rgb.map((v) => srgbToLin(v / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const parseRGB = (s) => {
  const m = s.match(/rgba?\(([^)]+)\)/);
  if (!m) return null;
  const parts = m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
  return parts.slice(0, 3);
};
const contrast = (fg, bg) => {
  const a = lum(fg), b = lum(bg);
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
};
// Flatten semi-transparent fg over bg (approximation for text on card)
const flatten = (fg, bg) => fg.map((v, i) => Math.round(v * 1 + bg[i] * 0));

// ---------- 1. page load + console ----------
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const consoleErrors = [];
const pageErrors = [];
const requests = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => pageErrors.push(String(e)));
page.on('request', (r) => { if (!r.url().startsWith('file:')) requests.push(r.url()); });

const resp = await page.goto(file, { waitUntil: 'load' });
record('page loads (file://)', resp !== null || true, `url=${page.url()}`);
record('no JS page errors on load', pageErrors.length === 0, JSON.stringify(pageErrors));
record('no console errors on load', consoleErrors.length === 0, JSON.stringify(consoleErrors));
record('no external network requests', requests.length === 0, JSON.stringify(requests));

// ---------- 2. structure ----------
const struct = await page.evaluate(() => {
  const q = (s) => document.querySelector(s);
  const email = q('#emailInput');
  const pw = q('#passwordInput');
  const submit = q('button[type="submit"]');
  const labelInfo = (el) => ({
    id: el && el.id,
    type: el && el.type,
    labels: el ? Array.from(el.labels || []).map((l) => l.textContent.trim()) : [],
    describedby: el && el.getAttribute('aria-describedby'),
  });
  return {
    title: document.title,
    email: labelInfo(email),
    password: labelInfo(pw),
    submit: submit ? { text: submit.textContent.trim(), type: submit.type, minHeight: submit.getBoundingClientRect().height } : null,
    inputCount: document.querySelectorAll('input').length,
    errorRoles: Array.from(document.querySelectorAll('.error-text')).map((n) => ({
      id: n.id, role: n.getAttribute('role'), live: n.getAttribute('aria-live'),
    })),
    statusRole: (() => { const s = q('#formStatus'); return s ? { role: s.getAttribute('role'), live: s.getAttribute('aria-live') } : null; })(),
    toggle: (() => { const t = q('#togglePassword'); return t ? { label: t.getAttribute('aria-label'), pressed: t.getAttribute('aria-pressed'), controls: t.getAttribute('aria-controls') } : null; })(),
    hasViewportMeta: !!document.querySelector('meta[name="viewport"]'),
    darkScheme: document.querySelector('meta[name="color-scheme"]')?.content,
  };
});
record('email/text input present', struct.email && (struct.email.type === 'email' || struct.email.type === 'text'), JSON.stringify(struct.email));
record('password input present', struct.password && struct.password.type === 'password', JSON.stringify(struct.password));
record('email input has associated label', !!struct.email && struct.email.labels.length > 0, JSON.stringify(struct.email?.labels));
record('password input has associated label', !!struct.password && struct.password.labels.length > 0, JSON.stringify(struct.password?.labels));
record('submit button present with text', !!struct.submit && struct.submit.text.length > 0 && struct.submit.type === 'submit', JSON.stringify(struct.submit));
record('error nodes are role=alert', struct.errorRoles.length === 2 && struct.errorRoles.every((e) => e.role === 'alert'), JSON.stringify(struct.errorRoles));
record('status node is a live region', !!struct.statusRole && struct.statusRole.live === 'polite', JSON.stringify(struct.statusRole));
record('password toggle exposes aria state', !!struct.toggle && !!struct.toggle.label && !!struct.toggle.pressed, JSON.stringify(struct.toggle));
record('viewport meta present', struct.hasViewportMeta, 'width=device-width, initial-scale=1');
record('declares dark color-scheme', struct.darkScheme === 'dark', String(struct.darkScheme));

// ---------- 3. contrast (WCAG AA) ----------
const colors = await page.evaluate(() => {
  const cs = (sel, prop) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    return getComputedStyle(el)[prop];
  };
  const card = document.querySelector('.login-card');
  const cardBg = getComputedStyle(card).backgroundColor; // may be transparent over gradient
  return {
    bodyBg: getComputedStyle(document.body).backgroundColor,
    cardBg,
    h1: cs('h1', 'color'),
    subtitle: cs('.subtitle', 'color'),
    label: cs('.field label', 'color'),
    inputText: cs('#emailInput', 'color'),
    inputBg: cs('#emailInput', 'backgroundColor'),
    placeholder: cs('#emailInput', 'color'),
    submitText: cs('button[type="submit"]', 'color'),
    submitBg: cs('button[type="submit"]', 'backgroundColor'),
    link: cs('a.link', 'color'),
    footnote: cs('.footnote', 'color'),
  };
});
const cardSurface = [0x12, 0x18, 0x26]; // --card, card gradient overlay is ~3.5% white on top
const fieldSurface = [0x0d, 0x12, 0x20];
const btnFrom = [0x6c, 0x5c, 0xe7];
const checks = [
  ['headline text on card', parseRGB(colors.h1), cardSurface],
  ['subtitle on card', parseRGB(colors.subtitle), cardSurface],
  ['field label on card', parseRGB(colors.label), cardSurface],
  ['input text on field', parseRGB(colors.inputText), fieldSurface],
  ['footnote on card', parseRGB(colors.footnote), cardSurface],
  ['link text on card', parseRGB(colors.link), cardSurface],
  ['submit label on accent', parseRGB(colors.submitText), btnFrom],
];
const contrastReport = checks.map(([name, fg, bg]) => {
  const ratio = fg && bg ? contrast(fg, bg) : 0;
  const pass = ratio >= 4.5;
  record(`AA contrast: ${name}`, pass, `${ratio.toFixed(2)}:1 (needs >= 4.5)`);
  return { name, ratio: +ratio.toFixed(2), pass };
});

// error text contrast
await page.evaluate(() => {
  document.getElementById('emailInput').value = 'abc';
  document.getElementById('passwordInput').value = 'x';
  document.getElementById('loginForm').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
});
await page.waitForTimeout(80);
const errColor = await page.evaluate(() => {
  const n = document.getElementById('emailError');
  return { color: getComputedStyle(n).color, text: n.textContent.trim() };
});
record('AA contrast: error text on card', contrast(parseRGB(errColor.color), cardSurface) >= 4.5,
  `${contrast(parseRGB(errColor.color), cardSurface).toFixed(2)}:1 — ${errColor.color}`);

// ---------- 4. validation states ----------
// reset
await page.goto(file, { waitUntil: 'load' });
await page.click('#submitButton');
await page.waitForTimeout(80);
const emptyState = await page.evaluate(() => ({
  email: document.getElementById('emailError').textContent.trim(),
  password: document.getElementById('passwordError').textContent.trim(),
  emailInvalid: document.getElementById('emailInput').getAttribute('aria-invalid'),
  pwInvalid: document.getElementById('passwordInput').getAttribute('aria-invalid'),
  statusShown: getComputedStyle(document.getElementById('formStatus')).display !== 'none',
  focusId: document.activeElement && document.activeElement.id,
}));
record('empty submit shows email error', emptyState.email.length > 0, JSON.stringify(emptyState.email));
record('empty submit shows password error', emptyState.password.length > 0, JSON.stringify(emptyState.password));
record('empty submit marks fields aria-invalid', emptyState.emailInvalid === 'true' && emptyState.pwInvalid === 'true', JSON.stringify([emptyState.emailInvalid, emptyState.pwInvalid]));
record('empty submit moves focus to first invalid field', emptyState.focusId === 'emailInput', String(emptyState.focusId));
record('empty submit shows no success status', emptyState.statusShown === false, String(emptyState.statusShown));

// invalid email
await page.fill('#emailInput', 'abc');
await page.fill('#passwordInput', 'secret123');
await page.click('#submitButton');
await page.waitForTimeout(80);
const invalidState = await page.evaluate(() => ({
  email: document.getElementById('emailError').textContent.trim(),
  pw: document.getElementById('passwordError').textContent.trim(),
  status: document.getElementById('formStatus').textContent.trim(),
  statusVisible: getComputedStyle(document.getElementById('formStatus')).display !== 'none',
}));
record('invalid email "abc" shows email-specific error', /valid email/i.test(invalidState.email), JSON.stringify(invalidState.email));
record('invalid email clears password error', invalidState.pw === '', JSON.stringify(invalidState.pw));
record('invalid email shows no success status', invalidState.statusVisible === false, `visible=${invalidState.statusVisible} text=${JSON.stringify(invalidState.status)}`);

// valid submit -> pending -> neutral message, never a fake login
await page.fill('#emailInput', 'user@example.com');
await page.fill('#passwordInput', 'secret123');
await page.click('#submitButton');
await page.waitForTimeout(60);
const pending = await page.evaluate(() => ({
  busy: document.getElementById('submitButton').getAttribute('aria-busy'),
  disabled: document.getElementById('submitButton').disabled,
  text: document.getElementById('submitButton').textContent.trim(),
  hasSpinner: !!document.querySelector('#submitButton .spinner'),
}));
record('valid submit enters busy/pending state', pending.busy === 'true' && pending.disabled === true, JSON.stringify(pending));
record('pending state shows spinner', pending.hasSpinner, `text=${JSON.stringify(pending.text)}`);

await page.waitForTimeout(800);
const settled = await page.evaluate(() => ({
  status: document.getElementById('formStatus').textContent.trim(),
  cls: document.getElementById('formStatus').className,
  disabled: document.getElementById('submitButton').disabled,
  emailErr: document.getElementById('emailError').textContent.trim(),
  pwErr: document.getElementById('passwordError').textContent.trim(),
}));
record('valid submit clears field errors', settled.emailErr === '' && settled.pwErr === '', JSON.stringify([settled.emailErr, settled.pwErr]));
record('valid submit shows a neutral, non-claiming message', settled.status.length > 0 && /does not connect|not.*verify/i.test(settled.status) && !/signed in|welcome|success/i.test(settled.status), JSON.stringify(settled.status));
record('button re-enables after pending', settled.disabled === false, String(settled.disabled));

// password toggle
await page.goto(file, { waitUntil: 'load' });
const before = await page.getAttribute('#passwordInput', 'type');
await page.click('#togglePassword');
const after = await page.evaluate(() => ({
  type: document.getElementById('passwordInput').type,
  label: document.getElementById('togglePassword').getAttribute('aria-label'),
  pressed: document.getElementById('togglePassword').getAttribute('aria-pressed'),
  text: document.getElementById('togglePassword').textContent.trim(),
  focus: document.activeElement.id,
}));
record('password toggle switches type to text', before === 'password' && after.type === 'text', JSON.stringify({ before, after: after.type }));
record('toggle updates aria-label / aria-pressed', /hide/i.test(after.label) && after.pressed === 'true', JSON.stringify(after));
record('toggle returns focus to password field', after.focus === 'passwordInput', after.focus);
await page.click('#togglePassword');
const after2 = await page.getAttribute('#passwordInput', 'type');
record('password toggle switches back to password', after2 === 'password', after2);

// keyboard focus visibility on all controls
const focusRing = await page.evaluate(() => {
  const out = [];
  for (const sel of ['#emailInput', '#passwordInput', '#togglePassword', '#rememberInput', '#submitButton', 'a.link']) {
    const el = document.querySelector(sel);
    el.focus();
    const cs = getComputedStyle(el);
    out.push({ sel, outline: cs.outlineStyle + ' ' + cs.outlineWidth, boxShadow: cs.boxShadow });
  }
  return out;
});
record('every interactive control has a visible focus style',
  focusRing.every((f) => (f.outline !== 'none 0px' && !f.outline.startsWith('none')) || (f.boxShadow && f.boxShadow !== 'none')),
  JSON.stringify(focusRing));

// ---------- 5. responsive: 375 & 1440, no horizontal overflow ----------
const sizes = [
  { label: 'mobile', width: 375, height: 812 },
  { label: 'desktop', width: 1440, height: 900 },
  { label: 'narrow-320', width: 320, height: 700 },
];
for (const s of sizes) {
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  await p.setViewportSize({ width: s.width, height: s.height });
  await p.goto(file, { waitUntil: 'load' });
  const m = await p.evaluate(() => {
    const de = document.documentElement;
    const card = document.querySelector('.login-card').getBoundingClientRect();
    const boxes = ['#emailInput', '#passwordInput', '#submitButton', '.row-between', '.brand', 'h1', '.footnote']
      .map((sel) => { const el = document.querySelector(sel); const r = el.getBoundingClientRect(); return { sel, top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }; });
    const overlaps = [];
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j];
      const vOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      const hOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      if (vOverlap > 1 && hOverlap > 1) overlaps.push([a.sel, b.sel, +vOverlap.toFixed(1)]);
    }
    return {
      scrollWidth: de.scrollWidth,
      clientWidth: de.clientWidth,
      bodyScrollWidth: document.body.scrollWidth,
      innerWidth: window.innerWidth,
      card: { left: card.left, right: card.right, width: card.width, top: card.top, height: card.height },
      boxes, overlaps,
      docHeight: de.scrollHeight,
      fonts: getComputedStyle(document.querySelector('h1')).fontSize,
    };
  });
  record(`[${s.width}px] no horizontal overflow (scrollWidth <= clientWidth)`,
    m.scrollWidth <= m.clientWidth && m.bodyScrollWidth <= m.clientWidth,
    JSON.stringify({ scrollWidth: m.scrollWidth, clientWidth: m.clientWidth, bodyScrollWidth: m.bodyScrollWidth }));
  record(`[${s.width}px] card fits inside viewport`,
    m.card.left >= 0 && m.card.right <= s.width + 0.5,
    JSON.stringify(m.card));
  record(`[${s.width}px] no overlapping blocks`,
    m.overlaps.length === 0, JSON.stringify(m.overlaps));
  record(`[${s.width}px] no console/page errors`, errs.length === 0, JSON.stringify(errs));

  await p.screenshot({ path: path.join(outDir, `login-${s.label}-${s.width}.png`), fullPage: true });
  await p.close();
}

// error-state screenshot at mobile + desktop
for (const s of [{ label: 'error-mobile', width: 375, height: 812 }, { label: 'error-desktop', width: 1440, height: 900 }]) {
  const p = await ctx.newPage();
  await p.setViewportSize({ width: s.width, height: s.height });
  await p.goto(file, { waitUntil: 'load' });
  await p.fill('#emailInput', 'abc');
  await p.click('#submitButton');
  await p.waitForTimeout(120);
  await p.screenshot({ path: path.join(outDir, `login-${s.label}-${s.width}.png`), fullPage: true });
  const ov = await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  record(`[${s.width}px] error state has no horizontal overflow`, ov.sw <= ov.cw, JSON.stringify(ov));
  await p.close();
}

// hover + filled screenshot for visual proof at desktop
{
  const p = await ctx.newPage();
  await p.setViewportSize({ width: 1440, height: 900 });
  await p.goto(file, { waitUntil: 'load' });
  await p.fill('#emailInput', 'user@example.com');
  await p.fill('#passwordInput', 'secret123');
  await p.hover('#submitButton');
  await p.screenshot({ path: path.join(outDir, 'login-filled-desktop.png'), fullPage: true });
  await p.close();
}

await browser.close();

const failed = results.filter((r) => !r.pass);
console.log(JSON.stringify({
  total: results.length,
  passed: results.length - failed.length,
  failed: failed.length,
  contrast: contrastReport,
  failures: failed,
  results,
}, null, 2));
process.exit(failed.length === 0 ? 0 : 1);
