// charts.js — four inline SVG charts built only from the series the API returned.
// Every chart carries: a title, a text summary of the same numbers, and a <desc> so a
// screen reader receives the data without the geometry. Time flows right → left (RTL).

import { el } from './state.js';
import { formatMinor, formatMonth, formatCount } from './format.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const VIEW_WIDTH = 320;
const VIEW_HEIGHT = 180;
const PAD = { block: 16, inline: 10, axis: 26 };

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null) continue;
    node.setAttribute(key, String(value));
  }
  return node;
}

function extent(values) {
  const finite = values.filter((value) => Number.isFinite(value));
  const max = finite.length ? Math.max(...finite) : 0;
  const min = finite.length ? Math.min(...finite) : 0;
  const high = Math.max(max, 0);
  const low = Math.min(min, 0);
  if (high === low) return { low: 0, high: high === 0 ? 1 : high };
  return { low, high };
}

function yScale(value, { low, high }) {
  const usable = VIEW_HEIGHT - PAD.block * 2 - PAD.axis;
  const ratio = (value - low) / (high - low);
  return PAD.block + usable * (1 - ratio);
}

function zeroLine(domain) {
  return yScale(0, domain);
}

function rtlSlot(index, count) {
  const usable = VIEW_WIDTH - PAD.inline * 2;
  const slot = usable / Math.max(count, 1);
  // index 0 is the newest month and sits at the right edge.
  const inlineStart = VIEW_WIDTH - PAD.inline - (index + 1) * slot;
  return { slot, inlineStart };
}

function gridLines(domain) {
  const group = svgEl('g', { class: 'chart-grid' });
  for (const fraction of [0, 0.5, 1]) {
    const value = domain.low + (domain.high - domain.low) * fraction;
    const y = yScale(value, domain);
    group.append(
      svgEl('line', {
        x1: PAD.inline,
        x2: VIEW_WIDTH - PAD.inline,
        y1: y,
        y2: y,
        stroke: 'var(--color-line)',
        'stroke-width': 1,
        'stroke-dasharray': fraction === 0 ? 'none' : '3 3',
      }),
    );
  }
  return group;
}

function monthLabels(months) {
  const group = svgEl('g', { class: 'chart-axis' });
  months.forEach((month, index) => {
    const { slot, inlineStart } = rtlSlot(index, months.length);
    const text = svgEl('text', {
      x: inlineStart + slot / 2,
      y: VIEW_HEIGHT - 6,
      'text-anchor': 'middle',
      'font-size': 9,
      fill: 'var(--color-ink-faint)',
      'font-family': 'var(--font-family-base)',
    });
    text.textContent = formatMonth(month);
    group.append(text);
  });
  return group;
}

function frame({ titleId, descId, title, desc }) {
  const svg = svgEl('svg', {
    class: 'chart-card__svg',
    viewBox: `0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`,
    role: 'img',
    'aria-labelledby': `${titleId} ${descId}`,
    preserveAspectRatio: 'xMidYMid meet',
  });
  svg.append(svgEl('title', { id: titleId }));
  svg.lastChild.textContent = title;
  svg.append(svgEl('desc', { id: descId }));
  svg.lastChild.textContent = desc;
  return svg;
}

function shell({ cardTitle, cardMeta, summary, legend, svg, summaryId }) {
  const head = el('div', { class: 'chart-card__head' }, [
    el('h3', { class: 'chart-card__title', text: cardTitle }),
    cardMeta ? el('span', { class: 'chart-card__meta', text: cardMeta }) : null,
  ]);
  const body = el('figure', { class: 'chart-card' }, [head, svg]);
  if (legend) {
    const list = el('ul', { class: 'chart-legend' });
    for (const item of legend) {
      list.append(
        el('li', {}, [
          el('span', { class: 'chart-legend__swatch', style: `background: ${item.color}` }),
          item.label,
        ]),
      );
    }
    body.append(list);
  }
  body.append(el('p', { class: 'chart-card__summary', id: summaryId, text: summary }));
  return body;
}

