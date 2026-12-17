// public/app/write.js — t5 write workflows + filtering UI
// Contract source: docs/api-contract.md. Every amount is an integer minor unit
// parsed here and validated again by the server; no optimistic success is shown.

const API = {
  accounts: '/api/accounts',
  transactions: '/api/transactions',
  transfers: '/api/transfers',
  invoices: '/api/invoices',
  overview: '/api/overview',
  currency: '/api/currency'
};

const FA_DIGITS = { '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9' };

const MESSAGES = {
  required: 'این فیلد الزامی است.',
  amount: 'مبلغ نامعتبر است؛ فقط رقم وارد کنید.',
  date: 'تاریخ باید به شکل YYYY-MM-DD باشد.',
  sameAccount: 'حساب مبدأ و مقصد باید متفاوت باشند.',
  duplicate: 'این پرداخت قبلاً ثبت شده است (پرداخت تکراری).',
  insufficient: 'موجودی حساب برای این انتقال کافی نیست.',
  network: 'ارتباط با سرور برقرار نشد.'
};

const ctx = {
  currency: { code: 'IRT', scale: 0 },
  accounts: [],
  categories: [],
  parties: [],
  invoices: [],
  lastQuery: '',
  lastTotal: 0,
  rows: []
};

/* ---------- money ---------- */

export function normalizeDigits(value) {
  return String(value == null ? '' : value).replace(/[۰-۹٠-٩]/g, (d) => FA_DIGITS[d] || d);
}

export function parseMinor(raw, scale) {
  const trimmed = normalizeDigits(raw).trim().replace(/[,\u066C\u060C\s]/g, '');
  if (trimmed === '') return { ok: false, message: MESSAGES.required };
  if (!/^-?\d+$/.test(trimmed)) return { ok: false, message: MESSAGES.amount };
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value)) return { ok: false, message: MESSAGES.amount };
  const scaleFactor = Math.pow(10, scale | 0);
  const minor = value * scaleFactor;
  if (!Number.isSafeInteger(minor) || minor <= 0) return { ok: false, message: MESSAGES.amount };
  return { ok: true, minor };
}

export function majorString(minor, scale) {
  if (!scale) return String(minor);
  const factor = Math.pow(10, scale | 0);
  const whole = Math.floor(minor / factor);
  const frac = minor % factor;
  return whole + '.' + String(frac).padStart(scale, '0');
}

export function formatMinor(minor, scale) {
  const negative = minor < 0;
  const abs = Math.abs(minor);
  const scaleFactor = Math.pow(10, scale | 0);
  const whole = Math.floor(abs / scaleFactor);
  const frac = abs % scaleFactor;
  const text = scale > 0
    ? whole.toLocaleString('fa-IR') + '.' + String(frac).padStart(scale, '0')
    : whole.toLocaleString('fa-IR');
  return negative ? '−' + text : text;
}

/* ---------- http ---------- */

async function call(path, options) {
  const init = Object.assign({ headers: {} }, options || {});
  if (init.body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(init.body);
  }
  let response;
  try {
    response = await fetch(path, init);
  } catch (error) {
    return { ok: false, status: 0, error: { code: 'NETWORK', message: MESSAGES.network } };
  }
  let data = null;
  try { data = await response.json(); } catch (error) { data = null; }
  if (!response.ok) {
    const err = (data && data.error) || {};
    return {
      ok: false,
      status: response.status,
      error: { code: err.code || 'HTTP_' + response.status, field: err.field || null, message: err.message || 'خطای سرور' }
    };
  }
  return { ok: true, status: response.status, data };
}

/* ---------- dom helpers ---------- */

function el(tag, attrs, children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const key of Object.keys(attrs)) {
      if (key === 'text') node.textContent = attrs[key];
      else if (key === 'class') node.className = attrs[key];
      else if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), attrs[key]);
      else node.setAttribute(key, attrs[key]);
    }
  }
  for (const child of [].concat(children || [])) {
    if (child) node.appendChild(child);
  }
  return node;
}

function field(labelText, input, errorSlot) {
  return el('label', { class: 'field' }, [
    el('span', { class: 'field__label', text: labelText }),
    input,
    errorSlot || el('span', { class: 'field__error', role: 'alert' })
  ]);
}

