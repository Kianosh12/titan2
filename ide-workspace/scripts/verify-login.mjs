import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

const URL = process.env.TARGET_URL || 'http://127.0.0.1:8123/index.html';
const CHROME = '/opt/pw-browsers/chromium-1248/chrome-linux64/chrome';

const parse = (c) => {
  const m = c.match(/rgba?\(([^)]+)\)/);
  if (!m) return null;
  const p = m[1].split(',').map((v) => parseFloat(v.trim()));
  return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
};
const lin = (v) => {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
};
const lum = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
const ratio = (a, b) => {
  const la = lum(a), lb = lum(b);
  const hi = Math.max(la, lb), lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
};
const hex = (c) => '#' + [c.r, c.g, c.b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

const out = { url: URL, checks: {}, screenshots: [], consoleErrors: [], requestFailures: [] };

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none']
});
const page = await browser.newPage();

page.on('console', (m) => {
  if (m.type() === 'error') out.consoleErrors.push(m.text());
});
page.on('pageerror', (e) => out.consoleErrors.push('pageerror: ' + e.message));
page.on('requestfailed', (r) => out.requestFailures.push(r.url() + ' :: ' + (r.failure()?.errorText || '')));
page.on('response', (r) => {
  const u = r.url();
  if (r.status() >= 400) out.requestFailures.push(`HTTP ${r.status()} ${u}`);
  if (!u.startsWith('http://127.0.0.1:8123') && !u.startsWith('data:')) out.requestFailures.push('EXTERNAL ' + u);
});

await page.setViewport({ width: 1440, height: 900 });
const resp = await page.goto(URL, { waitUntil: 'load' });
out.checks.httpStatus = resp.status();
out.checks.title = await page.title();
out.checks.bodyTextLength = (await page.evaluate(() => document.body.innerText.length));

// ---------- colours & contrast ----------
const colours = await page.evaluate(() => {
  const cs = (sel) => getComputedStyle(document.querySelector(sel));
  const body = cs('body');
  const card = cs('#login-card');
  const label = cs('label[for="username"]');
  const btn = cs('#submit-btn');
  return {
    bodyBg: body.backgroundColor,
    cardBg: card.backgroundColor,
    labelColor: label.color,
    labelBg: card.backgroundColor,
    btnColor: btn.color,
    btnBg: btn.backgroundColor
  };
});
const bodyBg = parse(colours.bodyBg);
const cardBg = parse(colours.cardBg);
const labelFg = parse(colours.labelColor);
const btnFg = parse(colours.btnColor);
const btnBg = parse(colours.btnBg);

out.checks.colours = {
  bodyBackground: colours.bodyBg,
  cardBackground: colours.cardBg,
  labelText: colours.labelColor,
  submitText: colours.btnColor,
  submitBackground: colours.btnBg,
  bodyLuminance: Number(lum(bodyBg).toFixed(4)),
  labelContrast: Number(ratio(labelFg, cardBg).toFixed(2)),
  submitContrast: Number(ratio(btnFg, btnBg).toFixed(2)),
  cardDiffersFromBody: colours.cardBg !== colours.bodyBg
};

