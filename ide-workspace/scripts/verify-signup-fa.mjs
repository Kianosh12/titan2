#!/usr/bin/env node
/**
 * Real-browser verification for signup-fa.html (Persian RTL orange signup form).
 *
 * Drives a real headless Chromium (puppeteer-core + @sparticuz/chromium) and MEASURES
 * the rendered state: dir/rtl, input+label associations, button background hue via
 * computed style, WCAG contrast, the empty / invalid-contact / valid submit states,
 * network log per phase, and layout geometry at 375px and 1280px.
 *
 * Usage: BASE_URL=http://127.0.0.1:8099/signup-fa.html node scripts/verify-signup-fa.mjs
 */
import fs from 'node:fs/promises';
import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';

const URL_UNDER_TEST = process.env.BASE_URL || 'http://127.0.0.1:8099/signup-fa.html';

const out = {
  url: URL_UNDER_TEST,
  startedAt: new Date().toISOString(),
  requests: [],
  consoleErrors: [],
  phases: {},
  static: null,
  geometry: {},
  checks: [],
};

function check(id, ok, detail) {
  out.checks.push({ id, ok: Boolean(ok), detail });
  return ok;
}

const lin = (c) => {
  c /= 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};
const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);

const browser = await puppeteer.launch({
  args: chromium.args,
  executablePath: await chromium.executablePath(),
  headless: true,
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });

  page.on('console', (m) => {
    if (m.type() === 'error') out.consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => out.consoleErrors.push('pageerror: ' + e.message));
  page.on('request', (r) => out.requests.push({ url: r.url(), type: r.resourceType() }));
  page.on('requestfailed', (r) =>
    out.requests.push({ url: r.url(), type: r.resourceType(), failed: r.failure()?.errorText || 'failed' }),
  );

  const resp = await page.goto(URL_UNDER_TEST, { waitUntil: 'networkidle0' });
  out.status = resp ? resp.status() : null;

  /* ---------------------------------------------------------- static rendered state */
  out.static = await page.evaluate(() => {
    const toRgb = (s) => (s.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
    const cs = (e) => getComputedStyle(e);
    const hsl = (s) => {
      const [r, g, b] = toRgb(s).map((v) => v / 255);
      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      const d = mx - mn;
      const l = (mx + mn) / 2;
      let h = 0;
      let sat = 0;
      if (d) {
        sat = d / (1 - Math.abs(2 * l - 1));
        h = mx === r ? 60 * (((g - b) / d) % 6) : mx === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
      }
      if (h < 0) h += 360;
      return { h: +h.toFixed(1), s: +(sat * 100).toFixed(1), l: +(l * 100).toFixed(1) };
    };
    const persian = /[\u0600-\u06FF]/;
    const btn = document.getElementById('submit-btn');
    const labels = [...document.querySelectorAll('label')];
    const inputs = [...document.querySelectorAll('input')];
    let labelBg = 'rgb(255, 255, 255)';
    for (let e = labels[0]; e; e = e.parentElement) {
      const b = cs(e).backgroundColor;
      if (b && b !== 'rgba(0, 0, 0, 0)' && b !== 'transparent') {
        labelBg = b;
        break;
      }
    }
    const orange = [];
    document.querySelectorAll('*').forEach((el) => {
      const b = cs(el).backgroundColor;
      if (b && b !== 'rgba(0, 0, 0, 0)') {
        const t = hsl(b);
        if (t.s > 50 && t.h >= 15 && t.h <= 45) {
          orange.push({ tag: el.tagName.toLowerCase(), cls: (el.className || '').toString() || null, color: b, h: t.h, s: t.s });
        }
      }
    });
    return {
      urlPath: location.pathname,
      title: document.title,
      lang: document.documentElement.lang,
      dirAttr: document.documentElement.getAttribute('dir'),
      computedDirection: cs(document.documentElement).direction,
      bodyDirection: cs(document.body).direction,
      button: {
        text: btn.textContent.trim(),
        disabled: btn.disabled,
        bg: cs(btn).backgroundColor,
        fg: cs(btn).color,
        hsl: hsl(cs(btn).backgroundColor),
        textPersian: persian.test(btn.textContent),
        accessibleName: btn.getAttribute('aria-label') || btn.textContent.trim(),
      },
      labelCount: labels.length,
      inputCount: inputs.length,
      labelTexts: labels.map((l) => l.textContent.trim()),
      allLabelsPersian: labels.every((l) => persian.test(l.textContent)),
      allButtonTextPersian: persian.test(btn.textContent),
      associations: inputs.map((i) => {
        const l = i.id ? document.querySelector(`label[for="${i.id}"]`) : null;
        return { id: i.id, type: i.type, label: l ? l.textContent.trim() : null };
      }),
      text: {
        labelColor: cs(labels[0]).color,
        labelBg,
        bodyColor: cs(document.body).color,
        bodyBg: cs(document.body).backgroundColor,
      },
      orangeSurfaces: orange,
      styleTagCount: document.querySelectorAll('style').length,
      inlineScriptCount: [...document.querySelectorAll('script')].filter((s) => !s.getAttribute('src')).length,
      externalAssetRefs: [...document.querySelectorAll('link[href],script[src],img[src]')].map(
        (e) => e.getAttribute('href') || e.getAttribute('src'),
      ),
      resourceEntries: performance.getEntriesByType('resource').map((e) => e.name),
      initial: {
        successHidden: document.getElementById('success').hidden,
        errorsHidden: [...document.querySelectorAll('.error')].every((e) => e.hidden),
        successVisible: document.getElementById('success').offsetParent !== null,
      },
    };
  });

  const rgb = (s) => (s.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
  const ratio = (a, b) => {
    const L1 = lum(rgb(a));
    const L2 = lum(rgb(b));
    const hi = Math.max(L1, L2);
    const lo = Math.min(L1, L2);
    return +((hi + 0.05) / (lo + 0.05)).toFixed(2);
  };
  out.static.contrast = {
    label: ratio(out.static.text.labelColor, out.static.text.labelBg),
    body: ratio(out.static.text.bodyColor, out.static.text.bodyBg),
    buttonText: ratio(out.static.button.fg, out.static.button.bg),
  };

  const readState = () =>
    page.evaluate(() => {
      const errs = [...document.querySelectorAll('.error')]
        .filter((e) => !e.hidden && e.textContent.trim() !== '')
        .map((e) => ({ id: e.id, text: e.textContent.trim() }));
      const s = document.getElementById('success');
      return {
        visibleErrors: errs,
        successVisible: s.offsetParent !== null && !s.hidden,
        successText: s.textContent.replace(/\s+/g, ' ').trim(),
        path: location.pathname,
        inputValues: [...document.querySelectorAll('input')].map((i) => ({ id: i.id, value: i.value })),
      };
    });

  const mark = () => out.requests.length;
  const phaseRequests = (from) => out.requests.slice(from);

  /* ---------------------------------------------------------- phase: empty submit */
  let i0 = mark();
  const urlBeforeEmpty = page.url();
  await page.click('#submit-btn');
  await new Promise((r) => setTimeout(r, 250));
  const emptyState = await readState();
  out.phases.emptySubmit = { ...emptyState, urlUnchanged: page.url() === urlBeforeEmpty, requests: phaseRequests(i0) };

  /* --------------------------------------------- phase: invalid contact only */
  await page.evaluate(() => {
    document.getElementById('full-name').value = '';
    document.getElementById('contact').value = '';
    document.getElementById('password').value = '';
    document.getElementById('full-name').dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('contact').dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('password').dispatchEvent(new Event('input', { bubbles: true }));
  });
  i0 = mark();
  const urlBeforeInvalid = page.url();
  await page.type('#full-name', 'سارا محمدی');
  await page.type('#contact', 'not-an-email');
  await page.type('#password', 'secret12345');
  await page.click('#submit-btn');
  await new Promise((r) => setTimeout(r, 250));
  const invalidContactState = await readState();
  out.phases.invalidContact = {
    ...invalidContactState,
    urlUnchanged: page.url() === urlBeforeInvalid,
    requests: phaseRequests(i0),
  };

  /* ---------------------------------------------------------- phase: valid submit */
  await page.evaluate(() => {
    document.getElementById('contact').value = '';
    document.getElementById('contact').dispatchEvent(new Event('input', { bubbles: true }));
  });
  i0 = mark();
  const urlBeforeValid = page.url();
  await page.type('#contact', 'sara@example.com');
  await page.click('#submit-btn');
  await new Promise((r) => setTimeout(r, 250));
  const validState = await readState();
  out.phases.validSubmit = { ...validState, urlUnchanged: page.url() === urlBeforeValid, requests: phaseRequests(i0) };

  /* ---------------------------------------------- phase: valid via phone number */
  await page.evaluate(() => {
    document.getElementById('contact').value = '';
    document.getElementById('contact').dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.type('#contact', '09121234567');
  i0 = mark();
  await page.click('#submit-btn');
  await new Promise((r) => setTimeout(r, 200));
  const phoneState = await readState();
  out.phases.validPhone = { ...phoneState, requests: phaseRequests(i0) };

  /* ---------------------------------------------------------- geometry at widths */
  const measure = () =>
    page.evaluate(() => {
      const rect = (el) => {
        const r = el.getBoundingClientRect();
        return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1), bottom: +r.bottom.toFixed(1) };
      };
      const docW = document.documentElement.scrollWidth;
      const vw = window.innerWidth;
      const controls = [
        ...document.querySelectorAll('input'),
        document.getElementById('submit-btn'),
      ].map((el) => {
        const r = rect(el);
        return { tag: el.tagName.toLowerCase(), id: el.id, ...r, insideViewport: r.x >= 0 && r.w > 0 && r.x + r.w <= vw + 0.5 };
      });
      // stacking: every control starts below the previous one's top (single column, no overlap)
      let stacked = true;
      const overlaps = [];
      for (let k = 1; k < controls.length; k++) {
        if (controls[k].y < controls[k - 1].bottom - 0.5) {
          stacked = false;
          overlaps.push([controls[k - 1].id, controls[k].id]);
        }
      }
      return { viewportWidth: vw, scrollWidth: docW, noHorizontalOverflow: docW <= vw, controls, stacked, overlaps };
    });

  for (const w of [375, 1280]) {
    await page.setViewport({ width: w, height: w === 375 ? 812 : 900, deviceScaleFactor: 1 });
    await new Promise((r) => setTimeout(r, 200));
    out.geometry[w] = await measure();
  }

  /* ---------------------------------------------------------- assertions */
  const s = out.static;
  const empty = out.phases.emptySubmit;
  const inv = out.phases.invalidContact;
  const valid = out.phases.validSubmit;
  const phone = out.phases.validPhone;
  const externalReqs = out.requests.filter((r) => {
    try {
      return new URL(r.url).origin !== new URL(URL_UNDER_TEST).origin;
    } catch {
      return true;
    }
  });
  const failedReqs = out.requests.filter((r) => r.failed);

  check('single-inline-style-and-script', s.styleTagCount >= 1 && s.inlineScriptCount >= 1, {
    styleTagCount: s.styleTagCount,
    inlineScriptCount: s.inlineScriptCount,
  });
  check('no-external-asset-refs', s.externalAssetRefs.length === 0, s.externalAssetRefs);
  check('no-failed-requests', failedReqs.length === 0, failedReqs);
  check('http-200', out.status === 200, out.status);
  check(
    'button-bg-orange-hue-15-45-sat-gt-50',
    s.button.hsl.h >= 15 && s.button.hsl.h <= 45 && s.button.hsl.s > 50,
    { color: s.button.bg, hsl: s.button.hsl },
  );
  check('at-least-3-orange-surfaces', s.orangeSurfaces.length >= 3, s.orangeSurfaces);
  check('label-contrast-4.5', out.static.contrast.label >= 4.5, out.static.contrast.label);
  check('body-contrast-4.5', out.static.contrast.body >= 4.5, out.static.contrast.body);
  check('button-text-contrast-4.5', out.static.contrast.buttonText >= 4.5, out.static.contrast.buttonText);
  check('dir-rtl', s.dirAttr === 'rtl' && s.computedDirection === 'rtl' && s.bodyDirection === 'rtl', {
    dirAttr: s.dirAttr,
    computedDirection: s.computedDirection,
    bodyDirection: s.bodyDirection,
  });
  check('persian-labels-and-button', s.allLabelsPersian && s.allButtonTextPersian, s.labelTexts);
  check('three-inputs-three-labels', s.inputCount >= 3 && s.labelCount >= 3, {
    inputCount: s.inputCount,
    labelCount: s.labelCount,
  });
  check(
    'inputs-labelled-name-contact-password',
    s.associations.length === 3 &&
      s.associations.every((a) => a.label && a.label.length > 0) &&
      s.associations.filter((a) => a.type === 'password').length === 1,
    s.associations,
  );
  check('button-enabled-on-load', s.button.disabled === false && s.button.text.length > 0, s.button);
  check('initial-state-clean', s.initial.successHidden === true && s.initial.errorsHidden === true, s.initial);
  check('empty-submit->at-least-3-distinct-errors', empty.visibleErrors.length >= 3 && empty.successVisible === false, empty.visibleErrors);
  check('empty-submit-distinct-error-nodes', new Set(empty.visibleErrors.map((e) => e.id)).size >= 3, empty.visibleErrors.map((e) => e.id));
  check('invalid-contact->exactly-one-contact-error', inv.visibleErrors.length === 1 && inv.visibleErrors[0].id === 'err-contact', inv.visibleErrors);
  check('invalid-contact->no-success', inv.successVisible === false, inv.successVisible);
  check('valid-submit->success-visible-no-errors', valid.visibleErrors.length === 0 && valid.successVisible === true, {
    errors: valid.visibleErrors,
    successVisible: valid.successVisible,
    successText: valid.successText,
  });
  check('valid-email-and-phone-accepted', valid.successVisible === true && phone.successVisible === true && phone.visibleErrors.length === 0, {
    email: valid.successVisible,
    phone: phone.successVisible,
  });
  check(
    'url-path-unchanged',
    empty.urlUnchanged && inv.urlUnchanged && valid.urlUnchanged && valid.path === out.static.urlPath,
    { empty: empty.urlUnchanged, invalid: inv.urlUnchanged, valid: valid.urlUnchanged, path: valid.path },
  );
  check(
    'no-requests-during-submits',
    empty.requests.length === 0 && inv.requests.length === 0 && valid.requests.length === 0 && phone.requests.length === 0,
    { empty: empty.requests, invalid: inv.requests, valid: valid.requests, phone: phone.requests },
  );
  check('no-external-origin-requests', externalReqs.length === 0, externalReqs);
  check('375-no-horizontal-overflow', out.geometry[375].noHorizontalOverflow, {
    scrollWidth: out.geometry[375].scrollWidth,
    viewportWidth: out.geometry[375].viewportWidth,
  });
  check(
    '375-controls-inside-viewport',
    out.geometry[375].controls.every((c) => c.insideViewport),
    out.geometry[375].controls,
  );
  check(
    '1280-controls-inside-viewport',
    out.geometry[1280].controls.every((c) => c.insideViewport),
    out.geometry[1280].controls,
  );
  check(
    'controls-stacked-no-overlap',
    out.geometry[375].stacked && out.geometry[1280].stacked,
    { w375: out.geometry[375].overlaps, w1280: out.geometry[1280].overlaps },
  );
  check(
    '1280-no-horizontal-overflow',
    out.geometry[1280].noHorizontalOverflow,
    { scrollWidth: out.geometry[1280].scrollWidth, viewportWidth: out.geometry[1280].viewportWidth },
  );

  const html = await page.content();
  check('no-secret-patterns-in-page', !/(api[_-]?key|secret|password\s*[:=]\s*["'][^"']+|Bearer\s+[A-Za-z0-9._-]{10,}|mongodb(\+srv)?:\/\/|postgres:\/\/)/i.test(html), null);

  out.finishedAt = new Date().toISOString();
  out.summary = {
    total: out.checks.length,
    passed: out.checks.filter((c) => c.ok).length,
    failed: out.checks.filter((c) => !c.ok).map((c) => c.id),
    allRequests: out.requests,
  };

  await fs.mkdir('artifacts', { recursive: true });
  await fs.writeFile('artifacts/signup-fa-verification.json', JSON.stringify(out, null, 2));

  console.log(JSON.stringify({
    status: out.status,
    static: out.static,
    contrast: out.static.contrast,
    phases: {
      emptySubmit: { errors: out.phases.emptySubmit.visibleErrors, success: out.phases.emptySubmit.successVisible, urlUnchanged: out.phases.emptySubmit.urlUnchanged, requests: out.phases.emptySubmit.requests.length },
      invalidContact: { errors: out.phases.invalidContact.visibleErrors, success: out.phases.invalidContact.successVisible, requests: out.phases.invalidContact.requests.length },
      validSubmit: { errors: out.phases.validSubmit.visibleErrors, success: out.phases.validSubmit.successVisible, successText: out.phases.validSubmit.successText, urlUnchanged: out.phases.validSubmit.urlUnchanged, requests: out.phases.validSubmit.requests.length },
      validPhone: { success: out.phases.validPhone.successVisible, requests: out.phases.validPhone.requests.length },
    },
    geometry: out.geometry,
    allRequests: out.requests,
    consoleErrors: out.consoleErrors,
    summary: out.summary,
  }, null, 2));
} finally {
  await browser.close();
}
