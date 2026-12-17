/**
 * Workspace filesystem operations for the FreeLLMAPI bridge — the real
 * project-directory backend the worker's file tools use (the worker runtime
 * has no host filesystem). The SAME sandbox rules as the worker module are
 * re-implemented here and enforced again on this side: relative paths only,
 * no traversal, no symlink escape, protected secret paths refused, outcomes
 * audited (paths only, never content).
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { sniffMedia, sanitizeSvg, imageDimensions, MAX_ATTACHMENT_BYTES } from '../cloudflare/src/tools/media-type.mjs';

export const WORKSPACE_ROOT = process.env.FREEPI_WORKSPACE_ROOT || path.join(process.cwd(), '.workspace');

/** Formats no browser renders: transcoded to PNG in memory before transfer. */
const CONVERTIBLE = new Set(['image/tiff', 'image/heic', 'image/heif']);

export class WorkspaceAccessError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const PROTECTED = [
  /^\.env(\..*)?$/i,
  /\.pem$|\.key$|\.p12$|\.pfx$|\.keystore$/i,
  /(^|\/)id_(rsa|ed25519|ecdsa|dsa)(\..*)?$/i,
  /(^|\/)secrets?\.(json|ya?ml|txt)$/i,
  /(^|\/)credentials(\.json|\.txt)?$/i,
  /^\.ssh(\/|$)/,
  /^\.git(\/|$)/,
  /^\.gitignore$/i,
];

function cleanRelative(rel) {
  if (typeof rel !== 'string' || rel.includes('\0')) throw new WorkspaceAccessError('outside_workspace', 'invalid path');
  if (rel.startsWith('/') || rel.startsWith('\\') || /^[a-zA-Z]:[\\/]/.test(rel) || rel.startsWith('~')) {
    throw new WorkspaceAccessError('outside_workspace', `Absolute paths are not allowed ('${rel}')`);
  }
  const parts = [];
  for (const seg of rel.split(/[\\/]/)) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') throw new WorkspaceAccessError('outside_workspace', `Path traversal ('..') is not allowed ('${rel}')`);
    parts.push(seg);
  }
  return parts.join('/');
}

function assertNotProtected(rel) {
  if (rel === '') return;
  if (PROTECTED.some((p) => p.test(rel))) {
    throw new WorkspaceAccessError('protected_path', `'${rel}' is a protected path (secrets, keys or VCS metadata are never read, written or modified)`);
  }
}

async function resolveInWorkspace(rel) {
  const clean = cleanRelative(rel);
  assertNotProtected(clean);
  const abs = clean === '' ? WORKSPACE_ROOT : path.join(WORKSPACE_ROOT, clean);
  const realRoot = await fs.realpath(WORKSPACE_ROOT);
  // Nearest existing ancestor must realpath into the root (write targets may
  // not exist yet); an existing target itself must too (symlink escape).
  let probe = abs;
  for (;;) {
    try {
      await fs.lstat(probe);
      break;
    } catch {
      const parent = path.dirname(probe);
      if (!parent.startsWith(WORKSPACE_ROOT)) throw new WorkspaceAccessError('outside_workspace', `Path '${rel}' resolves outside the workspace`);
      probe = parent;
    }
  }
  const realAncestor = await fs.realpath(probe);
  if (realAncestor !== realRoot && !realAncestor.startsWith(realRoot + path.sep)) {
    throw new WorkspaceAccessError('outside_workspace', `Path '${rel}' escapes the workspace through a symlink`);
  }
  let targetExists = true;
  try {
    const realTarget = await fs.realpath(abs);
    if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
      throw new WorkspaceAccessError('outside_workspace', `Path '${rel}' escapes the workspace through a symlink`);
    }
  } catch (e) {
    if (e instanceof WorkspaceAccessError) throw e;
    targetExists = false;
  }
  return { abs, rel: clean, targetExists };
}

