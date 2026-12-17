/**
 * Storm Connect — Phase 4C CLI and SDK source adapters.
 *
 * Both run through the bridge's real Terminal module (`terminal_exec`), never
 * inside the Worker: argv form only, no shell, the bridge's workspace sandbox,
 * deadline and output cap apply. Nothing here evaluates code or installs
 * packages; an SDK is one declared entrypoint command, and a CLI is an argv
 * whose first element must be on the connection's allowlist.
 *
 * Mapping kept honest:
 *   - exit 0 → `{exit_code, stdout, stderr}`; a non-zero exit maps to the shared
 *     error codes (124/timeout → 504, 127 → command not found, 126/permission,
 *     130 → cancelled) with the tail of stderr, already redacted by the bridge.
 *   - `sdk.info` reports declared metadata only — it is `documented`, and only a
 *     real `sdk.run` through the gateway can raise it.
 */
import { ConnectError } from '../contracts';
import type {
  AuthResult,
  Connector,
  ConnectorAuthMethod,
  ConnectorCapability,
  ConnectorContext,
  TestResult,
} from '../contracts';

const MAX_ARGV = 32;
const MAX_ARG_CHARS = 512;
const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 300_000;

type ModuleRunner = NonNullable<ConnectorContext['module']>;

interface RunReport {
  exit_code?: number;
  stdout?: string;
  stderr?: string;
  timed_out?: boolean;
  argv?: unknown;
}

function runner(ctx: ConnectorContext): ModuleRunner {
  if (!ctx.module) {
    throw new ConnectError(
      'connector_error',
      'the bridge runtime is not available in this environment (no Terminal module runner configured)',
      503,
    );
  }
  return ctx.module;
}

function allowlistOf(ctx: ConnectorContext): string[] {
  const raw = ctx.config.allowed_commands;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ConnectError('invalid_request', 'config.allowed_commands must list the executables this connection may run', 400);
  }
  return raw.map((entry) => String(entry).trim()).filter(Boolean);
}

function argvOf(raw: unknown, allowed: string[]): string[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new ConnectError('invalid_request', "'argv' must be a non-empty array", 400);
  if (raw.length > MAX_ARGV) throw new ConnectError('invalid_request', `'argv' is capped at ${MAX_ARGV} entries`, 400);
  const argv = raw.map((entry) => String(entry));
  if (argv.some((entry) => entry.length > MAX_ARG_CHARS)) {
    throw new ConnectError('invalid_request', `every argv entry is capped at ${MAX_ARG_CHARS} characters`, 400);
  }
  const head = argv[0] ?? '';
  if (!allowed.includes(head)) {
    throw new ConnectError('forbidden', `'${head}' is not on this connection's allowlist (${allowed.join(', ')})`, 403);
  }
  return argv;
}

