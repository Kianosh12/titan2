/**
 * Workspace editor API — the filesystem surface the Workspace IDE (Agent UI)
 * needs, built on the SAME workspace port every agent tool uses.
 *
 * No second filesystem, no second registry: `resolveWorkspace(env)` returns the
 * bridge-backed port (host fs) or the node port in tests, and every path still
 * goes through `resolveInWorkspace`, so the sandbox rules are identical to
 * read_file / write_file.
 *
 * Routes (all JSON, all inference-key authorized):
 *   GET    /v1/workspace/tree?path=&depth=      file tree (skips build dirs)
 *   GET    /v1/workspace/meta?path=             framework / package manager / scripts
 *   PUT    /v1/workspace/file                   write text (creates nothing implicit unless create_parents)
 *   POST   /v1/workspace/dir                    mkdir -p
 *   POST   /v1/workspace/move                   rename/move inside the workspace
 *   DELETE /v1/workspace/file?path=             delete a file
 *   POST   /v1/workspace/upload                 write a text file from a file picker
 *   POST   /v1/workspace/preview                live preview engine (start/status/logs/stop/diagnostics)
 *
 * The preview route forwards to the bridge's Terminal Engine (`dev_server_*`
 * ops in bridge/preview-ops.mjs) through the existing Bridge Hub module call —
 * the same /module channel terminal_exec and the browser engine already use.
 */
import type { Env } from './chat';
import { apiErrorResponse, requireInferenceAuth } from './chat';
import { resolveWorkspace } from './attachment';
import { resolveInWorkspace, WorkspaceAccessError } from './tools/workspace';
import { FreepiBridgeError } from './providers/freepi-bridge';
import { mintPreviewBase, projectIdFor } from './preview-proxy';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type, x-api-key, x-admin-key',
  'access-control-allow-methods': 'GET, PUT, POST, DELETE, OPTIONS',
};

const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', '.next', '.nuxt', '.svelte-kit', '.astro',
  'coverage', '.wrangler', '.turbo', '.vercel', '.cache', '__pycache__', '.venv',
]);

const MAX_ENTRIES = 4000;
const DEFAULT_DEPTH = 6;
const MAX_FILE_BYTES = 2 * 1024 * 1024;

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: CORS });
}

function errorFrom(err: unknown, fallbackStatus = 500): Response {
  if (err instanceof WorkspaceAccessError) return apiErrorResponse(err.message, 'invalid_request_error', 400);
  const code = err instanceof FreepiBridgeError ? (err as { code?: string }).code : undefined;
  const message = err instanceof Error ? err.message : String(err);
  if (code === 'ENOENT' || /ENOENT|no such file/i.test(message)) return apiErrorResponse(message, 'not_found_error', 404);
  if (code === 'EEXIST' || /already exists/i.test(message)) return apiErrorResponse(message, 'invalid_request_error', 409);
  if (code === 'EACCES' || /not permitted|forbidden/i.test(message)) return apiErrorResponse(message, 'permission_error', 403);
  return apiErrorResponse(message, 'internal_error', fallbackStatus);
}

async function readBody(request: Request): Promise<Record<string, unknown> | Response> {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return apiErrorResponse('Request body must be a JSON object', 'invalid_request_error', 400);
    }
    return body;
  } catch {
    return apiErrorResponse('Request body must be JSON', 'invalid_request_error', 400);
  }
}

interface TreeEntry {
  path: string;
  name: string;
  dir: boolean;
  size: number;
}

async function walk(
  ws: NonNullable<Awaited<ReturnType<typeof resolveWorkspace>>>,
  absDir: string,
  relDir: string,
  depth: number,
  acc: TreeEntry[],
): Promise<void> {
  if (depth <= 0 || acc.length >= MAX_ENTRIES) return;
  const entries = await ws.fs.readdir(absDir, { withFileTypes: true });
  const sorted = [...entries].sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
    return a.name.localeCompare(b.name, 'en');
  });
  for (const entry of sorted) {
    if (acc.length >= MAX_ENTRIES) return;
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      acc.push({ path: rel, name: entry.name, dir: true, size: 0 });
      try {
        await walk(ws, `${absDir}/${entry.name}`, rel, depth - 1, acc);
      } catch {
        /* unreadable directory: keep the node, skip its children */
      }
    } else if (entry.isFile()) {
      let size = 0;
      try {
        size = (await ws.fs.stat(`${absDir}/${entry.name}`)).size;
      } catch {
        size = 0;
      }
      acc.push({ path: rel, name: entry.name, dir: false, size });
    }
  }
}

