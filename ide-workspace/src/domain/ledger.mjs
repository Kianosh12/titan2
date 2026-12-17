// src/domain/ledger.mjs — ledger domain services (no HTTP, no DOM).
// Invariants from docs/recon-and-model.md are enforced here and re-tested in tests/.
import { parseMoneyToMinor, formatMinor, sumMinor } from './money.mjs';
import { getCurrency } from './settings.mjs';
import { DomainError, invalid, notFound, conflict } from './errors.mjs';

export const nowIso = () => new Date().toISOString();
export const TX_TYPES = Object.freeze(['income', 'expense', 'transfer']);

// ---------------------------------------------------------------- transactions (write)

/** Run fn inside a single write transaction; roll back on any throw so no partial money moves. */
export function withWriteTx(db, fn) {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* rollback of an aborted tx is harmless */
    }
    throw err;
  }
}

export function audit(db, { entity, entityId, action, detail = {}, actor = 'system' }) {
  db.prepare(
    'INSERT INTO audit_log (entity, entity_id, action, actor, detail, occurred_at) VALUES (?,?,?,?,?,?)',
  ).run(entity, entityId, action, actor, JSON.stringify(detail), nowIso());
}

function parseAmount(db, amount) {
  const { scale } = getCurrency(db);
  try {
    return parseMoneyToMinor(amount, scale);
  } catch (err) {
    throw invalid('amount', `invalid amount: ${err.message}`, 'INVALID_AMOUNT');
  }
}

function requireDate(value, field = 'occurredOn') {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw invalid(field, `${field} must be an ISO date (YYYY-MM-DD)`);
  }
  return value;
}

// ---------------------------------------------------------------- accounts

export function createAccount(db, { name, kind, openingBalance = 0 } = {}) {
  if (typeof name !== 'string' || name.trim() === '') throw invalid('name', 'name is required');
  if (!['bank', 'cash'].includes(kind)) throw invalid('kind', "kind must be 'bank' or 'cash'");
  const currency = getCurrency(db);
  const opening = parseAmount(db, openingBalance);
  const ts = nowIso();
  const id = Number(
    db
      .prepare(
        `INSERT INTO accounts (name, kind, currency_code, currency_scale, opening_balance_minor, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?)`,
      )
      .run(name.trim(), kind, currency.code, currency.scale, opening, ts, ts).lastInsertRowid,
  );
  audit(db, { entity: 'account', entityId: id, action: 'create', detail: { name, kind, opening } });
  return getAccount(db, id);
}

const BALANCE_SQL = `
  SELECT a.id, a.name, a.kind, a.status, a.currency_code, a.currency_scale,
         a.opening_balance_minor,
         a.opening_balance_minor + COALESCE((
           SELECT SUM(l.amount_minor) FROM transaction_legs l
           JOIN transactions t ON t.id = l.transaction_id
           WHERE l.account_id = a.id AND t.status = 'posted' AND t.is_demo = 0
         ), 0) AS balance_minor
  FROM accounts a`;

export function getAccount(db, id) {
  const row = db.prepare(`${BALANCE_SQL} WHERE a.id = ?`).get(id);
  if (!row) throw notFound('account', id);
  return row;
}

export function listAccounts(db) {
  return db.prepare(`${BALANCE_SQL} WHERE a.is_demo = 0 ORDER BY a.id`).all();
}

export function accountActivity(db, id, { from, to } = {}) {
  getAccount(db, id);
  const clauses = ["l.account_id = ?", "t.status = 'posted'", 't.is_demo = 0'];
  const args = [id];
  if (from) {
    clauses.push('t.occurred_on >= ?');
    args.push(from);
  }
  if (to) {
    clauses.push('t.occurred_on <= ?');
    args.push(to);
  }
  return db
    .prepare(
      `SELECT t.id AS transaction_id, t.type, t.occurred_on, t.description,
              l.amount_minor, t.amount_minor AS transaction_amount_minor
       FROM transaction_legs l
       JOIN transactions t ON t.id = l.transaction_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY t.occurred_on DESC, t.id DESC`,
    )
    .all(...args);
}

// ---------------------------------------------------------------- categories & parties