export const fsOps = {
  /**
   * One directory level, typed entries, no recursion. `list_files` recurses
   * (depth 4, 500 entries) and is meant for agent searches; the workspace tree
   * needs direct children only, otherwise node_modules exhausts the cap before
   * the real project files are reached.
   */
  async list_dir({ path: rel = '.' } = {}) {
    const { abs, rel: clean } = await resolveInWorkspace(String(rel));
    const stat = await fs.stat(abs);
    if (!stat.isDirectory()) throw new Error(`'${rel}' is not a directory`);
    const entries = [];
    for (const e of await fs.readdir(abs, { withFileTypes: true })) {
      let size = 0;
      if (e.isFile()) {
        try { size = (await fs.stat(path.join(abs, e.name))).size; } catch { size = 0; }
      }
      entries.push({
        name: e.name,
        type: e.isDirectory() ? 'directory' : e.isSymbolicLink() ? 'symlink' : 'file',
        size,
      });
    }
    entries.sort((a, b) => (a.type === 'directory') === (b.type === 'directory') ? a.name.localeCompare(b.name, 'en') : a.type === 'directory' ? -1 : 1);
    return { path: clean || '.', entries };
  },

  async list_files({ path: rel = '.', filter = null, max_entries = 200 } = {}) {
    const { abs, rel: clean } = await resolveInWorkspace(String(rel));
    const cap = Math.min(Number(max_entries) > 0 ? Math.floor(max_entries) : 200, 500);
    const entries = [];
    let truncated = false;
    const walk = async (dirAbs, dirRel, depth) => {
      if (truncated || depth > 4) return;
      for (const e of await fs.readdir(dirAbs, { withFileTypes: true })) {
        if (truncated) return;
        const childRel = dirRel === '' ? e.name : `${dirRel}/${e.name}`;
        if (e.isDirectory()) {
          if (!filter || childRel.includes(filter)) {
            if (entries.length >= cap) { truncated = true; return; }
            entries.push({ name: childRel, type: 'directory' });
          }
          await walk(path.join(dirAbs, e.name), childRel, depth + 1);
        } else {
          if (filter && !childRel.includes(filter)) continue;
          if (entries.length >= cap) { truncated = true; return; }
          let size;
          try { size = (await fs.stat(path.join(dirAbs, e.name))).size; } catch { size = undefined; }
          entries.push({ name: childRel, type: e.isSymbolicLink() ? 'symlink' : 'file', size });
        }
      }
    };
    await walk(abs, clean, 0);
    return { path: clean || '.', entries, truncated };
  },

  async read_file({ path: rel, offset = 1, limit = 200, whole = false } = {}) {
    const { abs } = await resolveInWorkspace(String(rel));
    const stat = await fs.stat(abs);
    if (!stat.isFile()) throw new Error(`'${rel}' is not a regular file`);
    if (stat.size > 1_000_000) throw new Error(`File '${rel}' is too large to read (${stat.size} bytes); read it in line ranges`);
    const content = await fs.readFile(abs, 'utf8');
    const lines = content.split('\n');
    // Whole-file mode (used by the worker's WorkspaceFsPort and the UI's
    // /v1/workspace/file fetch): always the complete file, never a line slice.
    if (whole === true) {
      return { path: rel, total_lines: lines.length, start_line: 1, end_line: lines.length, truncated: false, content };
    }
    const off = Math.max(1, Number(offset) || 1);
    const lim = Math.min(Number(limit) > 0 ? Math.floor(limit) : 200, 2000);
    const slice = lines.slice(off - 1, off - 1 + lim);
    return {
      path: rel,
      total_lines: lines.length,
      start_line: off,
      end_line: off - 1 + slice.length,
      truncated: off - 1 + slice.length < lines.length,
      content: slice.join('\n'),
    };
  },

  async write_file({ path: rel, content, overwrite = false } = {}) {
    const { abs, targetExists } = await resolveInWorkspace(String(rel));
    if (typeof content !== 'string') throw new Error("'content' must be a string");
    if (targetExists && overwrite !== true) {
      throw new Error(`File '${rel}' already exists; refusing to overwrite it implicitly (pass overwrite=true to replace it)`);
    }
    const parent = path.dirname(abs);
    try { await fs.stat(parent); } catch {
      throw new Error(`Parent directory of '${rel}' does not exist; create it with create_directory first`);
    }
    await fs.writeFile(abs, content);
    return { path: rel, bytes: Buffer.byteLength(content), created: !targetExists, overwritten: !!targetExists };
  },

  async write_bytes({ path: rel, data_base64, overwrite = false } = {}) {
    const { abs, targetExists } = await resolveInWorkspace(String(rel));
    if (typeof data_base64 !== 'string') throw new Error("'data_base64' must be a base64 string");
    if (targetExists && overwrite !== true) {
      throw new Error(`File '${rel}' already exists; refusing to overwrite it implicitly (pass overwrite=true to replace it)`);
    }
    const parent = path.dirname(abs);
    try { await fs.stat(parent); } catch {
      throw new Error(`Parent directory of '${rel}' does not exist; create it with create_directory first`);
    }
    const bytes = Buffer.from(data_base64, 'base64');
    await fs.writeFile(abs, bytes);
    return { path: rel, bytes: bytes.length, created: !targetExists, overwritten: !!targetExists };
  },

  async edit_file({ path: rel, old_text, new_text, expected_count } = {}) {
    const { abs } = await resolveInWorkspace(String(rel));
    if (typeof old_text !== 'string' || old_text.length === 0) throw new Error("Argument 'old_text' must not be empty");
    if (typeof new_text !== 'string') throw new Error("Argument 'new_text' must be a string");
    const content = await fs.readFile(abs, 'utf8');
    const count = content.split(old_text).length - 1;
    if (count === 0) throw new Error(`Target text not found in '${rel}'; nothing was changed`);
    const expected = Number(expected_count) > 0 ? Math.floor(expected_count) : 1;
    if (count > 1 && expected_count === undefined) {
      throw new Error(`Target text appears ${count} times in '${rel}'; the edit is ambiguous — pass expected_count=${count} to replace all, or include more surrounding text`);
    }
    if (count !== expected) throw new Error(`Target text appears ${count} times but expected_count was ${expected}; nothing was changed`);
    await fs.writeFile(abs, content.split(old_text).join(new_text));
    return { path: rel, replacements: count };
  },

  async delete_file({ path: rel, confirm = false } = {}) {
    if (confirm !== true) throw new Error(`Deleting '${rel}' requires explicit confirmation (confirm=true)`);
    const { abs } = await resolveInWorkspace(String(rel));
    const lstat = await fs.lstat(abs);
    if (lstat.isDirectory()) throw new Error(`'${rel}' is a directory; deleting directories is not supported`);
    await fs.unlink(abs);
    return { path: rel, deleted: true };
  },

  async create_directory({ path: rel } = {}) {
    if (!rel || typeof rel !== 'string' || rel.trim() === '') throw new Error("'path' must name a directory inside the workspace");
    const { abs } = await resolveInWorkspace(rel);
    let existed = false;
    try { existed = (await fs.stat(abs)).isDirectory(); } catch { existed = false; }
    await fs.mkdir(abs, { recursive: true });
    return { path: rel, created: !existed };
  },

  async move_file({ from, to, overwrite = false } = {}) {
    const src = await resolveInWorkspace(String(from));
    const dst = await resolveInWorkspace(String(to));
    if (src.rel === dst.rel) throw new Error(`'${from}' and '${to}' are the same path`);
    let dstExists = false;
    try { await fs.stat(dst.abs); dstExists = true; } catch { dstExists = false; }
    if (dstExists && overwrite !== true) {
      throw new Error(`Destination '${to}' already exists; refusing to overwrite it implicitly (pass overwrite=true)`);
    }
    await fs.rename(src.abs, dst.abs);
    return { from, to, overwritten: dstExists };
  },

  // Raw stat surfaces for the worker's WorkspaceFsPort (list/read/write above
  // are the model-facing tools; these back the port's stat/lstat/realpath).
  async stat_file({ path: rel } = {}) {
    const { abs } = await resolveInWorkspace(String(rel));
    const st = await fs.stat(abs);
    return { is_directory: st.isDirectory(), is_file: st.isFile(), size: st.size, mtime_ms: st.mtimeMs };
  },

  async lstat_file({ path: rel } = {}) {
    const { abs } = await resolveInWorkspace(String(rel));
    const st = await fs.lstat(abs);
    return { is_directory: st.isDirectory(), is_file: st.isFile(), is_symbolic_link: st.isSymbolicLink() };
  },

  async realpath({ path: rel = '.' } = {}) {
    const { abs } = await resolveInWorkspace(String(rel));
    return { realpath: await fs.realpath(abs) };
  },

  /**
   * Raw bytes of one workspace file (base64 on this RPC only), size-capped.
   * Used by the worker's binary file path; text still goes through read_file.
   */
  async read_bytes({ path: rel, max_bytes } = {}) {
    const { abs } = await resolveInWorkspace(String(rel));
    const stat = await fs.stat(abs);
    if (!stat.isFile()) throw new Error(`'${rel}' is not a regular file`);
    const cap = Math.min(Number(max_bytes) > 0 ? Number(max_bytes) : MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_BYTES);
    if (stat.size > cap) {
      throw new WorkspaceAccessError('attachment_too_large', `'${rel}' is ${stat.size} bytes, over the ${cap}-byte attachment cap`);
    }
    const bytes = await fs.readFile(abs);
    return { path: rel, size: bytes.length, data_base64: bytes.toString('base64') };
  },

  /**
   * Attachment probe for the worker's binary file path: detects the real media
   * type from the bytes (never from the extension), returns a reference
   * (mime, size, dimensions, animation) plus the bytes as base64. The base64
   * lives only on this RPC — chat messages carry the reference, never bytes.
   * SVG is sanitized here; TIFF/HEIC/HEIF are transcoded to PNG in memory.
   */
  async read_media({ path: rel, max_bytes } = {}) {
    const { abs } = await resolveInWorkspace(String(rel));
    const stat = await fs.stat(abs);
    if (!stat.isFile()) throw new Error(`'${rel}' is not a regular file`);
    const cap = Math.min(Number(max_bytes) > 0 ? Number(max_bytes) : MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_BYTES);
    if (stat.size > cap) {
      throw new WorkspaceAccessError('attachment_too_large', `'${rel}' is ${stat.size} bytes, over the ${cap}-byte attachment cap`);
    }
    let bytes = await fs.readFile(abs);
    let media = sniffMedia(bytes);
    if (!media) throw new WorkspaceAccessError('not_media', `'${rel}' is not a recognised image (content sniffing found no known signature)`);
    let converted = false;
    if (media.textual) {
      bytes = Buffer.from(sanitizeSvg(bytes.toString('utf8')), 'utf8');
      media = sniffMedia(bytes) ?? media;
    }
    if (CONVERTIBLE.has(media.mime)) {
      bytes = await convertToPng(bytes);
      converted = true;
      media = sniffMedia(bytes);
      if (!media) throw new WorkspaceAccessError('attachment_conversion_failed', `could not transcode '${rel}' to PNG`);
    }
    if (bytes.length > cap) {
      throw new WorkspaceAccessError('attachment_too_large', `'${rel}' is ${bytes.length} bytes after preparation, over the ${cap}-byte attachment cap`);
    }
    const dims = imageDimensions(bytes, media.mime);
    return {
      path: rel,
      mime: media.mime,
      size: bytes.length,
      width: dims ? dims.width : null,
      height: dims ? dims.height : null,
      animated: Boolean(media.animated),
      converted,
      data_base64: bytes.toString('base64'),
    };
  },
};