function input(name, type, value) {
  return el('input', { name, type: type || 'text', value: value == null ? '' : String(value), class: 'control', autocomplete: 'off' });
}

function select(name, options) {
  const node = el('select', { name, class: 'control' }, options.map((option) =>
    el('option', { value: String(option.value), text: option.label })));
  return node;
}

function setError(form, fieldName, message) {
  const slot = form.querySelector('[data-error="' + fieldName + '"]');
  if (slot) slot.textContent = message || '';
  const inputEl = form.querySelector('[name="' + fieldName + '"]');
  if (inputEl) inputEl.setAttribute('aria-invalid', message ? 'true' : 'false');
}

function clearErrors(form) {
  for (const slot of form.querySelectorAll('[data-error]')) slot.textContent = '';
  for (const inputEl of form.querySelectorAll('[aria-invalid]')) inputEl.setAttribute('aria-invalid', 'false');
  const banner = form.querySelector('.form__banner');
  if (banner) { banner.textContent = ''; banner.hidden = true; }
}

function banner(form, message, kind) {
  const node = form.querySelector('.form__banner');
  if (!node) return;
  node.textContent = message || '';
  node.hidden = !message;
  node.dataset.kind = kind || 'error';
}

function labelled(labelText, control) {
  const wrap = el('label', { class: 'field' }, [el('span', { class: 'field__label', text: labelText }), control]);
  const slot = el('span', { class: 'field__error', role: 'alert' });
  slot.dataset.error = control.name;
  wrap.appendChild(slot);
  return wrap;
}

/* ---------- data loading ---------- */

async function loadLookups() {
  const [accounts, categories, parties, invoices] = await Promise.all([
    call(API.accounts), call('/api/categories'), call('/api/parties'), call(API.invoices)
  ]);
  ctx.accounts = accounts.ok && Array.isArray(accounts.data.items) ? accounts.data.items : (Array.isArray(accounts.data) ? accounts.data : []);
  ctx.categories = categories.ok && Array.isArray(categories.data.items) ? categories.data.items : [];
  ctx.parties = parties.ok && Array.isArray(parties.data.items) ? parties.data.items : [];
  ctx.invoices = invoices.ok && Array.isArray(invoices.data.items) ? invoices.data.items : [];
  refreshSelects();
}

function refreshSelects() {
  const accountOptions = ctx.accounts.map((a) => ({ value: a.id, label: a.name + ' — ' + formatMinor(a.balance_minor || 0, ctx.currency.scale) }));
  for (const name of ['accountId', 'fromAccountId', 'toAccountId']) {
    for (const node of document.querySelectorAll('select[name="' + name + '"]')) {
      const previous = node.value;
      node.textContent = '';
      for (const option of accountOptions) node.appendChild(el('option', { value: String(option.value), text: option.label }));
      if (previous && accountOptions.some((o) => String(o.value) === previous)) node.value = previous;
    }
  }
  const categoryOptions = [{ value: '', label: 'بدون دسته‌بندی' }].concat(
    ctx.categories.filter((c) => !c.is_archived).map((c) => ({ value: c.id, label: c.name })));
  for (const node of document.querySelectorAll('select[name="categoryId"]')) {
    const previous = node.value;
    node.textContent = '';
    for (const option of categoryOptions) node.appendChild(el('option', { value: String(option.value), text: option.label }));
    node.value = previous || '';
  }
  const partyOptions = [{ value: '', label: 'بدون طرف حساب' }].concat(
    ctx.parties.map((p) => ({ value: p.id, label: p.name })));
  for (const node of document.querySelectorAll('select[name="partyId"]')) {
    const previous = node.value;
    node.textContent = '';
    for (const option of partyOptions) node.appendChild(el('option', { value: String(option.value), text: option.label }));
    node.value = previous || '';
  }
  for (const node of document.querySelectorAll('select[name="invoiceId"]')) {
    const previous = node.value;
    node.textContent = '';
    for (const invoice of ctx.invoices) {
      node.appendChild(el('option', {
        value: String(invoice.id),
        text: invoice.number + ' — مانده ' + formatMinor(invoice.outstanding_minor || 0, ctx.currency.scale)
      }));
    }
    if (previous) node.value = previous;
  }
}

