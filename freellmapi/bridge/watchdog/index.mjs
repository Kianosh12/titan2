#!/usr/bin/env node
/**
 * Storm always-on watchdog.
 *
 * One process watches the Worker, the FreePi CLI (tmux session) and the bridge,
 * restarts only what is broken, and serves its state to the Storm panel over
 * 127.0.0.1 so the panel never has to read host files.
 *
 *   node watchdog/index.mjs
 *
 * Env (all optional) — see defaultConfig() in runtime.mjs. The usual ones:
 *   STORM_WORKSPACE_ROOT, STORM_WORKER_DIR, STORM_BRIDGE_DIR,
 *   STORM_WATCHDOG_INTERVAL_MS, STORM_WATCHDOG_PORT, STORM_MAX_ATTEMPTS,
 *   STORM_STATE_DIR, STORM_HOST.
 */
import { createServer } from 'node:http';
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createWatchdog, DEFAULT_POLICY } from './core.mjs';
import { createRuntime, defaultConfig } from './runtime.mjs';
import { createRedactor, errorText } from './util.mjs';

const INTERVAL_MIN_MS = 5_000;

/**
 * The supervised service set for one gateway mode, in a fixed order and with
 * no duplicates. Local mode supervises the Worker, the FreePi CLI and the
 * bridge; remote mode (the Worker runs on the deployed gateway) supervises the
 * bridge and, only when asked, the CLI. Requirements and dependents follow the
 * selected set: a remote bridge has no local Worker to demand, and dependents
 * of a service that is not supervised are dropped.
 */
export function selectServices(config) {
  const services = [];
  if (config.superviseWorker) services.push({ name: 'worker', label: 'Worker' });
  if (config.superviseCli) services.push({ name: 'cli', label: 'FreePi CLI' });
  services.push({ name: 'bridge', label: 'Bridge' });
  const selected = new Set(services.map((service) => service.name));
  return {
    services,
    requires: selected.has('worker') ? { bridge: ['worker'] } : {},
    dependents: selected.has('cli') ? { cli: ['bridge'] } : {},
  };
}

export async function startWatchdog(env = process.env) {
  const config = defaultConfig(env);
  const intervalMs = Math.max(Number(env.STORM_WATCHDOG_INTERVAL_MS ?? DEFAULT_POLICY.intervalMs) || DEFAULT_POLICY.intervalMs, INTERVAL_MIN_MS);
  const port = Number(env.STORM_WATCHDOG_PORT ?? 8791);
  const host = env.STORM_WATCHDOG_HOST ?? '127.0.0.1';
  const maxAttempts = Math.max(Number(env.STORM_MAX_ATTEMPTS ?? DEFAULT_POLICY.maxAttempts) || DEFAULT_POLICY.maxAttempts, 1);
  const baseDelayMs = Number(env.STORM_BASE_DELAY_MS ?? DEFAULT_POLICY.baseDelayMs) || DEFAULT_POLICY.baseDelayMs;
  const maxDelayMs = Number(env.STORM_MAX_DELAY_MS ?? DEFAULT_POLICY.maxDelayMs) || DEFAULT_POLICY.maxDelayMs;

  await mkdir(config.stateDir, { recursive: true });
  const runtime = createRuntime(config);
  const logPath = join(config.stateDir, 'watchdog.log.jsonl');
  const lockPath = join(config.stateDir, 'watchdog.pid');

  const lock = await readPidFile(lockPath);
  if (lock && pidAlive(lock)) {
    throw new Error(`another watchdog is already running (pid ${lock}); refusing to start a duplicate`);
  }
  await writeFile(lockPath, JSON.stringify({ pid: process.pid, started: new Date().toISOString() }));

  const secretValues = [
    env.FREEPI_BRIDGE_TOKEN,
    env.UNIFIED_API_KEY,
    env.API_KEY,
    env.CLOUDFLARE_API_TOKEN,
  ];
  const redact = createRedactor(secretValues);

  const { services, requires, dependents } = selectServices(config);

  const watchdog = createWatchdog({
    services,
    probes: runtime.probes,
    recover: runtime.recover,
    requires,
    dependents,
    workspaceRoot: config.workspaceRoot,
    host: config.host,
    redact,
    policy: { intervalMs, maxAttempts, baseDelayMs, maxDelayMs },
    onLog(entry) {
      appendFile(logPath, `${JSON.stringify(entry)}\n`).catch(() => {});
      const line = `[watchdog] ${entry.ts} ${entry.level} ${entry.service} ${entry.event} ${entry.message}`;
      if (entry.level === 'error') console.error(line);
      else console.log(line);
    },
  });

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', `http://${host}:${port}`);
    const json = (status, body) => {
      const payload = JSON.stringify(body);
      response.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'content-length': Buffer.byteLength(payload),
      });
      response.end(payload);
    };
    if (request.method !== 'GET') return json(405, { error: { message: 'method not allowed', type: 'method_not_allowed' } });
    try {
      if (url.pathname === '/healthz') return json(200, { ok: true, pid: process.pid });
      if (url.pathname === '/status') return json(200, watchdog.snapshot());
      if (url.pathname === '/logs') {
        const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 100) || 100, 1), 500);
        return json(200, { object: 'list', data: watchdog.snapshot().log.slice(-limit) });
      }
      return json(404, { error: { message: 'not found', type: 'not_found' } });
    } catch (err) {
      return json(500, { error: { message: redact(errorText(err)), type: 'watchdog_error' } });
    }
  });

  await new Promise((resolve) => server.listen(port, host, resolve));

  let timer = null;
  let stopping = false;
  const runOnce = () => {
    if (stopping) return;
    watchdog.tick().catch((err) => console.error(`[watchdog] tick failed: ${redact(errorText(err))}`));
  };
  runOnce();
  timer = setInterval(runOnce, intervalMs);
  timer.unref?.();

  const stop = async () => {
    if (stopping) return;
    stopping = true;
    if (timer) clearInterval(timer);
    await new Promise((resolve) => server.close(resolve));
    try {
      const current = await readPidFile(lockPath);
      if (current === process.pid) await rename(lockPath, `${lockPath}.stopped`);
    } catch {
      /* lock cleanup is best effort */
    }
  };

  return { watchdog, server, config, intervalMs, stop, port, host };
}

async function readPidFile(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))?.pid ?? null;
  } catch {
    return null;
  }
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

const isMain = process.argv[1] && import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const handle = await startWatchdog();
  const shutdown = async (signal) => {
    console.log(`[watchdog] received ${signal}; shutting down`);
    await handle.stop();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  console.log(`[watchdog] listening on http://${handle.host}:${handle.port} every ${handle.intervalMs}ms`);
}
