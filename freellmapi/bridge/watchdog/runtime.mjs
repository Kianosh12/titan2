/**
 * Real probes and recovery actions for the three Storm services.
 *
 * Nothing here prints a secret: the bridge env file is read only to build the
 * child's environment, and status details never include its values. Every
 * recovery action first checks whether the service is already running so the
 * watchdog can never start a second Worker, CLI or bridge.
 */
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { openSync, closeSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { errorText, withTimeout } from './util.mjs';

const execFileAsync = promisify(execFile);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'fish', 'dash', 'ksh', 'tmux']);

function run(command, args, timeout = 10_000) {
  return execFileAsync(command, args, { timeout, maxBuffer: 1024 * 1024 });
}

export function parseEnvFile(text) {
  const out = {};
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[match[1]] = value;
  }
  return out;
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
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

export function createRuntime(config) {
  const stateDir = config.stateDir;
  const workerLog = join(stateDir, 'worker.log');
  const bridgeLog = join(stateDir, 'bridge.log');

  async function ensureStateDir() {
    await mkdir(stateDir, { recursive: true });
  }

  function logFd(file) {
    return openSync(file, 'a');
  }

  async function fetchWorkerStatus(timeoutMs = 5_000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      const response = await fetch(`${config.workerUrl}${config.workerStatusPath}`, { signal: controller.signal });
      if (!response.ok) return { ok: false, status: response.status, detail: `worker answered HTTP ${response.status}` };
      const body = await response.json().catch(() => null);
      if (!body || typeof body !== 'object') return { ok: false, status: response.status, detail: 'worker returned a non-JSON body' };
      return { ok: true, status: response.status, body };
    } catch (err) {
      return { ok: false, status: 0, detail: `worker unreachable: ${errorText(err)}` };
    } finally {
      clearTimeout(timer);
    }
  }

  async function probeWorker() {
    const result = await fetchWorkerStatus();
    if (!result.ok) return { ok: false, detail: result.detail };
    return { ok: true, detail: `HTTP ${result.status}, API healthy` };
  }

  async function tmux(args, timeout = 10_000) {
    return run('tmux', args, timeout);
  }

  async function cliSessionState() {
    try {
      const { stdout } = await tmux([
        'display-message',
        '-p',
        '-t',
        config.tmuxSession,
        '#{pane_current_command}|#{pane_current_path}',
      ]);
      const [command = '', path = ''] = String(stdout).trim().split('|');
      return { exists: true, command: command.trim(), path: path.trim() };
    } catch (err) {
      const text = errorText(err);
      if (/no server running|can't find session|No such session|error connecting/i.test(text)) {
        return { exists: false, command: '', path: '', detail: `tmux session ${config.tmuxSession} is gone` };
      }
      return { exists: false, command: '', path: '', detail: `tmux unavailable: ${text}` };
    }
  }

  async function probeCli() {
    const session = await cliSessionState();
    if (!session.exists) return { ok: false, detail: session.detail ?? `tmux session ${config.tmuxSession} is gone` };
    if (!session.command) return { ok: false, detail: 'CLI pane is empty' };
    if (SHELLS.has(session.command)) return { ok: false, detail: `CLI exited; pane runs ${session.command}` };
    if (session.path && resolve(session.path) !== resolve(config.workspaceRoot)) {
      return { ok: false, detail: `session is rooted in ${session.path}, expected ${config.workspaceRoot}` };
    }
    return { ok: true, detail: `${session.command} alive in ${config.tmuxSession}` };
  }

  async function bridgePid() {
    const lock = await readJson(config.bridgeLockPath);
    const pid = Number(lock?.pid);
    return Number.isInteger(pid) ? pid : null;
  }

  async function probeBridge() {
    const pid = await bridgePid();
    const alive = pidAlive(pid);
    const worker = await fetchWorkerStatus();
    if (!worker.ok) return { ok: false, detail: `cannot confirm bridge status: ${worker.detail}` };
    const connected = worker.body?.connected === true;
    if (connected && alive) return { ok: true, detail: `connected (pid ${pid})` };
    if (connected && !alive) return { ok: true, detail: 'connected' };
    if (!alive) return { ok: false, detail: 'bridge process is not running' };
    return { ok: false, detail: `bridge process ${pid} is running but not connected` };
  }

  async function recoverWorker() {
    const current = await probeWorker();
    if (current.ok) return { ok: true, detail: 'worker already answering; no duplicate started' };
    await ensureStateDir();
    const fd = logFd(workerLog);
    try {
      const child = spawn(config.workerCommand, {
        cwd: config.workerDir,
        shell: true,
        detached: true,
        stdio: ['ignore', fd, fd],
        env: { ...process.env },
      });
      child.unref();
    } finally {
      closeSync(fd);
    }
    const deadline = Date.now() + config.recoverWaitMs;
    let last = 'no answer yet';
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 2_000));
      const probe = await probeWorker();
      if (probe.ok) return { ok: true, detail: `worker restarted: ${probe.detail}` };
      last = probe.detail;
    }
    throw new Error(`worker did not become healthy within ${config.recoverWaitMs}ms: ${last}`);
  }

  async function recoverCli() {
    const session = await cliSessionState();
    if (session.exists && session.command && !SHELLS.has(session.command)) {
      const rooted = !session.path || resolve(session.path) === resolve(config.workspaceRoot);
      if (rooted) return { ok: true, detail: `${session.command} already running in ${config.tmuxSession}` };
      // A live CLI in the wrong project is the one case the watchdog replaces it.
      await tmux(['kill-session', '-t', config.tmuxSession]);
    } else if (session.exists) {
      // Only a bare shell is left in the pane: nothing is lost by rebuilding it.
      await tmux(['kill-session', '-t', config.tmuxSession]);
    }
    await mkdir(config.workspaceRoot, { recursive: true });
    await tmux(['new-session', '-d', '-s', config.tmuxSession, '-c', config.workspaceRoot]);
    await tmux(['send-keys', '-t', config.tmuxSession, config.cliCommand, 'Enter']);

    const deadline = Date.now() + config.cliReadyTimeoutMs;
    let prompted = false;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1_500));
      let pane = '';
      try {
        pane = (await tmux(['capture-pane', '-p', '-t', config.tmuxSession, '-S', '-40'])).stdout;
      } catch {
        continue;
      }
      if (!prompted && /continue last session|resume (the )?(last )?session/i.test(pane)) {
        await tmux(['send-keys', '-t', config.tmuxSession, 'y', 'Enter']);
        prompted = true;
        continue;
      }
      const state = await cliSessionState();
      if (state.exists && state.command && !SHELLS.has(state.command)) {
        return { ok: true, detail: `CLI restarted in ${config.tmuxSession} (${state.command})` };
      }
    }
    throw new Error(`CLI did not become ready in ${config.tmuxSession} within ${config.cliReadyTimeoutMs}ms`);
  }

  async function recoverBridge() {
    const pid = await bridgePid();
    if (pidAlive(pid)) return { ok: true, detail: `bridge process ${pid} already running; no duplicate started` };
    const status = await fetchWorkerStatus();
    if (status.ok && status.body?.connected === true) return { ok: true, detail: 'bridge already connected' };

    let fileEnv = {};
    try {
      fileEnv = parseEnvFile(await readFile(config.bridgeEnvFile, 'utf8'));
    } catch {
      fileEnv = {};
    }
    await ensureStateDir();
    const fd = logFd(bridgeLog);
    try {
      const child = spawn(process.execPath, [join(config.bridgeDir, 'bridge.mjs')], {
        cwd: config.bridgeDir,
        detached: true,
        stdio: ['ignore', fd, fd],
        env: {
          ...process.env,
          ...fileEnv,
          FREEPI_WORKSPACE_ROOT: config.workspaceRoot,
        },
      });
      child.unref();
    } finally {
      closeSync(fd);
    }

    const deadline = Date.now() + config.recoverWaitMs;
    let last = 'no connection yet';
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 2_000));
      const probe = await probeBridge();
      if (probe.ok) return { ok: true, detail: `bridge reconnected: ${probe.detail}` };
      last = probe.detail;
    }
    throw new Error(`bridge did not reconnect within ${config.recoverWaitMs}ms: ${last}`);
  }

  return {
    stateDir,
    probes: { worker: probeWorker, cli: probeCli, bridge: probeBridge },
    recover: { worker: recoverWorker, cli: recoverCli, bridge: recoverBridge },
    requires: { bridge: ['worker'] },
    dependents: { cli: ['bridge'] },
  };
}