export async function handleWorkspaceTree(url: URL, request: Request, env: Env): Promise<Response> {
  const denied = requireInferenceAuth(request, env);
  if (denied) return denied;
  const rel = url.searchParams.get('path') ?? '.';
  const depth = Math.min(Math.max(Number(url.searchParams.get('depth') ?? DEFAULT_DEPTH) || DEFAULT_DEPTH, 1), 10);
  const workspace = await resolveWorkspace(env);
  if (!workspace) return apiErrorResponse('WORKSPACE_ROOT is not configured', 'configuration_error', 503);
  try {
    const { abs, rel: clean } = await resolveInWorkspace(workspace, rel);
    const stat = await workspace.fs.stat(abs);
    if (!stat.isDirectory()) return apiErrorResponse(`'${clean}' is not a directory`, 'invalid_request_error', 400);
    const entries: TreeEntry[] = [];
    await walk(workspace, abs, '', depth, entries);
    return json({
      path: clean,
      name: clean === '.' ? 'workspace' : clean.split('/').filter(Boolean).pop(),
      entries,
      truncated: entries.length >= MAX_ENTRIES,
      root: workspace.root,
    });
  } catch (err) {
    return errorFrom(err);
  }
}

function detectFramework(pkg: Record<string, unknown> | null): { framework: string; label: string } {
  const deps = { ...((pkg?.dependencies ?? {}) as Record<string, unknown>), ...((pkg?.devDependencies ?? {}) as Record<string, unknown>) };
  const has = (n: string) => Object.prototype.hasOwnProperty.call(deps, n);
  if (has('next')) return { framework: 'next', label: 'Next.js' };
  if (has('nuxt') || has('nuxt3')) return { framework: 'nuxt', label: 'Nuxt' };
  if (has('@angular/core')) return { framework: 'angular', label: 'Angular' };
  if (has('@sveltejs/kit')) return { framework: 'sveltekit', label: 'SvelteKit' };
  if (has('svelte')) return { framework: 'svelte', label: 'Svelte' };
  if (has('astro')) return { framework: 'astro', label: 'Astro' };
  if (has('vue')) return { framework: 'vue', label: 'Vue' };
  if (has('react') && has('vite')) return { framework: 'react-vite', label: 'React + Vite' };
  if (has('vite')) return { framework: 'vite', label: 'Vite' };
  if (has('react')) return { framework: 'react', label: 'React' };
  return { framework: 'static-html', label: pkg ? 'Node project' : 'Static HTML' };
}

export async function handleWorkspaceMeta(url: URL, request: Request, env: Env): Promise<Response> {
  const denied = requireInferenceAuth(request, env);
  if (denied) return denied;
  const rel = url.searchParams.get('path') ?? '.';
  const workspace = await resolveWorkspace(env);
  if (!workspace) return apiErrorResponse('WORKSPACE_ROOT is not configured', 'configuration_error', 503);
  try {
    const { abs, rel: clean } = await resolveInWorkspace(workspace, rel);
    let pkg: Record<string, unknown> | null = null;
    try {
      pkg = JSON.parse(await workspace.fs.readFile(`${abs}/package.json`, 'utf8')) as Record<string, unknown>;
    } catch {
      pkg = null;
    }
    const detected = detectFramework(pkg);
    const scripts = (pkg?.scripts ?? {}) as Record<string, string>;
    const script = ['dev', 'start', 'serve', 'preview'].find((n) => typeof scripts[n] === 'string') ?? null;
    let packageManager = 'npm';
    const hasFile = async (name: string): Promise<boolean> => {
      try {
        return (await workspace.fs.stat(`${abs}/${name}`)).isFile();
      } catch {
        return false;
      }
    };
    if (await hasFile('pnpm-lock.yaml')) packageManager = 'pnpm';
    else if (await hasFile('yarn.lock')) packageManager = 'yarn';
    else if (await hasFile('bun.lockb')) packageManager = 'bun';
    let hasNodeModules = false;
    try {
      hasNodeModules = (await workspace.fs.stat(`${abs}/node_modules`)).isDirectory();
    } catch {
      hasNodeModules = false;
    }
    return json({
      path: clean,
      name: typeof pkg?.name === 'string' ? pkg.name : clean === '.' ? 'workspace' : clean.split('/').pop(),
      framework: detected.framework,
      framework_label: detected.label,
      package_manager: packageManager,
      script,
      script_command: script ? scripts[script] : null,
      has_package_json: !!pkg,
      has_node_modules: hasNodeModules,
      ready: !!pkg && hasNodeModules,
      scripts,
    });
  } catch (err) {
    return errorFrom(err);
  }
}

