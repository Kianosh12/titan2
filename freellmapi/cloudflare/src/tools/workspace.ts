/**
 * Workspace filesystem — the real project-directory backend for the file
 * tools. One sandbox, shared by every provider (HTTP orchestrator and the
 * FreePi CLI loop alike): every path is resolved against the workspace root,
 * rejected when it escapes the sandbox (absolute path, `..`, symlink escape)
 * or names a protected secret file, and every operation is written to the
 * audit log (paths and outcomes only — never file content).
 *
 * The fs implementation is injected so this module stays host-agnostic:
 * `createNodeWorkspace()` wires `node:fs/promises` (Node / vitest / wrangler
 * dev with nodejs_compat). Without a real filesystem the tools fail loudly
 * with a configuration error — they never simulate success.
 */

export interface WorkspaceFsPort {
  readFile(path: string, encoding: 'utf8'): Promise<string>;
  /** Raw bytes — the binary path (images never go through the UTF-8 decoder). */
  readFileBytes(path: string): Promise<Uint8Array>;
  /**
   * Optional: bytes prepared for display. The bridge transcodes TIFF/HEIC/HEIF
   * to PNG here; a backend without a converter leaves it undefined.
   */
  readMediaFile?(path: string): Promise<{ bytes: Uint8Array; mime: string }>;
  writeFile(path: string, data: string): Promise<void>;
  /** Optional: binary-safe write used by copy_file (falls back to UTF-8 text). */
  writeFileBytes?(path: string, data: Uint8Array): Promise<void>;
  stat(path: string): Promise<{ isDirectory(): boolean; isFile(): boolean; size: number; mtimeMs?: number }>;
  lstat(path: string): Promise<{ isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }>;
  readdir(path: string, opts: { withFileTypes: true }): Promise<
    { name: string; isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }[]
  >;
  mkdir(path: string, opts: { recursive: true }): Promise<string | undefined>;
  unlink(path: string): Promise<void>;
  rename(oldPath: string, newPath: string): Promise<void>;
  realpath(path: string): Promise<string>;
}

export interface WorkspaceRuntime {
  root: string;
  fs: WorkspaceFsPort;
}

export type WorkspaceAccessCode =
  | 'not_configured'
  | 'outside_workspace'
  | 'protected_path'
  /** Attachment path: over the byte cap, not media, or not convertible. */
  | 'attachment_too_large'
  | 'not_media'
  | 'attachment_conversion_failed'
  | 'attachment_conversion_timeout';

export class WorkspaceAccessError extends Error {
  constructor(readonly code: WorkspaceAccessCode, message: string) {
    super(message);
  }
}

/** Node backend: dynamic so bundlers/environments without node:fs stay clean. */
export async function createNodeWorkspace(root: string): Promise<WorkspaceRuntime | null> {
  try {
    // Specifier kept in a variable so the Worker typecheck (types limited to
    // worker-configuration.d.ts) does not need Node typings for this branch.
    const nodeFsSpecifier = 'node:fs/promises';
    const nodeFs = await import(nodeFsSpecifier);
    await nodeFs.realpath(root); // must exist and be a real directory
    const fs: WorkspaceFsPort = {
      readFile: (p, encoding) => nodeFs.readFile(p, encoding),
      readFileBytes: async (p) => new Uint8Array(await nodeFs.readFile(p)),
      writeFile: (p, data) => nodeFs.writeFile(p, data),
      writeFileBytes: (p, data) => nodeFs.writeFile(p, data),
      stat: (p) => nodeFs.stat(p),
      lstat: (p) => nodeFs.lstat(p),
      readdir: (p, opts) => nodeFs.readdir(p, opts),
      mkdir: (p, opts) => nodeFs.mkdir(p, opts),
      unlink: (p) => nodeFs.unlink(p),
      rename: (oldPath, newPath) => nodeFs.rename(oldPath, newPath),
      realpath: (p) => nodeFs.realpath(p),
    };
    return { root, fs };
  } catch {
    return null;
  }
}

/** Guard for handlers: a workspace backend is mandatory, never optional. */
export function requireWorkspace(ctx: { workspace?: WorkspaceRuntime }): WorkspaceRuntime {
  if (!ctx.workspace) {
    throw new WorkspaceAccessError('not_configured', 'Workspace filesystem is not configured in this environment (WORKSPACE_ROOT is unset or no filesystem backend is available)');
  }
  return ctx.workspace;
}

