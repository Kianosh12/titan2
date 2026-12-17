/** Test harness: boot the real app on an ephemeral port with an isolated data dir. */
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createApp } from '../src/app.mjs';

export async function startServer(options = {}) {
  const dir = options.dataDir ?? (await mkdtemp(join(tmpdir(), 'auth-service-test-')));
  const logs = [];
  const app = await createApp({
    ...options,
    dataDir: dir,
    logger: (event) => logs.push(JSON.stringify(event)),
  });
  const server = createServer(app.handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    app,
    logs,
    dir,
    usersFile: join(dir, 'users.json'),
    async close() {
      await new Promise((resolve) => server.close(resolve));
      await rm(dir, { recursive: true, force: true });
    },
  };
}

export function postJson(base, path, body, headers = {}) {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
    redirect: 'manual',
  });
}

export function getWithCookie(base, path, cookie, redirect = 'manual') {
  const headers = cookie ? { Cookie: cookie } : {};
  return fetch(`${base}${path}`, { headers, redirect });
}

export function cookiePair(setCookieHeader) {
  if (!setCookieHeader) return null;
  const first = String(setCookieHeader).split(';')[0].trim();
  return first.includes('=') ? first : null;
}

export async function readStore(file) {
  return readFile(file, 'utf8');
}
