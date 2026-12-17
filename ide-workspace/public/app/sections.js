// sections.js — one renderer per dashboard section. Each renderer receives exactly the
// payload the API returned and never substitutes a fallback figure.

import { el, renderEmpty } from './state.js';
import { getJSON } from './api.js';
import {
  formatMinor, formatDate, formatShortDate, formatCount, label,
} from './format.js';
import {
  incomeVsExpensesChart, monthlyCashFlowChart, profitTrendChart, expenseDistributionChart,
} from './charts.js';

const METRICS = [
  { key: 'income_minor', label: 'درآمد', tone: 'positive' },
  { key: 'expense_minor', label: 'هزینه', tone: 'negative' },
  { key: 'net_profit_minor', label: 'سود خالص', tone: 'auto' },
  { key: 'cash_balance_minor', label: 'موجودی نقد', tone: 'auto' },
  { key: 'receivables_minor', label: 'مطالبات', tone: 'auto' },
  { key: 'payables_minor', label: 'بدهی‌ها', tone: 'auto' },
];

function toneFor(metric, value) {
  if (metric.tone === 'auto') {
    if (value < 0) return 'negative';
    if (value > 0) return 'positive';
    return 'neutral';
  }
  return value === 0 ? 'neutral' : metric.tone;
}

export function renderOverview(container, payload) {
  const list = el('ul', { class: 'metrics' });
  for (const metric of METRICS) {
    const value = payload[metric.key];
    const card = el('li', { class: 'metric', dataset: { tone: toneFor(metric, value), metric: metric.key } }, [
      el('span', { class: 'metric__label' }, [el('span', { text: metric.label })]),
      el('p', { class: 'metric__value', text: formatMinor(value) }),
      el('span', { class: 'metric__foot', text: 'بر پایه تراکنش‌های ثبت‌شده' }),
    ]);
    list.append(card);
  }
  container.append(list);
}

export function overviewIsEmpty(payload) {
  return METRICS.every((metric) => payload[metric.key] === 0);
}

export function renderCharts(container, payload) {
  const groups = [payload.incomeVsExpenses, payload.monthlyCashFlow, payload.profitTrend, payload.expenseDistribution];
  const totalPoints = groups.reduce((sum, group) => sum + (Array.isArray(group) ? group.length : 0), 0);
  if (totalPoints === 0) {
    renderEmpty(container, {
      title: 'برای این بازه نموداری وجود ندارد',
      detail: 'در بازهٔ انتخاب‌شده تراکنش درآمد یا هزینه‌ای ثبت نشده است.',
    });
    return;
  }
  const grid = el('ul', { class: 'charts-grid' });
  grid.append(el('li', {}, [incomeVsExpensesChart(payload.incomeVsExpenses, 'chart-ive')]));
  grid.append(el('li', {}, [monthlyCashFlowChart(payload.monthlyCashFlow, 'chart-mcf')]));
  grid.append(el('li', {}, [profitTrendChart(payload.profitTrend, 'chart-ptr')]));
  grid.append(el('li', {}, [expenseDistributionChart(payload.expenseDistribution, 'chart-edist')]));
  container.append(grid);
}

export function renderTransactions(container, payload) {
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (items.length === 0) {
    renderEmpty(container, {
      title: 'تراکنشی ثبت نشده است',
      detail: 'پس از ثبت اولین تراکنش، آخرین ردیف‌ها اینجا نمایش داده می‌شوند.',
    });
    return;
  }

  const table = el('table', { class: 'table' }, [
    el('caption', { text: `${formatCount(items.length)} تراکنش اخیر — مبالغ به واحد پول تنظیم‌شده` }),
  ]);
  const head = el('thead');
  const headRow = el('tr');
  for (const heading of ['شرح', 'نوع', 'تاریخ', 'مبلغ', 'وضعیت']) {
    headRow.append(el('th', { scope: 'col', text: heading }));
  }
  head.append(headRow);

  const body = el('tbody');
  for (const item of items) {
    const sign = item.type === 'income' ? 'in' : item.type === 'expense' ? 'out' : 'neutral';
    body.append(
      el('tr', {}, [
        el('td', { dataset: { label: 'شرح' } }, [
          el('div', { class: 'table__title' }, [
            el('span', { text: item.description || '—' }),
            item.is_demo ? el('span', { class: 'table__subtitle', text: 'رکورد نمایشی' }) : null,
          ]),
        ]),
        el('td', { dataset: { label: 'نوع' } }, [el('span', { class: 'badge', text: label(item.type) })]),
        el('td', { class: 'table__date', dataset: { label: 'تاریخ' }, text: formatDate(item.occurred_on) }),
        el('td', { class: 'table__amount', dataset: { label: 'مبلغ', sign } }, [
          formatMinor(item.amount_minor),
        ]),
        el('td', { dataset: { label: 'وضعیت' } }, [el('span', { class: 'badge', text: label(item.status) })]),
      ]),
    );
  }
  table.append(head, body);
  container.append(el('div', { class: 'table-wrap' }, [table]));
}

