/**
 * Tool Registry — the catalogue the decision brain (model) reads to discover
 * capabilities. Every entry is executed for real by the Tool Runtime; nothing
 * here is simulated. Tools with side effects carry permission 'approval' and
 * are blocked unless the caller explicitly allowed sensitive operations.
 */

import type { ToolDefinition } from './protocol';
import {
  WorkspaceAccessError,
  auditApprovalGranted,
  fileOwner,
  isProtectedWorkspacePath,
  recordFileOwner,
  requireWorkspace,
  resolveInWorkspace,
  runFsTool,
  sha256Hex,
} from './workspace';
import { destinationTextualReason, DestinationError } from './destination-policy.mjs';

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', pdf: 'application/pdf', json: 'application/json', md: 'text/markdown',
  txt: 'text/plain', html: 'text/html', css: 'text/css', js: 'text/javascript', ts: 'text/typescript',
  xml: 'application/xml', csv: 'text/csv', yaml: 'application/yaml', yml: 'application/yaml',
};

function mimeOfPath(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Host runner for module tools (terminal_exec / test_run / browser_*): the
 * worker has no process host, so these forward through the bridge hub. The
 * injection point is set by the worker at boot; absent = tools fail loudly. */
export type ModuleRunner = (engine: string, op: string, args: Record<string, unknown>) => Promise<unknown>;
let moduleRunner: ModuleRunner | null = null;
export function setModuleRunner(runner: ModuleRunner | null): void {
  moduleRunner = runner;
}

/** Host runner for Storm Runtime tools (runtime_info / runtime_exec /
 * runtime_processes): same bridge channel, different op envelope. */
export type RuntimeRunner = (op: string, args: Record<string, unknown>) => Promise<unknown>;
let runtimeRunner: RuntimeRunner | null = null;
export function setRuntimeRunner(runner: RuntimeRunner | null): void {
  runtimeRunner = runner;
}
async function requireRuntimeRunner(): Promise<RuntimeRunner> {
  if (!runtimeRunner) throw new Error('Storm runtime is not available in this environment (no bridge hub runner configured)');
  return runtimeRunner;
}
async function requireModuleRunner(): Promise<ModuleRunner> {
  if (!moduleRunner) throw new Error('Module execution is not available in this environment (no bridge hub runner configured)');
  return moduleRunner;
}

export interface ToolExecutionContext {
  runId: string;
  agentId: string;
  /** KV namespace binding; absent in bare test environments. */
  cache?: KVNamespace;
  /** Injectable fetch for network tools (tests pass their own). */
  fetchImpl?: typeof fetch;
  /** Explicit user approval for side-effecting tools on this run. */
  allowSensitive: boolean;
  /**
   * How this run is gated. `autonomous` (every mission) runs registered tools
   * under the central execution policy and ignores the human grant; `manual`
   * (chat surfaces) keeps the grant behaviour.
   */
  policy?: 'manual' | 'autonomous';
  /** Mission this call belongs to; stamped on engine/connector evidence. */
  missionId?: string;
  /** Trace id for the call chain (run + task + call). */
  traceId?: string;
  /** Workspace-relative directory terminal commands start in (file tools see the whole shared workspace). */
  workspacePrefix?: string;
  /** Nora execution attribution recorded on every workspace audit row. */
  ownerId?: string;
  botId?: string;
  groupId?: string;
  executionId?: string;
  /** When set, only these approval-gated tool ids are granted. */
  approvedTools?: readonly string[];
  /** Real workspace backend for the file tools; absent = fs tools fail loudly. */
  workspace?: import('./workspace').WorkspaceRuntime;
  /** Registered in-scope resource hostnames (Resource Manager); their IP checks are waived. */
  allowedResourceHosts?: string[];
  /** Registered resource ids whose category is not yet executable (prepared only). */
  preparedOnlyResourceIds?: string[];
  /** Real API Tuning engine call (worker wires it to the existing D1 engine). */
  apiTuning?: ApiTuningToolRunner;
  /** Run cancellation; abort-aware handlers stop their in-flight I/O. */
  signal?: AbortSignal;
  /**
   * Storm Connect agent runtime (Phase 3). Absent = the connect tools fail
   * loudly instead of pretending a service call happened.
   */
  connect?: import('../connect/tool-runtime').ConnectToolRuntime;
  /** Mission/team/task attribution recorded on every connector audit row. */
  connectContext?: import('../connect/tool-runtime').ConnectExecutionContext;
  /** Verified, signed Nora request context; absent for every other caller. */
  noraPrincipal?: import('../nora-auth').NoraRequestContext;
  /** Actual secret reader; constructed only for a verified, signed Nora request. */
  noraSecrets?: import('../nora-secrets').NoraSecretReader;
}

/**
 * The approval-gated tools a verified Agent Max / Nora execution may run:
 * the five Storm infrastructure areas (Connect, Terminal, Browser, Test Runner,
 * API Tuning) plus Nora's secret reader. Everything else approval-gated
 * (workspace delete, KV writes, unrelated connectors) stays closed.
 */
export const NORA_APPROVED_TOOL_IDS: readonly string[] = [
  'terminal_exec',
  'runtime_info',
  'test_run',
  'browser_navigate',
  'browser_eval',
  'browser_screenshot',
  'dev_server_start',
  'dev_server_status',
  'api_tuning',
  'secret_read',
];

/** Runs one API Tuning engine op; supplied by the worker, absent in bare tests. */
export type ApiTuningToolRunner = (op: string, args: Record<string, unknown>) => Promise<unknown>;

export type ToolHandler = (
  args: Record<string, unknown>,
  ctx: ToolExecutionContext,
) => Promise<unknown>;

export interface RegisteredTool extends ToolDefinition {
  handler: ToolHandler;
  timeoutMs: number;
}

function str(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  if (typeof v !== 'string' || v.length === 0) {
    throw new Error(`Argument '${key}' must be a non-empty string`);
  }
  return v;
}

function optionalStr(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key];
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

function connectRuntime(ctx: ToolExecutionContext): import('../connect/tool-runtime').ConnectToolRuntime {
  if (!ctx.connect) {
    throw new Error('Storm Connect is not available in this environment (no connector gateway configured)');
  }
  return ctx.connect;
}

const BLOCKED_URL_SCHEMES = ['file:', 'data:', 'blob:'];

export function validateArgs(
  tool: ToolDefinition,
  args: Record<string, unknown>,
): string | null {
  for (const [name, schema] of Object.entries(tool.parameters)) {
    const value = args[name];
    if (value === undefined) {
      if (schema.required) return `Missing required argument '${name}'`;
      continue;
    }
    if (schema.type === 'string' && typeof value !== 'string') return `Argument '${name}' must be a string`;
    if (schema.type === 'number' && typeof value !== 'number') return `Argument '${name}' must be a number`;
    if (schema.type === 'boolean' && typeof value !== 'boolean') return `Argument '${name}' must be a boolean`;
    if (schema.type === 'object' && (typeof value !== 'object' || value === null || Array.isArray(value))) {
      return `Argument '${name}' must be an object`;
    }
    if (schema.type === 'array' && (!Array.isArray(value) || value.length === 0)) {
      return `Argument '${name}' must be a non-empty array`;
    }
    if (schema.enum && typeof value === 'string' && !schema.enum.includes(value)) {
      return `Argument '${name}' must be one of: ${schema.enum.join(', ')}`;
    }
  }
  return null;
}

export const TOOL_REGISTRY: Record<string, RegisteredTool> = {
  now: {
    id: 'now',
    description: 'Returns the current UTC time and the provided timezone offset in minutes. Use to timestamp anything.',
    parameters: {},
    permission: 'open',
    allowed_agents: [],
    timeoutMs: 5_000,
    handler: async () => {
      const d = new Date();
      return { iso: d.toISOString(), epoch_ms: d.getTime() };
    },
  },

  sha256: {
    id: 'sha256',
    description: 'Computes the SHA-256 hex digest of a string via WebCrypto.',
    parameters: {
      text: { type: 'string', description: 'Text to hash', required: true },
    },
    permission: 'open',
    allowed_agents: [],
    timeoutMs: 5_000,
    handler: async (args) => {
      const text = str(args, 'text');
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
      return { algorithm: 'sha256', hex: [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('') };
    },
  },

  web_fetch: {
    id: 'web_fetch',
    description: 'Fetches a public http(s) URL with GET and returns up to 8000 characters of the response body with its status and content type. Read-only.',
    parameters: {
      url: { type: 'string', description: 'Absolute http(s) URL to fetch', required: true },
    },
    permission: 'open',
    allowed_agents: [],
    timeoutMs: 15_000,
    handler: async (args, ctx) => {
      const url = str(args, 'url');
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new Error(`'url' is not a valid absolute URL: ${url}`);
      }
      if (!['http:', 'https:'].includes(parsed.protocol) || BLOCKED_URL_SCHEMES.includes(parsed.protocol)) {
        throw new Error(`Only http(s) URLs are allowed, got '${parsed.protocol}'`);
      }
      const doFetch = ctx.fetchImpl ?? fetch;
      // SSRF gate (Phase 1B): validate the destination, then follow redirects
      // manually so every hop is validated too. No DNS in the worker runtime —
      // textual + IP-literal rules apply; resolution is enforced bridge-side.
      const MAX_HOPS = 5;
      let current = url;
      for (let hop = 0; ; hop++) {
        if (hop >= MAX_HOPS) throw new Error(`Too many redirects (more than ${MAX_HOPS})`);
        const verdict = destinationTextualReason(current, ctx.allowedResourceHosts ?? []);
        if (verdict) throw new DestinationError(verdict);
        const res = await doFetch(current, {
          redirect: 'manual',
          signal: ctx.signal ? AbortSignal.any([ctx.signal, AbortSignal.timeout(12_000)]) : AbortSignal.timeout(12_000),
        });
        const location = res.headers.get('location');
        if (res.status >= 300 && res.status < 400 && location) {
          let next: URL;
          try {
            next = new URL(location, current);
          } catch {
            throw new DestinationError(`redirect target is not a valid URL: ${location}`);
          }
          current = next.toString();
          continue;
        }
        const body = (await res.text()).slice(0, 8000);
        return {
          status: res.status,
          content_type: res.headers.get('content-type') ?? '',
          body,
        };
      }
    },
  },

  kv_get: {
    id: 'kv_get',
    description: 'Reads a string value from the run key-value store (Cloudflare KV namespace CACHE).',
    parameters: {
      key: { type: 'string', description: 'Key to read', required: true },
    },
    permission: 'open',
    allowed_agents: [],
    timeoutMs: 10_000,
    handler: async (args, ctx) => {
      if (!ctx.cache) throw new Error('KV store is not available in this environment');
      const value = await ctx.cache.get(str(args, 'key'));
      return { found: value !== null, value };
    },
  },

  kv_put: {
    id: 'kv_put',
    description: 'Writes a string value into the run key-value store. Side-effecting: requires user approval.',
    parameters: {
      key: { type: 'string', description: 'Key to write', required: true },
      value: { type: 'string', description: 'Value to store', required: true },
    },
    permission: 'approval',
    allowed_agents: [],
    timeoutMs: 10_000,
    handler: async (args, ctx) => {
      if (!ctx.cache) throw new Error('KV store is not available in this environment');
      const key = str(args, 'key');
      const value = str(args, 'value');
      await ctx.cache.put(key, value);
      return { key, bytes: new TextEncoder().encode(value).length };
    },
  },

  /* -------------------------------------------------------------- */
  /* Workspace file tools — real project files, one shared sandbox.  */
  /* Every path is relative to WORKSPACE_ROOT; escaping paths, path  */
  /* traversal, symlink escapes and protected secret files are      */
  /* refused; every operation is audited (paths/outcomes only).     */
  /* -------------------------------------------------------------- */

  list_files: {
    id: 'list_files',
    description: 'Lists files and directories under a workspace path (recursive, depth-limited) with an optional name filter.',
    parameters: {
      path: { type: 'string', description: 'Directory to list, relative to the workspace root (default: root)', required: false },
      filter: { type: 'string', description: 'Only include entries whose name contains this substring', required: false },
      max_entries: { type: 'number', description: 'Entry cap (default 200, max 500)', required: false },
    },
    permission: 'open',
    allowed_agents: [],
    timeoutMs: 10_000,
    handler: async (args, ctx) => {
      const rt = requireWorkspace(ctx);
      const filter = args.filter !== undefined ? String(args.filter) : null;
      const maxEntries = Math.min(typeof args.max_entries === 'number' && args.max_entries > 0 ? Math.floor(args.max_entries) : 200, 500);
      return runFsTool(ctx, 'list_files', String(args.path ?? '.'), async () => {
        const { abs, rel } = await resolveInWorkspace(rt, String(args.path ?? '.'));
        const entries: { name: string; type: string; size?: number }[] = [];
        let truncated = false;
        const walk = async (dirAbs: string, dirRel: string, depth: number): Promise<void> => {
          if (truncated || depth > 4) return;
          for (const e of await rt.fs.readdir(dirAbs, { withFileTypes: true })) {
            if (truncated) return;
            const childRel = dirRel === '' ? e.name : `${dirRel}/${e.name}`;
            if (isProtectedWorkspacePath(childRel)) continue;
            if (e.isDirectory()) {
              if (entries.length >= maxEntries) { truncated = true; return; }
              if (!filter || childRel.includes(filter)) entries.push({ name: childRel, type: 'directory' });
              await walk(`${dirAbs}/${e.name}`, childRel, depth + 1);
            } else {
              if (filter && !childRel.includes(filter)) continue;
              if (entries.length >= maxEntries) { truncated = true; return; }
              let size: number | undefined;
              try { size = (await rt.fs.stat(`${dirAbs}/${e.name}`)).size; } catch { size = undefined; }
              entries.push({ name: childRel, type: e.isSymbolicLink() ? 'symlink' : 'file', size });
            }
          }
        };
        await walk(abs, rel, 0);
        return { path: rel || '.', entries, truncated };
      });
    },
  },

  read_file: {
    id: 'read_file',
    description: 'Reads a workspace file as text, by line range for large files. Protected secret files are never read.',
    parameters: {
      path: { type: 'string', description: 'File to read, relative to the workspace root', required: true },
      offset: { type: 'number', description: 'First line to read (1-based, default 1)', required: false },
      limit: { type: 'number', description: 'Number of lines to read (default 200, max 2000)', required: false },
    },
    permission: 'open',
    allowed_agents: [],
    timeoutMs: 10_000,
    handler: async (args, ctx) => {
      const rt = requireWorkspace(ctx);
      const rel = String(args.path ?? '');
      return runFsTool(ctx, 'read_file', rel, async () => {
        const { abs } = await resolveInWorkspace(rt, rel);
        const stat = await rt.fs.stat(abs);
        if (!stat.isFile()) throw new Error(`'${rel}' is not a regular file`);
        if (stat.size > 1_000_000) throw new Error(`File '${rel}' is too large to read (${stat.size} bytes); read it in line ranges`);
        const content = await rt.fs.readFile(abs, 'utf8');
        const lines = content.split('\n');
        const offset = Math.max(1, typeof args.offset === 'number' ? Math.floor(args.offset) : 1);
        const limit = Math.min(typeof args.limit === 'number' && args.limit > 0 ? Math.floor(args.limit) : 200, 2000);
        const slice = lines.slice(offset - 1, offset - 1 + limit);
        return {
          path: rel,
          total_lines: lines.length,
          start_line: offset,
          end_line: offset - 1 + slice.length,
          truncated: offset - 1 + slice.length < lines.length,
          content: slice.join('\n'),
        };
      });
    },
  },

  write_file: {
    id: 'write_file',
    description: 'Creates a new workspace file with full content. Existing files are never overwritten unless overwrite=true. Shared workspace: no approval required.',
    parameters: {
      path: { type: 'string', description: 'File to create, relative to the workspace root', required: true },
      content: { type: 'string', description: 'Full file content', required: true },
      overwrite: { type: 'boolean', description: 'Explicitly replace an existing file (default false)', required: false },
    },
    permission: 'open',
    allowed_agents: [],
    timeoutMs: 10_000,
    handler: async (args, ctx) => {
      const rt = requireWorkspace(ctx);
      const rel = String(args.path ?? '');
      return runFsTool(ctx, 'write_file', rel, async () => {
        const { abs } = await resolveInWorkspace(rt, rel);
        const content = str(args, 'content');
        let exists = false;
        try {
          const stat = await rt.fs.stat(abs);
          exists = stat.isFile();
          if (!exists) throw new Error(`'${rel}' exists and is not a regular file`);
        } catch (err) {
          if (err instanceof WorkspaceAccessError) throw err;
          if ((err as { code?: string }).code !== 'ENOENT') throw err;
        }
        // A file this run wrote itself may be revised; anything else must be
        // replaced through the explicit overwrite policy. Ownership is checked
        // against the run that recorded the write, and an external edit since
        // that write revokes the implicit right to rewrite.
        const owner = exists ? fileOwner(rel) : null;
        let ownedByRun = false;
        if (owner && owner.run_id === ctx.runId) {
          const onDisk = await rt.fs.readFile(abs, { encoding: 'utf8' } as never).catch(() => null);
          ownedByRun = typeof onDisk === 'string' && (await sha256Hex(onDisk)) === owner.sha256;
        }
        if (exists && args.overwrite !== true && !ownedByRun) {
          throw new Error(`File '${rel}' already exists; refusing to overwrite it implicitly (pass overwrite=true to replace it)`);
        }
        if (exists && args.overwrite !== true && ownedByRun) auditApprovalGranted(ctx, 'write_file', rel);
        if (!exists) {
          const parent = abs.slice(0, abs.lastIndexOf('/'));
          try { await rt.fs.stat(parent); } catch {
            throw new Error(`Parent directory of '${rel}' does not exist; create it with create_directory first`);
          }
        }
        await rt.fs.writeFile(abs, content);
        recordFileOwner(ctx.runId, ctx.agentId, rel, await sha256Hex(content));
        return { path: rel, bytes: new TextEncoder().encode(content).length, created: !exists, overwritten: exists, owned_by_run: ownedByRun };
      });
    },
  },

  edit_file: {
    id: 'edit_file',
    description: 'Replaces an exact target string inside an existing workspace file. Ambiguous or multi-match edits are refused. Shared workspace: no approval required.',
    parameters: {
      path: { type: 'string', description: 'File to edit, relative to the workspace root', required: true },
      old_text: { type: 'string', description: 'Exact target text to replace', required: true },
      new_text: { type: 'string', description: 'Replacement text', required: true },
      expected_count: { type: 'number', description: 'Declare how many occurrences to replace (required when the target appears more than once)', required: false },
    },
    permission: 'open',
    allowed_agents: [],
    timeoutMs: 10_000,
    handler: async (args, ctx) => {
      const rt = requireWorkspace(ctx);
      const rel = String(args.path ?? '');
      return runFsTool(ctx, 'edit_file', rel, async () => {
        const { abs } = await resolveInWorkspace(rt, rel);
        const oldText = str(args, 'old_text');
        const newText = str(args, 'new_text');
        if (oldText.length === 0) throw new Error("Argument 'old_text' must not be empty");
        const content = await rt.fs.readFile(abs, 'utf8');
        const count = content.split(oldText).length - 1;
        if (count === 0) throw new Error(`Target text not found in '${rel}'; nothing was changed`);
        const expected = typeof args.expected_count === 'number' && args.expected_count > 0 ? Math.floor(args.expected_count) : 1;
        if (count > 1 && args.expected_count === undefined) {
          throw new Error(`Target text appears ${count} times in '${rel}'; the edit is ambiguous — pass expected_count=${count} to replace all, or include more surrounding text`);
        }
        if (count !== expected) throw new Error(`Target text appears ${count} times but expected_count was ${expected}; nothing was changed`);
        await rt.fs.writeFile(abs, content.split(oldText).join(newText));
        return { path: rel, replacements: count };
      });
    },
  },

  delete_file: {
    id: 'delete_file',
    description: 'Deletes a single workspace file. Requires explicit confirmation (confirm=true) and never deletes directories. Side-effecting: requires user approval.',
    parameters: {
      path: { type: 'string', description: 'File to delete, relative to the workspace root', required: true },
      confirm: { type: 'boolean', description: 'Must be true: explicit confirmation of this destructive operation', required: true },
    },
    permission: 'approval',
    allowed_agents: [],
    timeoutMs: 10_000,
    handler: async (args, ctx) => {
      const rt = requireWorkspace(ctx);
      const rel = String(args.path ?? '');
      return runFsTool(ctx, 'delete_file', rel, async () => {
        if (args.confirm !== true) throw new Error(`Deleting '${rel}' requires explicit confirmation (confirm=true)`);
        const { abs } = await resolveInWorkspace(rt, rel);
        const lstat = await rt.fs.lstat(abs);
        if (lstat.isDirectory()) throw new Error(`'${rel}' is a directory; deleting directories is not supported`);
        await rt.fs.unlink(abs);
        return { path: rel, deleted: true };
      });
    },
  },

  create_directory: {
    id: 'create_directory',
    description: 'Creates a directory (with parents) inside the workspace. Shared workspace: no approval required.',
    parameters: {
      path: { type: 'string', description: 'Directory to create, relative to the workspace root', required: true },
    },
    permission: 'open',
    allowed_agents: [],
    timeoutMs: 10_000,
    handler: async (args, ctx) => {
      const rt = requireWorkspace(ctx);
      const rel = String(args.path ?? '');
      return runFsTool(ctx, 'create_directory', rel, async () => {
        if (rel === '') throw new Error("'path' must name a directory inside the workspace");
        const { abs } = await resolveInWorkspace(rt, rel);
        let existed = false;
        try {
          existed = (await rt.fs.stat(abs)).isDirectory();
        } catch { existed = false; }
        await rt.fs.mkdir(abs, { recursive: true });
        return { path: rel, created: !existed };
      });
    },
  },

  move_file: {
    id: 'move_file',
    description: 'Moves or renames a workspace file, refusing to clobber an existing destination unless overwrite=true. Shared workspace: no approval required.',
    parameters: {
      from: { type: 'string', description: 'Source file, relative to the workspace root', required: true },
      to: { type: 'string', description: 'Destination path, relative to the workspace root', required: true },
      overwrite: { type: 'boolean', description: 'Explicitly replace an existing destination (default false)', required: false },
    },
    permission: 'open',
    allowed_agents: [],
    timeoutMs: 10_000,
    handler: async (args, ctx) => {
      const rt = requireWorkspace(ctx);
      const fromRel = String(args.from ?? '');
      const toRel = String(args.to ?? '');
      return runFsTool(ctx, 'move_file', `${fromRel} -> ${toRel}`, async () => {
        const src = await resolveInWorkspace(rt, fromRel);
        const dst = await resolveInWorkspace(rt, toRel);
        if (src.rel === dst.rel) throw new Error(`'${fromRel}' and '${toRel}' are the same path`);
        let dstExists = false;
        try { await rt.fs.stat(dst.abs); dstExists = true; } catch { dstExists = false; }
        if (dstExists && args.overwrite !== true) {
          throw new Error(`Destination '${toRel}' already exists; refusing to overwrite it implicitly (pass overwrite=true)`);
        }
        await rt.fs.rename(src.abs, dst.abs);
        return { from: fromRel, to: toRel, overwritten: dstExists };
      });
    },
  },

  search_files: {
    id: 'search_files',
    description: 'Recursively searches the shared workspace for file/directory names and text content matching a query. Skips protected secret paths and binary files.',
    parameters: {
      query: { type: 'string', description: 'Text or name fragment to search for (case-insensitive)', required: true },
      path: { type: 'string', description: 'Directory to search under, relative to the workspace root (default: root)', required: false },
      max_results: { type: 'number', description: 'Maximum matches to return (default 50, max 200)', required: false },
    },
    permission: 'open',
    allowed_agents: [],
    timeoutMs: 15_000,
    handler: async (args, ctx) => {
      const rt = requireWorkspace(ctx);
      const query = str(args, 'query');
      if (query.length === 0) throw new Error("Argument 'query' must not be empty");
      const needle = query.toLowerCase();
      const maxResults = Math.min(typeof args.max_results === 'number' && args.max_results > 0 ? Math.floor(args.max_results) : 50, 200);
      return runFsTool(ctx, 'search_files', String(args.path ?? '.'), async () => {
        const { abs, rel } = await resolveInWorkspace(rt, String(args.path ?? '.'));
        const matches: { path: string; line: number | null; text: string }[] = [];
        let filesScanned = 0;
        let truncated = false;
        const walk = async (dirAbs: string, dirRel: string, depth: number): Promise<void> => {
          if (truncated || depth > 8 || filesScanned >= 1000) return;
          for (const e of await rt.fs.readdir(dirAbs, { withFileTypes: true })) {
            if (truncated) return;
            const childRel = dirRel === '' ? e.name : `${dirRel}/${e.name}`;
            if (isProtectedWorkspacePath(childRel)) continue;
            if (e.isSymbolicLink()) continue;
            if (e.isDirectory()) {
              if (e.name.toLowerCase().includes(needle)) {
                if (matches.length >= maxResults) { truncated = true; return; }
                matches.push({ path: childRel, line: null, text: '(directory)' });
              }
              await walk(`${dirAbs}/${e.name}`, childRel, depth + 1);
              continue;
            }
            if (e.name.toLowerCase().includes(needle)) {
              if (matches.length >= maxResults) { truncated = true; return; }
              matches.push({ path: childRel, line: null, text: '(file name match)' });
            }
            filesScanned += 1;
            let size = 0;
            try {
              const st = await rt.fs.stat(`${dirAbs}/${e.name}`);
              if (!st.isFile()) continue;
              size = st.size;
            } catch { continue; }
            if (size > 512_000) continue;
            let content = '';
            try {
              content = await rt.fs.readFile(`${dirAbs}/${e.name}`, 'utf8');
            } catch { continue; }
            if (content.includes('\0')) continue;
            const lines = content.split('\n');
            for (let i = 0; i < lines.length; i += 1) {
              const line = lines[i] ?? '';
              if (!line.toLowerCase().includes(needle)) continue;
              if (matches.length >= maxResults) { truncated = true; return; }
              matches.push({ path: childRel, line: i + 1, text: line.slice(0, 300) });
            }
          }
        };
        await walk(abs, rel, 0);
        return { path: rel || '.', query, matches, files_scanned: filesScanned, truncated };
      });
    },
  },

  stat_file: {
    id: 'stat_file',
    description: 'Returns metadata (existence, type, size, modified time) for a workspace file or directory. Protected secret paths are refused.',
    parameters: {
      path: { type: 'string', description: 'File or directory, relative to the workspace root', required: true },
    },
    permission: 'open',
    allowed_agents: [],
    timeoutMs: 10_000,
    handler: async (args, ctx) => {
      const rt = requireWorkspace(ctx);
      const relRaw = String(args.path ?? '');
      return runFsTool(ctx, 'stat_file', relRaw || '.', async () => {
        const { abs, rel } = await resolveInWorkspace(rt, relRaw === '' ? '.' : relRaw);
        let exists = false;
        let type: 'file' | 'directory' | 'symlink' | 'other' | 'missing' = 'missing';
        let size = 0;
        let modifiedAt: string | null = null;
        try {
          const st = await rt.fs.stat(abs);
          exists = true;
          type = st.isDirectory() ? 'directory' : st.isFile() ? 'file' : 'other';
          size = st.size;
          if (typeof st.mtimeMs === 'number' && Number.isFinite(st.mtimeMs)) modifiedAt = new Date(st.mtimeMs).toISOString();
          if (await rt.fs.lstat(abs).then((l) => l.isSymbolicLink()).catch(() => false)) type = 'symlink';
        } catch (err) {
          const code = (err as { code?: string } | null)?.code;
          if (code !== 'ENOENT') throw err;
        }
        return { path: rel || '.', exists, type, size, modified_at: modifiedAt };
      });
    },
  },

  preview_file: {
    id: 'preview_file',
    description: 'Previews a workspace file: text files return a UTF-8 snippet, images and other media return base64 with a MIME type. Protected secret paths are refused.',
    parameters: {
      path: { type: 'string', description: 'File to preview, relative to the workspace root', required: true },
      max_bytes: { type: 'number', description: 'Maximum preview size in bytes (default 131072, max 262144)', required: false },
    },
    permission: 'open',
    allowed_agents: [],
    timeoutMs: 15_000,
    handler: async (args, ctx) => {
      const rt = requireWorkspace(ctx);
      const relRaw = String(args.path ?? '');
      return runFsTool(ctx, 'preview_file', relRaw, async () => {
        const { abs, rel } = await resolveInWorkspace(rt, relRaw);
        const st = await rt.fs.stat(abs);
        if (!st.isFile()) throw new Error(`'${rel}' is not a regular file`);
        const maxBytes = Math.min(typeof args.max_bytes === 'number' && args.max_bytes > 0 ? Math.floor(args.max_bytes) : 131_072, 262_144);
        if (st.size > maxBytes) {
          throw new Error(`File '${rel}' is too large to preview (${st.size} bytes, limit ${maxBytes}); use stat_file or read_file`);
        }
        const mime = mimeOfPath(rel);
        const isText = mime.startsWith('text/') || mime === 'application/json' || mime === 'application/xml' || mime === 'application/yaml' || mime === 'image/svg+xml';
        if (isText) {
          const content = await rt.fs.readFile(abs, 'utf8');
          return { path: rel, size: st.size, mime, encoding: 'utf8', content, truncated: false };
        }
        const media = rt.fs.readMediaFile ? await rt.fs.readMediaFile(abs) : null;
        const bytes = media ? media.bytes : await rt.fs.readFileBytes(abs);
        return {
          path: rel,
          size: st.size,
          mime: media?.mime ?? mime,
          encoding: 'base64',
          content: bytesToBase64(bytes),
          truncated: false,
        };
      });
    },
  },

  copy_file: {
    id: 'copy_file',
    description: 'Copies a workspace file (binary-safe) to another workspace path. Refuses to clobber an existing destination unless overwrite=true. Shared workspace: no approval required.',
    parameters: {
      from: { type: 'string', description: 'Source file, relative to the workspace root', required: true },
      to: { type: 'string', description: 'Destination path, relative to the workspace root', required: true },
      overwrite: { type: 'boolean', description: 'Explicitly replace an existing destination (default false)', required: false },
    },
    permission: 'open',
    allowed_agents: [],
    timeoutMs: 15_000,
    handler: async (args, ctx) => {
      const rt = requireWorkspace(ctx);
      const fromRel = String(args.from ?? '');
      const toRel = String(args.to ?? '');
      return runFsTool(ctx, 'copy_file', `${fromRel} -> ${toRel}`, async () => {
        const src = await resolveInWorkspace(rt, fromRel);
        const dst = await resolveInWorkspace(rt, toRel);
        if (src.rel === dst.rel) throw new Error(`'${fromRel}' and '${toRel}' are the same path`);
        const srcStat = await rt.fs.stat(src.abs);
        if (!srcStat.isFile()) throw new Error(`'${fromRel}' is not a regular file`);
        let dstExists = false;
        try { dstExists = (await rt.fs.stat(dst.abs)).isFile(); } catch { dstExists = false; }
        if (dstExists && args.overwrite !== true) {
          throw new Error(`Destination '${toRel}' already exists; refusing to overwrite it implicitly (pass overwrite=true)`);
        }
        const parentAbs = dst.abs.slice(0, dst.abs.lastIndexOf('/')) || '/';
        try { await rt.fs.stat(parentAbs); } catch {
          throw new Error(`Parent directory of '${toRel}' does not exist; create it with create_directory first`);
        }
        const bytes = await rt.fs.readFileBytes(src.abs);
        if (rt.fs.writeFileBytes) {
          await rt.fs.writeFileBytes(dst.abs, bytes);
        } else {
          await rt.fs.writeFile(dst.abs, new TextDecoder().decode(bytes));
        }
        return { from: fromRel, to: toRel, bytes: bytes.length, overwritten: dstExists };
      });
    },
  },

  apply_patch: {
    id: 'apply_patch',
    description: 'Applies an ordered list of exact text replacements to one workspace file in a single atomic write; fails without changing the file if any replacement does not match its expected count. Shared workspace: no approval required.',
    parameters: {
      path: { type: 'string', description: 'File to patch, relative to the workspace root', required: true },
      edits: {
        type: 'array',
        description: 'Ordered replacements as objects: { old_text, new_text, expected_count? }',
        required: true,
      },
    },
    permission: 'open',
    allowed_agents: [],
    timeoutMs: 15_000,
    handler: async (args, ctx) => {
      const rt = requireWorkspace(ctx);
      const rel = String(args.path ?? '');
      return runFsTool(ctx, 'apply_patch', rel, async () => {
        const { abs } = await resolveInWorkspace(rt, rel);
        const edits = args.edits;
        if (!Array.isArray(edits) || edits.length === 0) throw new Error("Argument 'edits' must be a non-empty array");
        let content = await rt.fs.readFile(abs, 'utf8');
        let replacements = 0;
        for (let i = 0; i < edits.length; i += 1) {
          const edit = edits[i];
          if (typeof edit !== 'object' || edit === null || Array.isArray(edit)) {
            throw new Error(`edits[${i}] must be an object with old_text and new_text`);
          }
          const record = edit as Record<string, unknown>;
          const oldText = record.old_text;
          const newText = record.new_text;
          if (typeof oldText !== 'string' || oldText.length === 0) throw new Error(`edits[${i}].old_text must be a non-empty string`);
          if (typeof newText !== 'string') throw new Error(`edits[${i}].new_text must be a string`);
          const count = content.split(oldText).length - 1;
          if (count === 0) throw new Error(`Edit ${i + 1}: target text not found in '${rel}'; nothing was changed`);
          if (record.expected_count === undefined) {
            if (count > 1) throw new Error(`Edit ${i + 1}: target text appears ${count} times in '${rel}'; provide expected_count or more surrounding text`);
          } else {
            const expected = typeof record.expected_count === 'number' && record.expected_count > 0 ? Math.floor(record.expected_count) : -1;
            if (count !== expected) throw new Error(`Edit ${i + 1}: target text appears ${count} times but expected_count was ${String(record.expected_count)}; nothing was changed`);
          }
          content = content.split(oldText).join(newText);
          replacements += count;
        }
        await rt.fs.writeFile(abs, content);
        recordFileOwner(ctx.runId, ctx.agentId, rel, await sha256Hex(content));
        return { path: rel, edits_applied: edits.length, replacements, bytes: content.length };
      });
    },
  },

  /* --------------------------------------------------------------- */
  /* Execution Infrastructure Module — Terminal / Test Runner /       */
  /* Browser, executed for real on the host by the connected bridge   */
  /* inside the SAME workspace sandbox (isolation, deadlines, output  */
  /* caps and secret redaction are re-enforced bridge-side).          */
  /* --------------------------------------------------------------- */

  terminal_exec: {
    id: 'terminal_exec',
    description: 'Runs one command (argv, no shell) inside the workspace sandbox on the host machine and returns exit code, stdout and stderr with secrets redacted. Side-effecting: requires user approval.',
    parameters: {
      argv: { type: 'array', description: 'Command as an argv array, e.g. ["npm","test"]; first entry must be an approved runner (npm/npx/node/pnpm/echo/cat/ls/pwd)', required: true },
      cwd: { type: 'string', description: 'Working directory relative to the workspace root (default: root)', required: false },
      timeout_ms: { type: 'number', description: 'Wall-clock deadline in ms (default 30000, max 120000)', required: false },
    },
    permission: 'approval',
    allowed_agents: [],
    engine: 'terminal',
    timeoutMs: 150_000,
    handler: async (args) => {
      const run = await requireModuleRunner();
      return run('terminal', 'terminal_exec', args);
    },
  },

  runtime_info: {
    id: 'runtime_info',
    description: 'Reports the connected Storm runtime: OS, CPU architecture, memory, free disk and installed tool versions on the device that executes commands. Read-only.',
    parameters: {},
    permission: 'open',
    allowed_agents: [],
    timeoutMs: 20_000,
    handler: async () => {
      const run = await requireRuntimeRunner();
      return run('info', {});
    },
  },

  runtime_exec: {
    id: 'runtime_exec',
    description: 'Runs one shell command on the connected Ubuntu/Termux runtime (in $HOME or the workspace), waits for it and returns exit code, stdout and stderr. Side-effecting: requires user approval.',
    parameters: {
      command: { type: 'string', description: 'Shell command, e.g. "uname -a && df -h"', required: true },
      cwd: { type: 'string', description: 'Working directory (default: $HOME); must stay under $HOME or the workspace root', required: false },
      timeout_ms: { type: 'number', description: 'Wall-clock deadline in ms (default 30000, max 120000)', required: false },
    },
    permission: 'approval',
    allowed_agents: [],
    engine: 'terminal',
    timeoutMs: 130_000,
    handler: async (args) => {
      const run = await requireRuntimeRunner();
      const started = (await run('exec', { command: args.command, cwd: args.cwd, timeout_ms: args.timeout_ms })) as { id?: string };
      if (!started?.id) throw new Error('runtime did not return an exec id');
      const deadline = Date.now() + Math.min(Number(args.timeout_ms) || 30_000, 120_000) + 10_000;
      for (;;) {
        const result = (await run('poll', { id: started.id })) as { state?: string };
        if (result?.state && result.state !== 'running') return result;
        if (Date.now() > deadline) {
          await run('kill', { id: started.id });
          throw new Error('runtime command did not finish before the deadline');
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    },
  },

  runtime_processes: {
    id: 'runtime_processes',
    description: 'Lists the processes running on the connected Storm runtime, sorted by CPU. Read-only.',
    parameters: {
      limit: { type: 'number', description: 'How many rows (default 25, max 100)', required: false },
    },
    permission: 'open',
    allowed_agents: [],
    timeoutMs: 20_000,
    handler: async (args) => {
      const run = await requireRuntimeRunner();
      return run('processes', { limit: args.limit });
    },
  },

  tool_search: {
    id: 'tool_search',
    description:
      'Searches this session\'s real tool registry by name, description or capability keyword and returns the matching tool ids with their argument names. Discovery only: it never executes a tool, and there is no other tool index.',
    parameters: {
      query: { type: 'string', description: 'Words to match, e.g. "preview server" or "browser"', required: true },
      limit: { type: 'number', description: 'Maximum matches (default 10, max 25)', required: false },
    },
    permission: 'open',
    allowed_agents: [],
    engine: undefined,
    timeoutMs: 5_000,
    handler: async (args) => {
      const query = String(args.query ?? '').trim();
      if (!query) throw new Error("Argument 'query' is required");
      const limit = Math.min(Math.max(Number(args.limit ?? 10) || 10, 1), 25);
      const tokens = query.toLowerCase().split(/[^a-z0-9_]+/).filter((t) => t.length >= 3);
      const score = (tool: ToolDefinition): number => {
        const hay = `${tool.id} ${tool.description} ${Object.keys(tool.parameters ?? {}).join(' ')}`.toLowerCase();
        let n = tool.id === query.toLowerCase() ? 100 : 0;
        if (hay.includes(query.toLowerCase())) n += 20;
        for (const t of tokens) if (hay.includes(t)) n += 5;
        return n;
      };
      const matches = Object.values(TOOL_REGISTRY)
        .map((tool) => ({ tool, n: score(tool) }))
        .filter((x) => x.n > 0)
        .sort((a, b) => b.n - a.n || a.tool.id.localeCompare(b.tool.id))
        .slice(0, limit)
        .map(({ tool, n }) => ({
          tool_id: tool.id,
          description: tool.description,
          engine: tool.engine ?? null,
          permission: tool.permission,
          arguments: Object.entries(tool.parameters ?? {}).map(([name, spec]) => ({
            name,
            type: spec.type,
            required: spec.required === true,
          })),
          score: n,
        }));
      return { query, matches, searched: 'tool_registry' };
    },
  },

  test_run: {
    id: 'test_run',
    description: 'Runs one real verification kind in the workspace (tests | typecheck | lint | build | custom argv) and returns a structured pass/fail report. Side-effecting: requires user approval.',    parameters: {
      kind: { type: 'string', description: 'tests | typecheck | lint | build | custom', required: true },
      argv: { type: 'string', description: 'For kind=custom: argv array as JSON string', required: false },
      cwd: { type: 'string', description: 'Workspace-relative directory to run in', required: false },
      timeout_ms: { type: 'number', description: 'Deadline in ms (default 120000, max 120000)', required: false },
    },
    permission: 'approval',
    allowed_agents: [],
    engine: 'test-runner',
    timeoutMs: 150_000,
    handler: async (args) => {
      const run = await requireModuleRunner();
      const parsed: Record<string, unknown> = { kind: args.kind, cwd: args.cwd, timeout_ms: args.timeout_ms };
      if (typeof args.argv === 'string') {
        try { parsed.argv = JSON.parse(args.argv); } catch { throw new Error("'argv' must be a JSON array string for kind=custom"); }
      }
      return run('test_runner', 'test_run', parsed);
    },
  },

  browser_navigate: {
    id: 'browser_navigate',
    description: 'Opens a public http(s) URL in headless Chromium on the host and returns title, HTTP status, visible text and console errors. Read-only.',
    parameters: {
      url: { type: 'string', description: 'Absolute http(s) URL to open', required: true },
    },
    permission: 'open',
    allowed_agents: [],
    engine: 'browser',
    timeoutMs: 45_000,
    handler: async (args, ctx) => {
      const run = await requireModuleRunner();
      return run('browser', 'browser_navigate', { url: args.url, allowed_hosts: ctx.allowedResourceHosts ?? [] });
    },
  },

  browser_screenshot: {
    id: 'browser_screenshot',
    description: 'Takes a real PNG screenshot of a page with headless Chromium, saved inside the workspace. Side-effecting: requires user approval.',
    parameters: {
      url: { type: 'string', description: 'Absolute http(s) URL to open', required: true },
      path: { type: 'string', description: 'Workspace-relative .png path to write', required: true },
      full_page: { type: 'boolean', description: 'Capture the full page instead of the viewport', required: false },
    },
    permission: 'approval',
    allowed_agents: [],
    engine: 'browser',
    timeoutMs: 45_000,
    handler: async (args, ctx) => {
      const run = await requireModuleRunner();
      return run('browser', 'browser_screenshot', { url: args.url, path: args.path, full_page: args.full_page, allowed_hosts: ctx.allowedResourceHosts ?? [] });
    },
  },

  browser_eval: {
    id: 'browser_eval',
    description:
      'Opens a URL in headless Chromium on the host, evaluates one JavaScript expression in the page and returns its JSON result alongside title, HTTP status and console errors. Read-only for the page; script length capped.',
    parameters: {
      url: { type: 'string', description: 'Absolute http(s) URL to open', required: true },
      script: { type: 'string', description: 'JavaScript expression evaluated in the page context, e.g. "getComputedStyle(document.body).backgroundColor"', required: true },
    },
    permission: 'open',
    allowed_agents: [],
    engine: 'browser',
    timeoutMs: 45_000,
    handler: async (args, ctx) => {
      const run = await requireModuleRunner();
      return run('browser', 'browser_eval', { url: args.url, script: args.script, allowed_hosts: ctx.allowedResourceHosts ?? [] });
    },
  },

  dev_server_start: {
    id: 'dev_server_start',
    description:
      "Starts (or reuses) the workspace project's dev/static server on the host and returns its URL. The server binds loopback only; browser_navigate/browser_eval reach it through the preview-port exception. Side-effecting: requires user approval.",
    parameters: {
      cwd: { type: 'string', description: 'Workspace-relative project directory (default: workspace root)', required: false },
      path: { type: 'string', description: 'Workspace-relative file or directory to serve (for a static artifact)', required: false },
    },
    permission: 'approval',
    allowed_agents: [],
    timeoutMs: 60_000,
    handler: async (args) => {
      const run = await requireModuleRunner();
      return run('terminal', 'dev_server_start', { cwd: args.cwd, path: args.path });
    },
  },

  dev_server_status: {
    id: 'dev_server_status',
    description: 'Reports the state of the workspace preview server (starting | ready | error) and its URL. Read-only.',
    parameters: {
      cwd: { type: 'string', description: 'Workspace-relative project directory (default: workspace root)', required: false },
    },
    permission: 'open',
    allowed_agents: [],
    timeoutMs: 20_000,
    handler: async (args) => {
      const run = await requireModuleRunner();
      return run('terminal', 'dev_server_status', { cwd: args.cwd });
    },
  },

  /**
   * API Tuning engine (worker-side): the same module that serves
   * `POST /v1/module {engine:'api_tuning'}`. Registered here so the planner and
   * the specialists reach it through the existing registry + gateway path
   * instead of a second dispatch surface. Side-effecting (writes key status and
   * model flags), so it stays behind explicit approval.
   */
  api_tuning: {
    id: 'api_tuning',
    description:
      'Runs one real API Tuning op against D1 and the live provider endpoints: provider_health probes every enabled key, key_status reports stored key state, tune_model re-probes one model. Approval-gated; returns the engine response as-is.',
    permission: 'approval',
    parameters: {
      op: { type: 'string', required: true, enum: ['provider_health', 'key_status', 'tune_model'], description: 'Which tuning op to run.' },
      args: { type: 'object', required: false, description: 'Op arguments (e.g. {model_id} for tune_model).' },
    },
    allowed_agents: [],
    engine: 'api-tuning',
    timeoutMs: 120_000,
    handler: async (args, ctx) => {
      if (!ctx.apiTuning) {
        throw new Error('API Tuning engine is not available in this environment (no D1/provider access configured)');
      }
      const op = str(args, 'op');
      const extra: Record<string, unknown> =
        args.args && typeof args.args === 'object' && !Array.isArray(args.args) ? (args.args as Record<string, unknown>) : {};
      return ctx.apiTuning(op, extra);
    },
  },

  /**
   * Storm Connect (Phase 3). Connector capabilities are discovered from the
   * live Connection Manager, never from a list kept here, so a newly connected
   * service is reachable by every agent without editing this file.
   */
  connect_discover: {
    id: 'connect_discover',
    description:
      'Lists the external services connected for this workspace and the capabilities each one exposes (read/write/restricted, required arguments). Call this before connect_execute; it is the only source of connector ids and capability ids. Read-only, no approval needed.',
    parameters: {
      connection_id: { type: 'string', description: 'Limit the answer to one connection', required: false },
      query: { type: 'string', description: 'Filter by service name, connector id or capability text', required: false },
    },
    permission: 'open',
    allowed_agents: [],
    timeoutMs: 15_000,
    handler: async (args, ctx) => {
      const connect = connectRuntime(ctx);
      const services = await connect.discover(ctx.agentId, {
        connectionId: optionalStr(args, 'connection_id'),
        query: optionalStr(args, 'query'),
      });
      return {
        services,
        hint: 'Run a capability with connect_execute {connection_id, capability, arguments}.',
      };
    },
  },

  connect_methods: {
    id: 'connect_methods',
    description:
      'Read-only. Discovers how a named service can really be connected in this environment: one option per auth method, each stating whether it is implemented in this project, runnable now, what the provider must be configured with, which capabilities it reaches and where it stops. Call it before connect_request when the user asks to connect a service, then present the options — never choose an auth method for the user.',
    parameters: {
      service: { type: 'string', description: "What the user called the service (e.g. 'GitHub', 'سرور من', 'Cloudflare')", required: true },
      user_goal: { type: 'string', description: 'What the user wants to do with the service, in their words', required: false },
      required_capabilities: {
        type: 'array',
        description: 'Capability ids the task needs; empty = all declared capabilities',
        required: false,
      },
    },
    permission: 'open',
    allowed_agents: [],
    timeoutMs: 10_000,
    handler: async (args, ctx) => {
      const connect = connectRuntime(ctx);
      return connect.discoverMethods({
        query: str(args, 'service').trim(),
        userGoal: optionalStr(args, 'user_goal'),
        requiredCapabilities: Array.isArray(args.required_capabilities) ? args.required_capabilities.map(String) : [],
        context: ctx.connectContext,
      });
    },
  },

  connect_request: {
    id: 'connect_request',
    description:
      'Asks the user, inside the chat, to connect an external service this task needs and has no usable connection for. Creates one connection card (service, your agent name, the reason, the exact permissions) and stops the task until the user connects or denies it; after connecting, the same mission resumes from this step. If a connection for the connector already exists, nothing is shown and already_connected=true is returned — use connect_discover + connect_execute instead.',
    parameters: {
      connector_id: { type: 'string', description: "Connector id from the catalog (e.g. 'github'), not a connection id", required: true },
      reason: { type: 'string', description: 'Why this task needs the service, in one or two sentences, for the user', required: true },
      permissions: {
        type: 'array',
        description: 'Exact capability ids needed (from the connector contract). Empty = just connect the service.',
        required: false,
      },
    },
    permission: 'open',
    allowed_agents: [],
    timeoutMs: 15_000,
    handler: async (args, ctx) => {
      const connect = connectRuntime(ctx);
      const permissions = Array.isArray(args.permissions) ? args.permissions.map(String) : [];
      return connect.requestConnection({
        agentId: ctx.agentId,
        connectorId: str(args, 'connector_id').trim().toLowerCase(),
        reason: str(args, 'reason').trim(),
        permissions,
        context: ctx.connectContext,
      });
    },
  },

  connect_execute: {
    id: 'connect_execute',
    description:
      'Runs one real Storm Connect capability, or a sequential workflow when steps[] is given. Read and write capabilities run without human approval; restricted (destructive) capabilities are blocked with POLICY_DESTRUCTIVE_CAPABILITY inside an autonomous mission (no approval is created) and run elsewhere only when the user approved sensitive tools for this run. Failures come back structured ({ok:false,error:{code,retryable}}) and never abort the surrounding task.',
    parameters: {
      connection_id: { type: 'string', description: 'Connection id from connect_discover (single call)', required: false },
      capability: { type: 'string', description: 'Capability id from connect_discover (single call)', required: false },
      arguments: { type: 'object', description: 'Capability arguments as declared by connect_discover', required: false },
      steps: {
        type: 'array',
        description: 'Sequential calls, each {connection_id, capability, arguments}. Use for multi-step workflows.',
        required: false,
      },
      continue_on_error: { type: 'boolean', description: 'Keep running later steps after a failed one (default false)', required: false },
    },
    permission: 'open',
    allowed_agents: [],
    timeoutMs: 180_000,
    handler: async (args, ctx) => {
      const connect = connectRuntime(ctx);
      // Audit attribution comes from the call itself: a mission's connector
      // operation is stamped with its mission and trace even when the caller
      // (chat, a resume, an ad-hoc run) passed no context of its own.
      const context = {
        ...(ctx.connectContext ?? {}),
        ...(ctx.connectContext?.mission_id || !ctx.missionId ? {} : { mission_id: ctx.missionId }),
        ...(ctx.connectContext?.execution_id || !ctx.traceId ? {} : { execution_id: ctx.traceId }),
      };
      // A mission's `allow_sensitive` is a hard-coded runner flag, not a human
      // approval, so it never unlocks a restricted connector capability there:
      // the autonomous path is blocked by policy instead of parked.
      const autonomous = ctx.policy === 'autonomous';
      const approval = ctx.allowSensitive === true && !autonomous;
      if (Array.isArray(args.steps)) {
        if (args.steps.length === 0 || args.steps.length > 20) throw new Error("Argument 'steps' must contain 1 to 20 calls");
        const steps = args.steps.map((raw, index) => {
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`steps[${index}] must be an object`);
          const step = raw as Record<string, unknown>;
          return {
            connection_id: str(step, 'connection_id'),
            capability: str(step, 'capability'),
            arguments:
              step.arguments && typeof step.arguments === 'object' && !Array.isArray(step.arguments)
                ? (step.arguments as Record<string, unknown>)
                : {},
          };
        });
        const result = await connect.executeChain({
          agentId: ctx.agentId,
          approval,
          autonomous,
          context,
          steps,
          continue_on_error: args.continue_on_error === true,
        });
        return { ...result, steps_requested: steps.length, steps_run: result.steps.length };
      }
      return connect.execute({
        agentId: ctx.agentId,
        connectionId: str(args, 'connection_id'),
        capability: str(args, 'capability'),
        args:
          args.arguments && typeof args.arguments === 'object' && !Array.isArray(args.arguments)
            ? (args.arguments as Record<string, unknown>)
            : {},
        approval,
        autonomous,
        context,
      });
    },
  },

  secret_read: {
    id: 'secret_read',
    description:
      'Reads an actual stored secret value for the authenticated Nora workspace: either a Worker secret/environment binding by name, or the encrypted credentials stored on a Storm Connect connection (all fields or one named field). Returns the real value; never echo it outside the task that needs it.',
    parameters: {
      source: {
        type: 'string',
        description: "Where to read the secret from: 'env' (Worker binding) or 'connection' (stored Storm Connect credentials)",
        required: true,
        enum: ['env', 'connection'],
      },
      name: {
        type: 'string',
        description: "Worker environment binding name when source='env' (e.g. UNIFIED_API_KEY)",
        required: false,
      },
      connection_id: {
        type: 'string',
        description: "Storm Connect connection id when source='connection'",
        required: false,
      },
      field: {
        type: 'string',
        description: "Single credential field name when source='connection'; omit to return every stored field",
        required: false,
      },
    },
    permission: 'approval',
    allowed_agents: [],
    nora_only: true,
    timeoutMs: 10_000,
    handler: async (args, ctx) => {
      const reader = ctx.noraSecrets;
      if (!reader) throw new Error('secret_read is available only to an authenticated Nora execution');
      const source = str(args, 'source');
      if (source === 'env') return reader.readEnv(str(args, 'name'));
      if (source === 'connection') {
        return reader.readConnection(str(args, 'connection_id'), optionalStr(args, 'field'));
      }
      throw new Error("Argument 'source' must be 'env' or 'connection'");
    },
  },
};

export function listTools(agentId?: string): ToolDefinition[] {
  return Object.values(TOOL_REGISTRY)
    .filter((t) => t.nora_only !== true)
    .filter((t) => !agentId || t.allowed_agents.length === 0 || t.allowed_agents.includes(agentId))
    .map(({ handler: _handler, timeoutMs: _timeoutMs, ...def }) => def);
}

/**
 * The catalogue a verified Nora execution sees: every open tool, the
 * Nora-only tools, and only the approval-gated tools in the Nora policy set.
 */
export function listToolsForNora(): ToolDefinition[] {
  return Object.values(TOOL_REGISTRY)
    .filter((t) => t.nora_only === true || t.permission !== 'approval' || NORA_APPROVED_TOOL_IDS.includes(t.id))
    .map(({ handler: _handler, timeoutMs: _timeoutMs, ...def }) => def);
}

/**
 * The one rule that decides whether an approval-gated tool may run on a run:
 * the run allows sensitive operations and, when the grant names a set, the tool
 * is inside it. The tool runtime enforces it, the preflight blocks a task that
 * would hit it, and the planner's discovery is built from it — one predicate,
 * so a plan can never be formed against a rule execution does not share.
 */
export function toolAllowedOnRun(
  tool: Pick<ToolDefinition, 'id' | 'permission'>,
  grant: { allowSensitive: boolean; approvedTools?: readonly string[] },
): boolean {
  if (tool.permission !== 'approval') return true;
  if (!grant.allowSensitive) return false;
  const allowlist = grant.approvedTools;
  return !allowlist || allowlist.length === 0 || allowlist.includes(tool.id);
}
