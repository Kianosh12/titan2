// src/domain/analytics.mjs — every financial metric, chart and report, over ONE predicate.
// Transfers are excluded from revenue/cost by construction: they never appear in INCOME_EXPENSE_SCOPE.
import { listAccounts } from './ledger.mjs';
import { receivablePayableTotals } from './invoices.mjs';

/** Real (non-demo), posted rows only. */
export const REAL_SCOPE = "t.is_demo = 0 AND t.status = 'posted'";

/** The single transfer-exclusion predicate. Every P&L-style query uses this exact string. */
export const INCOME_EXPENSE_SCOPE = `${REAL_SCOPE} AND t.type IN ('income','expense')`;

function range(from, to) {
  const where = [];
  const args = [];
  if (from) {
    where.push('t.occurred_on >= ?');
    args.push(from);
  }
  if (to) {
    where.push('t.occurred_on <= ?');
    args.push(to);
  }
  return { clause: where.length ? ` AND ${where.join(' AND ')}` : '', args };
}

export function cashBalanceMinor(db) {
  return listAccounts(db).reduce((acc, a) => acc + a.balance_minor, 0);
}

export function overview(db, { from, to } = {}) {
  const r = range(from, to);
  const row = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN t.type = 'income'  THEN t.amount_minor ELSE 0 END), 0) AS income_minor,
         COALESCE(SUM(CASE WHEN t.type = 'expense' THEN t.amount_minor ELSE 0 END), 0) AS expense_minor
       FROM transactions t WHERE ${INCOME_EXPENSE_SCOPE}${r.clause}`,
    )
    .get(...r.args);
  const { receivables_minor, payables_minor } = receivablePayableTotals(db);
  return {
    income_minor: row.income_minor,
    expense_minor: row.expense_minor,
    net_profit_minor: row.income_minor - row.expense_minor,
    cash_balance_minor: cashBalanceMinor(db),
    receivables_minor,
    payables_minor,
    period: { from: from ?? null, to: to ?? null },
  };
}

function monthSeries(db, { from, to } = {}) {
  const r = range(from, to);
  return db
    .prepare(
      `SELECT substr(t.occurred_on, 1, 7) AS month,
              COALESCE(SUM(CASE WHEN t.type = 'income'  THEN t.amount_minor ELSE 0 END), 0) AS income_minor,
              COALESCE(SUM(CASE WHEN t.type = 'expense' THEN t.amount_minor ELSE 0 END), 0) AS expense_minor
       FROM transactions t WHERE ${INCOME_EXPENSE_SCOPE}${r.clause}
       GROUP BY month ORDER BY month`,
    )
    .all(...r.args);
}

export function charts(db, { from, to } = {}) {
  const months = monthSeries(db, { from, to });
  const r = range(from, to);

  const expenseDistribution = db
    .prepare(
      `SELECT COALESCE(c.name, 'Uncategorised') AS category, SUM(t.amount_minor) AS amount_minor
       FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
       WHERE ${INCOME_EXPENSE_SCOPE} AND t.type = 'expense'${r.clause}
       GROUP BY category ORDER BY amount_minor DESC`,
    )
    .all(...r.args);

  return {
    incomeVsExpenses: months.map((m) => ({ month: m.month, income_minor: m.income_minor, expense_minor: m.expense_minor })),
    monthlyCashFlow: months.map((m) => ({ month: m.month, net_minor: m.income_minor - m.expense_minor })),
    profitTrend: months.map((m) => ({ month: m.month, net_profit_minor: m.income_minor - m.expense_minor })),
    expenseDistribution: expenseDistribution.map((e) => ({ category: e.category, amount_minor: e.amount_minor })),
  };
}

export function profitAndLoss(db, { from, to } = {}) {
  const r = range(from, to);
  const groups = db
    .prepare(
      `SELECT t.type, COALESCE(c.name, 'Uncategorised') AS category, SUM(t.amount_minor) AS amount_minor
       FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
       WHERE ${INCOME_EXPENSE_SCOPE}${r.clause}
       GROUP BY t.type, category ORDER BY t.type, amount_minor DESC`,
    )
    .all(...r.args);
  const income = groups.filter((g) => g.type === 'income');
  const expenses = groups.filter((g) => g.type === 'expense');
  const total = (rows) => rows.reduce((acc, g) => acc + g.amount_minor, 0);
  return {
    period: { from: from ?? null, to: to ?? null },
    income: income.map((g) => ({ category: g.category, amount_minor: g.amount_minor })),
    expenses: expenses.map((g) => ({ category: g.category, amount_minor: g.amount_minor })),
    total_income_minor: total(income),
    total_expenses_minor: total(expenses),
    net_profit_minor: total(income) - total(expenses),
  };
}

/**
 * Cash flow: revenue and cost lines exclude transfers; transfers are reported separately as
 * account movements so they are visible without inflating income or expense.
 */
export function cashFlow(db, { from, to } = {}) {
  const r = range(from, to);
  const months = db
    .prepare(
      `SELECT substr(t.occurred_on, 1, 7) AS month,
              COALESCE(SUM(CASE WHEN t.type = 'income'   THEN t.amount_minor ELSE 0 END), 0) AS inflow_minor,
              COALESCE(SUM(CASE WHEN t.type = 'expense'  THEN t.amount_minor ELSE 0 END), 0) AS outflow_minor
       FROM transactions t WHERE ${INCOME_EXPENSE_SCOPE}${r.clause}
       GROUP BY month ORDER BY month`,
    )
    .all(...r.args);

  const transfers = db
    .prepare(
      `SELECT substr(t.occurred_on, 1, 7) AS month, SUM(t.amount_minor) AS amount_minor
       FROM transactions t WHERE ${REAL_SCOPE} AND t.type = 'transfer'${r.clause}
       GROUP BY month ORDER BY month`,
    )
    .all(...r.args);

  return {
    period: { from: from ?? null, to: to ?? null },
    months: months.map((m) => ({
      month: m.month,
      inflow_minor: m.inflow_minor,
      outflow_minor: m.outflow_minor,
      net_minor: m.inflow_minor - m.outflow_minor,
    })),
    transfers_as_movements: transfers.map((t) => ({ month: t.month, amount_minor: t.amount_minor })),
    note: 'transfers are account movements and are excluded from inflow/outflow',
  };
}

export function incomeExpenseBreakdown(db, { from, to } = {}) {
  const r = range(from, to);
  return {
    period: { from: from ?? null, to: to ?? null },
    items: db
      .prepare(
        `SELECT t.type, COALESCE(c.name, 'Uncategorised') AS category,
                COUNT(*) AS transaction_count, SUM(t.amount_minor) AS amount_minor
         FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
         WHERE ${INCOME_EXPENSE_SCOPE}${r.clause}
         GROUP BY t.type, category ORDER BY t.type, amount_minor DESC`,
      )
      .all(...r.args),
  };
}

export function outstandingReport(db) {
  const { receivables_minor, payables_minor } = receivablePayableTotals(db);
  return { receivables_minor, payables_minor, by_party: outstandingRows(db) };
}

function outstandingRows(db) {
  return db
    .prepare(
      `SELECT pa.id AS party_id, pa.name AS party_name, pa.kind AS party_kind,
              SUM(i.total_minor) AS invoiced_minor,
              SUM((SELECT COALESCE(SUM(p.amount_minor),0) FROM payments p WHERE p.invoice_id = i.id)) AS paid_minor,
              SUM(i.total_minor - (SELECT COALESCE(SUM(p.amount_minor),0) FROM payments p WHERE p.invoice_id = i.id)) AS outstanding_minor
       FROM invoices i JOIN parties pa ON pa.id = i.party_id
       WHERE i.is_demo = 0 AND i.status <> 'void'
       GROUP BY pa.id, pa.name, pa.kind
       ORDER BY outstanding_minor DESC`,
    )
    .all();
}