export function createCategory(db, { name, type } = {}) {
  if (typeof name !== 'string' || name.trim() === '') throw invalid('name', 'name is required');
  if (!['income', 'expense'].includes(type)) throw invalid('type', "type must be 'income' or 'expense'");
  const ts = nowIso();
  let id;
  try {
    id = Number(
      db
        .prepare('INSERT INTO categories (name, type, created_at, updated_at) VALUES (?,?,?,?)')
        .run(name.trim(), type, ts, ts).lastInsertRowid,
    );
  } catch (err) {
    if (/UNIQUE/i.test(err.message)) throw conflict('DUPLICATE_CATEGORY', 'category already exists', 'name');
    throw err;
  }
  audit(db, { entity: 'category', entityId: id, action: 'create', detail: { name, type } });
  return db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
}

export function listCategories(db, { activeOnly = false } = {}) {
  const where = activeOnly ? "WHERE status = 'active' AND is_demo = 0" : 'WHERE is_demo = 0';
  return db.prepare(`SELECT * FROM categories ${where} ORDER BY type, name`).all();
}

export function archiveCategory(db, id) {
  const row = db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
  if (!row) throw notFound('category', id);
  db.prepare("UPDATE categories SET status='archived', updated_at=? WHERE id=?").run(nowIso(), id);
  audit(db, { entity: 'category', entityId: id, action: 'archive' });
  return db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
}

export function createParty(db, { name, kind } = {}) {
  if (typeof name !== 'string' || name.trim() === '') throw invalid('name', 'name is required');
  if (!['customer', 'supplier'].includes(kind)) throw invalid('kind', "kind must be 'customer' or 'supplier'");
  const ts = nowIso();
  const id = Number(
    db
      .prepare('INSERT INTO parties (name, kind, created_at, updated_at) VALUES (?,?,?,?)')
      .run(name.trim(), kind, ts, ts).lastInsertRowid,
  );
  audit(db, { entity: 'party', entityId: id, action: 'create', detail: { name, kind } });
  return db.prepare('SELECT * FROM parties WHERE id = ?').get(id);
}

export function listParties(db, { kind } = {}) {
  const args = [];
  let where = 'WHERE is_demo = 0';
  if (kind) {
    where += ' AND kind = ?';
    args.push(kind);
  }
  return db.prepare(`SELECT * FROM parties ${where} ORDER BY name`).all(...args);
}

// ---------------------------------------------------------------- transactions

function insertLeg(db, transactionId, accountId, amountMinor) {
  db.prepare(
    'INSERT INTO transaction_legs (transaction_id, account_id, amount_minor, created_at) VALUES (?,?,?,?)',
  ).run(transactionId, accountId, amountMinor, nowIso());
}

export function createTransaction(db, input = {}) {
  const { type, occurredOn, description = '', categoryId = null, partyId = null, accountId, amount } = input;
  if (!['income', 'expense'].includes(type)) {
    throw invalid('type', "type must be 'income' or 'expense' (use /transfers for a transfer)");
  }
  requireDate(occurredOn);
  if (!Number.isInteger(accountId)) throw invalid('accountId', 'accountId is required');
  const account = getAccount(db, accountId);
  const amountMinor = parseAmount(db, amount);
  if (amountMinor <= 0) throw invalid('amount', 'amount must be greater than zero', 'INVALID_AMOUNT');

  if (categoryId != null) {
    const cat = db.prepare('SELECT * FROM categories WHERE id = ?').get(categoryId);
    if (!cat) throw invalid('categoryId', 'category does not exist', 'UNKNOWN_CATEGORY');
    if (cat.type !== type) throw invalid('categoryId', `category type ${cat.type} does not match ${type}`);
  }
  if (partyId != null && !db.prepare('SELECT id FROM parties WHERE id = ?').get(partyId)) {
    throw invalid('partyId', 'party does not exist', 'UNKNOWN_PARTY');
  }

  return withWriteTx(db, () => {
    const ts = nowIso();
    const id = Number(
      db
        .prepare(
          `INSERT INTO transactions (type, occurred_on, description, category_id, party_id, amount_minor, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?)`,
        )
        .run(type, occurredOn, String(description), categoryId, partyId, amountMinor, ts, ts).lastInsertRowid,
    );
    insertLeg(db, id, account.id, type === 'income' ? amountMinor : -amountMinor);
    audit(db, {
      entity: 'transaction',
      entityId: id,
      action: 'create',
      detail: { type, amountMinor, accountId: account.id },
    });
    return getTransaction(db, id);
  });
}

