/**
 * Type declarations for module-ops.mjs (bridge-side Terminal Engine and
 * Test Runner). Shapes mirror the plain objects the JS module resolves with.
 */

export interface ExecReport {
  argv: string[];
  cwd: string | undefined;
  exit_code: number | null;
  signaled: string | null;
  timed_out: boolean;
  duration_ms: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

export interface ExecOptions {
  cwd?: string;
  timeout_ms?: number;
  env?: Record<string, string>;
  stdin?: string;
}

export interface ModuleOpArgs {
  argv?: unknown;
  kind?: unknown;
  cwd?: string;
  timeout_ms?: number;
  [key: string]: unknown;
}

export interface ModuleOpResult extends Partial<ExecReport> {
  engine: string;
  op?: string;
  kind?: string;
  passed?: boolean;
  duration_ms?: number;
  [key: string]: unknown;
}

export interface AuditEntry {
  at: string;
  engine: string;
  op: string;
  argv?: string[];
  outcome?: 'ok' | 'error';
  duration_ms?: number;
  detail?: string;
}

export function redact(text: string): string;
export function execInWorkspace(argv: string[], options?: ExecOptions): Promise<ExecReport>;
export const moduleOps: Record<string, (args?: ModuleOpArgs) => Promise<ModuleOpResult>>;
export function moduleAudit(): AuditEntry[];
export function runModuleOp(engine: string, op: string, args?: ModuleOpArgs): Promise<ModuleOpResult>;
export const MAX_OUTPUT_BYTES: number;
export const MAX_TIMEOUT_MS: number;