async function loadMetrics() {
  const result = await call(API.overview);
  const out = document.getElementById('write-metrics');
  if (!out) return;
  if (!result.ok) { out.textContent = 'دریافت شاخص‌ها ناموفق بود.'; return; }
  const m = result.data;
  out.textContent = 'درآمد ' + formatMinor(m.income_minor, ctx.currency.scale) +
    ' · هزینه ' + formatMinor(m.expense_minor, ctx.currency.scale) +
    ' · سود ' + formatMinor(m.net_profit_minor, ctx.currency.scale) +
    ' · مانده نقد ' + formatMinor(m.cash_balance_minor, ctx.currency.scale);
}

/* ---------- transaction list + filters ---------- */

function buildQuery(params) {
  const search = new URLSearchParams();
  for (const key of Object.keys(params)) {
    const value = params[key];
    if (value !== '' && value != null) search.set(key, value);
  }
  const text = search.toString();
  return text ? '?' + text : '';
}

async function reloadList(form) {
  const raw = form ? new FormData(form) : new FormData();
  const params = {
    q: (raw.get('q') || '').trim(),
    type: raw.get('type') || '',
    status: raw.get('status') || '',
    accountId: raw.get('filterAccountId') || '',
    from: raw.get('from') || '',
    to: raw.get('to') || '',
    sort: raw.get('sort') || 'occurred_on_desc',
    limit: '50'
  };
  ctx.lastQuery = buildQuery(params);
  const body = document.getElementById('filter-rows');
  const countNode = document.getElementById('filter-count');
  if (countNode) countNode.textContent = 'در حال بارگذاری…';
  if (body) body.dataset.scope = 'pending';
  const result = await call(API.transactions + ctx.lastQuery);
  if (!result.ok) {
    if (countNode) countNode.textContent = 'خطا: ' + result.error.message;
    if (body) { body.textContent = ''; body.dataset.scope = 'offline'; }
    return;
  }
  const payload = result.data || {};
  ctx.rows = payload.items || [];
  ctx.lastTotal = typeof payload.total === 'number' ? payload.total : ctx.rows.length;
  if (countNode) {
    countNode.dataset.backendTotal = String(ctx.lastTotal);
    countNode.dataset.rendered = String(ctx.rows.length);
    countNode.textContent = ctx.rows.length + ' ردیف نمایش‌داده‌شده از ' + ctx.lastTotal + ' ردیف گزارش‌شده توسط سرور';
  }
  if (!body) return;
  body.textContent = '';
  body.dataset.scope = ctx.rows.length === 0 ? 'empty' : 'live';
  if (ctx.rows.length === 0) {
    body.appendChild(el('tr', {}, [el('td', { colspan: '6', text: 'برای این فیلتر ردیفی وجود ندارد.' })]));
    return;
  }
  for (const row of ctx.rows) {
    const tr = el('tr', { 'data-id': String(row.id) }, [
      el('td', { 'data-label': 'تاریخ', text: String(row.occurred_on || row.occurredOn || '') }),
      el('td', { 'data-label': 'شرح', text: String(row.description || '') }),
      el('td', { 'data-label': 'نوع', text: row.type === 'income' ? 'درآمد' : row.type === 'expense' ? 'هزینه' : String(row.type || '') }),
      el('td', { 'data-label': 'مبلغ', text: formatMinor(row.amount_minor != null ? row.amount_minor : row.amountMinor, ctx.currency.scale) }),
      el('td', { 'data-label': 'وضعیت', text: row.status === 'void' ? 'ابطال‌شده' : 'ثبت‌شده' }),
      el('td', { 'data-label': 'عملیات' }, [
        el('button', { type: 'button', class: 'button button--small', text: 'ویرایش', onclick: () => pickForEdit(row) }),
        el('button', { type: 'button', class: 'button button--small button--ghost', text: 'ابطال', onclick: () => voidTransaction(row) })
      ])
    ]);
    body.appendChild(tr);
  }
}

function pickForEdit(row) {
  const form = document.getElementById('form-transaction');
  if (!form) return;
  form.elements.transactionId.value = String(row.id);
  form.elements.description.value = String(row.description || '');
  form.elements.type.value = String(row.type || 'income');
  const amountMinor = row.amount_minor != null ? row.amount_minor : row.amountMinor;
  form.elements.amount.value = String(amountMinor / Math.pow(10, ctx.currency.scale));
  form.querySelector('.field__error').textContent = '';
  banner(form, 'حالت ویرایش: شناسه ' + row.id, 'info');
  form.scrollIntoView({ block: 'nearest' });
}