/**
 * Transcode TIFF/HEIC/HEIF to PNG with ImageMagick over pipes (no temp files,
 * no shell): bounded by a 15s timeout and the attachment size cap.
 */
async function convertToPng(bytes) {
  const { spawn } = await import('node:child_process');
  return await new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn('magick', ['-', '-auto-orient', '-resize', '4096x4096>', 'png:-'], { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      reject(new WorkspaceAccessError('attachment_conversion_failed', `image transcoding is unavailable: ${err instanceof Error ? err.message : String(err)}`));
      return;
    }
    const chunks = [];
    let total = 0;
    let stderr = '';
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(value);
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
      finish(new WorkspaceAccessError('attachment_conversion_timeout', 'image transcoding timed out after 15s'));
    }, 15_000);
    child.on('error', (err) => finish(new WorkspaceAccessError('attachment_conversion_failed', `image transcoding is unavailable: ${err.message}`)));
    child.stdout.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_ATTACHMENT_BYTES) {
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
        finish(new WorkspaceAccessError('attachment_too_large', `transcoded image exceeds ${MAX_ATTACHMENT_BYTES} bytes`));
        return;
      }
      chunks.push(chunk);
    });
    child.stderr.on('data', (chunk) => { if (stderr.length < 600) stderr += String(chunk); });
    child.on('close', (code) => {
      if (code === 0 && chunks.length > 0) finish(null, Buffer.concat(chunks));
      else finish(new WorkspaceAccessError('attachment_conversion_failed', `image transcoding failed (exit ${code}): ${stderr.trim() || 'no output'}`));
    });
    child.stdin.on('error', () => { /* reported through close */ });
    child.stdin.end(Buffer.from(bytes));
  });
}

/** Audit trail: outcomes only (tool, path, outcome) — never file content. */
const audit = [];

export function fsAudit() {
  return [...audit];
}

export async function runFsOp(op, args) {
  const fn = fsOps[op];
  if (!fn) throw new WorkspaceAccessError('unknown_op', `Unknown workspace fs op '${op}'`);
  const rel = typeof args?.path === 'string' && args.path !== ''
    ? args.path
    : typeof args?.from === 'string' ? `${args.from} -> ${args.to}` : '.';
  try {
    const result = await fn(args ?? {});
    audit.push({ at: new Date().toISOString(), tool: op, path: rel, outcome: 'ok' });
    if (audit.length > 1000) audit.shift();
    return result;
  } catch (err) {
    audit.push({ at: new Date().toISOString(), tool: op, path: rel, outcome: err instanceof WorkspaceAccessError ? 'denied' : 'error', detail: err instanceof Error ? err.message : String(err) });
    if (audit.length > 1000) audit.shift();
    throw err;
  }
}
