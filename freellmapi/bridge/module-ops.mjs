/**
 * Execution Infrastructure Module — bridge-side engines.
 *
 * Terminal Engine and Test Runner execute for real on the host machine, inside
 * the SAME workspace sandbox as fs-ops.mjs: every command runs with cwd pinned
 * to the workspace root (or a subdirectory of it), with resource limits, a
 * hard wall-clock deadline and secret redaction applied to captured output.
 * Nothing is simulated: a failed command is reported as failed, never faked.
 *
 * Wire: the hub sends {type:'module', id, engine, op, args}; this module runs
 * it and the bridge answers {type:'module_response', id, ok, result?, error?,
 * error_code?}.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { WORKSPACE_ROOT, WorkspaceAccessError } from './fs-ops.mjs';

const REDACTIONS = [
  { re: /sk-[A-Za-z0-9_-]{8,}/g, label: 'sk-***' },
  { re: /gh[pousr]_[A-Za-z0-9]{20,}/g, label: 'gh_***' },
  { re: /AKIA[0-9A-Z]{16}/g, label: 'AKIA***' },
  { re: /xox[baprs]-[A-Za-z0-9-]{10,}/g, label: 'xox-***' },
  { re: /(?:api[_-]?key|token|secret|password|authorization)\s*[:=]\s*\S+/gi, label: '$1=***' },
];

/** Redact known secret shapes from captured output (values, never logged raw). */
export function redact(text) {
  if (typeof text !== 'string') return text;
  let out = text;
  for (const { re, label } of REDACTIONS) out = out.replace(re, label);
  return out;
}

/** Refuse shell metacharacter-free execution is NOT the goal: we use argv exec
 * (no shell), so metacharacters are data, not control. What IS refused: cwd
 * escapes, output bombs, and timeouts are enforced. */
const MAX_OUTPUT_BYTES = 256 * 1024;
const MAX_TIMEOUT_MS = 120_000;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_KILL_SIGKILL_GRACE_MS = 5_000;

/** Resolve a requested cwd (relative to workspace) and verify it stays inside. */
async function resolveCwd(cwd) {
  if (cwd === undefined || cwd === null || cwd === '' || cwd === '.') return WORKSPACE_ROOT;
  if (typeof cwd !== 'string' || cwd.includes('\0')) throw new WorkspaceAccessError('outside_workspace', 'invalid cwd');
  if (path.isAbsolute(cwd) || cwd.split(/[\\/]/).includes('..')) {
    throw new WorkspaceAccessError('outside_workspace', `cwd '${cwd}' must stay inside the workspace`);
  }
  const abs = path.join(WORKSPACE_ROOT, cwd);
  const realRoot = await fs.realpath(WORKSPACE_ROOT);
  const real = await fs.realpath(abs).catch(() => null);
  if (!real || (real !== realRoot && !real.startsWith(realRoot + path.sep))) {
    throw new WorkspaceAccessError('outside_workspace', `cwd '${cwd}' resolves outside the workspace`);
  }
  return real;
}

/** Run one argv command inside the workspace with limits; resolve to a report. */
export function execInWorkspace(argv, { cwd, timeout_ms, env: extraEnv, stdin } = {}) {
  const requested = Number(timeout_ms) > 0 ? Math.floor(Number(timeout_ms)) : DEFAULT_TIMEOUT_MS;
  const timeoutMs = Math.min(requested, MAX_TIMEOUT_MS);
  return resolveCwd(cwd).then((dir) => new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let truncated = false;
    let settled = false;
    const startedAt = Date.now();
    const child = spawn(argv[0], argv.slice(1), {
      cwd: dir,
      shell: false,
      env: {
        PATH: process.env.PATH,
        HOME: dir, // keep tools writing configs inside the sandbox, not ~/
        CI: '1',
        ...extraEnv,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
    }, timeoutMs);
    const append = (chunk, sink) => {
      if (stdout.length + stderr.length > MAX_OUTPUT_BYTES) { truncated = true; return; }
      sink(redact(chunk.toString('utf8')));
    };
    child.stdout.on('data', (c) => append(c, (t) => { stdout += t; }));
    child.stderr.on('data', (c) => append(c, (t) => { stderr += t; }));
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        argv,
        cwd,
        exit_code: code,
        signaled: signal ?? null,
        timed_out: signal === 'SIGKILL',
        duration_ms: Date.now() - startedAt,
        stdout,
        stderr,
        truncated,
      });
    });
    if (stdin) {
      child.stdin.write(String(stdin));
    }
    child.stdin.end();
  }));
}

