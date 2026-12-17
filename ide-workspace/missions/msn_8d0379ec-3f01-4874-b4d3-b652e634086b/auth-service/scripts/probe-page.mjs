/**
 * In-page measurement functions for the auth UI audit.
 *
 * Kept in their own module (rather than inline strings) so the audit script
 * stays readable and these can be unit-inspected. Each export is serialised to
 * the page with Puppeteer's page.evaluate, so they must be self-contained:
 * no imports, no outer-scope references.
 */

/** Measures direction, labels, autocomplete tokens, overflow, contrast, focus. */
export function probePage() {
  const parse = (value) => {
    const m = String(value || '').match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const parts = m[1].split(',').map((v) => parseFloat(v.trim()));
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
  };
  const lin = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const lum = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  const ratio = (a, b) => {
    const l1 = lum(a);
    const l2 = lum(b);
    const hi = Math.max(l1, l2);
    const lo = Math.min(l1, l2);
    return (hi + 0.05) / (lo + 0.05);
  };
  const over = (fg, bg) => ({
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
    a: 1,
  });
  const bgOf = (el) => {
    let node = el;
    const stack = [];
    while (node) {
      const c = parse(getComputedStyle(node).backgroundColor);
      if (c && c.a > 0) {
        stack.push(c);
        if (c.a >= 1) break;
      }
      node = node.parentElement;
    }
    let base = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = stack.length - 1; i >= 0; i -= 1) base = over(stack[i], base);
    return base;
  };
  const hueSat = (c) => {
    const r = c.r / 255;
    const g = c.g / 255;
    const b = c.b / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const d = max - min;
    let h = 0;
    if (d) {
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    const l = (max + min) / 2;
    const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
    return { hue: Math.round(h), sat: Math.round(s * 100), light: Math.round(l * 100), redHighest: r >= g && r >= b };
  };
  const visible = (el) => {
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 1 && rect.height > 1;
  };

  const textRuns = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const text = walker.currentNode.textContent.trim();
    if (!text) continue;
    const el = walker.currentNode.parentElement;
    if (!el || !visible(el)) continue;
    const fg = parse(getComputedStyle(el).color);
    if (!fg) continue;
    const bg = bgOf(el);
    const painted = over(fg, bg);
    textRuns.push({
      text: text.slice(0, 40),
      tag: el.tagName.toLowerCase(),
      color: `rgb(${Math.round(fg.r)}, ${Math.round(fg.g)}, ${Math.round(fg.b)})`,
      background: `rgb(${Math.round(bg.r)}, ${Math.round(bg.g)}, ${Math.round(bg.b)})`,
      ratio: ratio(painted, bg),
    });
  }

  const inputs = Array.from(document.querySelectorAll('input')).map((input) => {
    const rect = input.getBoundingClientRect();
    const label = input.id ? document.querySelector('label[for="' + input.id + '"]') : null;
    const style = getComputedStyle(input);
    const describedBy = (input.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
    return {
      id: input.id,
      type: input.type,
      autocomplete: input.getAttribute('autocomplete'),
      labelResolved: Boolean(label),
      labelText: label ? label.textContent.trim() : null,
      describedByCount: describedBy.length,
      describedByAllResolve: describedBy.every((id) => Boolean(document.getElementById(id))),
      borderColor: style.borderTopColor,
      borderWidth: style.borderTopWidth,
      rect: { x: Math.round(rect.x), width: Math.round(rect.width), top: Math.round(rect.top), bottom: Math.round(rect.bottom) },
      insideViewport: rect.left >= -0.5 && rect.right <= window.innerWidth + 0.5,
    };
  });

  const button = document.querySelector('button[type="submit"]');
  const buttonStyle = button ? getComputedStyle(button) : null;
  const buttonBg = buttonStyle ? parse(buttonStyle.backgroundColor) : null;
  const bodyBg = parse(getComputedStyle(document.body).backgroundColor);
  const firstInput = document.querySelector('input');
  const borderColor = firstInput ? parse(getComputedStyle(firstInput).borderTopColor) : null;

  const focus = [];
  for (const input of Array.from(document.querySelectorAll('input'))) {
    input.blur();
    const before = getComputedStyle(input);
    const beforeSnapshot = [before.outlineWidth, before.outlineStyle, before.outlineColor, before.boxShadow].join('|');
    input.focus();
    const after = getComputedStyle(input);
    const afterSnapshot = [after.outlineWidth, after.outlineStyle, after.outlineColor, after.boxShadow].join('|');
    const ring = parse(after.outlineColor);
    focus.push({
      id: input.id,
      changed: beforeSnapshot !== afterSnapshot,
      outline: `${after.outlineWidth} ${after.outlineStyle} ${after.outlineColor}`,
      boxShadow: after.boxShadow,
      ringColor: after.outlineColor,
      ringVsBackground: ring && parseFloat(after.outlineWidth) > 0 ? ratio(ring, bgOf(input)) : null,
      boxShadowPresent: after.boxShadow !== 'none',
    });
    input.blur();
  }

  const heading = document.querySelector('h1');

  return {
    url: location.href,
    dir: document.documentElement.dir,
    lang: document.documentElement.lang,
    headingText: heading ? heading.textContent.trim() : null,
    headingIsPersian: heading ? /[\u0600-\u06FF]/.test(heading.textContent) : false,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    scrollWidth: document.documentElement.scrollWidth,
    noHorizontalOverflow: document.documentElement.scrollWidth <= window.innerWidth,
    inputs,
    textRunCount: textRuns.length,
    minTextContrast: textRuns.length ? Math.min(...textRuns.map((r) => r.ratio)) : null,
    lowestTextRuns: textRuns.slice().sort((a, b) => a.ratio - b.ratio).slice(0, 5),
    button: buttonBg
      ? {
          background: buttonStyle.backgroundColor,
          ...hueSat(buttonBg),
          labelColor: buttonStyle.color,
          contrastWithLabel: (() => {
            const fg = parse(buttonStyle.color);
            return fg ? ratio(over(fg, buttonBg), buttonBg) : null;
          })(),
        }
      : null,
    bodyBackground: bodyBg ? { value: getComputedStyle(document.body).backgroundColor, ...hueSat(bodyBg) } : null,
    inputBorder: borderColor
      ? { color: getComputedStyle(firstInput).borderTopColor, contrastVsOwnBackground: ratio(borderColor, bgOf(firstInput)) }
      : null,
    focus,
    styleSheets: Array.from(document.styleSheets).map((s) => (s.href || 'inline').split('/').pop()),
  };
}