export function renderAccounts(container, payload) {
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (items.length === 0) {
    renderEmpty(container, {
      title: 'حسابی تعریف نشده است',
      detail: 'برای مشاهدهٔ موجودی، ابتدا یک حساب بسازید.',
    });
    return;
  }
  const list = el('ul', { class: 'accounts' });
  for (const account of items) {
    const sign = account.balance_minor < 0 ? 'negative' : 'positive';
    const activityHost = el('div', { class: 'activity', hidden: 'hidden' });
    const toggle = el('button', {
      class: 'button button--ghost button--small',
      type: 'button',
      text: 'گردش حساب',
      'aria-expanded': 'false',
    });

    toggle.addEventListener('click', async () => {
      const expanded = toggle.getAttribute('aria-expanded') === 'true';
      toggle.setAttribute('aria-expanded', String(!expanded));
      activityHost.hidden = expanded;
      if (expanded) return;
      activityHost.textContent = 'در حال بارگذاری…';
      try {
        const activity = await getJSON(`/api/accounts/${encodeURIComponent(String(account.id))}/activity`);
        activityHost.replaceChildren(buildActivityList(activity.items ?? []));
      } catch (error) {
        activityHost.replaceChildren(
          el('p', { class: 'state__detail', text: `گردش حساب دریافت نشد: ${error.message}` }),
        );
      }
    });

    list.append(
      el('li', { class: 'account' }, [
        el('div', { class: 'account__head' }, [
          el('span', { class: 'account__name', text: account.name }),
          el('span', { class: 'account__balance', dataset: { sign }, text: formatMinor(account.balance_minor) }),
        ]),
        el('span', {
          class: 'account__meta',
          text: `${account.kind ? label(account.kind) : 'حساب'} · ${account.is_demo ? 'نمایشی' : 'واقعی'}`,
        }),
        toggle,
        activityHost,
      ]),
    );
  }
  container.append(list);
}

function buildActivityList(items) {
  if (items.length === 0) {
    return el('p', { class: 'state__detail', text: 'برای این حساب گردشی ثبت نشده است.' });
  }
  const list = el('ul', { class: 'activity__list' });
  for (const item of items) {
    list.append(
      el('li', { class: 'activity__row' }, [
        el('span', { text: `${formatShortDate(item.occurred_on)} · ${item.description || label(item.type)}` }),
        el('span', { text: formatMinor(item.amount_minor) }),
      ]),
    );
  }
  return list;
}

export function renderInvoices(container, payload) {
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (items.length === 0) {
    renderEmpty(container, {
      title: 'فاکتوری صادر نشده است',
      detail: 'فاکتورهای صادرشده با وضعیت پرداخت و تاریخ سرآمد اینجا فهرست می‌شوند.',
    });
    return;
  }
  const table = el('table', { class: 'table' }, [
    el('caption', { text: `${formatCount(items.length)} فاکتور — مبالغ به واحد پول تنظیم‌شده` }),
  ]);
  const headRow = el('tr');
  for (const heading of ['شماره', 'مشتری', 'مبلغ کل', 'پرداخت‌شده', 'مانده', 'سرآمد', 'وضعیت']) {
    headRow.append(el('th', { scope: 'col', text: heading }));
  }
  const head = el('thead');
  head.append(headRow);

  const body = el('tbody');
  for (const invoice of items) {
    body.append(
      el('tr', {}, [
        el('td', { dataset: { label: 'شماره' }, text: invoice.number ?? '—' }),
        el('td', { dataset: { label: 'مشتری' }, text: invoice.party_name ?? invoice.party_id ?? '—' }),
        el('td', { class: 'table__amount', dataset: { label: 'مبلغ کل' }, text: formatMinor(invoice.total_minor) }),
        el('td', { class: 'table__amount', dataset: { label: 'پرداخت‌شده' }, text: formatMinor(invoice.paid_minor) }),
        el('td', { class: 'table__amount', dataset: { label: 'مانده' }, text: formatMinor(invoice.outstanding_minor) }),
        el('td', { class: 'table__date', dataset: { label: 'سرآمد' }, text: formatDate(invoice.due_date) }),
        el('td', { dataset: { label: 'وضعیت' } }, [
          el('span', {
            class: 'badge',
            dataset: { status: invoice.derived_status ?? invoice.status },
            text: label(invoice.derived_status ?? invoice.status),
          }),
        ]),
      ]),
    );
  }
  table.append(head, body);
  container.append(el('div', { class: 'table-wrap' }, [table]));
}