const SAFE_PACKAGERS = new Set(['npm', 'npx', 'node', 'pnpm', 'pnpm dlx']);

function assertExecutable(argv) {
  const bin = path.basename(String(argv[0] ?? ''));
  // Only workspace-relative tool runners are permitted in terminal_exec; this
  // keeps agents from spawning arbitrary system binaries (ssh, curl, ...).
  if (!SAFE_PACKAGERS.has(bin) && bin !== 'echo' && bin !== 'cat' && bin !== 'ls' && bin !== 'pwd') {
    throw new WorkspaceAccessError('forbidden_binary', `Binary '${argv[0]}' is not allowed in terminal_exec`);
  }
}

export const moduleOps = {
  /**
   * Terminal Engine — run one real command inside the workspace sandbox.
   * argv form only (no shell), deadline, output cap, secret redaction.
   */
  async terminal_exec(args = {}) {
    const argv = Array.isArray(args.argv) ? args.argv.map(String) : null;
    if (!argv || argv.length === 0 || !argv[0]) throw new WorkspaceAccessError('invalid_args', "'argv' must be a non-empty array of strings");
    if (argv.length > 32) throw new WorkspaceAccessError('invalid_args', "'argv' is capped at 32 entries");
    assertExecutable(argv);
    const report = await execInWorkspace(argv, args);
    return { engine: 'terminal', ...report };
  },

  /**
   * Test Runner — run one of the four real verification kinds in the workspace
   * and return a structured report (command, exit code, pass/fail summary).
   * kind: tests | typecheck | lint | build | custom (argv required).
   */
  async test_run(args = {}) {
    const kind = String(args.kind ?? '');
    let argv;
    switch (kind) {
      case 'tests': argv = ['npm', 'test', '--', '--run']; break;
      case 'typecheck': argv = ['npm', 'run', 'typecheck', '--if-present']; break;
      case 'lint': argv = ['npm', 'run', 'lint', '--if-present']; break;
      case 'build': argv = ['npm', 'run', 'build', '--if-present']; break;
      case 'custom':
        argv = Array.isArray(args.argv) ? args.argv.map(String) : null;
        if (!argv || argv.length === 0) throw new WorkspaceAccessError('invalid_args', "kind 'custom' requires 'argv'");
        assertExecutable(argv);
        break;
      default:
        throw new WorkspaceAccessError('invalid_args', `Unknown test_run kind '${kind}' (tests|typecheck|lint|build|custom)`);
    }
    const report = await execInWorkspace(argv, { cwd: args.cwd, timeout_ms: args.timeout_ms ?? 120_000 });
    return {
      engine: 'test_runner',
      kind,
      passed: report.exit_code === 0,
      ...report,
    };
  },
};

/** Audit trail for module executions (engine, argv head, outcome — never output). */
const audit = [];

export function moduleAudit() {
  return [...audit];
}

export async function runModuleOp(engine, op, args) {
  const fn = moduleOps[op];
  if (!fn) throw new WorkspaceAccessError('unknown_op', `Unknown module op '${op}'`);
  audit.push({ at: new Date().toISOString(), engine, op, argv: Array.isArray(args?.argv) ? args.argv.slice(0, 2) : undefined });
  try {
    const result = await fn(args ?? {});
    audit.push({ at: new Date().toISOString(), engine, op, outcome: 'ok', duration_ms: result?.duration_ms });
    return result;
  } catch (err) {
    audit.push({ at: new Date().toISOString(), engine, op, outcome: 'error', detail: err instanceof Error ? err.message : String(err) });
    throw err;
  } finally {
    if (audit.length > 1000) audit.shift();
  }
}

export { MAX_OUTPUT_BYTES, MAX_TIMEOUT_MS };