export function defaultConfig(env = process.env) {
  const bridgeDir = resolve(env.STORM_BRIDGE_DIR ?? fileURLToPath(new URL('..', import.meta.url)));
  const stateDir = resolve(env.STORM_STATE_DIR ?? join(homedir(), '.storm', 'watchdog'));
  const workerUrl = workerOrigin(env);
  // A gateway that is not on this host means the Worker runs elsewhere (the
  // deployed one the phone dials out to); there is nothing local to supervise.
  const gatewayMode = env.STORM_GATEWAY_MODE ?? (isLoopbackUrl(workerUrl) ? 'local' : 'remote');
  const remote = gatewayMode === 'remote';
  const defaultBridgeEnv = remote
    ? join(homedir(), '.storm', 'runtime', 'bridge.env')
    : join(bridgeDir, '..', 'cloudflare', '.dev.vars');
  return {
    stateDir,
    host: env.STORM_HOST ?? 'termux',
    gatewayMode,
    superviseWorker: !remote,
    // The free-pi CLI is optional on a phone that only provides the runtime.
    superviseCli: (env.STORM_SUPERVISE_CLI ?? (remote ? '0' : '1')) !== '0',
    workerUrl,
    workerStatusPath: env.STORM_WORKER_STATUS_PATH ?? '/v1/freepi/bridge/status',
    workerDir: resolve(env.STORM_WORKER_DIR ?? join(bridgeDir, '..', 'cloudflare')),
    workerCommand: env.STORM_WORKER_CMD ?? 'wrangler dev --port 8787 --local --ip 127.0.0.1',
    tmuxSession: env.STORM_TMUX_SESSION ?? 'fpe2e',
    cliCommand: env.STORM_CLI_CMD ?? 'free-pi-cli',
    workspaceRoot: resolve(env.STORM_WORKSPACE_ROOT ?? env.FREEPI_WORKSPACE_ROOT ?? '/tmp/freepi-workspace'),
    bridgeDir,
    bridgeEnvFile: resolve(env.STORM_BRIDGE_ENV_FILE ?? defaultBridgeEnv),
    bridgeLockPath: resolve(env.STORM_BRIDGE_LOCK ?? join(homedir(), '.free-pi', 'bridge.lock')),
    recoverWaitMs: Number(env.STORM_RECOVER_WAIT_MS ?? 120_000),
    cliReadyTimeoutMs: Number(env.STORM_CLI_READY_TIMEOUT_MS ?? 120_000),
  };
}

/** STORM_WORKER_URL wins; otherwise the origin of FREEPI_BRIDGE_URL; else local dev. */
/**
 * HTTP origin of the Worker, the only shape fetch() can probe.
 *
 * A bridge URL is a WebSocket URL (wss://host/v1/freepi/bridge on the deployed
 * gateway), so its origin must be mapped ws -> http and wss -> https; a
 * scheme-less host:port is taken as http. Returns null for an unparseable value.
 */
function httpOrigin(value) {
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `http://${value}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol === 'ws:') url.protocol = 'http:';
    else if (url.protocol === 'wss:') url.protocol = 'https:';
    return url.origin;
  } catch {
    return null;
  }
}

export function workerOrigin(env) {
  if (env.STORM_WORKER_URL) return httpOrigin(env.STORM_WORKER_URL) ?? 'http://127.0.0.1:8787';
  if (env.FREEPI_BRIDGE_URL) {
    const origin = httpOrigin(env.FREEPI_BRIDGE_URL);
    if (origin) return origin;
  }
  return 'http://127.0.0.1:8787';
}

export function isLoopbackUrl(value) {
  try {
    const host = new URL(value).hostname;
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

export { withTimeout };
