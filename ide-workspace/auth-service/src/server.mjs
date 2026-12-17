#!/usr/bin/env node
/**
 * Entry point. Binds loopback only and prints the URL that serves the app, so
 * the workspace dev server / browser tools can open it over http(s).
 *
 *   PORT=4173 node src/server.mjs
 */
import { createServer } from 'node:http';

import { createApp } from './app.mjs';

const port = Number.parseInt(process.env.PORT ?? '4173', 10);
const host = process.env.HOST ?? '127.0.0.1';

const app = await createApp();

const server = createServer((req, res) => {
  app.handler(req, res).catch((error) => {
    process.stderr.write(`unhandled: ${String(error?.message ?? error)}\n`);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'internal_error' }));
    } else {
      res.end();
    }
  });
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    process.stderr.write(`port ${port} is in use; set PORT to another value\n`);
    process.exit(1);
  }
  throw error;
});

server.listen(port, host, () => {
  const actual = server.address().port;
  process.stdout.write(`auth-service listening on http://${host}:${actual}\n`);
  process.stdout.write(`  login      http://${host}:${actual}/login\n`);
  process.stdout.write(`  register   http://${host}:${actual}/register\n`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
