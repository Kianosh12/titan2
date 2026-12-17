/**
 * Live Preview — dev-server manager for the workspace (bridge side).
 *
 * This is not a new engine: it is a thin supervisor ON TOP of the existing
 * Terminal Engine (spawns the project's own dev script with child_process,
 * exactly like terminal_exec) and the Browser Engine (diagnostics open the
 * running URL in headless Chromium through browserOps.browser_navigate).
 *
 * One server per workspace directory, a real listening port, a ring-buffer log
 * and a deterministic lifecycle: installing -> starting -> ready | error ->
 * stopped. Nothing is simulated; when a command fails the log and the exit code
 * are returned as-is. The registry survives a bridge restart through a private
 * state file and is re-verified against the real ports on boot (see below).
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { WORKSPACE_ROOT } from './fs-ops.mjs';
import { browserOps } from './browser-ops.mjs';

const MAX_SERVERS = 3;
const LOG_LINES = 400;
const MAX_LOG_BYTES = 256 * 1024;
const PORT_BASE = 5173;
// Ports the workspace exposes publicly; a dev server on any of these is
// reachable from the user's browser at <page-host>:<port>.
const PUBLIC_PORTS = [5173, 8000, 8080, 8888, 3001, 3002];
const READY_TIMEOUT_MS = 180_000;
// How long a dev server is watched after its port first answers, to tell a real
// start from another process's server answering that port (see boot()).
const BIND_SETTLE_MS = 400;

/** @type {Map<string, ReturnType<typeof createEntry>>} */
const servers = new Map();

function createEntry(key, cwd, port, base = null) {
  return {
    key,
    cwd,
    port,
    base,
    state: 'starting',
    framework: null,
    package_manager: null,
    script: null,
    command: null,
    child: null,
    staticServer: null,
    url: null,
    pid: null,
    restored: false,
    logs: [],
    logSeq: 0,
    logBytes: 0,
    startedAt: Date.now(),
    readyAt: null,
    exitCode: null,
    signal: null,
    error: null,
    lastUsedAt: Date.now(),
  };
}

function inside(root, rel) {
  // Request paths arrive URL-encoded with a leading slash ('/index.html');
  // treat them as relative to the previewed project, never as host paths.
  const clean = String(rel ?? '.').replace(/^[/\\]+/, '');
  const target = path.resolve(root, clean || '.');
  const normalizedRoot = path.resolve(root);
  if (target !== normalizedRoot && !target.startsWith(normalizedRoot + path.sep)) {
    throw Object.assign(new Error(`'${rel}' is outside the workspace`), { code: 'invalid_args' });
  }
  return target;
}

function pushLog(entry, stream, text) {
  for (const raw of String(text).split(/\r?\n/)) {
    if (raw === '' && stream === 'system') continue;
    entry.logSeq += 1;
    entry.logBytes += raw.length;
    entry.logs.push({ seq: entry.logSeq, at: Date.now(), stream, text: raw });
  }
  while (entry.logs.length > LOG_LINES || entry.logBytes > MAX_LOG_BYTES) {
    const dropped = entry.logs.shift();
    if (!dropped) break;
    entry.logBytes -= dropped.text.length;
  }
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

async function exists(p) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

async function detectProject(cwd) {
  const pkg = (await readJson(path.join(cwd, 'package.json'))) ?? null;
  const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) };
  const has = (name) => Object.prototype.hasOwnProperty.call(deps, name);
  let framework = 'static-html';
  if (has('next')) framework = 'next';
  else if (has('nuxt') || has('nuxt3')) framework = 'nuxt';
  else if (has('@angular/core')) framework = 'angular';
  else if (has('@sveltejs/kit')) framework = 'sveltekit';
  else if (has('svelte')) framework = 'svelte';
  else if (has('astro')) framework = 'astro';
  else if (has('vue')) framework = 'vue';
  else if (has('react') && has('vite')) framework = 'react-vite';
  else if (has('vite')) framework = 'vite';
  else if (has('react')) framework = 'react';
  else if (pkg) framework = 'node';

  let packageManager = 'npm';
  if (await exists(path.join(cwd, 'pnpm-lock.yaml'))) packageManager = 'pnpm';
  else if (await exists(path.join(cwd, 'yarn.lock'))) packageManager = 'yarn';
  else if (await exists(path.join(cwd, 'bun.lockb'))) packageManager = 'bun';

  const scripts = pkg?.scripts ?? {};
  const script = ['dev', 'start', 'serve', 'preview'].find((name) => typeof scripts[name] === 'string') ?? null;

  return {
    framework,
    packageManager,
    script,
    hasPackageJson: !!pkg,
  };
}