async function voidTransaction(row) {
  const form = document.getElementById('form-transaction');
  const result = await call(API.transactions + '/' + row.id + '/void', { method: 'POST', body: {} });
  if (!result.ok) {
    if (form) banner(form, result.error.message || MESSAGES.network, 'error');
    return;
  }
  if (form) banner(form, 'تراکنش ' + row.id + ' ابطال شد.', 'success');
  await refreshAll();
}

/* ---------- transaction create / edit ---------- */

function transactionForm() {
  const form = el('form', { id: 'form-transaction', class: 'form', novalidate: 'novalidate' });
  const idField = el('input', { type: 'hidden', name: 'transactionId', value: '' });
  form.appendChild(idField);
  form.appendChild(labelled('شرح', input('description', 'text')));
  form.appendChild(labelled('نوع', select('type', [{ value: 'income', label: 'درآمد' }, { value: 'expense', label: 'هزینه' }])));
  form.appendChild(labelled('مبلغ', input('amount', 'text')));
  form.appendChild(labelled('تاریخ (YYYY-MM-DD)', input('occurredOn', 'text', new Date().toISOString().slice(0, 10))));
  form.appendChild(labelled('حساب', select('accountId', [])));
  form.appendChild(labelled('دسته‌بندی', select('categoryId', [])));
  form.appendChild(labelled('طرف حساب', select('partyId', [])));
  const submit = el('button', { type: 'submit', class: 'button', text: 'ثبت تراکنش' });
  form.appendChild(submit);
  form.appendChild(el('p', { class: 'form__banner', role: 'status', hidden: 'hidden' }));

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearErrors(form);
    const amount = parseMinor(form.elements.amount.value, ctx.currency.scale);
    if (!amount.ok) { setError(form, 'amount', amount.message); form.elements.amount.focus(); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.elements.occurredOn.value.trim())) {
      setError(form, 'occurredOn', MESSAGES.date); return;
    }
    if (!form.elements.description.value.trim()) { setError(form, 'description', MESSAGES.required); return; }
    const editing = form.elements.transactionId.value !== '';
    const body = {
      description: form.elements.description.value.trim(),
      type: form.elements.type.value,
      amount: majorString(amount.minor, ctx.currency.scale),
      occurredOn: form.elements.occurredOn.value.trim(),
      accountId: Number(form.elements.accountId.value),
      categoryId: form.elements.categoryId.value ? Number(form.elements.categoryId.value) : null,
      partyId: form.elements.partyId.value ? Number(form.elements.partyId.value) : null
    };
    submit.disabled = true;
    const path = editing ? API.transactions + '/' + form.elements.transactionId.value : API.transactions;
    const result = await call(path, { method: editing ? 'PATCH' : 'POST', body });
    submit.disabled = false;
    if (!result.ok) {
      if (result.error.field) setError(form, result.error.field, result.error.message);
      else banner(form, result.error.code + ': ' + result.error.message, 'error');
      return;
    }
    banner(form, (editing ? 'ویرایش ذخیره شد.' : 'تراکنش ثبت شد.') + ' شناسه ' + result.data.id, 'success');
    form.elements.transactionId.value = '';
    form.elements.amount.value = '';
    form.elements.description.value = '';
    await refreshAll();
  });
  return form;
}

/* ---------- account create ---------- */