async function ensureParent(
  ws: NonNullable<Awaited<ReturnType<typeof resolveWorkspace>>>,
  filePath: string,
): Promise<void> {
  const parent = filePath.replace(/\/[^/]+$/, '');
  if (!parent || parent === filePath) return;
  try {
    const st = await ws.fs.stat(parent);
    if (st.isDirectory()) return;
    throw Object.assign(new Error(`'${parent}' exists and is not a directory`), { code: 'EEXIST' });
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === 'EEXIST') throw err;
    await ws.fs.mkdir(parent, { recursive: true });
  }
}

export async function handleWorkspaceWrite(request: Request, env: Env): Promise<Response> {
  const denied = requireInferenceAuth(request, env);
  if (denied) return denied;
  const body = await readBody(request);
  if (body instanceof Response) return body;
  const rel = typeof body.path === 'string' ? body.path : '';
  const content = body.content;
  if (!rel) return apiErrorResponse("'path' must be a non-empty string", 'invalid_request_error', 400);
  if (typeof content !== 'string') return apiErrorResponse("'content' must be a string", 'invalid_request_error', 400);
  if (new Blob([content]).size > MAX_FILE_BYTES) {
    return apiErrorResponse(`File is larger than the ${MAX_FILE_BYTES} byte editor limit`, 'invalid_request_error', 413);
  }
  const workspace = await resolveWorkspace(env);
  if (!workspace) return apiErrorResponse('WORKSPACE_ROOT is not configured', 'configuration_error', 503);
  try {
    const { abs, rel: clean } = await resolveInWorkspace(workspace, rel);
    let existed = false;
    try {
      const st = await workspace.fs.stat(abs);
      if (st.isDirectory()) return apiErrorResponse(`'${clean}' is a directory`, 'invalid_request_error', 400);
      existed = true;
    } catch {
      existed = false;
    }
    if (!existed) await ensureParent(workspace, abs);
    await workspace.fs.writeFile(abs, content);
    return json({ path: clean, bytes: new Blob([content]).size, created: !existed, saved_at: Date.now() });
  } catch (err) {
    return errorFrom(err);
  }
}

export async function handleWorkspaceUpload(request: Request, env: Env): Promise<Response> {
  const denied = requireInferenceAuth(request, env);
  if (denied) return denied;
  const body = await readBody(request);
  if (body instanceof Response) return body;
  const rel = typeof body.path === 'string' ? body.path : '';
  const encoded = typeof body.data_base64 === 'string' ? body.data_base64 : '';
  if (!rel || !encoded) return apiErrorResponse("'path' and 'data_base64' are required", 'invalid_request_error', 400);
  let content: string;
  try {
    content = atob(encoded);
  } catch {
    return apiErrorResponse("'data_base64' is not valid base64", 'invalid_request_error', 400);
  }
  const workspace = await resolveWorkspace(env);
  if (!workspace) return apiErrorResponse('WORKSPACE_ROOT is not configured', 'configuration_error', 503);
  try {
    const { abs, rel: clean } = await resolveInWorkspace(workspace, rel);
    await ensureParent(workspace, abs);
    await workspace.fs.writeFile(abs, content);
    return json({ path: clean, bytes: content.length, uploaded_at: Date.now() });
  } catch (err) {
    return errorFrom(err);
  }
}

export async function handleWorkspaceDir(request: Request, env: Env): Promise<Response> {
  const denied = requireInferenceAuth(request, env);
  if (denied) return denied;
  const body = await readBody(request);
  if (body instanceof Response) return body;
  const rel = typeof body.path === 'string' ? body.path : '';
  if (!rel.trim()) return apiErrorResponse("'path' must be a non-empty string", 'invalid_request_error', 400);
  const workspace = await resolveWorkspace(env);
  if (!workspace) return apiErrorResponse('WORKSPACE_ROOT is not configured', 'configuration_error', 503);
  try {
    const { abs, rel: clean } = await resolveInWorkspace(workspace, rel);
    await workspace.fs.mkdir(abs, { recursive: true });
    return json({ path: clean, created: true });
  } catch (err) {
    return errorFrom(err);
  }
}

export async function handleWorkspaceMove(request: Request, env: Env): Promise<Response> {
  const denied = requireInferenceAuth(request, env);
  if (denied) return denied;
  const body = await readBody(request);
  if (body instanceof Response) return body;
  const from = typeof body.from === 'string' ? body.from : '';
  const to = typeof body.to === 'string' ? body.to : '';
  if (!from || !to) return apiErrorResponse("'from' and 'to' are required", 'invalid_request_error', 400);
  const workspace = await resolveWorkspace(env);
  if (!workspace) return apiErrorResponse('WORKSPACE_ROOT is not configured', 'configuration_error', 503);
  try {
    const src = await resolveInWorkspace(workspace, from);
    const dst = await resolveInWorkspace(workspace, to);
    try {
      await workspace.fs.stat(dst.abs);
      return apiErrorResponse(`Destination '${to}' already exists`, 'invalid_request_error', 409);
    } catch {
      /* free */
    }
    await workspace.fs.rename(src.abs, dst.abs);
    return json({ from: src.rel, to: dst.rel, moved: true });
  } catch (err) {
    return errorFrom(err);
  }
}

