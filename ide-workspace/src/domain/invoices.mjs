// src/domain/invoices.mjs — invoice lifecycle and payment recording.
// Payment settlement is a separate record from income transactions: an invoice is a claim,
// a payment settles part of it, and only explicitly recorded transactions affect P&L.
import { parseMoneyToMinor, sumMinor } from './money.mjs';
import { getCurrency } from './settings.mjs';
import { DomainError, invalid, notFound, conflict } from './errors.mjs';
import { withWriteTx, audit, nowIso } from './ledger.mjs';

function parseAmount(db, amount, field = 'amount') {
  const { scale } = getCurrency(db);
  try {
    return parseMoneyToMinor(amount, scale);
  } catch (err) {
    throw invalid(field, `invalid amount: ${err.message}`, 'INVALID_AMOUNT');
  }
}

const dateOk = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

const PAID_SQL = '(SELECT COALESCE(SUM(p.amount_minor), 0) FROM payments p WHERE p.invoice_id = i.id)';

export function invoiceView(db, id) {
  const row = db
    .prepare(
      `SELECT i.*, (${PAID_SQL}) AS paid_minor,
              i.total_minor - (${PAID_SQL}) AS outstanding_minor,
              pa.name AS party_name, pa.kind AS party_kind
       FROM invoices i JOIN parties pa ON pa.id = i.party_id WHERE i.id = ?`,
    )
    .get(id);
  if (!row) throw notFound('invoice', id);
  row.lines = db.prepare('SELECT id, description, amount_minor FROM invoice_lines WHERE invoice_id = ? ORDER BY id').all(id);
  row.payments = db
    .prepare('SELECT id, amount_minor, idempotency_key, paid_at FROM payments WHERE invoice_id = ? ORDER BY id')
    .all(id);
  return row;
}

function deriveStatus(row) {
  if (row.status === 'void') return 'void';
  if (row.outstanding_minor <= 0) return 'paid';
  if (row.paid_minor > 0) return 'partially_paid';
  return 'unpaid';
}