export function getTransaction(db, id) {
  const tx = db.prepare('SELECT * FROM transactions WHERE id = ?').get(id);
  if (!tx) throw notFound('transaction', id);
  tx.legs = db.prepare('SELECT * FROM transaction_legs WHERE transaction_id = ? ORDER BY id').all(id);
  const category = tx.category_id
    ? db.prepare('SELECT id, name, type FROM categories WHERE id = ?').get(tx.category_id)
    : null;
  tx.category = category;
  return tx;
}

export function updateTransaction(db, id, patch = {}) {
  const existing = getTransaction(db, id);
  if (existing.status === 'void') {
    throw conflict('VOIDED_RECORD', 'a voided transaction cannot be edited');
  }
  if (existing.type === 'transfer') {
    throw conflict('TRANSFER_IMMUTABLE', 'transfers are reversed, not edited');
  }

  let amountMinor = existing.amount_minor;
  if (patch.amount !== undefined) {
    amountMinor = parseAmount(db, patch.amount);
    if (amountMinor <= 0) throw invalid('amount', 'amount must be greater than zero', 'INVALID_AMOUNT');
  }
  const occurredOn = patch.occurredOn !== undefined ? requireDate(patch.occurredOn) : existing.occurred_on;
  const description = patch.description !== undefined ? String(patch.description) : existing.description;
  const categoryId = patch.categoryId !== undefined ? patch.categoryId : existing.category_id;

  if (categoryId != null) {
    const cat = db.prepare('SELECT * FROM categories WHERE id = ?').get(categoryId);
    if (!cat) throw invalid('categoryId', 'category does not exist', 'UNKNOWN_CATEGORY');
    if (cat.type !== existing.type) throw invalid('categoryId', 'category type does not match transaction type');
  }

  return withWriteTx(db, () => {
    db.prepare(
      'UPDATE transactions SET occurred_on=?, description=?, category_id=?, amount_minor=?, updated_at=? WHERE id=?',
    ).run(occurredOn, description, categoryId, amountMinor, nowIso(), id);
    const leg = db.prepare('SELECT * FROM transaction_legs WHERE transaction_id = ?').get(id);
    const signed = existing.type === 'income' ? amountMinor : -amountMinor;
    db.prepare('UPDATE transaction_legs SET amount_minor = ? WHERE id = ?').run(signed, leg.id);
    audit(db, { entity: 'transaction', entityId: id, action: 'update', detail: { from: existing.amount_minor, to: amountMinor } });
    return getTransaction(db, id);
  });
}

/** Void, never delete: the row, its legs and its audit trail survive. */
export function voidTransaction(db, id) {
  const existing = getTransaction(db, id);
  if (existing.status === 'void') return existing;
  return withWriteTx(db, () => {
    db.prepare("UPDATE transactions SET status='void', updated_at=? WHERE id=?").run(nowIso(), id);
    audit(db, { entity: 'transaction', entityId: id, action: 'void', detail: { type: existing.type } });
    return getTransaction(db, id);
  });
}