function accountForm() {
  const form = el('form', { id: 'form-account', class: 'form', novalidate: 'novalidate' });
  form.appendChild(labelled('نام حساب', input('name', 'text')));
  form.appendChild(labelled('مانده اولیه', input('openingBalanceMinor', 'text', '0')));
  const submit = el('button', { type: 'submit', class: 'button', text: 'ایجاد حساب' });
  form.appendChild(submit);
  form.appendChild(el('p', { class: 'form__banner', role: 'status', hidden: 'hidden' }));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearErrors(form);
    const name = form.elements.name.value.trim();
    if (!name) { setError(form, 'name', MESSAGES.required); return; }
    const opening = form.elements.openingBalanceMinor.value.trim() || '0';
    const parsed = opening === '0' ? { ok: true, minor: 0 } : parseMinor(opening, ctx.currency.scale);
    if (!parsed.ok) { setError(form, 'openingBalanceMinor', parsed.message); return; }
    submit.disabled = true;
    const result = await call(API.accounts, { method: 'POST', body: { name, kind: 'cash', openingBalance: majorString(parsed.minor, ctx.currency.scale) } });
    submit.disabled = false;
    if (!result.ok) {
      if (result.error.field) setError(form, result.error.field, result.error.message);
      else banner(form, result.error.code + ': ' + result.error.message, 'error');
      return;
    }
    banner(form, 'حساب «' + name + '» ساخته شد.', 'success');
    form.elements.name.value = '';
    form.elements.openingBalanceMinor.value = '0';
    await refreshAll();
  });
  return form;
}

/* ---------- transfer ---------- */

function transferForm() {
  const form = el('form', { id: 'form-transfer', class: 'form', novalidate: 'novalidate' });
  form.appendChild(labelled('از حساب', select('fromAccountId', [])));
  form.appendChild(labelled('به حساب', select('toAccountId', [])));
  form.appendChild(labelled('مبلغ', input('amount', 'text')));
  const submit = el('button', { type: 'submit', class: 'button', text: 'انتقال' });
  form.appendChild(submit);
  form.appendChild(el('p', { class: 'form__banner', role: 'status', hidden: 'hidden' }));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearErrors(form);
    const from = form.elements.fromAccountId.value;
    const to = form.elements.toAccountId.value;
    if (!from || !to) { setError(form, 'fromAccountId', MESSAGES.required); return; }
    if (from === to) { setError(form, 'toAccountId', MESSAGES.sameAccount); return; }
    const amount = parseMinor(form.elements.amount.value, ctx.currency.scale);
    if (!amount.ok) { setError(form, 'amount', amount.message); return; }
    submit.disabled = true;
    const result = await call(API.transfers, {
      method: 'POST',
      body: {
        fromAccountId: Number(from),
        toAccountId: Number(to),
        amount: majorString(amount.minor, ctx.currency.scale),
        occurredOn: new Date().toISOString().slice(0, 10)
      }
    });
    submit.disabled = false;
    if (!result.ok) {
      if (result.error.code === 'INSUFFICIENT_FUNDS') { setError(form, 'amount', MESSAGES.insufficient); return; }
      if (result.error.field) setError(form, result.error.field, result.error.message);
      else banner(form, result.error.code + ': ' + result.error.message, 'error');
      return;
    }
    banner(form, 'انتقال ثبت شد؛ درآمد و هزینه تغییر نکرد.', 'success');
    form.elements.amount.value = '';
    await refreshAll();
  });
  return form;
}

/* ---------- invoice + payment ---------- */

function invoiceForm() {
  const form = el('form', { id: 'form-invoice', class: 'form', novalidate: 'novalidate' });
  form.appendChild(labelled('شماره فاکتور', input('number', 'text', 'INV-' + Date.now().toString().slice(-6))));
  form.appendChild(labelled('طرف حساب', select('partyId', [])));
  form.appendChild(labelled('تاریخ صدور', input('issueDate', 'text', new Date().toISOString().slice(0, 10))));
  form.appendChild(labelled('سررسید', input('dueDate', 'text', new Date().toISOString().slice(0, 10))));
  form.appendChild(labelled('مبلغ کل', input('amount', 'text')));
  const submit = el('button', { type: 'submit', class: 'button', text: 'ایجاد فاکتور' });
  form.appendChild(submit);
  form.appendChild(el('p', { class: 'form__banner', role: 'status', hidden: 'hidden' }));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearErrors(form);
    const amount = parseMinor(form.elements.amount.value, ctx.currency.scale);
    if (!amount.ok) { setError(form, 'amount', amount.message); return; }
    submit.disabled = true;
    const result = await call(API.invoices, {
      method: 'POST',
      body: {
        number: form.elements.number.value.trim(),
        partyId: form.elements.partyId.value ? Number(form.elements.partyId.value) : null,
        issueDate: form.elements.issueDate.value.trim(),
        dueDate: form.elements.dueDate.value.trim(),
        lines: [{ description: 'جمع فاکتور', amount: majorString(amount.minor, ctx.currency.scale) }]
      }
    });
    submit.disabled = false;
    if (!result.ok) {
      if (result.error.field) setError(form, result.error.field, result.error.message);
      else banner(form, result.error.code + ': ' + result.error.message, 'error');
      return;
    }
    banner(form, 'فاکتور ' + result.data.number + ' ثبت شد.', 'success');
    form.elements.number.value = 'INV-' + Date.now().toString().slice(-6);
    await refreshAll();
  });
  return form;
}

