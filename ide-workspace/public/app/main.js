// main.js — wiring. Every section is loaded through the same lifecycle and every
// figure on the page originates from a response to one of the endpoints below.

import { endpoints } from './api.js';
import { setCurrency } from './format.js';
import { loadSection, setScope, el, renderError, clear } from './state.js';
import {
  renderOverview, overviewIsEmpty,
  renderCharts,
  renderTransactions,
  renderAccounts,
  renderInvoices,
  renderReports, reportsIsEmpty,
} from './sections.js';

const dom = {
  currencyChip: document.getElementById('currency-chip'),
  currencyText: document.getElementById('currency-text'),
  scopeChip: document.getElementById('scope-chip'),
  scopeText: document.getElementById('scope-text'),
  pageMeta: document.getElementById('page-meta'),
  refreshAll: document.getElementById('refresh-all'),
  rangeForm: document.getElementById('range-form'),
  rangeFrom: document.getElementById('range-from'),
  rangeTo: document.getElementById('range-to'),
  rangeClear: document.getElementById('range-clear'),
  sections: {
    overview: { body: document.getElementById('overview-body'), chip: document.getElementById('overview-scope') },
    charts: { body: document.getElementById('charts-body'), chip: document.getElementById('charts-scope') },
    transactions: { body: document.getElementById('transactions-body'), chip: document.getElementById('transactions-scope') },
    accounts: { body: document.getElementById('accounts-body'), chip: document.getElementById('accounts-scope') },
    invoices: { body: document.getElementById('invoices-body'), chip: document.getElementById('invoices-scope') },
    reports: { body: document.getElementById('reports-body'), chip: document.getElementById('reports-scope') },
  },
};

const state = {
  range: { from: null, to: null },
  currencyReady: false,
};

function setPageMeta(text) {
  if (dom.pageMeta) dom.pageMeta.textContent = text;
}

function setGlobalScope(scope, text) {
  if (!dom.scopeChip) return;
  dom.scopeChip.dataset.scope = scope;
  if (dom.scopeText) dom.scopeText.textContent = text;
}

/** Currency is a contract prerequisite: without it money cannot be formatted truthfully. */
async function loadCurrency() {
  dom.currencyChip.dataset.scope = 'pending';
  dom.currencyText.textContent = 'واحد پول: در حال دریافت…';
  try {
    const payload = await endpoints.currency();
    setCurrency(payload);
    state.currencyReady = true;
    dom.currencyChip.dataset.scope = 'live';
    dom.currencyText.textContent = `واحد پول: ${payload.code}`;
    return true;
  } catch (error) {
    state.currencyReady = false;
    dom.currencyChip.dataset.scope = 'offline';
    dom.currencyText.textContent = 'واحد پول: نامشخص';
    setGlobalScope('offline', 'وضعیت اتصال: قطع');
    setPageMeta(`واحد پول دریافت نشد (${error.code}). اعداد تا برقراری اتصال نمایش داده نمی‌شوند.`);
    return false;
  }
}

async function checkHealth() {
  try {
    await endpoints.health();
    setGlobalScope('live', 'داده زنده · رکوردهای نمایشی در محاسبات نیستند');
    return true;
  } catch {
    setGlobalScope('offline', 'وضعیت اتصال: قطع — تلاش دوباره لازم است');
    return false;
  }
}

async function loadOverview() {
  const { body, chip } = dom.sections.overview;
  await loadSection({
    container: body,
    chip,
    fetcher: () => endpoints.overview(state.range),
    render: (payload) => {
      renderOverview(body, payload);
      if (overviewIsEmpty(payload)) {
        const notice = el('div', { class: 'state', role: 'status' }, [
          el('p', { class: 'state__title', text: 'در این بازه تراکنشی ثبت نشده است' }),
          el('p', {
            class: 'state__detail',
            text: 'همهٔ شاخص‌ها صفر هستند؛ این صفر یعنی «داده‌ای وجود ندارد»، نه صفرِ ساختگی.',
          }),
        ]);
        body.prepend(notice);
      }
    },
  });
}

async function loadCharts() {
  const { body, chip } = dom.sections.charts;
  await loadSection({
    container: body,
    chip,
    fetcher: () => endpoints.charts(state.range),
    isEmpty: (payload) =>
      payload.incomeVsExpenses.length === 0 &&
      payload.monthlyCashFlow.length === 0 &&
      payload.profitTrend.length === 0 &&
      payload.expenseDistribution.length === 0,
    render: (payload) => renderCharts(body, payload),
  });
}