export function createInvoice(db, input = {}) {
  const { partyId, issueDate, dueDate, lines = [], number } = input;
  if (!Number.isInteger(partyId)) throw invalid('partyId', 'partyId is required');
  const party = db.prepare('SELECT * FROM parties WHERE id = ?').get(partyId);
  if (!party) throw invalid('partyId', 'party does not exist', 'UNKNOWN_PARTY');
  if (!dateOk(issueDate)) throw invalid('issueDate', 'issueDate must be YYYY-MM-DD');
  if (!dateOk(dueDate)) throw invalid('dueDate', 'dueDate must be YYYY-MM-DD');
  if (dueDate < issueDate) throw invalid('dueDate', 'dueDate must not precede issueDate');
  if (!Array.isArray(lines) || lines.length === 0) throw invalid('lines', 'at least one line is required');

  const parsed = lines.map((line, index) => {
    const amount = parseAmount(db, line?.amount, `lines[${index}].amount`);
    if (amount <= 0) throw invalid(`lines[${index}].amount`, 'line amount must be greater than zero', 'INVALID_AMOUNT');
    return { description: String(line?.description ?? ''), amount_minor: amount };
  });
  const total = sumMinor(parsed.map((l) => l.amount_minor));

  const invoiceNumber = number ?? `INV-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

  return withWriteTx(db, () => {
    const ts = nowIso();
    let id;
    try {
      id = Number(
        db
          .prepare(
            `INSERT INTO invoices (number, party_id, issue_date, due_date, total_minor, status, created_at, updated_at)
             VALUES (?,?,?,?,?,'unpaid',?,?)`,
          )
          .run(invoiceNumber, partyId, issueDate, dueDate, total, ts, ts).lastInsertRowid,
      );
    } catch (err) {
      if (/UNIQUE/i.test(err.message)) throw conflict('DUPLICATE_INVOICE_NUMBER', 'invoice number already exists', 'number');
      throw err;
    }
    const insLine = db.prepare('INSERT INTO invoice_lines (invoice_id, description, amount_minor) VALUES (?,?,?)');
    for (const line of parsed) insLine.run(id, line.description, line.amount_minor);
    audit(db, { entity: 'invoice', entityId: id, action: 'create', detail: { partyId, total } });
    return getInvoice(db, id);
  });
}

export function getInvoice(db, id) {
  const row = invoiceView(db, id);
  row.derived_status = deriveStatus(row);
  return row;
}

export function listInvoices(db, { status, partyId } = {}) {
  const args = [];
  let where = 'WHERE i.is_demo = 0';
  if (partyId) {
    where += ' AND i.party_id = ?';
    args.push(partyId);
  }
  const rows = db
    .prepare(
      `SELECT i.id, i.number, i.party_id, i.issue_date, i.due_date, i.total_minor, i.status,
              (${PAID_SQL}) AS paid_minor, i.total_minor - (${PAID_SQL}) AS outstanding_minor,
              pa.name AS party_name
       FROM invoices i JOIN parties pa ON pa.id = i.party_id
       ${where} ORDER BY i.due_date DESC, i.id DESC`,
    )
    .all(...args);
  for (const row of rows) row.derived_status = deriveStatus(row);
  const filtered = status ? rows.filter((r) => r.derived_status === status) : rows;
  return { items: filtered, total: filtered.length };
}

/** Record a settlement. Idempotency is enforced by the database unique constraint. */
export function recordPayment(db, invoiceId, input = {}) {
  const { amount, idempotencyKey, paidAt } = input;
  if (typeof idempotencyKey !== 'string' || idempotencyKey.trim() === '') {
    throw invalid('idempotencyKey', 'idempotencyKey is required to make payment recording retry-safe');
  }
  const invoice = getInvoice(db, invoiceId);
  if (invoice.status === 'void') throw conflict('VOIDED_INVOICE', 'a voided invoice cannot receive payments');

  // Idempotency is checked before any balance rule: a retry of an already-applied payment must be
  // reported as a duplicate, never as an overpayment against the now-reduced balance.
  const existing = db
    .prepare('SELECT id FROM payments WHERE invoice_id = ? AND idempotency_key = ?')
    .get(invoiceId, idempotencyKey.trim());
  if (existing) {
    throw conflict('DUPLICATE_PAYMENT', 'this payment was already recorded (duplicate idempotency key)', 'idempotencyKey');
  }

  const amountMinor = parseAmount(db, amount);
  if (amountMinor <= 0) throw invalid('amount', 'payment must be greater than zero', 'INVALID_AMOUNT');
  if (amountMinor > invoice.outstanding_minor) {
    throw conflict('OVERPAYMENT', `payment exceeds the outstanding balance of ${invoice.outstanding_minor}`, 'amount');
  }

  return withWriteTx(db, () => {
    const ts = nowIso();
    try {
      db.prepare(
        'INSERT INTO payments (invoice_id, amount_minor, idempotency_key, paid_at, created_at) VALUES (?,?,?,?,?)',
      ).run(invoiceId, amountMinor, idempotencyKey.trim(), paidAt && dateOk(paidAt) ? paidAt : ts.slice(0, 10), ts);
    } catch (err) {
      if (/UNIQUE/i.test(err.message)) {
        throw conflict('DUPLICATE_PAYMENT', 'this payment was already recorded (duplicate idempotency key)', 'idempotencyKey');
      }
      throw err;
    }
    const after = invoiceView(db, invoiceId);
    const status = deriveStatus(after);
    db.prepare('UPDATE invoices SET status = ?, updated_at = ? WHERE id = ?').run(status, nowIso(), invoiceId);
    audit(db, { entity: 'invoice', entityId: invoiceId, action: 'payment', detail: { amountMinor, status } });
    return getInvoice(db, invoiceId);
  });
}

export function voidInvoice(db, id) {
  const invoice = getInvoice(db, id);
  if (invoice.status === 'void') return invoice;
  return withWriteTx(db, () => {
    db.prepare("UPDATE invoices SET status='void', updated_at=? WHERE id=?").run(nowIso(), id);
    audit(db, { entity: 'invoice', entityId: id, action: 'void' });
    return getInvoice(db, id);
  });
}

export function outstandingByParty(db) {
  return db
    .prepare(
      `SELECT pa.id AS party_id, pa.name AS party_name, pa.kind AS party_kind,
              SUM(i.total_minor) AS invoiced_minor,
              SUM((${PAID_SQL})) AS paid_minor,
              SUM(i.total_minor - (${PAID_SQL})) AS outstanding_minor
       FROM invoices i JOIN parties pa ON pa.id = i.party_id
       WHERE i.is_demo = 0 AND i.status <> 'void'
       GROUP BY pa.id, pa.name, pa.kind
       HAVING SUM(i.total_minor - (${PAID_SQL})) <> 0
       ORDER BY pa.name`,
    )
    .all();
}

/** Receivables = outstanding on customer invoices; payables = outstanding on supplier invoices. */
export function receivablePayableTotals(db) {
  const rows = outstandingByParty(db);
  const pick = (kind) => rows.filter((r) => r.party_kind === kind).reduce((acc, r) => acc + r.outstanding_minor, 0);
  return { receivables_minor: pick('customer'), payables_minor: pick('supplier') };
}