// ---------- fields, tokens, labels, direction ----------
out.checks.dom = await page.evaluate(() => {
  const inputs = [...document.querySelectorAll('input')];
  const passwordInputs = inputs.filter((i) => i.type === 'password');
  const textInputs = inputs.filter((i) => i.type === 'text' || i.type === 'email');
  const buttons = [...document.querySelectorAll('button')].filter((b) => b.type === 'submit');
  const controls = [...document.querySelectorAll('input, button')];
  const labelled = controls.map((el) => {
    let text = '';
    if (el.id) {
      const l = document.querySelector(`label[for="${el.id}"]`);
      if (l) text = l.innerText.trim();
    }
    if (!text && el.getAttribute('aria-label')) text = el.getAttribute('aria-label');
    if (!text && el.getAttribute('aria-labelledby')) {
      const n = document.getElementById(el.getAttribute('aria-labelledby'));
      if (n) text = n.innerText.trim();
    }
    if (!text && el.closest('label')) text = el.closest('label').innerText.trim();
    // a button's own text content is its accessible name (accname algorithm)
    if (!text && el.tagName === 'BUTTON') text = el.innerText.trim();
    return { tag: el.tagName.toLowerCase(), id: el.id || null, type: el.type || null, labelText: text };
  });
  return {
    inputCount: inputs.length,
    passwordInputCount: passwordInputs.length,
    textInputCount: textInputs.length,
    passwordType: passwordInputs[0]?.getAttribute('type') || null,
    passwordAutocomplete: passwordInputs[0]?.getAttribute('autocomplete') || null,
    identifierAutocomplete: textInputs[0]?.getAttribute('autocomplete') || null,
    identifierType: textInputs[0]?.getAttribute('type') || null,
    submitButtonCount: buttons.length,
    submitAccessibleName: buttons[0]?.innerText.trim() || '',
    controlCount: controls.length,
    unlabelledControls: labelled.filter((c) => !c.labelText).length,
    labels: labelled,
    htmlDir: document.documentElement.getAttribute('dir'),
    htmlLang: document.documentElement.getAttribute('lang'),
    labelTextIsPersian: /[\u0600-\u06FF]/.test(document.querySelector('label[for="username"]').innerText),
    formPresent: !!document.querySelector('form'),
    formRequestNavigation: document.querySelector('form').getAttribute('action')
  };
});

// ---------- focus order + indicator ----------
const focusReport = [];
for (const id of ['username', 'password', 'submit-btn']) {
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  const before = await page.evaluate((sel) => {
    const cs = getComputedStyle(document.querySelector(sel));
    return { outlineWidth: cs.outlineWidth, outlineStyle: cs.outlineStyle, boxShadow: cs.boxShadow };
  }, '#' + id);
  await page.focus('#' + id);
  const after = await page.evaluate((sel) => {
    const cs = getComputedStyle(document.querySelector(sel));
    return {
      activeElementId: document.activeElement.id,
      outlineWidth: cs.outlineWidth,
      outlineStyle: cs.outlineStyle,
      boxShadow: cs.boxShadow
    };
  }, '#' + id);
  focusReport.push({
    id,
    activeElementId: after.activeElementId,
    outlineBefore: before.outlineWidth + ' ' + before.outlineStyle,
    outlineAfter: after.outlineWidth + ' ' + after.outlineStyle,
    indicatorChanged: before.outlineWidth !== after.outlineWidth || before.boxShadow !== after.boxShadow
  });
}
// natural DOM tab order
await page.evaluate(() => {
  document.body.focus();
  const first = document.querySelector('#username');
  first.focus();
});
const tabOrder = await page.evaluate(() => {
  const seq = [];
  let el = document.activeElement;
  const sel = 'input, button, a[href], [tabindex]:not([tabindex="-1"])';
  const all = [...document.querySelectorAll(sel)];
  let i = all.indexOf(el);
  while (i > -1 && i < all.length) {
    seq.push(all[i].id || all[i].tagName.toLowerCase());
    i++;
  }
  return seq;
});
out.checks.focus = { perControl: focusReport, domOrderFromFirst: tabOrder };

// ---------- submit: empty then filled ----------
const urlBefore = page.url();
await page.evaluate(() => {
  document.querySelector('#username').value = '';
  document.querySelector('#password').value = '';
  document.querySelector('#login-form').requestSubmit();
});
await new Promise((r) => setTimeout(r, 150));
const emptyState = await page.evaluate(() => {
  const f = document.querySelector('#feedback');
  const cs = getComputedStyle(f);
  return {
    url: location.href,
    hidden: f.hidden,
    text: f.innerText.trim(),
    visible: !f.hidden && cs.display !== 'none' && cs.visibility !== 'hidden'
  };
});

await page.type('#username', 'user@example.com');
await page.type('#password', 'CorrectHorse1');
await page.click('#submit-btn');
await new Promise((r) => setTimeout(r, 150));
const filledState = await page.evaluate(() => {
  const f = document.querySelector('#feedback');
  const cs = getComputedStyle(f);
  return {
    url: location.href,
    hidden: f.hidden,
    text: f.innerText.trim(),
    visible: !f.hidden && cs.display !== 'none' && cs.visibility !== 'hidden',
    passwordFieldType: document.querySelector('#password').getAttribute('type')
  };
});