async function loadTransactions() {
  const { body, chip } = dom.sections.transactions;
  await loadSection({
    container: body,
    chip,
    fetcher: () => endpoints.transactions(state.range, 8),
    isEmpty: (payload) => (payload.items ?? []).length === 0,
    render: (payload) => renderTransactions(body, payload),
  });
}

async function loadAccounts() {
  const { body, chip } = dom.sections.accounts;
  await loadSection({
    container: body,
    chip,
    fetcher: () => endpoints.accounts(),
    isEmpty: (payload) => (payload.items ?? []).length === 0,
    render: (payload) => renderAccounts(body, payload),
  });
}

async function loadInvoices() {
  const { body, chip } = dom.sections.invoices;
  await loadSection({
    container: body,
    chip,
    fetcher: () => endpoints.invoices(),
    isEmpty: (payload) => (payload.items ?? []).length === 0,
    render: (payload) => renderInvoices(body, payload),
  });
}

async function loadReports() {
  const { body, chip } = dom.sections.reports;
  await loadSection({
    container: body,
    chip,
    fetcher: async () => {
      const [profitAndLoss, cashFlow, breakdown, outstanding] = await Promise.all([
        endpoints.profitAndLoss(state.range),
        endpoints.cashFlow(state.range),
        endpoints.breakdown(state.range),
        endpoints.outstanding(),
      ]);
      return { profitAndLoss, cashFlow, breakdown, outstanding };
    },
    isEmpty: reportsIsEmpty,
    render: (payload) => renderReports(body, payload),
  });
}

/** Range-relevant sections reload together; accounts and invoices are scope-independent. */
async function refreshRangeSections() {
  await Promise.all([loadOverview(), loadCharts(), loadTransactions(), loadReports()]);
}

async function refreshAll() {
  const healthy = await checkHealth();
  if (!state.currencyReady) {
    const retried = await loadCurrency();
    if (!retried) {
      for (const section of Object.values(dom.sections)) {
        setScope(section.chip, 'offline');
        clear(section.body);
        renderError(section.body, new Error('واحد پول در دسترس نیست'), () => refreshAll());
      }
      return;
    }
  }
  setPageMeta(
    healthy
      ? 'همهٔ اعداد از پاسخ زندهٔ سرور خوانده می‌شوند.'
      : 'سرور پاسخ نداد؛ بخش‌ها خطا نشان می‌دهند تا داده جعلی نمایش داده نشود.',
  );
  await Promise.all([
    refreshRangeSections(),
    loadAccounts(),
    loadInvoices(),
  ]);
}

function bindRangeForm() {
  dom.rangeForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const from = dom.rangeFrom.value || null;
    const to = dom.rangeTo.value || null;
    if (from && to && from > to) {
      setPageMeta('بازه نامعتبر است: تاریخ شروع بعد از تاریخ پایان است.');
      return;
    }
    state.range = { from, to };
    setPageMeta(
      from || to
        ? `بازهٔ فعال: ${from ?? 'ابتدا'} تا ${to ?? 'امروز'}`
        : 'همهٔ اعداد از پاسخ زندهٔ سرور خوانده می‌شوند.',
    );
    refreshRangeSections();
  });

  dom.rangeClear.addEventListener('click', () => {
    dom.rangeFrom.value = '';
    dom.rangeTo.value = '';
    state.range = { from: null, to: null };
    setPageMeta('بازه پاک شد؛ همهٔ داده‌های ثبت‌شده نمایش داده می‌شوند.');
    refreshRangeSections();
  });
}

function bindRefresh() {
  dom.refreshAll.addEventListener('click', () => {
    dom.refreshAll.disabled = true;
    refreshAll().finally(() => {
      dom.refreshAll.disabled = false;
    });
  });
}

function bindNav() {
  const links = Array.from(document.querySelectorAll('.nav__link'));
  for (const link of links) {
    link.addEventListener('click', () => {
      for (const other of links) other.removeAttribute('aria-current');
      link.setAttribute('aria-current', 'true');
    });
  }
}

async function boot() {
  bindRangeForm();
  bindRefresh();
  bindNav();
  const currencyReady = await loadCurrency();
  if (!currencyReady) {
    await refreshAll();
    return;
  }
  await refreshAll();
}

boot();