export async function handleWorkspaceDelete(url: URL, request: Request, env: Env): Promise<Response> {
  const denied = requireInferenceAuth(request, env);
  if (denied) return denied;
  const rel = url.searchParams.get('path') ?? '';
  if (!rel) return apiErrorResponse("'path' query parameter is required", 'invalid_request_error', 400);
  const workspace = await resolveWorkspace(env);
  if (!workspace) return apiErrorResponse('WORKSPACE_ROOT is not configured', 'configuration_error', 503);
  try {
    const { abs, rel: clean } = await resolveInWorkspace(workspace, rel);
    const st = await workspace.fs.stat(abs);
    if (st.isDirectory()) {
      return apiErrorResponse(`'${clean}' is a directory; directory deletion is not supported here`, 'invalid_request_error', 400);
    }
    await workspace.fs.unlink(abs);
    return json({ path: clean, deleted: true });
  } catch (err) {
    return errorFrom(err);
  }
}

/** Forwards one preview action to the bridge's Terminal Engine op channel. */
async function previewCall(env: Env, op: string, args: Record<string, unknown>): Promise<Response> {
  if (!env.FREEPI_BRIDGE_HUB) {
    return apiErrorResponse('FREEPI_BRIDGE_HUB durable object binding is not configured', 'configuration_error', 503);
  }
  const stub = env.FREEPI_BRIDGE_HUB.get(env.FREEPI_BRIDGE_HUB.idFromName('primary'));
  const hubRequest = new Request('https://hub/module', {
    method: 'POST',
    body: JSON.stringify({ engine: 'terminal', op, args }),
    headers: { 'content-type': 'application/json' },
  });
  const upstream = await stub.fetch(hubRequest);
  const text = await upstream.text();
  const headers = new Headers(CORS);
  headers.set('content-type', upstream.headers.get('content-type') ?? 'application/json');
  return new Response(text, { status: upstream.status, headers });
}

export async function handleWorkspacePreview(request: Request, env: Env): Promise<Response> {
  const denied = requireInferenceAuth(request, env);
  if (denied) return denied;
  const body = await readBody(request);
  if (body instanceof Response) return body;
  const action = typeof body.action === 'string' ? body.action : 'status';
  const cwd = typeof body.cwd === 'string' ? body.cwd : '.';
  const args: Record<string, unknown> = {
    cwd,
    id: typeof body.id === 'string' ? body.id : undefined,
    since: typeof body.since === 'number' ? body.since : 0,
    restart: body.restart === true,
  };
  const ops: Record<string, string> = {
    start: 'dev_server_start',
    status: 'dev_server_status',
    logs: 'dev_server_logs',
    stop: 'dev_server_stop',
    diagnostics: 'dev_server_diagnostics',
    list: 'dev_server_list',
  };
  const op = ops[action];
  if (!op) return apiErrorResponse(`Unknown preview action '${action}'`, 'invalid_request_error', 400);
  const projectId = projectIdFor(cwd);
  const base = await mintPreviewBase(env, projectId);
  if (op === 'dev_server_start' && base) args.base = base;
  try {
    const upstream = await previewCall(env, op, args);
    const text = await upstream.text();
    let payload: unknown = text;
    try {
      payload = JSON.parse(text);
    } catch {
      /* non-JSON upstream body is passed through untouched */
    }
    if (payload && typeof payload === 'object') {
      const record = payload as Record<string, unknown>;
      const entryBase = typeof record.base === 'string' ? record.base : base;
      // The bridge hub wraps engine output as { ok, result }; the IDE reads the
      // status out of `result`, so the proxy fields must live there too — putting
      // them only on the envelope left the iframe src empty.
      const status = record.result && typeof record.result === 'object' ? (record.result as Record<string, unknown>) : record;
      const statusBase = typeof status.base === 'string' ? status.base : entryBase;
      for (const target of [record, status]) {
        target.proxy_path = statusBase ?? null;
        target.proxy_url = statusBase ?? null;
        target.project_id = projectId;
      }
    }
    const headers = new Headers(upstream.headers);
    headers.set('content-type', 'application/json');
    headers.set('cache-control', 'no-store');
    return new Response(JSON.stringify(payload), { status: upstream.status, headers });
  } catch (err) {
    return errorFrom(err, 502);
  }
}
