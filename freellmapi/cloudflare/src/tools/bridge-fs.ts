/**
 * Bridge-backed workspace — a WorkspaceFsPort over the Local Execution Bridge
 * (the bridge process runs on the host machine and owns the real filesystem;
 * the worker runtime has none). The worker-side sandbox in workspace.ts still
 * runs FIRST on every call — path cleaning, traversal/symlink/protected-path
 * checks and audit all happen here exactly as for a local backend — and the
 * bridge enforces the same rules again on its side. No operation bypasses the
 * Tool Runtime permission gates.
 */
import type { WorkspaceFsPort } from './workspace';
import { FreepiBridgeError } from '../providers/freepi-bridge';

interface FsHubEnv {
  FREEPI_BRIDGE_HUB?: DurableObjectNamespace;
}

/** Low-level RPC to the hub's /fs surface. */
async function bridgeFsCall(env: FsHubEnv, body: Record<string, unknown>): Promise<unknown> {
  if (!env.FREEPI_BRIDGE_HUB) {
    throw new FreepiBridgeError('configuration_error', 'FREEPI_BRIDGE_HUB durable object binding is not configured', 503);
  }
  const stub = env.FREEPI_BRIDGE_HUB.get(env.FREEPI_BRIDGE_HUB.idFromName('primary'));
  let res: Response;
  try {
    res = await stub.fetch(new URL('https://hub/fs'), {
      method: 'POST',
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new FreepiBridgeError('bridge_unreachable', `Bridge hub unreachable: ${err instanceof Error ? err.message : String(err)}`, 502);
  }
  const data = (await res.json()) as { ok?: boolean; result?: unknown; error?: { code?: string; message?: string } | string; error_code?: string };
  if (!res.ok) {
    const message = typeof data.error === 'string' ? data.error : data.error?.message ?? 'bridge fs call failed';
    throw new FreepiBridgeError(res.status === 503 ? 'bridge_offline' : 'bridge_error', message, res.status);
  }
  if (data.ok !== true) {
    // Carry the bridge's own error code (e.g. ENOENT) so callers like the
    // write_file handler can tolerate it — a bare message would lose it.
    const e = new FreepiBridgeError('fs_error', typeof data.error === 'string' ? data.error : 'bridge fs operation failed', 502);
    if (typeof data.error_code === 'string') e.code = data.error_code;
    throw e;
  }
  return data.result;
}

export function createBridgeWorkspace(
  env: FsHubEnv,
  root: string,
  /** Workspace-relative directory the port is confined to (a mission's own dir). */
  prefix = '',
): { root: string; prefix: string; fs: WorkspaceFsPort } {
  const scoped = (value: unknown): unknown => {
    if (typeof value !== 'string') return value;
    if (!prefix) return value;
    if (value === '.' || value === '') return prefix;
    return `${prefix}/${value}`;
  };
  const call = (op: string, extra: Record<string, unknown> = {}) =>
    bridgeFsCall(env, {
      op,
      root,
      ...extra,
      ...(prefix && 'path' in extra ? { path: scoped(extra.path) } : {}),
      ...(prefix && 'from' in extra ? { from: scoped(extra.from) } : {}),
      ...(prefix && 'to' in extra ? { to: scoped(extra.to) } : {}),
    }) as Promise<never>;

  return {
    root,
    prefix,
    fs: {
      async readFile(p) {
        // Line-content goes through read_file's structured result, but the
        // port contract wants raw text: ask the bridge for the whole file
        // (whole:true — the previous limit:2000 cap silently cut files off).
        const out = (await call('read_file', { path: relOf(p, root), whole: true })) as { content: string; truncated: boolean };
        return out.content;
      },
      async readFileBytes(p) {
        // Raw bytes for the binary path: never decoded as UTF-8. The bridge
        // caps the size and refuses anything it cannot read.
        const out = (await call('read_bytes', { path: relOf(p, root) })) as { data_base64: string };
        const binary = atob(out.data_base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
        return bytes;
      },
      async readMediaFile(p) {
        // Display-ready bytes: the bridge sniffs the content, sanitizes SVG and
        // transcodes TIFF/HEIC/HEIF to PNG before anything crosses the wire.
        const out = (await call('read_media', { path: relOf(p, root) })) as { data_base64: string; mime: string };
        const binary = atob(out.data_base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
        return { bytes, mime: out.mime };
      },
      async writeFile(p, data) {
        await call('write_file', { path: relOf(p, root), content: data, overwrite: true });
      },
      async writeFileBytes(p, data) {
        let binary = '';
        for (const byte of data) binary += String.fromCharCode(byte);
        await call('write_bytes', { path: relOf(p, root), data_base64: btoa(binary), overwrite: true });
      },
      async stat(p) {
        const out = (await call('stat_file', { path: relOf(p, root) })) as { is_directory: boolean; is_file: boolean; size: number; mtime_ms?: number | null };
        return {
          isDirectory: () => out.is_directory,
          isFile: () => out.is_file,
          size: out.size,
          ...(typeof out.mtime_ms === 'number' ? { mtimeMs: out.mtime_ms } : {}),
        };
      },
      async lstat(p) {
        const out = (await call('lstat_file', { path: relOf(p, root) })) as { is_directory: boolean; is_file: boolean; is_symbolic_link: boolean };
        return {
          isDirectory: () => out.is_directory,
          isFile: () => out.is_file,
          isSymbolicLink: () => out.is_symbolic_link,
        };
      },
      async readdir(p) {
        // One level, typed entries: the workspace tree must not walk
        // node_modules (list_files recurses and caps at 500 entries).
        const out = (await call('list_dir', { path: relOf(p, root) })) as {
          entries: { name: string; type: string; size?: number }[];
        };
        return out.entries.map((e) => ({
          name: e.name,
          isDirectory: () => e.type === 'directory',
          isFile: () => e.type === 'file',
          isSymbolicLink: () => e.type === 'symlink',
        }));
      },
      async mkdir(p) {
        await call('create_directory', { path: relOf(p, root) });
        return undefined;
      },
      async unlink(p) {
        await call('delete_file', { path: relOf(p, root), confirm: true });
      },
      async rename(oldPath, newPath) {
        await call('move_file', { from: relOf(oldPath, root), to: relOf(newPath, root), overwrite: false });
      },
      async realpath(p) {
        const out = (await call('realpath', { path: relOf(p, root) })) as { realpath: string };
        return out.realpath;
      },
    },
  };
}

/** Create a directory (parents included) relative to the bridge workspace root. */
export async function ensureBridgeDirectory(env: FsHubEnv, root: string, rel: string): Promise<void> {
  await bridgeFsCall(env, { op: 'create_directory', root, path: rel });
}

/** Absolute port paths come straight from resolveInWorkspace — strip the root. */
function relOf(p: string, root: string): string {
  const normRoot = root.replace(/\/+$/, '');
  if (p === normRoot) return '.';
  if (p.startsWith(`${normRoot}/`)) return p.slice(normRoot.length + 1);
  // Already relative (worker sandbox passes absolute; tests may pass relative)
  return p;
}