function paymentForm() {
  const form = el('form', { id: 'form-payment', class: 'form', novalidate: 'novalidate' });
  form.appendChild(labelled('فاکتور', select('invoiceId', [])));
  form.appendChild(labelled('مبلغ پرداخت', input('amount', 'text')));
  form.appendChild(labelled('تاریخ پرداخت', input('paidAt', 'text', new Date().toISOString().slice(0, 10))));
  const key = el('input', { type: 'hidden', name: 'idempotencyKey', value: 'pay-' + Date.now() });
  form.appendChild(key);
  const submit = el('button', { type: 'submit', class: 'button', text: 'ثبت پرداخت' });
  form.appendChild(submit);
  form.appendChild(el('button', {
    type: 'button', class: 'button button--ghost', text: 'پرداخت جدید',
    onclick: () => { clearErrors(form); form.elements.amount.value = ''; form.elements.idempotencyKey.value = 'pay-' + Date.now(); banner(form, 'فرم برای پرداخت تازه آماده شد.', 'info'); }
  }));
  form.appendChild(el('p', { class: 'form__banner', role: 'status', hidden: 'hidden' }));
  const outstanding = el('p', { class: 'form__meta', 'data-role': 'outstanding' });
  form.appendChild(outstanding);

  function showOutstanding() {
    const id = form.elements.invoiceId.value;
    const invoice = ctx.invoices.find((item) => String(item.id) === String(id));
    if (!invoice) { outstanding.textContent = ''; return; }
    outstanding.textContent = 'مانده فاکتور ' + invoice.number + ': ' + formatMinor(invoice.outstanding_minor || 0, ctx.currency.scale) +
      ' · وضعیت: ' + String(invoice.derived_status || '');
  }
  form.elements.invoiceId.addEventListener('change', showOutstanding);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearErrors(form);
    const amount = parseMinor(form.elements.amount.value, ctx.currency.scale);
    if (!amount.ok) { setError(form, 'amount', amount.message); return; }
    if (!form.elements.invoiceId.value) { setError(form, 'invoiceId', MESSAGES.required); return; }
    submit.disabled = true;
    const result = await call(API.invoices + '/' + form.elements.invoiceId.value + '/payments', {
      method: 'POST',
      body: {
        amount: majorString(amount.minor, ctx.currency.scale),
        paidAt: form.elements.paidAt.value.trim(),
        idempotencyKey: form.elements.idempotencyKey.value
      }
    });
    submit.disabled = false;
    if (!result.ok) {
      if (result.error.code === 'DUPLICATE_PAYMENT') {
        setError(form, 'amount', MESSAGES.duplicate);
        banner(form, MESSAGES.duplicate + ' (کد ' + result.error.code + ')', 'error');
      } else if (result.error.code === 'OVERPAYMENT') {
        setError(form, 'amount', 'مبلغ بیش از مانده فاکتور است.');
        banner(form, 'مبلغ بیش از مانده فاکتور است.', 'error');
      } else if (result.error.field) {
        setError(form, result.error.field, result.error.message);
      } else {
        banner(form, result.error.code + ': ' + result.error.message, 'error');
      }
      await loadLookups();
      showOutstanding();
      return;
    }
    banner(form, 'پرداخت ثبت شد. برای ثبت پرداخت تازه دکمه «پرداخت جدید» را بزنید.', 'success');
    await loadLookups();
    showOutstanding();
    await loadMetrics();
  });
  return form;
}

/* ---------- assembly ---------- */

