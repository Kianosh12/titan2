-- 001_init.sql — accounting schema.
-- Every monetary column is INTEGER minor units (see docs/recon-and-model.md, D1).
-- Direction is carried by transaction type and by signed leg amounts, never by negative magnitudes.

PRAGMA foreign_keys = ON;

-- Currency and other configuration. One row per key; value is JSON.
CREATE TABLE settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- Accounts: no authoritative balance column. Balance is derived from legs (D5).
CREATE TABLE accounts (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  name                 TEXT    NOT NULL,
  kind                 TEXT    NOT NULL CHECK (kind IN ('bank','cash')),
  currency_code        TEXT    NOT NULL,
  currency_scale       INTEGER NOT NULL CHECK (currency_scale BETWEEN 0 AND 4),
  opening_balance_minor INTEGER NOT NULL DEFAULT 0,
  status               TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  is_demo              INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0,1)),
  created_at           TEXT    NOT NULL,
  updated_at           TEXT    NOT NULL
);
CREATE INDEX idx_accounts_demo ON accounts(is_demo, status);

CREATE TABLE categories (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL,
  type       TEXT    NOT NULL CHECK (type IN ('income','expense')),
  status     TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  is_demo    INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0,1)),
  created_at TEXT    NOT NULL,
  updated_at TEXT    NOT NULL,
  UNIQUE (name, type)
);
CREATE INDEX idx_categories_type ON categories(type, status, is_demo);

CREATE TABLE parties (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL,
  kind       TEXT    NOT NULL CHECK (kind IN ('customer','supplier')),
  status     TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  is_demo    INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0,1)),
  created_at TEXT    NOT NULL,
  updated_at TEXT    NOT NULL
);
CREATE INDEX idx_parties_kind ON parties(kind, status, is_demo);

-- Closed transaction-type enum (D3). Magnitude is positive; direction comes from type + legs.
CREATE TABLE transactions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  type         TEXT    NOT NULL CHECK (type IN ('income','expense','transfer')),
  occurred_on  TEXT    NOT NULL,
  description  TEXT    NOT NULL DEFAULT '',
  category_id  INTEGER REFERENCES categories(id),
  party_id     INTEGER REFERENCES parties(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  status       TEXT    NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','void')),
  is_demo      INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0,1)),
  created_at   TEXT    NOT NULL,
  updated_at   TEXT    NOT NULL,
  CHECK (type <> 'transfer' OR (category_id IS NULL))
);
CREATE INDEX idx_tx_period  ON transactions(occurred_on, type, status, is_demo);
CREATE INDEX idx_tx_account ON transactions(id, status);

-- Signed legs: negative = money out, positive = money in. A transfer's legs sum to zero (D4).
CREATE TABLE transaction_legs (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  transaction_id INTEGER NOT NULL REFERENCES transactions(id),
  account_id     INTEGER NOT NULL REFERENCES accounts(id),
  amount_minor   INTEGER NOT NULL CHECK (amount_minor <> 0),
  created_at     TEXT    NOT NULL
);
CREATE INDEX idx_legs_account  ON transaction_legs(account_id, transaction_id);
CREATE INDEX idx_legs_tx       ON transaction_legs(transaction_id);

-- One transfer row per transfer transaction; the two legs live in transaction_legs.
CREATE TABLE transfers (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  transaction_id  INTEGER NOT NULL UNIQUE REFERENCES transactions(id),
  from_account_id INTEGER NOT NULL REFERENCES accounts(id),
  to_account_id   INTEGER NOT NULL REFERENCES accounts(id),
  amount_minor    INTEGER NOT NULL CHECK (amount_minor > 0),
  created_at      TEXT    NOT NULL,
  CHECK (from_account_id <> to_account_id)
);

CREATE TABLE invoices (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  number      TEXT    NOT NULL UNIQUE,
  party_id    INTEGER NOT NULL REFERENCES parties(id),
  issue_date  TEXT    NOT NULL,
  due_date    TEXT    NOT NULL,
  total_minor INTEGER NOT NULL CHECK (total_minor > 0),
  status      TEXT    NOT NULL DEFAULT 'unpaid'
                CHECK (status IN ('unpaid','partially_paid','paid','void')),
  is_demo     INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0,1)),
  created_at  TEXT    NOT NULL,
  updated_at  TEXT    NOT NULL,
  CHECK (due_date >= issue_date)
);
CREATE INDEX idx_invoices_party ON invoices(party_id, status, is_demo);

CREATE TABLE invoice_lines (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id   INTEGER NOT NULL REFERENCES invoices(id),
  description  TEXT    NOT NULL DEFAULT '',
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0)
);
CREATE INDEX idx_invoice_lines ON invoice_lines(invoice_id);

-- Duplicate-payment prevention is enforced here, by the database (D7).
CREATE TABLE payments (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id      INTEGER NOT NULL REFERENCES invoices(id),
  account_id      INTEGER REFERENCES accounts(id),
  amount_minor    INTEGER NOT NULL CHECK (amount_minor > 0),
  idempotency_key TEXT    NOT NULL CHECK (length(idempotency_key) > 0),
  paid_at         TEXT    NOT NULL,
  created_at      TEXT    NOT NULL,
  UNIQUE (invoice_id, idempotency_key)
);
CREATE INDEX idx_payments_invoice ON payments(invoice_id);

-- Append-only audit trail (D9).
CREATE TABLE audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  entity      TEXT    NOT NULL,
  entity_id   INTEGER NOT NULL,
  action      TEXT    NOT NULL,
  actor       TEXT    NOT NULL DEFAULT 'system',
  detail      TEXT    NOT NULL DEFAULT '{}',
  occurred_at TEXT    NOT NULL
);
CREATE INDEX idx_audit_entity ON audit_log(entity, entity_id, id);

-- Migration bookkeeping, written by src/db/migrate.mjs (not by migrations themselves).