function reportRows(rows) {
  const list = el('ul', { class: 'report__rows' });
  for (const row of rows) {
    list.append(
      el('li', { class: `report__row ${row.total ? 'report__row--total' : ''}`.trim() }, [
        el('span', { text: row.label }),
        el('span', { class: 'report__amount', text: row.value }),
      ]),
    );
  }
  return list;
}

export function renderReports(container, payload) {
  const { profitAndLoss, cashFlow, breakdown, outstanding } = payload;
  const grid = el('div', { class: 'reports-grid' });

  const plRows = [
    ...profitAndLoss.income.map((row) => ({ label: `درآمد · ${row.category}`, value: formatMinor(row.amount_minor) })),
    { label: 'جمع درآمد', value: formatMinor(profitAndLoss.total_income_minor), total: true },
    ...(profitAndLoss.expenses.length
      ? profitAndLoss.expenses.map((row) => ({ label: `هزینه · ${row.category}`, value: formatMinor(row.amount_minor) }))
      : [{ label: 'هزینه‌ای ثبت نشده', value: formatMinor(profitAndLoss.total_expenses_minor) }]),
    { label: 'جمع هزینه', value: formatMinor(profitAndLoss.total_expenses_minor), total: true },
    { label: 'سود خالص', value: formatMinor(profitAndLoss.net_profit_minor), total: true },
  ];

  grid.append(
    el('article', { class: 'card' }, [
      el('h3', { class: 'chart-card__title', text: 'سود و زیان' }),
      reportRows(plRows),
      el('p', { class: 'report__note', text: 'انتقال‌ها در درآمد و هزینه لحاظ نمی‌شوند.' }),
    ]),
  );

  const cfRows = cashFlow.months.length
    ? [
        ...cashFlow.months.flatMap((row) => [
          { label: `${formatShortDate(`${row.month}-01`)} · ورود`, value: formatMinor(row.inflow_minor) },
          { label: `${formatShortDate(`${row.month}-01`)} · خروج`, value: formatMinor(row.outflow_minor) },
          { label: `${formatShortDate(`${row.month}-01`)} · خالص`, value: formatMinor(row.net_minor) },
        ]),
        ...cashFlow.transfers_as_movements.map((row) => ({
          label: `${formatShortDate(`${row.month}-01`)} · انتقال (حرکت حساب)`,
          value: formatMinor(row.amount_minor),
        })),
      ]
    : [{ label: 'در این بازه جریان نقدی ثبت نشده', value: formatMinor(cashFlow.months.reduce((sum, row) => sum + row.net_minor, 0)) }];

  grid.append(
    el('article', { class: 'card' }, [
      el('h3', { class: 'chart-card__title', text: 'جریان نقدی' }),
      reportRows(cfRows),
      el('p', { class: 'report__note', text: cashFlow.note }),
    ]),
  );

  const breakdownRows = breakdown.items.length
    ? breakdown.items.map((row) => ({
        label: `${label(row.type)} · ${row.category} (${formatCount(row.transaction_count)})`,
        value: formatMinor(row.amount_minor),
      }))
    : [{ label: 'در این بازه دسته‌بندی‌ای وجود ندارد', value: formatMinor(breakdown.items.reduce((sum, row) => sum + row.amount_minor, 0)) }];

  grid.append(
    el('article', { class: 'card' }, [
      el('h3', { class: 'chart-card__title', text: 'تفکیک درآمد و هزینه' }),
      reportRows(breakdownRows),
    ]),
  );

  const outstandingRows = [
    { label: 'مطالبات از مشتریان', value: formatMinor(outstanding.receivables_minor), total: true },
    { label: 'بدهی به تأمین‌کنندگان', value: formatMinor(outstanding.payables_minor), total: true },
    ...(outstanding.by_party.length
      ? outstanding.by_party.map((row) => ({
          label: `${row.party_name} (${label(row.party_kind)})`,
          value: formatMinor(row.outstanding_minor),
        }))
      : [{ label: 'مانده‌ای برای طرف حساب‌ها ثبت نشده', value: formatMinor(outstanding.payables_minor) }]),
  ];

  grid.append(
    el('article', { class: 'card' }, [
      el('h3', { class: 'chart-card__title', text: 'مانده‌های باز' }),
      reportRows(outstandingRows),
    ]),
  );

  container.append(grid);
}

export function reportsIsEmpty(payload) {
  return (
    payload.profitAndLoss.income.length === 0 &&
    payload.profitAndLoss.expenses.length === 0 &&
    payload.cashFlow.months.length === 0 &&
    payload.breakdown.items.length === 0 &&
    payload.outstanding.by_party.length === 0
  );
}