export function listTransactions(db, filters = {}) {
  const { search, type, status, categoryId, accountId, from, to, sort = 'date_desc', limit = 50, offset = 0 } = filters;
  const where = ['t.is_demo = 0'];
  const args = [];
  if (search) {
    where.push('(t.description LIKE ? OR CAST(t.amount_minor AS TEXT) LIKE ?)');
    args.push(`%${search}%`, `%${search}%`);
  }
  if (type) {
    where.push('t.type = ?');
    args.push(type);
  }
  if (status) {
    where.push('t.status = ?');
    args.push(status);
  }
  if (categoryId) {
    where.push('t.category_id = ?');
    args.push(categoryId);
  }
  if (accountId) {
    where.push('EXISTS (SELECT 1 FROM transaction_legs l WHERE l.transaction_id = t.id AND l.account_id = ?)');
    args.push(accountId);
  }
  if (from) {
    where.push('t.occurred_on >= ?');
    args.push(from);
  }
  if (to) {
    where.push('t.occurred_on <= ?');
    args.push(to);
  }
  const order =
    sort === 'amount_desc'
      ? 't.amount_minor DESC, t.id DESC'
      : sort === 'amount_asc'
        ? 't.amount_minor ASC, t.id ASC'
        : sort === 'date_asc'
          ? 't.occurred_on ASC, t.id ASC'
          : 't.occurred_on DESC, t.id DESC';

  const clause = where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS n FROM transactions t WHERE ${clause}`).get(...args).n;
  const rows = db
    .prepare(
      `SELECT t.*, c.name AS category_name, a.id AS account_id, a.name AS account_name
       FROM transactions t
       LEFT JOIN categories c ON c.id = t.category_id
       LEFT JOIN transaction_legs l ON l.transaction_id = t.id
       LEFT JOIN accounts a ON a.id = l.account_id
       WHERE ${clause}
       ORDER BY ${order}
       LIMIT ? OFFSET ?`,
    )
    .all(...args, Number(limit), Number(offset));
  return { items: rows, total, limit: Number(limit), offset: Number(offset) };
}

// ---------------------------------------------------------------- transfers

export function createTransfer(db, input = {}) {
  const { fromAccountId, toAccountId, amount, occurredOn, description = '' } = input;
  if (!Number.isInteger(fromAccountId)) throw invalid('fromAccountId', 'fromAccountId is required');
  if (!Number.isInteger(toAccountId)) throw invalid('toAccountId', 'toAccountId is required');
  if (fromAccountId === toAccountId) throw invalid('toAccountId', 'source and destination must differ');
  requireDate(occurredOn);

  const from = getAccount(db, fromAccountId);
  const to = getAccount(db, toAccountId);
  const amountMinor = parseAmount(db, amount);
  if (amountMinor <= 0) throw invalid('amount', 'amount must be greater than zero', 'INVALID_AMOUNT');
  if (from.balance_minor < amountMinor) {
    throw conflict('INSUFFICIENT_FUNDS', 'source account has insufficient funds', 'amount');
  }

  return withWriteTx(db, () => {
    const ts = nowIso();
    const txId = Number(
      db
        .prepare(
          `INSERT INTO transactions (type, occurred_on, description, amount_minor, created_at, updated_at)
           VALUES ('transfer',?,?,?,?,?)`,
        )
        .run(occurredOn, String(description), amountMinor, ts, ts).lastInsertRowid,
    );
    db.prepare(
      'INSERT INTO transfers (transaction_id, from_account_id, to_account_id, amount_minor, created_at) VALUES (?,?,?,?,?)',
    ).run(txId, fromAccountId, toAccountId, amountMinor, ts);
    insertLeg(db, txId, fromAccountId, -amountMinor);
    insertLeg(db, txId, toAccountId, amountMinor);
    const legs = db.prepare('SELECT amount_minor FROM transaction_legs WHERE transaction_id = ?').all(txId);
    if (sumMinor(legs.map((l) => l.amount_minor)) !== 0) {
      throw conflict('UNBALANCED_TRANSFER', 'transfer legs do not net to zero');
    }
    audit(db, {
      entity: 'transaction',
      entityId: txId,
      action: 'transfer',
      detail: { fromAccountId, toAccountId, amountMinor },
    });
    return getTransaction(db, txId);
  });
}

// ---------------------------------------------------------------- totals

/** Income/expense totals for the real (non-demo) scope, transfers structurally excluded. */
export function totals(db, { from, to } = {}) {
  const where = ["status = 'posted'", 'is_demo = 0', "type IN ('income','expense')"];
  const args = [];
  if (from) {
    where.push('occurred_on >= ?');
    args.push(from);
  }
  if (to) {
    where.push('occurred_on <= ?');
    args.push(to);
  }
  const row = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN type = 'income' THEN amount_minor ELSE 0 END), 0) AS income_minor,
         COALESCE(SUM(CASE WHEN type = 'expense' THEN amount_minor ELSE 0 END), 0) AS expense_minor
       FROM transactions WHERE ${where.join(' AND ')}`,
    )
    .get(...args);
  return {
    income_minor: row.income_minor,
    expense_minor: row.expense_minor,
    net_minor: row.income_minor - row.expense_minor,
  };
}

/** Enumerated, user-facing operations. There is deliberately no delete operation. */
export const OPERATIONS = Object.freeze([
  'account.create', 'account.list', 'account.activity',
  'category.create', 'category.list', 'category.archive',
  'party.create', 'party.list',
  'transaction.create', 'transaction.read', 'transaction.list', 'transaction.update', 'transaction.void',
  'transfer.create',
  'totals.read',
]);
