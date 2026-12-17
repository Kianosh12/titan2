// scripts/http-probe.mjs — boot the real HTTP server on a given port, ask /api/overview,
// shut the server down. Two runs are two independent processes over the same database file.
import { resolve } from 'node:path';
import { startServer } from '../src/api/server.mjs';

const dbPath = resolve(process.argv[2] ?? 'data/suite-accounting.db');
const port = Number(process.argv[3] ?? 0);

const { server, db, url } = await startServer({ dbPath, port });

const response = await fetch(`${url}/api/overview`);
const overview = await response.json();

process.stdout.write(
  `${JSON.stringify({
    pid: process.pid,
    url,
    status: response.status,
    overview,
    rowCounts: {
      transactions: db.prepare('SELECT COUNT(*) AS n FROM transactions').get().n,
      accounts: db.prepare('SELECT COUNT(*) AS n FROM accounts').get().n,
    },
  })}\n`,
);

await new Promise((done) => server.close(done));
db.close();