/** Reads the rendered state after a real invalid submit. */
export function probeErrorState() {
  const form = document.querySelector('[data-auth-form]');
  if (!form) return { formPresent: false };
  const formError = form.querySelector('[data-form-error]');
  const nodes = Array.from(form.querySelectorAll('[data-error-for]')).map((node) => ({
    field: node.getAttribute('data-error-for'),
    hidden: node.hidden,
    text: node.textContent.trim(),
    role: node.getAttribute('role'),
    live: node.getAttribute('aria-live'),
    linkedFromAnInput:
      Boolean(node.id) &&
      Array.from(form.querySelectorAll('input')).some((input) =>
        (input.getAttribute('aria-describedby') || '').split(/\s+/).includes(node.id),
      ),
  }));
  const inputs = Array.from(form.querySelectorAll('input')).map((input) => ({
    name: input.name,
    ariaInvalid: input.getAttribute('aria-invalid'),
    borderColor: getComputedStyle(input).borderTopColor,
    background: getComputedStyle(input).backgroundColor,
  }));
  return {
    formPresent: true,
    formErrorVisible: formError ? !formError.hidden : false,
    formErrorText: formError ? formError.textContent.trim() : null,
    errorNodes: nodes,
    visibleTextNodes: nodes.filter((n) => !n.hidden && n.text.length > 0).length,
    inputs,
    focusedAfterSubmit: document.activeElement ? document.activeElement.id || document.activeElement.tagName : null,
  };
}