/* ------------------------------------------------------------------ */
/* Path sandboxing (no node:path dependency: join/normalize by hand)   */
/* ------------------------------------------------------------------ */

export function assertRelativeWorkspacePath(rel: string): string {
  if (rel.includes('\0')) throw new WorkspaceAccessError('outside_workspace', 'Path contains a null byte');
  if (rel.startsWith('/') || rel.startsWith('\\') || /^[a-zA-Z]:[\\/]/.test(rel) || rel.startsWith('~')) {
    throw new WorkspaceAccessError('outside_workspace', `Absolute paths are not allowed ('${rel}'); use a path relative to the workspace root`);
  }
  const parts: string[] = [];
  for (const seg of rel.split(/[\\/]/)) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') throw new WorkspaceAccessError('outside_workspace', `Path traversal ('..') is not allowed ('${rel}')`);
    parts.push(seg);
  }
  if (parts.length === 0) return '';
  return parts.join('/');
}

function joinAbsolute(root: string, rel: string): string {
  return rel === '' ? root : `${root.replace(/\/+$/, '')}/${rel}`;
}

/** Basename-relative secret/VCS paths that every tool refuses to touch. */
const PROTECTED_PATTERNS: RegExp[] = [
  /^\.env(\..*)?$/i, // .env, .env.local, .env.production …
  /\.pem$|\.key$|\.p12$|\.pfx$|\.keystore$/i,
  /(^|\/)id_(rsa|ed25519|ecdsa|dsa)(\..*)?$/i,
  /(^|\/)secrets?\.(json|ya?ml|txt)$/i,
  /(^|\/)credentials(\.json|\.txt)?$/i,
  /^\.ssh(\/|$)/,
  /^\.git(\/|$)/, // repository metadata, not project content
  /^\.gitignore$/i,
];

export function isProtectedWorkspacePath(rel: string): boolean {
  if (rel === '') return false;
  const clean = assertRelativeWorkspacePath(rel);
  return clean !== '' && PROTECTED_PATTERNS.some((p) => p.test(clean));
}

export function assertNotProtected(rel: string): void {
  if (rel === '') return; // the workspace root itself only lists
  if (PROTECTED_PATTERNS.some((p) => p.test(rel))) {
    throw new WorkspaceAccessError('protected_path', `'${rel}' is a protected path (secrets, keys or VCS metadata are never read, written or modified)`);
  }
}

/**
 * Resolve `rel` to an absolute path inside the sandbox and prove containment:
 * the nearest existing ancestor (and the target itself when it exists) must
 * realpath into the real root — a symlink pointing outside is an escape.
 */
export async function resolveInWorkspace(rt: WorkspaceRuntime, rel: string): Promise<{ abs: string; rel: string }> {
  const clean = assertRelativeWorkspacePath(rel);
  assertNotProtected(clean);
  const abs = joinAbsolute(rt.root, clean);
  const realRoot = await rt.fs.realpath(rt.root);

  // Walk up to the nearest existing ancestor (write targets may not exist yet).
  const base = rt.root.replace(/\/+$/, '');
  const missing: string[] = [];
  let probe = abs;
  for (;;) {
    try {
      await rt.fs.lstat(probe);
      break;
    } catch {
      const parent = probe.slice(0, probe.lastIndexOf('/'));
      if (!parent.startsWith(base)) {
        throw new WorkspaceAccessError('outside_workspace', `Path '${rel}' resolves outside the workspace`);
      }
      missing.push(probe);
      probe = parent;
    }
  }
  const realAncestor = await rt.fs.realpath(probe);
  if (realAncestor !== realRoot && !realAncestor.startsWith(`${realRoot}/`)) {
    throw new WorkspaceAccessError('outside_workspace', `Path '${rel}' escapes the workspace through a symlink`);
  }
  if (missing.length < 1) {
    const realTarget = await rt.fs.realpath(abs); // the target itself may be a symlink
    if (realTarget !== realRoot && !realTarget.startsWith(`${realRoot}/`)) {
      throw new WorkspaceAccessError('outside_workspace', `Path '${rel}' escapes the workspace through a symlink`);
    }
  }
  return { abs, rel: clean };
}

/* ------------------------------------------------------------------ */
/* Audit log — outcomes only, never file content                        */
/* ------------------------------------------------------------------ */

