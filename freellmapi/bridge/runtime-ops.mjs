/**
 * Storm Runtime Agent — host-side operations.
 *
 * Runs inside the existing local bridge process (no second service): the hub
 * sends {type:'runtime', id, op, args} over the bridge's authenticated
 * outbound WebSocket and these ops run for real on the Ubuntu/Termux machine.
 *
 *  - child processes get an allowlisted environment, never the bridge's
 *    process.env, so FREEPI_BRIDGE_TOKEN and model API keys cannot reach a
 *    command;
 *  - captured output passes the shared redactor before it leaves the host;
 *  - commands are confined to $HOME (or the workspace root), have a hard
 *    deadline and an output cap, and can be killed from the panel.
 */
import { spawn, spawnSync } from 'node:child_process';
import { promises as fs, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redact } from './module-ops.mjs';

const MAX_OUTPUT_BYTES = 256 * 1024;
const MAX_TIMEOUT_MS = 120_000;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_COMMAND_LENGTH = 8_000;
const KEEP_FINISHED = 20;
const MAX_CONCURRENT = 8;
const TOOL_NAMES = ['git', 'node', 'npm', 'python3', 'tmux', 'curl', 'wrangler', 'docker', 'free-pi-cli'];
const ENV_ALLOWLIST = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TMPDIR', 'XDG_RUNTIME_DIR', 'PREFIX'];

export class RuntimeError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function safeEnv() {
  const env = {};
  for (const key of ENV_ALLOWLIST) {
    if (typeof process.env[key] === 'string') env[key] = process.env[key];
  }
  env.TERM = 'dumb';
  env.DEBIAN_FRONTEND = 'noninteractive';
  return env;
}

function homeDir() {
  return process.env.HOME && process.env.HOME.startsWith('/') ? process.env.HOME : os.homedir();
}

function shellPath() {
  for (const candidate of ['/bin/bash', `${process.env.PREFIX ?? ''}/bin/bash`, '/bin/sh']) {
    try {
      if (candidate && readFileSync(candidate, { flag: 'r' }).length >= 0) return candidate;
    } catch {
      /* try next */
    }
  }
  return 'sh';
}

/** Absolute cwd confined to $HOME or the workspace root. */
export async function resolveRuntimeCwd(requested, workspaceRoot) {
  const home = await fs.realpath(homeDir()).catch(() => homeDir());
  const roots = [home];
  if (workspaceRoot) {
    const realWorkspace = await fs.realpath(workspaceRoot).catch(() => null);
    if (realWorkspace && realWorkspace !== home) roots.push(realWorkspace);
  }
  let candidate;
  if (requested === undefined || requested === null || requested === '' || requested === '~') {
    candidate = home;
  } else if (typeof requested !== 'string' || requested.includes('\0') || requested.length > 4096) {
    throw new RuntimeError('invalid_args', 'cwd is invalid');
  } else if (requested.startsWith('~')) {
    candidate = path.join(home, requested.slice(1).replace(/^[/\\]/, ''));
  } else if (path.isAbsolute(requested)) {
    candidate = requested;
  } else {
    candidate = path.join(home, requested);
  }
  const real = await fs.realpath(candidate).catch(() => null);
  if (!real) throw new RuntimeError('not_found', `cwd '${requested}' does not exist`);
  if (!roots.some((root) => real === root || real.startsWith(root + path.sep))) {
    throw new RuntimeError('outside_home', `cwd '${requested}' is outside the allowed roots`);
  }
  return real;
}

async function diskStats(target) {
  try {
    const stats = await fs.statfs(target);
    const gb = (bytes) => Math.round((bytes / 1024 ** 3) * 10) / 10;
    return { total_gb: gb(stats.blocks * stats.bsize), free_gb: gb(stats.bavail * stats.bsize), path: target };
  } catch {
    return null;
  }
}

async function osName() {
  const pretty = await fs.readFile('/etc/os-release', 'utf8').catch(() => '');
  const match = /^PRETTY_NAME="?([^"\n]+)"?/m.exec(pretty);
  return match ? match[1] : `${os.type()} ${os.release()}`;
}