/** Extra argv that pins host+port per framework (the dev script stays untouched). */
function portArgs(framework, port, basePath) {
  const viteBase = typeof basePath === 'string' && basePath.startsWith('/') && basePath.endsWith('/') ? ['--base', basePath] : [];
  switch (framework) {
    case 'next':
      return ['-p', String(port), '-H', '0.0.0.0'];
    case 'angular':
      return ['--port', String(port), '--host', '0.0.0.0'];
    case 'nuxt':
    case 'astro':
    case 'sveltekit':
    case 'svelte':
    case 'react-vite':
    case 'vite':
    case 'vue':
      return ['--host', '0.0.0.0', '--port', String(port), '--strictPort', ...viteBase];
    default:
      return [];
  }
}

function startCommand(packageManager, script, framework, port, basePath) {
  const extra = portArgs(framework, port, basePath);
  if (!script) return null;
  const base =
    packageManager === 'pnpm' ? ['pnpm', ['run', script]]
      : packageManager === 'yarn' ? ['yarn', [script]]
        : packageManager === 'bun' ? ['bun', ['run', script]]
          : ['npm', ['run', script]];
  if (extra.length === 0) return { bin: base[0], argv: base[1] };
  const passThrough = packageManager === 'npm' ? ['--', ...extra] : extra;
  return { bin: base[0], argv: [...base[1], ...passThrough] };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

/** Real static HTTP server for plain HTML/CSS/JS projects (no dev script). */
async function serveStatic(entry, tried = []) {
  const server = createHttpServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      let rel = decodeURIComponent(url.pathname);
      if (entry.base && rel.startsWith(entry.base)) rel = rel.slice(entry.base.length - 1);
      if (rel.endsWith('/')) rel += 'index.html';
      const target = inside(entry.cwd, rel);
      const info = await stat(target).catch(() => null);
      if (!info && rel.endsWith('/favicon.ico')) {
        // The browser probes this on its own; a project without an icon is not
        // a page error, so answer it instead of a 404 the diagnostics badge
        // would report as a runtime failure.
        res.writeHead(204, { 'cache-control': 'no-store' });
        res.end();
        return;
      }
      const file = info?.isDirectory() ? path.join(target, 'index.html') : target;
      const stream = createReadStream(file);
      stream.on('open', () => {
        res.writeHead(200, {
          'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
          'cache-control': 'no-store',
        });
        stream.pipe(res);
      });
      stream.on('error', () => {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Not found');
      });
    } catch {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Bad request');
    }
  });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(entry.port, '0.0.0.0', resolve);
    });
  } catch (err) {
    // The failed listen never bound, so there is nothing to close.
    server.removeAllListeners();
    if (!portInUse(err?.message) || tried.length >= PORT_RETRY_LIMIT) throw err;
    tried.push(entry.port);
    entry.port = await allocatePort(tried);
    entry.url = urlFor(entry);
    pushLog(entry, 'system', `[preview] port ${tried[tried.length - 1]} was taken by another process; retrying on ${entry.port}`);
    return serveStatic(entry, tried);
  }
  entry.staticServer = server;
  return server;
}

async function portFree(port) {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, '0.0.0.0');
  });
}

// Probing a port and binding it are two steps, so another process (a second
// bridge, or a dev server someone started by hand) can take the port in
// between: the bind then fails with EADDRINUSE. Retrying on the next free port
// is what keeps "each project keeps its own port" true across processes.
const PORT_RETRY_LIMIT = 2;

function portInUse(text) {
  return /EADDRINUSE|address already in use|is already in use/i.test(String(text ?? ''));
}