/** Chart 1 — income vs expenses, grouped bars per month. */
export function incomeVsExpensesChart(series, idPrefix = 'ive') {
  const rows = series.map((row) => ({
    month: row.month,
    income: row.income_minor,
    expense: row.expense_minor,
  }));
  const domain = extent(rows.flatMap((row) => [row.income, row.expense]));
  const svg = frame({
    titleId: `${idPrefix}-title`,
    descId: `${idPrefix}-desc`,
    title: 'درآمد و هزینه در هر ماه',
    desc: rows.map((row) => `${formatMonth(row.month)}: درآمد ${formatMinor(row.income)}، هزینه ${formatMinor(row.expense)}`).join('؛ '),
  });
  svg.append(gridLines(domain));
  rows.forEach((row, index) => {
    const { slot, inlineStart } = rtlSlot(index, rows.length);
    const barWidth = Math.max(slot / 3, 4);
    const zero = zeroLine(domain);
    const incomeTop = yScale(row.income, domain);
    const expenseTop = yScale(row.expense, domain);
    svg.append(
      svgEl('rect', {
        x: inlineStart + slot - barWidth - 1,
        y: incomeTop,
        width: barWidth,
        height: Math.max(zero - incomeTop, 1),
        rx: 2,
        fill: 'var(--color-accent)',
      }),
    );
    svg.append(
      svgEl('rect', {
        x: inlineStart + 1,
        y: expenseTop,
        width: barWidth,
        height: Math.max(zero - expenseTop, 1),
        rx: 2,
        fill: 'var(--color-negative)',
      }),
    );
  });
  svg.append(monthLabels(rows.map((row) => row.month)));

  const summary =
    rows.length === 0
      ? 'بدون داده'
      : `در ${formatCount(rows.length)} ماه: ` +
        rows.map((row) => `${formatMonth(row.month)} درآمد ${formatMinor(row.income)} و هزینه ${formatMinor(row.expense)}`).join('، ');

  return shell({
    cardTitle: 'درآمد در برابر هزینه',
    cardMeta: 'ماهانه',
    legend: [
      { color: 'var(--color-accent)', label: 'درآمد' },
      { color: 'var(--color-negative)', label: 'هزینه' },
    ],
    svg,
    summary,
    summaryId: `${idPrefix}-summary`,
  });
}

/** Chart 2 — monthly net cash flow, signed bars around the zero line. */
export function monthlyCashFlowChart(series, idPrefix = 'mcf') {
  const rows = series.map((row) => ({ month: row.month, net: row.net_minor }));
  const domain = extent(rows.map((row) => row.net));
  const svg = frame({
    titleId: `${idPrefix}-title`,
    descId: `${idPrefix}-desc`,
    title: 'جریان نقدی خالص ماهانه',
    desc: rows.map((row) => `${formatMonth(row.month)}: خالص ${formatMinor(row.net)}`).join('؛ '),
  });
  svg.append(gridLines(domain));
  const zero = zeroLine(domain);
  rows.forEach((row, index) => {
    const { slot, inlineStart } = rtlSlot(index, rows.length);
    const barWidth = Math.max(slot / 2.2, 5);
    const top = yScale(row.net, domain);
    svg.append(
      svgEl('rect', {
        x: inlineStart + (slot - barWidth) / 2,
        y: Math.min(top, zero),
        width: barWidth,
        height: Math.max(Math.abs(top - zero), 2),
        rx: 3,
        fill: row.net >= 0 ? 'var(--color-positive)' : 'var(--color-negative)',
      }),
    );
  });
  svg.append(monthLabels(rows.map((row) => row.month)));

  const total = rows.reduce((sum, row) => sum + row.net, 0);
  const summary =
    rows.length === 0
      ? 'بدون داده'
      : `جمع خالص دوره ${formatMinor(total)}. ` +
        rows.map((row) => `${formatMonth(row.month)}: ${formatMinor(row.net, { sign: 'auto' })}`).join('، ');

  return shell({
    cardTitle: 'جریان نقدی ماهانه',
    cardMeta: 'خالص',
    svg,
    summary,
    summaryId: `${idPrefix}-summary`,
  });
}