function toolVersion(name) {
  try {
    const result = spawnSync(name, ['--version'], {
      timeout: 2_000,
      encoding: 'utf8',
      env: safeEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (result.error || result.status !== 0) return null;
    const line = String(result.stdout || result.stderr || '').trim().split('\n')[0] ?? '';
    return line ? redact(line).slice(0, 80) : null;
  } catch {
    return null;
  }
}

let toolCache = { at: 0, tools: {} };

export function listTools({ refresh = false } = {}) {
  const now = Date.now();
  if (!refresh && toolCache.at && now - toolCache.at < 5 * 60_000) return toolCache.tools;
  const tools = {};
  for (const name of TOOL_NAMES) {
    const version = toolVersion(name);
    if (version) tools[name] = version;
  }
  toolCache = { at: now, tools };
  return tools;
}

/**
 * Stable per-device id, persisted under ~/.storm/runtime/device-id on the first
 * run. It is random rather than derived from /etc/machine-id: Android PRoot
 * images are cloned, so a shared machine-id would make two phones collide and
 * one would unregister the other.
 */
async function runtimeId() {
  const dir = path.join(homeDir(), '.storm', 'runtime');
  const file = path.join(dir, 'device-id');
  try {
    const saved = (await fs.readFile(file, 'utf8')).trim();
    if (/^rt-[0-9a-f]{12}$/.test(saved)) return saved;
  } catch {
    /* first run on this device */
  }
  const id = `rt-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  try {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await fs.writeFile(file, `${id}\n`, { mode: 0o600 });
  } catch {
    /* read-only home: the id is still distinct for this process */
  }
  return id;
}

/** Identity and telemetry for the Storm panel. No secrets, no env values. */
export async function runtimeInfo({ workspaceRoot = null, connectedAt = null, lastReconnectAt = null } = {}) {
  const home = homeDir();
  const mb = (bytes) => Math.round(bytes / 1024 ** 2);
  return {
    agent: 'storm-runtime-agent',
    version: '1.0.0',
    id: await runtimeId(),
    mode: process.env.STORM_GATEWAY_MODE === 'remote' ? 'remote' : 'local',
    host: os.hostname(),
    os: await osName(),
    platform: os.platform(),
    arch: os.arch(),
    release: os.release(),
    node: process.version,
    cpu_model: (os.cpus()[0]?.model ?? '').trim().slice(0, 80),
    cpus: os.cpus().length,
    uptime_s: Math.round(os.uptime()),
    workspace_root: workspaceRoot,
    memory: { total_mb: mb(os.totalmem()), free_mb: mb(os.freemem()) },
    disk: await diskStats(home),
    tools: listTools(),
    connected_at: connectedAt,
    last_reconnect_at: lastReconnectAt,
  };
}

const execs = new Map();
let seq = 0;

function trimFinished() {
  const finished = [...execs.values()].filter((entry) => entry.state !== 'running');
  finished.sort((a, b) => a.finishedAt - b.finishedAt);
  while (finished.length > KEEP_FINISHED) execs.delete(finished.shift().id);
}

function view(entry) {
  return {
    id: entry.id,
    state: entry.state,
    command: entry.command,
    cwd: entry.cwd,
    exit_code: entry.exit_code,
    stdout: redact(entry.stdout),
    stderr: redact(entry.stderr),
    truncated: entry.truncated,
    timed_out: entry.timed_out,
    started_at: entry.started_at,
    finished_at: entry.finished_at,
    duration_ms: entry.duration_ms ?? Date.now() - entry.startedMs,
  };
}

function append(entry, chunk, stream) {
  const used = Buffer.byteLength(entry.stdout) + Buffer.byteLength(entry.stderr);
  if (used >= MAX_OUTPUT_BYTES) {
    entry.truncated = true;
    return;
  }
  const room = MAX_OUTPUT_BYTES - used;
  const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
  if (buffer.length > room) entry.truncated = true;
  entry[stream] += buffer.subarray(0, room).toString('utf8');
}

function killTree(child) {
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

export async function startExec({ command, cwd, timeout_ms } = {}, { workspaceRoot = null } = {}) {
  if (typeof command !== 'string' || !command.trim()) throw new RuntimeError('invalid_args', "'command' must be a non-empty string");
  if (command.length > MAX_COMMAND_LENGTH) throw new RuntimeError('invalid_args', `'command' is capped at ${MAX_COMMAND_LENGTH} characters`);
  if (command.includes('\0')) throw new RuntimeError('invalid_args', "'command' contains a NUL byte");
  const running = [...execs.values()].filter((entry) => entry.state === 'running').length;
  if (running >= MAX_CONCURRENT) throw new RuntimeError('too_many_execs', `at most ${MAX_CONCURRENT} commands may run at once`);

  const workingDir = await resolveRuntimeCwd(cwd, workspaceRoot);
  const timeoutMs = Math.min(Math.max(Number(timeout_ms) || DEFAULT_TIMEOUT_MS, 1_000), MAX_TIMEOUT_MS);
  seq += 1;
  const id = `e-${Date.now().toString(36)}-${seq}`;
  const entry = {
    id,
    command,
    cwd: workingDir,
    state: 'running',
    exit_code: null,
    stdout: '',
    stderr: '',
    truncated: false,
    timed_out: false,
    started_at: new Date().toISOString(),
    startedMs: Date.now(),
    finished_at: null,
    duration_ms: null,
    finishedAt: 0,
    child: null,
    timer: null,
  };

  const child = spawn(shellPath(), ['-c', command], {
    cwd: workingDir,
    env: safeEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  entry.child = child;
  child.stdout.on('data', (chunk) => append(entry, chunk, 'stdout'));
  child.stderr.on('data', (chunk) => append(entry, chunk, 'stderr'));

  const finish = (state, code) => {
    if (entry.finished_at) return;
    if (entry.state === 'running') entry.state = state;
    entry.exit_code = code;
    entry.finished_at = new Date().toISOString();
    entry.duration_ms = Date.now() - entry.startedMs;
    entry.finishedAt = Date.now();
    clearTimeout(entry.timer);
    entry.child = null;
    trimFinished();
  };
  child.on('error', (err) => {
    entry.stderr += `${err.message}\n`;
    finish('error', null);
  });
  child.on('close', (code) => finish(entry.timed_out ? 'killed' : 'exited', code ?? null));

  entry.timer = setTimeout(() => {
    entry.timed_out = true;
    killTree(child);
  }, timeoutMs);
  entry.timer.unref?.();

  execs.set(id, entry);
  return { id, state: 'running' };
}

export function pollExec(id) {
  const entry = execs.get(String(id ?? ''));
  if (!entry) throw new RuntimeError('not_found', `unknown exec '${id}'`);
  return view(entry);
}

export function killExec(id) {
  const entry = execs.get(String(id ?? ''));
  if (!entry) throw new RuntimeError('not_found', `unknown exec '${id}'`);
  if (entry.state === 'running' && entry.child) {
    entry.state = 'killed';
    killTree(entry.child);
  }
  return { id: entry.id, state: entry.state };
}

/** Real process list (read-only, redacted, capped). */
export function listProcesses({ limit } = {}) {
  const cap = Math.min(Math.max(Number(limit) || 25, 1), 100);
  const result = spawnSync('ps', ['-eo', 'pid,ppid,user,stat,%cpu,%mem,args', '--sort=-%cpu'], {
    timeout: 5_000,
    encoding: 'utf8',
    env: safeEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error || result.status !== 0) {
    const reason = result.error ? result.error.message : (String(result.stderr || '').trim() || 'ps failed');
    throw new RuntimeError('process_list_failed', reason);
  }
  const rows = [];
  for (const line of String(result.stdout).trim().split('\n').slice(1)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+([\d.]+)\s+([\d.]+)\s+(.*)$/.exec(line);
    if (!match) continue;
    rows.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      user: match[3],
      stat: match[4],
      cpu: Number(match[5]),
      mem: Number(match[6]),
      command: redact(match[7]).slice(0, 200),
    });
    if (rows.length >= cap) break;
  }
  return rows;
}

/** Dispatch table used by bridge.mjs for {type:'runtime'} messages. */
export function createRuntimeOps(context) {
  return {
    info: () => runtimeInfo(context()),
    // CLI session probe: does the dedicated tmux session exist and does its
    // pane look like a live free-pi CLI? Read-only; never types into the TUI.
    cli_probe: (args = {}) => cliProbe(args.session),
    // Mission-execution readiness: the same observations as `cli_probe`, but a
    // missing session is created through the bridge's own dedicated-session
    // mechanism first, so a cold host can start a mission without a chat turn.
    cli_ensure: (args = {}) => cliEnsure(args.session, context().ensureSession),
    exec: (args = {}) => startExec(args, { workspaceRoot: context().workspaceRoot }),
    poll: (args = {}) => pollExec(args.id),
    kill: (args = {}) => killExec(args.id),
    processes: (args = {}) => listProcesses(args),
  };
}

const DEFAULT_CLI_SESSION = 'fpe2e';

/** Real CLI-session liveness: `tmux has-session` + a pane capture. The bridge
 *  WebSocket being open proves none of this, so callers must ask the host. */
export async function cliProbe(session = DEFAULT_CLI_SESSION) {
  const name = typeof session === 'string' && session.trim() ? session.trim() : DEFAULT_CLI_SESSION;
  try {
    await new Promise((resolve, reject) => {
      const child = spawn('tmux', ['has-session', '-t', name], { stdio: 'ignore' });
      child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`no tmux session '${name}'`))));
      child.on('error', reject);
    });
  } catch (err) {
    return { session: name, tmux_session: false, cli_running: false, ready: false, error: err instanceof Error ? err.message : String(err) };
  }
  let pane = '';
  try {
    pane = await new Promise((resolve, reject) => {
      const child = spawn('tmux', ['capture-pane', '-p', '-t', name], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.on('exit', (code) => (code === 0 ? resolve(out) : reject(new Error('capture-pane failed'))));
      child.on('error', reject);
    });
  } catch (err) {
    return { session: name, tmux_session: true, cli_running: false, ready: false, error: err instanceof Error ? err.message : String(err) };
  }
  const cliRunning = /free-pi|Try "|credits|Particle|DeepSeek|GLM/i.test(pane);
  return {
    session: name,
    tmux_session: true,
    cli_running: cliRunning,
    // "ready" means the TUI reached its credits/Try banner at least once —
    // the same readiness signal ensureDedicatedSession waits for.
    ready: cliRunning,
    checked_at: new Date().toISOString(),
  };
}

/**
 * Mission-execution readiness for the Worker's probe. The steady state costs
 * exactly what the read-only probe costs; only a session that is absent or dead
 * is built, through the caller's single-flight `ensureSession`, so concurrent
 * readiness checks share one creation and never start two CLIs.
 */
export async function cliEnsure(session, ensureSession) {
  const probe = await cliProbe(session);
  if (probe.ready) return { ...probe, ensured: false };
  if (typeof ensureSession !== 'function') return probe;
  try {
    await ensureSession(probe.session);
  } catch (err) {
    return {
      session: probe.session,
      tmux_session: false,
      cli_running: false,
      ready: false,
      ensured: true,
      status: 'ensure_failed',
      error: err instanceof Error ? err.message : String(err),
      checked_at: new Date().toISOString(),
    };
  }
  const after = await cliProbe(session);
  return { ...after, ensured: true };
}

export function __resetRuntimeForTests() {
  for (const entry of execs.values()) {
    clearTimeout(entry.timer);
    if (entry.child) killTree(entry.child);
  }
  execs.clear();
  seq = 0;
  toolCache = { at: 0, tools: {} };
}