async function allocatePort(tried = []) {
  const blocked = new Set(tried);
  for (const port of PUBLIC_PORTS) {
    if (blocked.has(port)) continue;
    if ([...servers.values()].some((s) => s.port === port)) continue;
    if (await portFree(port)) return port;
  }
  for (let i = PORT_BASE + PUBLIC_PORTS.length; i < PORT_BASE + 40; i += 1) {
    if (blocked.has(i)) continue;
    if ([...servers.values()].some((s) => s.port === i)) continue;
    if (await portFree(i)) return i;
  }
  throw Object.assign(new Error(`No free preview port (tried ${PUBLIC_PORTS.join(', ')})`), { code: 'no_port' });
}

function logSince(entry, since = 0) {
  return entry.logs.filter((l) => l.seq > Number(since || 0));
}

/** The loopback URL the dev/static server actually answers on. */
function urlFor(entry) {
  return `http://127.0.0.1:${entry.port}${entry.base ?? '/'}`;
}

function snapshot(entry, since = 0) {
  return {
    id: entry.key,
    cwd: path.relative(WORKSPACE_ROOT, entry.cwd) || '.',
    state: entry.state,
    framework: entry.framework,
    package_manager: entry.package_manager,
    script: entry.script,
    command: entry.command,
    port: entry.port,
    base: entry.base ?? null,
    url: urlFor(entry),
    error: entry.error,
    exit_code: entry.exitCode,
    signal: entry.signal,
    started_at: entry.startedAt,
    ready_at: entry.readyAt,
    log_seq: entry.logSeq,
    logs: logSince(entry, since),
  };
}

