// state.js — the four states every section can be in, rendered the same way everywhere.

export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = String(value);
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else node.setAttribute(key, String(value));
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

/** In-flight state: announced, sized like the real content so nothing jumps. */
export function renderLoading(container, { lines = 4, label = 'در حال بارگذاری…' } = {}) {
  clear(container);
  const box = el('div', { class: 'skeleton', role: 'status', 'aria-live': 'polite' });
  box.append(el('span', { class: 'visually-hidden', text: label }));
  const widths = ['wide', '', 'narrow', '', 'wide', 'narrow'];
  for (let index = 0; index < lines; index += 1) {
    box.append(el('div', { class: `skeleton__line ${widths[index % widths.length]}`.trim() }));
  }
  container.append(box);
}

/** Empty state: the API answered, and the answer contains nothing. Never a zero-filled table. */
export function renderEmpty(container, { title, detail, actionLabel, onAction } = {}) {
  clear(container);
  const box = el('div', { class: 'state', role: 'status' }, [
    el('p', { class: 'state__title', text: title ?? 'داده‌ای برای نمایش نیست' }),
    detail ? el('p', { class: 'state__detail', text: detail }) : null,
  ]);
  if (actionLabel && typeof onAction === 'function') {
    box.append(
      el('div', { class: 'state__actions' }, [
        el('button', { class: 'button button--ghost button--small', type: 'button', text: actionLabel, onclick: onAction }),
      ]),
    );
  }
  container.append(box);
}

/** Error state: explicit message plus a retry that re-issues the same request. */
export function renderError(container, error, onRetry) {
  clear(container);
  const code = error && error.code ? String(error.code) : 'UNKNOWN';
  const message = error && error.message ? String(error.message) : 'خطای نامشخص';
  const status = error && error.status ? `HTTP ${error.status}` : 'بدون پاسخ';
  const box = el('div', { class: 'state state--error', role: 'alert' }, [
    el('p', { class: 'state__title', text: 'دریافت داده انجام نشد' }),
    el('p', { class: 'state__detail', text: `${message} (${code} · ${status})` }),
  ]);
  if (error && error.detail) box.append(el('p', { class: 'state__detail', text: error.detail }));
  box.append(
    el('div', { class: 'state__actions' }, [
      el('button', {
        class: 'button button--small',
        type: 'button',
        text: 'تلاش دوباره',
        onclick: () => {
          if (typeof onRetry === 'function') onRetry();
        },
      }),
    ]),
  );
  container.append(box);
}

export const SCOPE_LABELS = {
  pending: 'در حال بارگذاری',
  live: 'داده زنده',
  empty: 'بدون داده',
  offline: 'قطع ارتباط',
};

/** Every section carries a visible scope indicator so the reader knows what they see. */
export function setScope(chip, scope) {
  if (!chip) return;
  const span = chip.querySelector('span:last-child');
  chip.dataset.scope = scope;
  if (span) span.textContent = SCOPE_LABELS[scope] ?? scope;
}

/**
 * Run one section load through the standard lifecycle: loading → ready | empty | error.
 * `render` receives the payload and returns true when it produced content.
 */
export async function loadSection({ container, chip, fetcher, render, isEmpty }) {
  setScope(chip, 'pending');
  renderLoading(container);
  try {
    const payload = await fetcher();
    const empty = typeof isEmpty === 'function' ? isEmpty(payload) : false;
    clear(container);
    if (empty) {
      render(payload);
      setScope(chip, 'empty');
      return { ok: true, empty: true };
    }
    render(payload);
    setScope(chip, 'live');
    return { ok: true, empty: false };
  } catch (error) {
    // Keep the stack in the console for operators; the UI stays friendly.
    console.error('section load failed', (error && error.stack) || String(error));
    setScope(chip, 'offline');
    renderError(container, error, () => loadSection({ container, chip, fetcher, render, isEmpty }));
    return { ok: false, error };
  }
}