function timeoutOf(ctx: ConnectorContext, requested?: unknown): number {
  const configured = Number(requested ?? ctx.config.timeout_ms);
  return Number.isFinite(configured) && configured > 0 ? Math.min(configured, MAX_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS;
}

function exitError(label: string, report: RunReport): ConnectError | null {
  const code = Number(report.exit_code ?? 0);
  if (code === 0 && report.timed_out !== true) return null;
  const tail = String(report.stderr ?? '').trim().slice(-200);
  const suffix = tail ? ` — ${tail}` : '';
  if (report.timed_out === true || code === 124) return new ConnectError('connector_error', `${label}: timed out${suffix}`, 504);
  if (code === 127) return new ConnectError('connector_error', `${label}: exit 127 (command not found)${suffix}`, 502);
  if (code === 126) return new ConnectError('connector_error', `${label}: exit 126 (permission denied)${suffix}`, 502);
  if (code === 130) return new ConnectError('connector_error', `${label}: cancelled (exit 130)`, 502);
  return new ConnectError('connector_error', `${label}: exit ${code}${suffix}`, 502);
}

async function run(ctx: ConnectorContext, argv: string[], label: string, timeoutMs: number): Promise<unknown> {
  if (ctx.signal?.aborted) throw new ConnectError('connector_error', `${label}: cancelled`, 502);
  const report = (await runner(ctx)('terminal', 'terminal_exec', {
    argv,
    ...(typeof ctx.config.cwd === 'string' ? { cwd: ctx.config.cwd } : {}),
    timeout_ms: timeoutMs,
  })) as RunReport;
  const failure = exitError(label, report ?? {});
  if (failure) throw failure;
  return { exit_code: 0, stdout: String(report.stdout ?? ''), stderr: String(report.stderr ?? '') };
}

export class CliConnector implements Connector {
  readonly id = 'cli';
  readonly label = 'CLI Tool';
  readonly description =
    'A command-line tool executed by the bridge Terminal module: allowlisted argv, real exit codes, timeout and cancellation.';
  readonly auth: ConnectorAuthMethod = 'none';

  getCapabilities(): ConnectorCapability[] {
    return [
      { id: 'cli.commands', description: 'List the executables this connection may run', access: 'read' },
      { id: 'cli.run', description: 'Run one allowlisted command through the bridge Terminal module', access: 'write', args: ['argv'], risk_level: 'high' },
    ];
  }

  async authenticate(ctx: ConnectorContext): Promise<AuthResult> {
    allowlistOf(ctx);
    runner(ctx);
    return { status: 'connected' };
  }

  async testConnection(ctx: ConnectorContext): Promise<TestResult> {
    try {
      const allowed = allowlistOf(ctx);
      runner(ctx);
      return { ok: true, message: `allowlist: ${allowed.join(', ')}` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message.slice(0, 300) : 'CLI test failed' };
    }
  }

  async execute(capability: string, args: Record<string, unknown>, ctx: ConnectorContext): Promise<unknown> {
    const allowed = allowlistOf(ctx);
    if (capability === 'cli.commands') return { allowed_commands: allowed };
    if (capability !== 'cli.run') throw new ConnectError('unknown_capability', `cli has no capability '${capability}'`, 400);
    return run(ctx, argvOf(args.argv, allowed), `cli '${String((args.argv as unknown[])?.[0] ?? '')}'`, timeoutOf(ctx, args.timeout_ms));
  }
}

export class SdkConnector implements Connector {
  readonly id = 'sdk';
  readonly label = 'SDK Entrypoint';
  readonly description =
    'A package SDK exposed as one declared entrypoint command, executed by the bridge Terminal module — no eval and no install inside the Worker.';
  readonly auth: ConnectorAuthMethod = 'none';

  getCapabilities(): ConnectorCapability[] {
    return [
      { id: 'sdk.info', description: 'Declared package metadata and entrypoint', access: 'read' },
      { id: 'sdk.run', description: 'Run the declared entrypoint with arguments through the bridge', access: 'write', args: ['arguments'], risk_level: 'high' },
    ];
  }

  private entry(ctx: ConnectorContext): string[] {
    const raw = ctx.config.entry;
    if (!Array.isArray(raw) || raw.length === 0) {
      throw new ConnectError('invalid_request', "config.entry must be the argv prefix of the SDK entrypoint (e.g. ['node','./sdk.mjs'])", 400);
    }
    const entry = raw.map((part) => String(part));
    const allowed = Array.isArray(ctx.config.allowed_commands)
      ? ctx.config.allowed_commands.map((c) => String(c))
      : ['node', 'python3', 'npx'];
    if (!allowed.includes(entry[0] ?? '')) {
      throw new ConnectError('forbidden', `'${entry[0]}' is not an allowed runtime (${allowed.join(', ')})`, 403);
    }
    return argvOf(entry, allowed);
  }

  async authenticate(ctx: ConnectorContext): Promise<AuthResult> {
    this.entry(ctx);
    runner(ctx);
    return { status: 'connected' };
  }

  async testConnection(ctx: ConnectorContext): Promise<TestResult> {
    try {
      const entry = this.entry(ctx);
      runner(ctx);
      return { ok: true, message: `entrypoint: ${entry.join(' ')}` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message.slice(0, 300) : 'SDK test failed' };
    }
  }

  async execute(capability: string, args: Record<string, unknown>, ctx: ConnectorContext): Promise<unknown> {
    const entry = this.entry(ctx);
    if (capability === 'sdk.info') {
      return {
        package: typeof ctx.config.package === 'string' ? ctx.config.package : null,
        version: typeof ctx.config.version === 'string' ? ctx.config.version : null,
        entry,
        docs_url: typeof ctx.config.docs_url === 'string' ? ctx.config.docs_url : null,
      };
    }
    if (capability !== 'sdk.run') throw new ConnectError('unknown_capability', `sdk has no capability '${capability}'`, 400);
    const extra = Array.isArray(args.arguments) ? args.arguments.map((a) => String(a)) : [];
    const allowed = Array.isArray(ctx.config.allowed_commands) ? ctx.config.allowed_commands.map((c) => String(c)) : ['node', 'python3', 'npx'];
    const argv = argvOf([...entry, ...extra], allowed);
    return run(ctx, argv, `sdk '${String(ctx.config.package ?? entry[0])}'`, timeoutOf(ctx, args.timeout_ms));
  }
}