async function probe(url, deadline, stopEarly) {
  while (Date.now() < deadline) {
    // A dev server that died will never answer: stop instead of polling for the
    // whole ready timeout, so the caller can act on the exit (e.g. retry a port
    // another process took between the probe and the bind).
    if (stopEarly?.()) return null;
    try {
      const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(2500) });
      if (res.status > 0) return res.status;
    } catch {
      /* not listening yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return null;
}

// ---------------------------------------------------------------------------
// Durable preview registry
//
// `servers` is per-process state, so a bridge restart used to erase every
// preview: the IDE showed nothing and the user had to start each project again.
// Each entry is mirrored to a private state file (0600, mode-0700 directory,
// under ~/.free-pi — never inside the workspace, whose files projects and
// static previews can read) and re-checked on boot. A restored entry is only
// reported `ready` when its port really answers; otherwise it comes back as
// `stopped`, so the IDE can offer Restart without ever showing a dead server as
// live. No env, no tokens: `base` is the signed proxy path the server was
// started with, which the proxy requires to address it at all.
const STATE_FILE =
  process.env.FREEPI_PREVIEW_STATE ??
  path.join(homedir(), '.free-pi', 'previews', `${createHash('sha1').update(WORKSPACE_ROOT).digest('hex').slice(0, 12)}.json`);

let persistTimer = null;

function persistSoon() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persistPreviews().catch(() => {});
  }, 120);
  persistTimer.unref?.();
}

async function persistPreviews() {
  const records = [...servers.values()].map((entry) => ({
    key: entry.key,
    port: entry.port,
    base: entry.base ?? null,
    state: entry.state,
    framework: entry.framework,
    package_manager: entry.package_manager,
    script: entry.script,
    command: entry.command,
    started_at: entry.startedAt,
    ready_at: entry.readyAt,
    pid: entry.child?.pid ?? entry.pid ?? null,
  }));
  const payload = JSON.stringify({ version: 1, root: WORKSPACE_ROOT, saved_at: new Date().toISOString(), servers: records }, null, 2);
  await mkdir(path.dirname(STATE_FILE), { recursive: true, mode: 0o700 });
  const tmp = `${STATE_FILE}.${process.pid}.tmp`;
  await writeFile(tmp, payload, { mode: 0o600 });
  await rename(tmp, STATE_FILE);
}

/** One real request: is something listening on this loopback port right now? */
async function portAnswers(port, basePath) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}${basePath ?? '/'}`, { redirect: 'manual', signal: AbortSignal.timeout(1500) });
    await res.body?.cancel?.();
    return res.status > 0;
  } catch {
    return false;
  }
}

async function restorePreviews() {
  const saved = await readJson(STATE_FILE);
  if (!saved || saved.version !== 1 || saved.root !== WORKSPACE_ROOT || !Array.isArray(saved.servers)) return;
  for (const rec of saved.servers.slice(0, MAX_SERVERS)) {
    try {
      if (typeof rec?.key !== 'string' || rec.key === '') continue;
      if (!Number.isInteger(rec.port) || rec.port < 1024 || rec.port > 65535) continue;
      const cwd = inside(WORKSPACE_ROOT, rec.key);
      if (!(await exists(cwd))) continue;
      const entry = createEntry(rec.key, cwd, rec.port, normalizeBase(rec.base));
      entry.framework = typeof rec.framework === 'string' ? rec.framework : null;
      entry.package_manager = typeof rec.package_manager === 'string' ? rec.package_manager : null;
      entry.script = typeof rec.script === 'string' ? rec.script : null;
      entry.command = typeof rec.command === 'string' ? rec.command : null;
      entry.startedAt = Number(rec.started_at) || Date.now();
      entry.pid = Number.isInteger(rec.pid) ? rec.pid : null;
      entry.restored = true;
      if (await portAnswers(entry.port, entry.base)) {
        entry.state = 'ready';
        entry.readyAt = Number(rec.ready_at) || Date.now();
        entry.url = urlFor(entry);
        pushLog(entry, 'system', `[preview] recovered after bridge restart: server answers on port ${entry.port}`);
      } else {
        entry.state = 'stopped';
        pushLog(entry, 'system', `[preview] recovered after bridge restart: nothing listens on port ${entry.port} — press Restart`);
      }
      servers.set(entry.key, entry);
    } catch {
      /* one corrupt record never blocks the others */
    }
  }
  persistSoon();
}

const restorePromise = restorePreviews().catch(() => {});

async function installDependencies(entry, packageManager) {
  pushLog(entry, 'system', `[preview] installing dependencies with ${packageManager}`);
  await new Promise((resolve, reject) => {
    const child = spawn(packageManager, ['install', '--no-audit', '--no-fund'], {
      cwd: entry.cwd,
      env: { ...process.env, CI: '1' },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => pushLog(entry, 'stdout', d));
    child.stderr.on('data', (d) => pushLog(entry, 'stderr', d));
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(Object.assign(new Error(`Dependency install exited with code ${code}`), { code: 'install_failed' })),
    );
  });
}

async function boot(entry, project, tried = []) {
  entry.framework = project.framework;
  entry.package_manager = project.packageManager;
  entry.script = project.script;
  entry.state = 'starting';

  const needsInstall = project.hasPackageJson && !(await exists(path.join(entry.cwd, 'node_modules')));
  if (needsInstall) {
    try {
      await installDependencies(entry, project.packageManager);
    } catch (err) {
      entry.state = 'error';
      entry.error = err instanceof Error ? err.message : String(err);
      return;
    }
  }
  if (entry.state === 'stopped') return;

  const cmd = startCommand(project.packageManager, project.script, project.framework, entry.port, entry.base);
  if (!cmd) {
    entry.command = 'static file server (no dev script in package.json)';
    await serveStatic(entry);
    // Static previews have no dev process, so nothing else ever sets the URL;
    // leaving it null made Browser Engine navigate to the literal 'undefined'.
    entry.url = urlFor(entry);
    entry.state = 'ready';
    entry.readyAt = Date.now();
    pushLog(entry, 'system', `[preview] serving static files on ${entry.url}`);
    persistSoon();
    return;
  }

  entry.command = [cmd.bin, ...cmd.argv].join(' ');
  pushLog(entry, 'system', `[preview] ${entry.command}`);
  const child = spawn(cmd.bin, cmd.argv, {
    cwd: entry.cwd,
    env: { ...process.env, CI: '1', BROWSER: 'none', PORT: String(entry.port) },
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  entry.child = child;
  let portRefused = false;
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (d) => pushLog(entry, 'stdout', d));
  child.stderr.on('data', (d) => {
    if (portInUse(d)) portRefused = true;
    pushLog(entry, 'stderr', d);
  });
  child.on('error', (err) => {
    if (entry.child !== child) return;
    entry.state = 'error';
    entry.error = err.message;
    pushLog(entry, 'stderr', `[preview] ${err.message}`);
    persistSoon();
  });
  child.on('close', (code, signal) => {
    // A retry already replaced this child: its late exit must not overwrite the
    // state of the attempt that is now running.
    if (entry.child !== child) return;
    entry.exitCode = code;
    entry.signal = signal ?? null;
    pushLog(entry, 'system', `[preview] dev server exited (code ${code}${signal ? `, signal ${signal}` : ''})`);
    // A port taken by another process is a retryable start failure: boot() retries
    // on a fresh port, so do not publish an 'error' state in between (a poller
    // would see it and give up before the retry even starts).
    if (code !== 0 && entry.state !== 'stopped' && portRefused && tried.length < PORT_RETRY_LIMIT) {
      persistSoon();
      return;
    }
    if (entry.state !== 'stopped') {
      entry.state = code === 0 ? 'stopped' : 'error';
      if (code !== 0 && !entry.error) entry.error = `Dev server exited with code ${code}`;
    }
    persistSoon();
  });

  entry.url = urlFor(entry);
  persistSoon();
  const dead = () => child.exitCode !== null || child.signalCode !== null;
  const status = await probe(entry.url, Date.now() + READY_TIMEOUT_MS, dead);
  // An answer from the port is not proof that *this* server is up: when another
  // process took the port first, ITS server answers the very first request while
  // our child has not even reached its bind yet. So a status is only provisional
  // until the child has survived the moment it would have died on the bind.
  if (status !== null && !dead()) {
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, BIND_SETTLE_MS);
      child.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  const died = dead();
  if (entry.state === 'stopped') return;
  if (died || entry.state === 'error') {
    if (died && portRefused && tried.length < PORT_RETRY_LIMIT) {
      tried.push(entry.port);
      entry.port = await allocatePort(tried);
      entry.error = null;
      entry.exitCode = undefined;
      entry.signal = null;
      entry.state = 'starting';
      pushLog(entry, 'system', `[preview] port ${tried[tried.length - 1]} was taken by another process; retrying on ${entry.port}`);
      return boot(entry, project, tried);
    }
    return;
  }
  if (status === null) {
    entry.state = 'error';
    entry.error = 'Dev server did not answer on its port within 180s';
    pushLog(entry, 'stderr', `[preview] ${entry.error}`);
    persistSoon();
    return;
  }
  entry.state = 'ready';
  entry.readyAt = Date.now();
  pushLog(entry, 'system', `[preview] ready (HTTP ${status}) on ${entry.url}`);
  persistSoon();
}

function stopEntry(entry) {
  entry.state = 'stopped';
  try {
    entry.staticServer?.close();
  } catch {}
  // Restored entries have no child handle any more, only the pid recorded before
  // the bridge restart; it is the detached process group the dev server leads.
  const pid = entry.child?.pid ?? entry.pid;
  if (pid) {
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      try { process.kill(pid, 'SIGTERM'); } catch {}
    }
    setTimeout(() => {
      try { process.kill(-pid, 'SIGKILL'); } catch {}
    }, 2500).unref?.();
  }
  entry.pid = null;
}

function evictIfNeeded() {
  if (servers.size < MAX_SERVERS) return;
  let oldest = null;
  for (const entry of servers.values()) {
    if (!oldest || entry.lastUsedAt < oldest.lastUsedAt) oldest = entry;
  }
  if (oldest) {
    stopEntry(oldest);
    servers.delete(oldest.key);
    persistSoon();
  }
}

function keyFor(args) {
  if (typeof args.id === 'string' && args.id !== '') return args.id;
  const cwd = inside(WORKSPACE_ROOT, String(args.cwd ?? '.'));
  return path.relative(WORKSPACE_ROOT, cwd) || '.';
}

/** The proxy base must be a plain absolute path: `/a/b/`-style, no traversal. */
function normalizeBase(value) {
  if (typeof value !== 'string' || value.length > 240) return null;
  if (!/^\/(?:[A-Za-z0-9._~-]+\/)+$/.test(value)) return null;
  return value;
}

export const previewOps = {
  /** Start (or reuse) the project's dev server. Idempotent per directory. */
  async dev_server_start(args = {}) {
    await restorePromise;
    const cwd = inside(WORKSPACE_ROOT, String(args.cwd ?? '.'));
    if (!(await exists(cwd))) {
      throw Object.assign(new Error(`Directory '${args.cwd ?? '.'}' does not exist in the workspace`), { code: 'invalid_args' });
    }
    const key = path.relative(WORKSPACE_ROOT, cwd) || '.';
    const base = normalizeBase(args.base);
    const existing = servers.get(key);
    if (existing && existing.state !== 'stopped' && base && existing.base && existing.base !== base) {
      // The signed proxy base rotated (or the IDE reissued it): restart so the
      // dev server serves its assets under the base the proxy forwards.
      stopEntry(existing);
      servers.delete(key);
    }
    const current = servers.get(key);
    if (current && current.state !== 'stopped') {
      current.lastUsedAt = Date.now();
      if (args.restart === true && current.state !== 'starting') {
        // Restart must also recover an errored or restored-but-dead preview, not
        // just a ready one; a boot in flight is left alone.
        stopEntry(current);
        servers.delete(key);
        persistSoon();
      } else {
        return snapshot(current, args.since);
      }
    }
    // A restored-but-dead preview is only a placeholder: drop it before the
    // capacity check so restarting a project never evicts a different one.
    if (servers.get(key)?.state === 'stopped') servers.delete(key);

    evictIfNeeded();
    const project = await detectProject(cwd);
    const entry = createEntry(key, cwd, await allocatePort(), base);
    entry.lastUsedAt = Date.now();
    servers.set(key, entry);
    pushLog(entry, 'system', `[preview] project '${key}' detected as ${project.framework}`);
    // Boot in the background; the caller polls status/logs instead of holding
    // one long bridge request open for the whole install + start.
    boot(entry, project).catch((err) => {
      entry.state = 'error';
      entry.error = err instanceof Error ? err.message : String(err);
      pushLog(entry, 'stderr', `[preview] ${entry.error}`);
      persistSoon();
    });
    persistSoon();
    return snapshot(entry, args.since);
  },

  async dev_server_status(args = {}) {
    await restorePromise;
    const key = keyFor(args);
    const entry = servers.get(key);
    if (!entry) return { id: key, state: 'stopped', logs: [], log_seq: 0, url: null };
    entry.lastUsedAt = Date.now();
    return snapshot(entry, args.since);
  },

  async dev_server_logs(args = {}) {
    await restorePromise;
    const key = keyFor(args);
    const entry = servers.get(key);
    if (!entry) return { id: key, logs: [], log_seq: 0 };
    entry.lastUsedAt = Date.now();
    return { id: key, log_seq: entry.logSeq, logs: logSince(entry, args.since) };
  },

  async dev_server_stop(args = {}) {
    await restorePromise;
    const key = keyFor(args);
    const entry = servers.get(key);
    if (!entry) return { id: key, state: 'stopped' };
    stopEntry(entry);
    servers.delete(key);
    persistSoon();
    return { id: key, state: 'stopped' };
  },

  /**
   * Browser Engine diagnostics for a running preview: real navigation of the
   * dev URL, returning console/page errors and the visible text.
   */
  async dev_server_diagnostics(args = {}) {
    await restorePromise;
    const key = keyFor(args);
    const entry = servers.get(key);
    if (!entry || entry.state !== 'ready') {
      return { ok: false, state: entry?.state ?? 'stopped', console_errors: [], body_text: '' };
    }
    entry.lastUsedAt = Date.now();
    try {
      const result = await browserOps.browser_navigate({ url: entry.url ?? urlFor(entry), allowed_hosts: ['127.0.0.1', 'localhost'] });
      return {
        ok: (result.console_errors ?? []).length === 0,
        http_status: result.http_status,
        title: result.title,
        console_errors: result.console_errors ?? [],
        body_text: result.body_text ?? '',
      };
    } catch (err) {
      return { ok: false, console_errors: [err instanceof Error ? err.message : String(err)], body_text: '' };
    }
  },

  /** List live servers (never includes secrets or env). */
  async dev_server_list() {
    await restorePromise;
    return {
      servers: [...servers.values()].map((e) => ({
        id: e.key,
        state: e.state,
        framework: e.framework,
        port: e.port,
        url: urlFor(e),
        started_at: e.startedAt,
        restored: e.restored,
      })),
    };
  },
};

export function stopAllPreviews() {
  for (const entry of servers.values()) stopEntry(entry);
  servers.clear();
  persistSoon();
}