/** Chart 3 — profit trend line. */
export function profitTrendChart(series, idPrefix = 'ptr') {
  const rows = series.map((row) => ({ month: row.month, profit: row.net_profit_minor }));
  const domain = extent(rows.map((row) => row.profit));
  const svg = frame({
    titleId: `${idPrefix}-title`,
    descId: `${idPrefix}-desc`,
    title: 'روند سود',
    desc: rows.map((row) => `${formatMonth(row.month)}: سود ${formatMinor(row.profit)}`).join('؛ '),
  });
  svg.append(gridLines(domain));

  const points = rows.map((row, index) => {
    const { slot, inlineStart } = rtlSlot(index, rows.length);
    return { x: inlineStart + slot / 2, y: yScale(row.profit, domain) };
  });

  if (points.length > 1) {
    svg.append(
      svgEl('polyline', {
        points: points.map((point) => `${point.x},${point.y}`).join(' '),
        fill: 'none',
        stroke: 'var(--color-accent)',
        'stroke-width': 2,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      }),
    );
  }
  for (const point of points) {
    svg.append(svgEl('circle', { cx: point.x, cy: point.y, r: 3, fill: 'var(--color-accent-ink)' }));
  }
  svg.append(monthLabels(rows.map((row) => row.month)));

  const summary =
    rows.length === 0
      ? 'بدون داده'
      : rows.map((row) => `${formatMonth(row.month)} سود ${formatMinor(row.profit)}`).join('، ');

  return shell({
    cardTitle: 'روند سود',
    cardMeta: 'خالص ماهانه',
    svg,
    summary,
    summaryId: `${idPrefix}-summary`,
  });
}

/** Chart 4 — expense distribution by category, horizontal bars (right-aligned labels). */
export function expenseDistributionChart(items, idPrefix = 'edist') {
  const rows = items.map((item) => ({ category: item.category, amount: item.amount_minor }));
  const total = rows.reduce((sum, row) => sum + row.amount, 0);
  const rowHeight = 22;
  const height = Math.max(rows.length * rowHeight + PAD.block, 80);
  const labelInline = 92;

  const svg = svgEl('svg', {
    class: 'chart-card__svg',
    viewBox: `0 0 ${VIEW_WIDTH} ${height}`,
    role: 'img',
    'aria-labelledby': `${idPrefix}-title ${idPrefix}-desc`,
    preserveAspectRatio: 'xMidYMid meet',
  });
  const title = svgEl('title', { id: `${idPrefix}-title` });
  title.textContent = 'توزیع هزینه بر پایه دسته‌بندی';
  const desc = svgEl('desc', { id: `${idPrefix}-desc` });
  desc.textContent = rows
    .map((row) => `${row.category}: ${formatMinor(row.amount)}`)
    .join('؛ ');
  svg.append(title, desc);

  rows.forEach((row, index) => {
    const y = PAD.block / 2 + index * rowHeight;
    const trackInline = VIEW_WIDTH - labelInline - PAD.inline;
    const ratio = total > 0 ? row.amount / total : 0;
    const label = svgEl('text', {
      x: VIEW_WIDTH - PAD.inline,
      y: y + 12,
      'text-anchor': 'end',
      'font-size': 9,
      fill: 'var(--color-ink-soft)',
      'font-family': 'var(--font-family-base)',
    });
    label.textContent = row.category;
    svg.append(label);
    svg.append(
      svgEl('rect', {
        x: VIEW_WIDTH - labelInline - trackInline,
        y: y + 4,
        width: trackInline,
        height: 10,
        rx: 4,
        fill: 'var(--color-surface-sunken)',
      }),
    );
    svg.append(
      svgEl('rect', {
        x: VIEW_WIDTH - labelInline - trackInline * ratio,
        y: y + 4,
        width: Math.max(trackInline * ratio, 1),
        height: 10,
        rx: 4,
        fill: 'var(--color-accent)',
      }),
    );
  });

  const summary =
    rows.length === 0
      ? 'بدون داده'
      : `جمع هزینه ${formatMinor(total)}؛ ` +
        rows.map((row) => `${row.category} ${formatMinor(row.amount)}`).join('، ');

  return shell({
    cardTitle: 'توزیع هزینه',
    cardMeta: 'بر پایه دسته‌بندی',
    svg,
    summary,
    summaryId: `${idPrefix}-summary`,
  });
}