out.checks.submit = {
  urlBefore,
  empty: emptyState,
  filled: filledState,
  urlUnchanged: emptyState.url === urlBefore && filledState.url === urlBefore,
  messagesDiffer: emptyState.text !== '' && filledState.text !== '' && emptyState.text !== filledState.text
};

// ---------- responsiveness + screenshots ----------
const measure = async (w, h, label) => {
  await page.setViewport({ width: w, height: h });
  await new Promise((r) => setTimeout(r, 200));
  const m = await page.evaluate(() => {
    const de = document.documentElement;
    const card = document.querySelector('#login-card').getBoundingClientRect();
    const box = (sel) => {
      const r = document.querySelector(sel).getBoundingClientRect();
      return { width: Math.round(r.width), height: Math.round(r.height) };
    };
    return {
      viewportWidth: window.innerWidth,
      scrollWidth: de.scrollWidth,
      clientWidth: de.clientWidth,
      noHorizontalOverflow: de.scrollWidth <= de.clientWidth,
      card: { width: Math.round(card.width), left: Math.round(card.left), right: Math.round(card.right) },
      username: box('#username'),
      password: box('#password'),
      submit: box('#submit-btn')
    };
  });
  const path = `screenshots/login-${label}.png`;
  await page.screenshot({ path, fullPage: true });
  out.screenshots.push({ label, path, bytes: fs.statSync(path).size });
  return m;
};

out.checks.viewport375 = await measure(375, 812, '375');
out.checks.viewport1440 = await measure(1440, 900, '1440');

await browser.close();

// ---------- verdicts ----------
const v = {};
v.AC1_fileHasFormAndFields =
  out.checks.dom.formPresent && out.checks.dom.textInputCount === 1 && out.checks.dom.passwordInputCount === 1;
v.AC2_servedHttp200 = out.checks.httpStatus === 200 && out.checks.bodyTextLength > 0;
v.AC3_darkAndContrast =
  out.checks.colours.bodyLuminance < 0.15 &&
  out.checks.colours.cardDiffersFromBody &&
  out.checks.colours.labelContrast >= 4.5 &&
  out.checks.colours.submitContrast >= 4.5;
v.AC4_fieldsAndTokens =
  out.checks.dom.passwordInputCount === 1 &&
  out.checks.dom.passwordType === 'password' &&
  out.checks.dom.passwordAutocomplete === 'current-password' &&
  out.checks.dom.identifierAutocomplete === 'username' &&
  out.checks.dom.submitButtonCount === 1 &&
  out.checks.dom.submitAccessibleName.length > 0;
v.AC5_labelsAndDirection =
  out.checks.dom.unlabelledControls === 0 &&
  out.checks.dom.htmlDir === 'rtl' &&
  out.checks.dom.htmlLang === 'fa' &&
  out.checks.dom.labelTextIsPersian;
v.AC6_focusOrderAndIndicator =
  out.checks.focus.perControl.map((f) => f.activeElementId).join(',') === 'username,password,submit-btn' &&
  out.checks.focus.perControl.every((f) => f.indicatorChanged);
v.AC7_submitFeedback =
  out.checks.submit.urlUnchanged &&
  out.checks.submit.empty.visible &&
  out.checks.submit.empty.text.length > 0 &&
  out.checks.submit.filled.visible &&
  out.checks.submit.messagesDiffer &&
  out.consoleErrors.length === 0 &&
  out.requestFailures.length === 0;
v.AC8_responsive =
  out.checks.viewport375.noHorizontalOverflow &&
  out.checks.viewport1440.noHorizontalOverflow &&
  out.checks.viewport1440.card.width <= out.checks.viewport1440.viewportWidth &&
  out.checks.viewport375.username.height >= 44 &&
  out.checks.viewport375.password.height >= 44 &&
  out.checks.viewport375.submit.height >= 44 &&
  out.screenshots.length === 2;
out.verdicts = v;
out.allPassed = Object.values(v).every(Boolean);

fs.writeFileSync('evidence/login-verification.json', JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