export interface WorkspaceAuditContext {
  runId: string;
  agentId: string;
  ownerId?: string;
  botId?: string;
  groupId?: string;
  executionId?: string;
}

export interface WorkspaceAuditEntry {
  at: string;
  tool: string;
  path: string;
  outcome: 'ok' | 'denied' | 'error';
  run_id: string;
  agent_id: string;
  owner_id: string | null;
  bot_id: string | null;
  group_id: string | null;
  execution_id: string | null;
  detail: string | null;
  /** Set only on the grant entry a sensitive tool writes before it executes. */
  event?: 'approval_granted';
}

const auditLog: WorkspaceAuditEntry[] = [];
let auditSink: ((entry: WorkspaceAuditEntry) => void) | null = null;

/** Wire a durable sink (e.g. structured console logging in the worker). */
export function setWorkspaceAuditSink(sink: (entry: WorkspaceAuditEntry) => void): void {
  auditSink = sink;
}

export function getWorkspaceAudit(): WorkspaceAuditEntry[] {
  return [...auditLog];
}

function audit(entry: WorkspaceAuditEntry): void {
  auditLog.push(entry);
  if (auditLog.length > 1000) auditLog.shift();
  try {
    auditSink?.(entry);
  } catch {
    /* a broken sink must never break a tool */
  }
}

function contextFields(ctx: WorkspaceAuditContext): Pick<WorkspaceAuditEntry, 'run_id' | 'agent_id' | 'owner_id' | 'bot_id' | 'group_id' | 'execution_id'> {
  return {
    run_id: ctx.runId,
    agent_id: ctx.agentId,
    owner_id: ctx.ownerId ?? null,
    bot_id: ctx.botId ?? null,
    group_id: ctx.groupId ?? null,
    execution_id: ctx.executionId ?? null,
  };
}

export function auditWorkspaceOp(
  ctx: WorkspaceAuditContext,
  tool: string,
  path: string,
  outcome: WorkspaceAuditEntry['outcome'],
  detail: string | null = null,
): void {
  audit({ at: new Date().toISOString(), tool, path, outcome, ...contextFields(ctx), detail });
}

/**
 * A sensitive tool records the explicit grant that allowed it before it runs;
 * a resume on its own never reaches this function, so the absence of this
 * entry is proof the operation was not approved.
 */
export function auditApprovalGranted(
  ctx: WorkspaceAuditContext,
  tool: string,
  path: string,
): void {
  audit({
    at: new Date().toISOString(),
    tool,
    path,
    outcome: 'ok',
    ...contextFields(ctx),
    detail: 'explicit approval granted for this run',
    event: 'approval_granted',
  });
}

/** Guard every fs handler: denial and error outcomes are audited, then rethrown. */
export async function runFsTool<T>(
  ctx: WorkspaceAuditContext,
  tool: string,
  rel: string,
  fn: () => Promise<T>,
): Promise<T> {
  try {
    const out = await fn();
    auditWorkspaceOp(ctx, tool, rel, 'ok');
    return out;
  } catch (err) {
    const code = err instanceof WorkspaceAccessError ? 'denied' : 'error';
    auditWorkspaceOp(ctx, tool, rel, code, err instanceof Error ? err.message : String(err));
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* File ownership per run — a run may only rewrite what it wrote        */
/* ------------------------------------------------------------------ */

export interface WorkspaceFileOwner {
  run_id: string;
  agent_id: string;
  at: string;
  /** Digest of the content this run wrote; an external edit invalidates it. */
  sha256: string;
}

const fileOwners = new Map<string, WorkspaceFileOwner>();

/**
 * Record that `runId` wrote `rel`. Ownership is per workspace path, so a later
 * run cannot implicitly replace a file another run produced; it stays as the
 * original owner record until that run itself rewrites the file.
 */
export function recordFileOwner(runId: string, agentId: string, rel: string, sha256: string): void {
  fileOwners.set(rel, { run_id: runId, agent_id: agentId, at: new Date().toISOString(), sha256 });
}

export function fileOwner(rel: string): WorkspaceFileOwner | null {
  return fileOwners.get(rel) ?? null;
}

/** Test seam: drop in-memory ownership records (never touches real files). */
export function resetFileOwners(): void {
  fileOwners.clear();
}

/** SHA-256 of a string, used to prove the on-disk file is still ours. */
export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
