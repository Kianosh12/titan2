// scripts/overview-probe.mjs — one process, one database open, one overview read.
// Running it twice proves the metrics live in the file, not in process memory.
import { resolve } from 'node:path';
import { openDb } from '../src/db/migrate.mjs';
import { overview } from '../src/domain/analytics.mjs';

const dbPath = resolve(process.argv[2] ?? 'data/suite-accounting.db');
const db = openDb(dbPath);

const payload = {
  pid: process.pid,
  database: dbPath,
  overview: overview(db),
  rowCounts: {
    transactions: db.prepare('SELECT COUNT(*) AS n FROM transactions').get().n,
    accounts: db.prepare('SELECT COUNT(*) AS n FROM accounts').get().n,
    invoices: db.prepare('SELECT COUNT(*) AS n FROM invoices').get().n,
    payments: db.prepare('SELECT COUNT(*) AS n FROM payments').get().n,
  },
};

db.close();
process.stdout.write(`${JSON.stringify(payload)}\n`);