function filtersForm() {
  const form = el('form', { id: 'form-filters', class: 'form form--filters', novalidate: 'novalidate' });
  form.appendChild(labelled('جستجو', input('q', 'search')));
  form.appendChild(labelled('نوع', select('type', [{ value: '', label: 'همه' }, { value: 'income', label: 'درآمد' }, { value: 'expense', label: 'هزینه' }])));
  form.appendChild(labelled('وضعیت', select('status', [{ value: '', label: 'همه' }, { value: 'posted', label: 'ثبت‌شده' }, { value: 'void', label: 'ابطال‌شده' }])));
  form.appendChild(labelled('حساب', select('filterAccountId', [])));
  form.appendChild(labelled('از تاریخ', input('from', 'text')));
  form.appendChild(labelled('تا تاریخ', input('to', 'text')));
  form.appendChild(labelled('ترتیب', select('sort', [
    { value: 'occurred_on_desc', label: 'تاریخ نزولی' },
    { value: 'occurred_on_asc', label: 'تاریخ صعودی' },
    { value: 'amount_desc', label: 'مبلغ نزولی' },
    { value: 'amount_asc', label: 'مبلغ صعودی' }
  ])));
  form.appendChild(el('button', { type: 'submit', class: 'button', text: 'اعمال فیلتر' }));
  form.addEventListener('submit', (event) => { event.preventDefault(); reloadList(form); });
  return form;
}

function resultsTable() {
  const table = el('table', { class: 'table', id: 'filter-table' });
  const head = el('thead', {}, [el('tr', {}, ['تاریخ', 'شرح', 'نوع', 'مبلغ', 'وضعیت', 'عملیات']
    .map((label) => el('th', { scope: 'col', text: label })))]);
  const body = el('tbody', { id: 'filter-rows' });
  table.appendChild(head);
  table.appendChild(body);
  return table;
}

function panel(title, form, open) {
  const details = el('details', { class: 'panel' }, [
    el('summary', { class: 'panel__summary', text: title }),
    form
  ]);
  if (open) details.setAttribute('open', 'open');
  return details;
}

export async function initWriteWorkflows() {
  const host = document.getElementById('write-section') || el('section', { class: 'section', id: 'write-section' });
  if (!host.isConnected) {
    const main = document.querySelector('main') || document.body;
    main.appendChild(host);
  }
  host.textContent = '';
  host.appendChild(el('div', { class: 'section__head' }, [
    el('h2', { class: 'section__title', text: 'ثبت و جستجوی عملیات' }),
    el('p', { class: 'section__hint', text: 'همه مبالغ با واحد پول تنظیم‌شده و به‌صورت عدد صحیح ذخیره می‌شوند.' })
  ]));
  host.appendChild(el('p', { id: 'write-metrics', class: 'section__metrics', text: 'در حال دریافت شاخص‌ها…' }));

  const currency = await call(API.currency);
  if (currency.ok && currency.data) ctx.currency = { code: currency.data.code || 'IRT', scale: currency.data.scale || 0 };
  await loadLookups();

  const filterForm = filtersForm();
  host.appendChild(el('div', { class: 'section__block' }, [
    el('h3', { class: 'section__subtitle', text: 'فیلتر تراکنش‌ها' }),
    filterForm,
    el('p', { id: 'filter-count', class: 'section__count', text: '' }),
    resultsTable()
  ]));

  host.appendChild(el('div', { class: 'section__grid' }, [
    panel('تراکنش جدید / ویرایش', transactionForm(), true),
    panel('حساب جدید', accountForm(), false),
    panel('انتقال بین حساب‌ها', transferForm(), false),
    panel('فاکتور جدید', invoiceForm(), false),
    panel('ثبت پرداخت', paymentForm(), false)
  ]));

  refreshSelects();
  await loadLookups();
  await reloadList(filterForm);
  await loadMetrics();
  const paymentPanel = host.querySelector('#form-payment');
  if (paymentPanel) {
    const invoiceSelect = paymentPanel.elements.invoiceId;
    if (invoiceSelect && invoiceSelect.options.length) invoiceSelect.dispatchEvent(new Event('change'));
  }
}

async function refreshAll() {
  await loadLookups();
  const filterForm = document.getElementById('form-filters');
  if (filterForm) await reloadList(filterForm);
  await loadMetrics();
}

export const __internals = { parseMinor, formatMinor, normalizeDigits, buildQuery, ctx };
