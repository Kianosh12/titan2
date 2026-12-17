/**
 * FreeLLMAPI on Cloudflare Workers — Phase 3 entrypoint.
 *
 * Live surfaces: /health, GET /v1/models (D1-backed), POST /v1/chat/completions
 * (provider routing over the OpenAI-compatible surface, SSE streaming) and the
 * admin key-management API (/api/keys) sealed with AES-256-GCM in D1.
 */

import {
  type Env,
  apiErrorResponse,
  requireAdminAuth,
  requireInferenceAuth,
  handleChatCompletions,
  createProviderKey,
  listProviderKeys,
  deleteProviderKey,
  freepiCliModelId,
} from './chat';
import { runOrchestration } from './orchestrator';
import { runMultiAgent, AGENTS } from './agents/orchestrator';
import { listTools, listToolsForNora, NORA_APPROVED_TOOL_IDS, TOOL_REGISTRY } from './tools/registry';
import { verifyNoraRequest } from './nora-auth';
import { createNoraSecretReader } from './nora-secrets';
import { runThroughGateway } from './tools/gateway';
import { FreepiSpecialistCaller, freepiPlannerModel, freepiMeshNodeModel } from './agent-core/freepi-caller';
import {
  TeamOrchestrator,
  type TeamRunOptions,
  MissionEngine,
  MissionStore,
  httpPlannerModelCaller,
  type MissionSupervisor,
  type EngineExecutionFence,
} from './agent-core';
import { sanitizeUsage } from './agent-core/budget';
import { allowedResourceHosts } from './resources/manager';
import { handleMissionGet, handleMissionTasks, handleMissionEvents } from './mission-read';
import { handleConnectRoute } from './connect/api';
import { handleWatchdogRoute } from './watchdog';
import { handleRuntimeRoute } from './runtime-api';
import { handleNeuromesh } from './neuromesh/api.js';
import { NeuromeshStore } from './neuromesh/store.js';
import { ConnectionStore } from './connect/store';
import { ConnectionManager } from './connect/connection-manager';
import { ConnectGateway } from './connect/gateway';
import { createConnectRuntime, connectOwnerIdFrom, type AgentConnectRuntime } from './connect/tool-runtime';
import { connectorRegistry as stormConnectorRegistry } from './connect/registry';
import { ConnectionRequestService, deniedNotesForRun, type DenialNote } from './connect/requests';
import type { TaskResult } from './agent-core';
import type { PlanLearningContext } from './agent-core/planner';
import { AgentRegistry } from './agent-core/agent-registry';
import { PromptRegistry } from './agent-core/prompt-registry';
import { defaultProfiles } from './agent-core/personas';
import { PROVIDER_CATALOG, catalogEntryFor, endpointFor } from './providers';
import { freepiProviderSummary, FREEPI_PROVIDER_ID } from './providers/freepi';
import { runFreepiViaBridge, freepiBridgeStatus, releaseFreepiBridgeTask, releaseFreepiSession, publicBridgeStatus, bridgeRunCapacity, FreepiBridgeError } from './providers/freepi-bridge';
import { setWorkspaceAuditSink, createNodeWorkspace, resolveInWorkspace, WorkspaceAccessError } from './tools/workspace';
import { setModuleRunner, setRuntimeRunner } from './tools/registry';
import { handleWorkspaceAttachment, readWorkspaceMedia, resolveWorkspace } from './attachment';
import { handlePreviewProxy } from './preview-proxy';
import {
  handleWorkspaceDelete,
  handleWorkspaceDir,
  handleWorkspaceMeta,
  handleWorkspaceMove,
  handleWorkspacePreview,
  handleWorkspaceTree,
  handleWorkspaceUpload,
  handleWorkspaceWrite,
} from './workspace-editor';

// Module tools (terminal_exec / test_run / browser_*) forward through the hub
// exactly like the bridge-backed fs tools: the worker stays the control plane.
// The env binding is supplied per-request via the fetch handler (see below).
let hubNamespace: DurableObjectNamespace | null = null;
const runBridgeModule = async (engine: string, op: string, args: Record<string, unknown>): Promise<unknown> => {
  if (!hubNamespace) throw new Error('FREEPI_BRIDGE_HUB durable object binding is not configured');
  const stub = hubNamespace.get(hubNamespace.idFromName('primary'));
  const res = await stub.fetch(new URL('https://hub/module'), {
    method: 'POST',
    body: JSON.stringify({ engine, op, args }),
    headers: { 'content-type': 'application/json' },
  });
  const data = (await res.json()) as { ok?: boolean; result?: unknown; error?: { message?: string } | string };
  if (!res.ok || data.ok !== true) {
    throw new Error(typeof data.error === 'string' ? data.error : data.error?.message ?? 'module execution failed');
  }
  return data.result;
};
setModuleRunner(runBridgeModule);
setRuntimeRunner(async (op, args) => {
  if (!hubNamespace) throw new Error('FREEPI_BRIDGE_HUB durable object binding is not configured');
  const stub = hubNamespace.get(hubNamespace.idFromName('primary'));
  const res = await stub.fetch(new URL('https://hub/runtime'), {
    method: 'POST',
    body: JSON.stringify({ op, args }),
    headers: { 'content-type': 'application/json' },
  });
  const data = (await res.json()) as { ok?: boolean; result?: unknown; error?: { message?: string } | string };
  if (!res.ok) {
    throw new Error(typeof data.error === 'object' ? data.error?.message ?? 'runtime unavailable' : `runtime hub HTTP ${res.status}`);
  }
  if (!data.ok) throw new Error(typeof data.error === 'object' ? data.error?.message ?? 'runtime operation failed' : data.error ?? 'runtime operation failed');
  return data.result;
});
import { createBridgeWorkspace } from './tools/bridge-fs';
import { apiTuningRunner, runApiTuningOp } from './api-tuning';

// Workspace file-tool audit: one structured line per filesystem operation
// (tool, path, outcome — never file content).
setWorkspaceAuditSink((entry) => console.log(`[workspace-audit] ${JSON.stringify(entry)}`));
import { BridgeHub } from './bridge-hub';
import { AgentSocket, isValidAgentId } from './agent-socket';

export { BridgeHub, AgentSocket };

/**
 * GET /v1/providers — the main provider catalog: every primary provider with
 * its classification, lifecycle, integration surface and honest capabilities.
 * FreePi appears alongside the HTTP providers as CORE/ACTIVE through its
 * supported CLI integration.
 */
function handleProviders(): Response {
  return Response.json(
    {
      object: 'list',
      data: PROVIDER_CATALOG.map((entry) => {
        if (entry.id === FREEPI_PROVIDER_ID) return freepiProviderSummary();
        return {
          id: entry.id,
          display_name: entry.displayName,
          classification: entry.classification,
          lifecycle: entry.lifecycle,
          integration: entry.integration,
          http_capable: endpointFor(entry.id) !== null,
        };
      }),
    },
    { headers: CORS },
  );
}

/**
 * Recognizes an explicit FreePi model selection in orchestration requests
 * (e.g. 'freepi:particle', 'freepi/particle', 'freepi'). FreePi is CORE/ACTIVE
 * through its CLI integration, so the routing layer resolves the selection to
 * a precise explanation instead of a generic no-candidate error.
 */
function freepiSelection(model: string | null): string | null {
  if (!model) return null;
  const m = model.toLowerCase();
  return m === FREEPI_PROVIDER_ID || m.startsWith('freepi:') || m.startsWith('freepi/') ? model : null;
}

/**
 * One runtime op to the device bridge through the hub, bounded in time. Used
 * for the CLI-session probe: the bridge WebSocket being open proves nothing
 * about the tmux/CLI session, so the health layer must ask the host itself.
 *
 * The failure is a value, not `null`: which part broke (the Worker's binding,
 * the network, the hub's own bound, the runtime channel, or the bridge's op)
 * is what makes a probe failure diagnosable instead of a silent "unavailable".
 */
export type RuntimeForwardErrorCode =
  | 'not_configured'
  | 'network_error'
  | 'timeout'
  | 'runtime_offline'
  | 'runtime_not_found'
  | 'bridge_error'
  | 'invalid_response';

export interface RuntimeForwardError {
  code: RuntimeForwardErrorCode;
  /** Human-readable cause, already scrubbed of tokens and credentials. */
  message: string;
  /** The op that failed, for the diagnostic trail. */
  op: string;
  status?: number;
  elapsed_ms: number;
  retryable: boolean;
}

export type RuntimeForwardOutcome =
  | { ok: true; result: Record<string, unknown>; elapsed_ms: number }
  | { ok: false; error: RuntimeForwardError };

/** Strip anything token-shaped from a message before it reaches a log or a
 *  response body. Bridge errors can echo a socket URL with its token in the
 *  query string; that must never leave the Worker. */
export function redactDetail(message: string): string {
  return String(message)
    .replace(/([?&](?:token|api_key|access_token|key)=)[^&\s"']+/gi, '$1[redacted]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[redacted]')
    .replace(/\b(token|authorization|secret|password)\s*[:=]\s*[^\s,;"']+/gi, '$1=[redacted]');
}

export async function runtimeForward(
  env: { FREEPI_BRIDGE_HUB?: DurableObjectNamespace; FREEPI_BRIDGE_TOKEN?: string },
  op: string,
  args: Record<string, unknown>,
  timeoutMs: number,
): Promise<RuntimeForwardOutcome> {
  const started = Date.now();
  const failure = (
    code: RuntimeForwardErrorCode,
    message: string,
    extra: { status?: number; retryable?: boolean } = {},
  ): RuntimeForwardOutcome => ({
    ok: false,
    error: {
      code,
      message: redactDetail(message),
      op,
      status: extra.status,
      elapsed_ms: Date.now() - started,
      retryable: extra.retryable ?? code !== 'not_configured',
    },
  });

  let stub: DurableObjectStub;
  try {
    const namespace = env.FREEPI_BRIDGE_HUB;
    if (!namespace) {
      return failure('not_configured', 'FREEPI_BRIDGE_HUB durable object binding is not configured', { retryable: false });
    }
    stub = namespace.get(namespace.idFromName('primary'));
  } catch (err) {
    return failure('not_configured', err instanceof Error ? err.message : String(err), { retryable: false });
  }

  const timedOut = Symbol('runtime-forward-timeout');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await Promise.race([
      stub.fetch('https://bridge-hub/runtime', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-bridge-token': env.FREEPI_BRIDGE_TOKEN ?? '' },
        body: JSON.stringify({ op, args, timeout_ms: timeoutMs }),
      }),
      new Promise<typeof timedOut>((resolve) => {
        timer = setTimeout(() => resolve(timedOut), timeoutMs);
      }),
    ]);
    if (response === timedOut) {
      return failure('timeout', `runtime op '${op}' timed out after ${timeoutMs}ms`);
    }
    let body: Record<string, unknown> | null = null;
    try {
      const parsed = (await response.json()) as unknown;
      if (parsed && typeof parsed === 'object') body = parsed as Record<string, unknown>;
    } catch {
      // Non-JSON body (a proxy page, an empty 5xx): reported below.
    }
    if (!response.ok) {
      const detail = body?.error && typeof body.error === 'object' ? (body.error as Record<string, unknown>) : null;
      const code = typeof detail?.code === 'string' ? detail.code : '';
      const message =
        typeof detail?.message === 'string' && detail.message.length > 0
          ? detail.message
          : `runtime op '${op}' failed with HTTP ${response.status}`;
      const mapped: RuntimeForwardErrorCode =
        code === 'runtime_offline' || code === 'bridge_offline'
          ? 'runtime_offline'
          : code === 'runtime_not_found'
            ? 'runtime_not_found'
            : 'bridge_error';
      return failure(mapped, message, { status: response.status });
    }
    if (!body) {
      return failure('invalid_response', `runtime op '${op}' returned a non-JSON body`, { status: response.status });
    }
    if (body.ok !== true) {
      const message =
        typeof body.error === 'string' && body.error.length > 0
          ? body.error
          : `bridge rejected runtime op '${op}' without a reason`;
      const errorCode = typeof body.error_code === 'string' && body.error_code.length > 0 ? body.error_code : '';
      return failure('bridge_error', errorCode ? `${message} [${errorCode}]` : message, { status: response.status });
    }
    const result = body.result && typeof body.result === 'object' ? (body.result as Record<string, unknown>) : {};
    return { ok: true, result, elapsed_ms: Date.now() - started };
  } catch (err) {
    return failure('network_error', err instanceof Error ? err.message : String(err));
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * What a mission's tools can really do, stated to the brief and specification
 * stages. Without it the model invents criteria the registry cannot execute
 * (the observed `file://` acceptance check), and a valid artifact fails a
 * repair cycle over a capability that never existed.
 */
const MISSION_TOOL_CONTRACT = [
  'Tool capabilities available to this mission. Every acceptance criterion must be checkable with these, and nothing else:',
  '- browser_navigate / browser_screenshot / browser_eval accept http(s) URLs only. A local file is proven over HTTP: start it with dev_server_start (path = the file or its project) and open the URL it returns. A criterion requiring a file:// URL cannot be executed.',
  '- test_run runs real tests, typecheck, lint or build on the host and returns a structured pass/fail report with exit code.',
  '- terminal_exec, read_file, write_file and edit_file operate inside the mission workspace.',
].join('\n');

/** What the CLI probe proved, or exactly why it could not prove it. `ready`
 *  is true only for a real, successful probe — a connected bridge is not a
 *  ready CLI. The shape is what the catalog forwards to the composer menu. */
export interface CliReadiness {
  ready: boolean;
  cli_running: boolean;
  tmux_session: boolean;
  /** ready | session_missing | cli_unavailable | probe_timeout | bridge_offline | probe_failed */
  status: 'ready' | 'session_missing' | 'cli_unavailable' | 'probe_timeout' | 'bridge_offline' | 'probe_failed';
  checked_at: string;
  diagnostic?: { code: string; message: string; retryable: boolean; elapsed_ms: number };
}

/** Ask the host whether the dedicated tmux session and its CLI are alive, and
 *  let the host build that session when it is missing: Pro must be able to
 *  start on a cold host, so readiness means "a mission can start now", not
 *  "a chat turn happened earlier". Never throws: every failure keeps a typed
 *  diagnostic for the UI. */
export async function probeCliReadiness(
  env: { FREEPI_BRIDGE_HUB?: DurableObjectNamespace; FREEPI_BRIDGE_TOKEN?: string },
  timeoutMs = 75_000,
): Promise<CliReadiness> {
  const checked_at = new Date().toISOString();
  const probe = await runtimeForward(env, 'cli_ensure', {}, timeoutMs);
  if (!probe.ok) {
    const timedOut = probe.error.code === 'timeout' || /timed?\s*out/i.test(probe.error.message);
    const bridgeGone =
      probe.error.code === 'runtime_offline' ||
      probe.error.code === 'runtime_not_found' ||
      probe.error.code === 'network_error';
    return {
      ready: false,
      cli_running: false,
      tmux_session: false,
      status: timedOut ? 'probe_timeout' : bridgeGone ? 'bridge_offline' : 'probe_failed',
      checked_at,
      diagnostic: {
        code: probe.error.code,
        message: probe.error.message,
        retryable: probe.error.retryable,
        elapsed_ms: probe.error.elapsed_ms,
      },
    };
  }
  const result = probe.result;
  const tmux = result.tmux_session === true;
  const running = result.cli_running === true;
  if (result.ready === true && tmux && running) {
    return { ready: true, cli_running: true, tmux_session: true, status: 'ready', checked_at };
  }
  const session = typeof result.session === 'string' && result.session.length > 0 ? result.session : 'the dedicated tmux session';
  const hostError = typeof result.error === 'string' ? result.error : '';
  if (result.status === 'ensure_failed') {
    return {
      ready: false,
      cli_running: false,
      tmux_session: false,
      status: 'probe_failed',
      checked_at,
      diagnostic: {
        code: 'cli_session_start_failed',
        message: redactDetail(hostError || `the free-pi CLI could not be started in ${session}`),
        retryable: true,
        elapsed_ms: probe.elapsed_ms,
      },
    };
  }
  const message = hostError || (tmux ? `The CLI is not running in ${session}` : `tmux session '${session}' is missing`);
  return {
    ready: false,
    cli_running: running,
    tmux_session: tmux,
    status: tmux ? 'cli_unavailable' : 'session_missing',
    checked_at,
    diagnostic: {
      code: tmux ? 'cli_not_ready' : 'tmux_session_missing',
      message: redactDetail(message),
      retryable: true,
      elapsed_ms: probe.elapsed_ms,
    },
  };
}

/**
 * Which channel a team run uses. FreePi is the default execution route (the
 * same rule /v1/chat/completions applies): an explicit `freepi:*` selection
 * runs on the CLI channel, and so does a request with no model or `auto` —
 * otherwise the naive HTTP pool is used only when the caller names a specific
 * provider model.
 */
export function teamChannelUsesFreepi(model: unknown): boolean {
  if (freepiSelection(typeof model === 'string' ? model : null)) return true;
  if (typeof model !== 'string' || model.trim().length === 0) return true;
  const m = model.trim().toLowerCase();
  return m === 'auto' || m.startsWith('auto:');
}

/** Shared specialist singletons for this isolate (registry + prompt store). */
let teamRegistry: AgentRegistry | null = null;
let teamPrompts: PromptRegistry | null = null;
function team(): { registry: AgentRegistry; prompts: PromptRegistry } {
  if (!teamRegistry || !teamPrompts) {
    teamRegistry = new AgentRegistry();
    teamPrompts = new PromptRegistry();
    for (const p of defaultProfiles()) {
      teamRegistry.register(p);
      teamPrompts.register(p);
    }
  }
  return { registry: teamRegistry, prompts: teamPrompts };
}

/** GET /v1/team/agents — capability discovery over the Agent Registry. */
function handleTeamAgents(): Response {
  const { registry, prompts } = team();
  return Response.json(
    {
      object: 'list',
      data: registry.describe().map((d) => ({ ...d, prompt: { latest_version: prompts.get(d.agent_id as never).version, enabled: prompts.metadata().find((m) => m.agent_id === d.agent_id)?.enabled ?? true } })),
    },
    { headers: CORS },
  );
}

/** GET /v1/team/agents/:id/prompts — prompt metadata + all versions. */
function handleTeamPrompts(agentId: string): Response {
  const { prompts } = team();
  try {
    const versions = prompts.metadata().find((m) => m.agent_id === agentId);
    if (!versions) return apiErrorResponse(`Unknown specialist '${agentId}'`, 'invalid_request_error', 404);
    const all = versions.versions.map((v) => prompts.get(agentId as never, v));
    return Response.json({ object: 'list', data: all.map((v) => ({ version: v.version, created_at: v.created_at, note: v.note, author: v.author })) }, { headers: CORS });
  } catch (err) {
    return apiErrorResponse(err instanceof Error ? err.message : 'prompt lookup failed', 'invalid_request_error', 404);
  }
}

/**
 * GET /v1/workspace/file — text content, or an Attachment Reference for media.
 * The type comes from the bytes, so images never take the UTF-8 path (which
 * used to turn every PNG byte into U+FFFD); text files behave exactly as before.
 */
async function handleWorkspaceFile(url: URL, env: Env): Promise<Response> {
  const rel = url.searchParams.get('path') ?? '';
  if (rel.length === 0) return apiErrorResponse("'path' query parameter is required", 'invalid_request_error', 400);
  const runId = url.searchParams.get('run_id') || null;
  const workspace = await resolveWorkspace(env);
  if (!workspace) return apiErrorResponse('WORKSPACE_ROOT is not configured', 'configuration_error', 503);
  try {
    const { abs, rel: clean } = await resolveInWorkspace(workspace, rel);
    const stat = await workspace.fs.stat(abs);
    if (!stat.isFile()) return apiErrorResponse(`'${clean}' is not a file`, 'invalid_request_error', 400);
    const media = await readWorkspaceMedia(env, workspace, abs, clean, runId);
    if (media.attachment) {
      return Response.json(
        { path: clean, size: stat.size, binary: true, mime: media.mime, attachment: media.attachment },
        { headers: CORS },
      );
    }
    if (!media.textual) {
      return Response.json(
        {
          path: clean,
          size: stat.size,
          binary: true,
          mime: media.mime,
          attachment: null,
          message: `'${clean}' is binary (${media.mime}) and has no inline preview`,
        },
        { headers: CORS },
      );
    }
    const content = await workspace.fs.readFile(abs, 'utf8');
    return Response.json({ path: clean, content, size: stat.size, truncated: false, binary: false }, { headers: CORS });
  } catch (err) {
    if (err instanceof WorkspaceAccessError) return apiErrorResponse(err.message, 'invalid_request_error', 400);
    const code = err instanceof FreepiBridgeError ? (err as { code?: string }).code : undefined;
    if (code === 'ENOENT') return apiErrorResponse(`No such file: ${rel}`, 'not_found_error', 404);
    return apiErrorResponse(`workspace read failed: ${err instanceof Error ? err.message : String(err)}`, 'internal_error', 500);
  }
}

/**
 * Refusals made while a run was blocked, for the resume that follows. Uses the
 * same single-tenant owner as `/v1/connect`, so the notes are the ones the user
 * actually denied. A lookup failure is logged and never blocks the resume.
 */
async function deniedConnectionsForRun(env: Env, runId: string): Promise<DenialNote[]> {
  if (!env.DB) return [];
  try {
    return await deniedNotesForRun(
      new ConnectionStore(env.DB),
      stormConnectorRegistry,
      connectOwnerIdFrom(env as unknown as { CONNECT_OWNER_ID?: string }),
      runId,
    );
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'connect.denials_lookup_failed',
        run_id: runId,
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    return [];
  }
}

/**
 * Phase 8: connection requests of a run that the Connection Manager has since
 * marked `connected`. Read-only, best-effort — a lookup failure leaves the
 * resume running and simply omits the event.
 */
async function connectedRequestsForRun(
  env: Env,
  runId: string,
): Promise<{ request_id: string; connector_id: string; capability: string | null }[]> {
  if (!env.DB) return [];
  try {
    const store = new ConnectionStore(env.DB);
    const rows = await store.listRequests(
      connectOwnerIdFrom(env as unknown as { CONNECT_OWNER_ID?: string }),
      { run_id: runId, status: 'connected', limit: 50 },
    );
    return rows.map((r) => ({
      request_id: r.id,
      connector_id: r.connector_id,
      capability: r.permissions || null,
    }));
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'connect.resume_lookup_failed',
        run_id: runId,
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    return [];
  }
}

/**
 * The owner is the workspace's single tenant, never a client-supplied header.
 */
function stormConnectRuntimeForOwner(env: Env, ownerId: string): AgentConnectRuntime | undefined {
  if (!env.DB) return undefined;
  const store = new ConnectionStore(env.DB);
  const manager = new ConnectionManager({
    store,
    registry: stormConnectorRegistry,
    encryptionKey: env.ENCRYPTION_KEY,
    moduleRunner: runBridgeModule,
  });
  return createConnectRuntime({
    store,
    manager,
    gateway: new ConnectGateway(manager, store),
    ownerId,
    requests: new ConnectionRequestService(store, manager, stormConnectorRegistry),
  });
}

function stormConnectRuntime(env: Env): AgentConnectRuntime | undefined {
  return stormConnectRuntimeForOwner(env, connectOwnerIdFrom(env as unknown as { CONNECT_OWNER_ID?: string }));
}

/**
 * The team run SSE stream. A reader that goes away is *not* a cancellation:
 * `cancel` only stops the keep-alive and the push side; the mission keeps
 * running and keeps persisting its state. A comment line every 15 s keeps an
 * idle stream open through proxies without inventing a run event.
 */
export function createTeamEventStream(heartbeatMs = 15_000): {
  stream: ReadableStream<Uint8Array>;
  pushEvent: (ev: unknown) => void;
  close: () => void;
} {
  const encoder = new TextEncoder();
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  const stopHeartbeat = () => {
    if (heartbeat !== null) clearInterval(heartbeat);
    heartbeat = null;
  };
  let pushEvent: (ev: unknown) => void = () => {};
  let close: () => void = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      const enqueue = (text: string) => {
        try {
          c.enqueue(encoder.encode(text));
        } catch {
          /* stream already closed */
        }
      };
      pushEvent = (ev) => enqueue(`data: ${JSON.stringify(ev)}\n\n`);
      close = () => {
        stopHeartbeat();
        try {
          c.close();
        } catch {
          /* already closed */
        }
      };
      heartbeat = setInterval(() => enqueue(`: heartbeat ${Date.now()}\n\n`), heartbeatMs);
    },
    cancel() {
      // Disconnect: the reader left, not the mission. Only the push side stops.
      stopHeartbeat();
    },
  });
  return { stream, pushEvent, close };
}

export async function handleTeamRun(request: Request, env: Env): Promise<Response> {
  if (!env.DB) return apiErrorResponse('D1 binding (DB) is not available', 'configuration_error', 503);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return apiErrorResponse('Request body must be JSON', 'invalid_request_error', 400);
  }
  if (typeof body.request !== 'string' || body.request.trim().length === 0) {
    return apiErrorResponse("'request' must be a non-empty string", 'invalid_request_error', 400);
  }
  return executeTeamRun(env, body, {});
}

/**
 * Shared body of POST /v1/team/run and POST /v1/missions/:id/resume: one route
 * for a team run, one Mission Engine, one Team Orchestrator. The only
 * difference a resume makes is that the stored mission id is replayed.
 */
async function executeTeamRun(
  env: Env,
  body: Record<string, unknown>,
  overrides: {
    resumeMissionId?: string | null;
    /**
     * NeuroMesh host mission id for a first run: the orchestrator adopts it as
     * the engine mission id, so the persisted `msn_…` row and the run are the
     * same mission (the read API projects this id).
     */
    missionId?: string | null;
    /**
     * Whether this resume needs the durable budget ledger (migration 0017).
     * Defaults to on: Agent Pro spend cannot be restored without it. Only a
     * resume whose host mission is a confirmed Agent Lite mission may turn it
     * off, and never on a guess.
     */
    requireBudgetLedger?: boolean;
    adaptive?: TeamRunOptions['adaptive'];
    /** NeuroMesh mission host: per-team routes and caller control. */
    modelForProfile?: TeamRunOptions['modelForProfile'];
    onSupervisor?: (supervisor: MissionSupervisor) => void;
    cancellation?: { cancelled: boolean };
    /** Validated lessons retrieved by the mission host for this run. */
    learning?: PlanLearningContext | null;
    /** Advisory planning context from the mission's central brain. */
    guidance?: string;
    /**
     * The NeuroMesh attempt's execution lease; fences the engine's Phase F
     * writes. Absent on every other `/v1/team/run` caller and on resumes.
     */
    executionFence?: EngineExecutionFence;
  },
): Promise<Response> {
  if (!env.DB) return apiErrorResponse('D1 binding (DB) is not available', 'configuration_error', 503);
  if (typeof body.request !== 'string' || body.request.trim().length === 0) {
    return apiErrorResponse("'request' must be a non-empty string", 'invalid_request_error', 400);
  }
  const { registry, prompts } = team();
  // The workspace backend is shared by every caller (FreePi CLI and HTTP
  // specialists alike): one root, one audit. No root configured → the file
  // tools fail loudly with a configuration error instead of simulating.
  // The workspace backend is shared by every caller (FreePi CLI and HTTP
  // specialists alike): one root, one audit. The worker runtime has no host
  // filesystem, so file operations are executed by the Local Execution
  // Bridge on the host machine (createBridgeWorkspace) — the same sandbox
  // rules run on both sides. Without a configured root or without a bridge
  // the file tools fail loudly instead of simulating.
  const workspaceRoot = typeof body.workspace_root === 'string' && body.workspace_root.length > 0 ? body.workspace_root : env.WORKSPACE_ROOT || null;
  // Every run works in the shared workspace root, not in a per-mission
  // subfolder: the coding agents the user talks to must reach every project in
  // the workspace — the editor tree, the preview, the tests — exactly as the
  // Workspace panel does. The bridge still refuses paths outside that root.
  const workspace = workspaceRoot ? createBridgeWorkspace(env, workspaceRoot) : undefined;
  // Registered resources (Resource Manager) are the user's explicit
  // authorization for their hosts. Hand the same allowlist to the gateway and
  // the browser engine so Team/Mission reach project services the way FreePi
  // Native does; an unreadable table leaves it empty and private hosts blocked.
  const resourceHosts = await allowedResourceHosts({ db: env.DB }).catch(() => []);
  // The exact sensitive tools the user granted for this run. A resume without
  // this list (or with a shorter one) cannot execute the rest.
  const approvedTools = Array.isArray(body.approved_tools)
    ? body.approved_tools.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
    : undefined;
  // Phase 3: agents reach external services through the same Phase 1/2 stack
  // the /v1/connect surface uses (one store, one manager, one gateway).
  const connect = stormConnectRuntime(env);
  const externalServices = connect
    ? await connect.digest('team-orchestrator').catch(() => '')
    : '';
  const freepiCliModel = freepiCliModelId(freepiSelection(typeof body.model === 'string' ? body.model : null));
  // Agent Pro: one stable identity per mission for its CLI conversation. The
  // host's mission id wins (stable across turns and a resume), then the resumed
  // run id, then a fresh id — never shared between two concurrent missions.
  const resumeRunId =
    typeof body.resume_run_id === 'string' && body.resume_run_id.length > 0 ? body.resume_run_id : null;
  const hostMissionId =
    typeof body.mission_id === 'string' && body.mission_id.trim().length > 0 ? body.mission_id.trim() : null;
  const missionSessionKey = `mission:${hostMissionId ?? overrides.resumeMissionId ?? resumeRunId ?? crypto.randomUUID()}`;
  const freepiChannel = teamChannelUsesFreepi(body.model)
    ? // FreePi is CORE/ACTIVE through its CLI channel: the full orchestrator
      // cycle (planner → specialists → reviewer → synthesis) runs on the
      // official CLI via the local execution bridge, with tool calls executed
      // by the real Tool Runtime through FreepiSpecialistCaller. Other
      // (HTTP) channels keep their untouched path below.
      {
        // Brief/planning and every specialist turn run on the model the
        // composer selected; the bridge switches the CLI before the turn.
        plannerModel: freepiPlannerModel(
          env,
          freepiCliModel,
          body.mission === false ? null : { key: missionSessionKey },
        ),
        specialistCaller: new FreepiSpecialistCaller(env, {
          allowSensitive: body.allow_sensitive === true,
          approvedTools,
          policy: body.policy === 'autonomous' ? 'autonomous' : 'manual',
          cache: env.CACHE,
          workspace,
          allowedResourceHosts: resourceHosts,
          connect,
          // Stage 4: the CLI channel gets the same execution context the HTTP
          // orchestrator path already has — the API Tuning engine's real D1
          // runner, and the mission/trace identity stamped on engine evidence
          // and connect audit. A per-call connect_context from the orchestrator
          // still wins over these run-level defaults.
          apiTuning: env.DB ? apiTuningRunner(env.DB, env) : undefined,
          ...(hostMissionId
            ? { connectContext: { mission_id: hostMissionId }, missionId: hostMissionId }
            : {}),
          ...(resumeRunId ? { traceId: resumeRunId } : {}),
          cliModel: freepiCliModel,
        }),
        // The bridge serializes turns, so a retry must not start while the
        // aborted attempt's CLI turn still holds the session.
        releaseBridge: async (taskId: string) => {
          // The result is returned, not swallowed: the orchestrator refuses the
          // retry while the bridge still reports the aborted turn in flight.
          return releaseFreepiBridgeTask(env, taskId, 8_000);
        },
      }
    : undefined;
  // Capacity admission: the connected bridge's own hello says what this run
  // may start at once. Read through the hub once per run; the HTTP / Agent
  // Lite path has no bridge constraint and passes no capacity.
  const capacity = freepiChannel ? bridgeRunCapacity(await freepiBridgeStatus(env)) : undefined;
  const cancellation = overrides.cancellation ?? { cancelled: false };
  const requestedModel =
    typeof body.model === 'string' && body.model.length > 0 && !body.model.toLowerCase().startsWith('auto') ? body.model : null;
  // Phase C/E production wiring: the Mission Engine produces the Brief and
  // Specification through the same model caller the planner uses (FreePi CLI
  // channel when active, the existing HTTP orchestration path otherwise). No
  // second routing path, no parallel supervisor.
  //   mission: false  → legacy specification-less planning (unchanged path)
  //   preparation failure inside the run → falls back to legacy planning
  const missionModel =
    freepiChannel?.plannerModel ??
    httpPlannerModelCaller({ db: env.DB, env, allowSensitive: body.allow_sensitive === true, cache: env.CACHE });
  // Connector refusals the user made while this run was blocked. Loaded from the
  // connect store so the resumed agent is told, at the same run id, that the
  // connector is off limits. Best-effort: a lookup failure never blocks a resume.
  const deniedConnections = resumeRunId && env.DB ? await deniedConnectionsForRun(env, resumeRunId) : undefined;
  // Phase 8: the connections this run was waiting for, read back from the store
  // (status `connected` only) so the resumed stream can say the gate opened.
  const resumedConnections = resumeRunId && env.DB ? await connectedRequestsForRun(env, resumeRunId) : undefined;
  // Spend already made by this mission, when the host hands it back. Parsed, not
  // trusted: only known counters survive and a bad value is never "0 spent".
  const sanitizedConsumed = sanitizeUsage(body.budget_consumed);

  const runOpts: TeamRunOptions = {
    db: env.DB,
    env,
    request: body.request,
    requestedModel,
    allowSensitive: body.allow_sensitive === true,
    executionPolicy: body.policy === 'autonomous' ? 'autonomous' : 'manual',
    approvedTools,
    cache: env.CACHE,
    workspace,
    allowedResourceHosts: resourceHosts,
    apiTuning: env.DB ? apiTuningRunner(env.DB, env) : undefined,
    connect,
    // Stage 3: a mission's connector operations are attributed to the mission
    // in the audit trail; other callers pass no context and keep their own.
    ...(typeof body.mission_id === 'string' && body.mission_id.length > 0
      ? { connectContext: { mission_id: body.mission_id } }
      : {}),
    externalServices,
    ...(capacity ? { capacity } : {}),
    cancellation,
    // Continuation across segments: the host may hand back a segment budget and
    // the spend already made. Both are re-validated here; Agent Lite/simple
    // callers pass neither and keep the single-request path unchanged.
    ...(typeof body.segment_budget_ms === 'number' && Number.isFinite(body.segment_budget_ms) && body.segment_budget_ms > 0
      ? { segmentBudgetMs: Math.floor(body.segment_budget_ms) }
      : {}),
    ...(sanitizedConsumed ? { budgetConsumed: sanitizedConsumed } : {}),
    // NeuroMesh mission host: the selected team's route wins for its own
    // specialists; everything else keeps the run-level model.
    ...(overrides.modelForProfile ? { modelForProfile: overrides.modelForProfile } : {}),
    // Stage 3: adaptive execution is enabled by the mission host only; every
    // other caller (chat, legacy team runs) keeps the Stage 1/2 graph.
    ...(overrides.adaptive ? { adaptive: overrides.adaptive } : {}),
    // Phase 6: lessons from earlier missions in this domain, when the mission
    // host retrieved any. Absent = the planner prompt is unchanged.
    ...(overrides.learning ? { learning: overrides.learning } : {}),
    // Central-brain planning context: advisory, placed after the request and
    // lessons so it cannot be mistaken for the mission itself.
    ...(overrides.guidance ? { planningGuidance: overrides.guidance } : {}),
    // Phase E: mission supervision is on for every team run.
    supervisor: overrides.onSupervisor ? { onStart: overrides.onSupervisor } : {},
    ...(body.mission === false
      ? {}
      : { missionEngine: new MissionEngine(missionModel, { requestedModel, capabilities: MISSION_TOOL_CONTRACT }) }),
    // Phase F: supervised runs persist their mission, documents, tasks,
    // attempts, events and evidence; legacy (`mission:false`) runs stay
    // exactly as they were and write no Phase F rows.
    ...(body.mission === false
      ? {}
      : {
          missionStore: new MissionStore(
            env.DB,
            overrides.executionFence ? { fence: overrides.executionFence } : {},
          ),
        }),
    // Agent Pro: every mission runs in its own CLI conversation. The key is
    // mission-scoped (a resume reuses the same key), the id — when the caller
    // supplies one — reconnects the conversation. Absent on `mission:false`
    // runs, which keep the legacy shared CLI session. The key is the mission's
    // own id when the host sends one (stable across its turns and a resume),
    // otherwise the resumed run id, otherwise a fresh id for this request.
    ...(body.mission === false
      ? {}
      : {
          missionCliSession: { key: missionSessionKey },
          // A terminal mission gives its CLI conversation back: neither the
          // pane nor its registry entry may outlive the mission.
          releaseMissionCliSession: (key: string) => releaseFreepiSession(env, key),
        }),
    resumeMissionId: overrides.resumeMissionId ?? (resumeRunId ? hostMissionId ?? null : null),
    // First run: adopt the host's public mission id (`msn_…`) as the engine
    // mission id, so the row the read API projects is this run's own — not a
    // second `mission-${runId}` row the caller never sees.
    ...(overrides.missionId ? { missionId: overrides.missionId } : !overrides.resumeMissionId && hostMissionId ? { missionId: hostMissionId } : {}),
    resumeRunId,
    // Absent means "require it": only a caller that confirmed Agent Lite may
    // pass false.
    ...(overrides.requireBudgetLedger === false ? { requireBudgetLedger: false } : {}),
    deniedConnections,
    resumedConnections,
    resumeResults: Array.isArray(body.resume_results) ? (body.resume_results as TaskResult[]) : undefined,
    ...(freepiChannel ?? {}),
    budget:
      typeof body.budget === 'object' && body.budget !== null
        ? (body.budget as Record<string, number>)
        : undefined,
  };

  if (body.stream === true) {
    const { stream, pushEvent, close } = createTeamEventStream();
    runOpts.onEvent = (ev) => {
      // The worker emits exactly one enriched run_final after the run; skip
      // the orchestrator's own terminal event to avoid duplicates.
      if (ev.type !== 'run_final') pushEvent(ev);
    };
    const streamingResponse = new Response(stream, { headers: { ...CORS, 'content-type': 'text/event-stream', 'cache-control': 'no-cache' } });
    const emitFinal = pushEvent;
    const finishStream = close;
    void (async () => {
      try {
        const result = await new TeamOrchestrator(registry, prompts, runOpts).run();
        emitFinal({ type: 'run_final', run_id: result.run_id, data: result });
      } catch (err) {
        emitFinal({ type: 'run_failed', data: { error: err instanceof Error ? err.message : String(err) } });
      } finally {
        finishStream();
      }
    })();
    return streamingResponse;
  }

  const result = await new TeamOrchestrator(registry, prompts, runOpts).run();
  // Failed runs still return 200: the TeamRunResult body carries status:"failed"
  // plus the real per-task error, which the UI surfaces in chat. An HTTP 502
  // here hid the actual cause behind a generic gateway error.
  return Response.json(result, { status: 200, headers: CORS });
}

/**
 * POST /v1/missions/:id/resume — explicit restart recovery for one stored
 * mission.
 *
 * Team Orchestrator remains the only executor: this handler claims a recovery
 * lease, loads the stored plan plus completed task results, and reruns the same
 * team pipeline with `resumeMissionId`, so completed tasks are replayed and
 * never executed again. Tasks the dead process left `running` are reported as
 * unknown and stay unexecuted. A finished mission is never claimed again.
 */
/**
 * Whether an engine mission's host row is Agent Pro, Agent Lite, or neither.
 *
 * `unknown` is a real third answer, not a "no": an engine-only mission and a
 * failed lookup alike neither confirm nor rule out Pro, so a resume treats them
 * as "may be Pro" — it never reads them as permission to skip the ledger
 * requirement.
 */
async function missionRunMode(db: D1Database, missionId: string): Promise<'pro' | 'light' | 'unknown'> {
  try {
    const runtime = await new MissionStore(db).getRuntime(missionId);
    if (!runtime?.run_id) return 'unknown';
    return await new NeuromeshStore(db).runnerRunMode(runtime.run_id);
  } catch {
    return 'unknown';
  }
}

export async function handleMissionResume(request: Request, env: Env, missionId: string): Promise<Response> {
  if (!env.DB) return apiErrorResponse('D1 binding (DB) is not available', 'configuration_error', 503);
  const store = new MissionStore(env.DB);
  // The ledger is required for Agent Pro resumes only (migration 0017). A
  // confirmed Agent Lite mission — its stored mode is `light` — keeps the
  // behaviour it had before the ledger existed, so a database without 0017 can
  // still resume it. Every other answer, including `unknown`, keeps the
  // requirement on.
  const mode = await missionRunMode(env.DB, missionId);
  const requireBudgetLedger = mode !== 'light';
  // Fail closed before the lease: without the durable ledger the mission's
  // spend is unknown, not zero. Nothing is claimed, so its stored work and
  // consumption are preserved for a later resume. The error names the mode so
  // a caller can tell a confirmed Pro mission from one whose host identity
  // could not be read.
  const ledger = requireBudgetLedger ? await store.budgetLedgerStatus() : null;
  if (ledger && ledger.state !== 'available') {
    return Response.json(
      {
        error: {
          code: 'budget_ledger_unavailable',
          message:
            ledger.state === 'missing'
              ? 'the durable budget ledger is missing (apply migration 0017_mission_budget_ledger.sql); the mission was not resumed'
              : 'the durable budget ledger is unavailable; the mission was not resumed',
          ledger: { status: ledger.state, detail: ledger.detail },
          mission_mode: mode,
        },
      },
      { status: 503, headers: CORS },
    );
  }
  const leaseId = crypto.randomUUID();
  const claim = await store.claimResume(missionId, leaseId);
  if (claim.status === 'missing') {
    return apiErrorResponse(`No stored mission '${missionId}'`, 'not_found_error', 404);
  }
  if (claim.status === 'terminal') {
    return Response.json(
      {
        object: 'mission_resume',
        mission_id: missionId,
        resumed: false,
        status: claim.runtime.lifecycle_status,
        reason: 'mission already finished; its tasks are not re-executed',
        runtime: claim.runtime,
      },
      { status: 409, headers: CORS },
    );
  }
  if (claim.status === 'busy') {
    return Response.json(
      {
        object: 'mission_resume',
        mission_id: missionId,
        resumed: false,
        status: claim.runtime.lifecycle_status,
        reason: 'another resume of this mission holds its lease; retry after it finishes',
        runtime: claim.runtime,
      },
      { status: 409, headers: CORS },
    );
  }
  // The lease is claimed above, so every path from here must close it: a
  // prepareResume throw, the missing-plan early return and any executeTeamRun
  // failure used to leave it `claimed` for the whole 10-minute TTL, which
  // blocked every retry with a 409 "holds its lease". `released` makes the
  // close idempotent (the outer catch and the normal path may both reach it),
  // and the close is fenced by lease_id inside completeResume, so it can never
  // release a lease another request has since taken over.
  let released = false;
  const releaseLease = async (close: () => Promise<void>): Promise<void> => {
    if (released) return;
    released = true;
    try {
      await close();
    } catch {
      // Never mask the original error; the TTL still bounds a stuck lease.
    }
  };
  // A failed attempt leaves a re-claimable lease so the caller can retry now;
  // only a run that actually finished closes it as `completed`.
  const releaseFailed = () => releaseLease(() => store.releaseResume(missionId, leaseId));

  try {
    const data = await store.prepareResume(missionId);
    if (!data) {
      await releaseFailed();
      return apiErrorResponse(`Mission '${missionId}' has no stored plan to resume`, 'conflict_error', 409);
    }
    // Optional caller overrides: model/budget/allow_sensitive only. The objective
    // always comes from the stored mission, never from the request body.
    let overrides: Record<string, unknown> = {};
    try {
      const raw = (await request.json()) as unknown;
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) overrides = raw as Record<string, unknown>;
    } catch {
      /* empty body is valid */
    }
    const body: Record<string, unknown> = {
      request: data.objective,
      mission: true,
      ...(typeof overrides.model === 'string' ? { model: overrides.model } : {}),
      ...(typeof overrides.allow_sensitive === 'boolean' ? { allow_sensitive: overrides.allow_sensitive } : {}),
      ...(typeof overrides.budget === 'object' && overrides.budget !== null ? { budget: overrides.budget } : {}),
    };
    const response = await executeTeamRun(env, body, { resumeMissionId: missionId, requireBudgetLedger });
    const runtime = await store.getRuntime(missionId);
    await releaseLease(() => store.completeResume(missionId, leaseId, runtime?.lifecycle_status ?? 'failed'));
    const headers = new Headers(response.headers);
    headers.set('x-mission-id', missionId);
    headers.set('x-mission-resume-attempt', String(claim.attempt_count));
    headers.set('x-mission-unknown-tasks', data.unknown_task_ids.join(','));
    return new Response(response.body, { status: response.status, headers });
  } catch (err) {
    await releaseFailed();
    throw err;
  }
}


/** POST /v1/orchestrate — full model→tool→result→model cycle over the pool. */
async function handleOrchestrate(request: Request, env: Env): Promise<Response> {
  if (!env.DB) return apiErrorResponse('D1 binding (DB) is not available', 'configuration_error', 503);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return apiErrorResponse('Request body must be JSON', 'invalid_request_error', 400);
  }
  const rawMessages = body.messages;
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    return apiErrorResponse("'messages' must be a non-empty array", 'invalid_request_error', 400);
  }
  const messages = rawMessages
    .filter((m): m is { role: string; content: unknown } => typeof m === 'object' && m !== null && typeof (m as { role?: unknown }).role === 'string')
    .map((m) => ({ role: m.role, content: m.content }));

  const freepiModel = freepiSelection(typeof body.model === 'string' ? body.model : null);
  if (freepiModel) {
    return apiErrorResponse(
      `Provider 'freepi' is CORE/ACTIVE through its official CLI integration (free-pi-cli); it publishes no model API, so model '${freepiModel}' cannot run over HTTP orchestration. Run it in an interactive free-pi CLI session.`,
      'invalid_request_error',
      400,
    );
  }

  const result = await runOrchestration(crypto.randomUUID(), {
    db: env.DB,
    env,
    messages,
    model: typeof body.model === 'string' && body.model.length > 0 && !body.model.toLowerCase().startsWith('auto') ? body.model : null,
    mode: body.tool_call_mode === 'json' || body.tool_call_mode === 'native' ? body.tool_call_mode : 'auto',
    allowSensitive: body.allow_sensitive === true,
    apiTuning: env.DB ? apiTuningRunner(env.DB, env) : undefined,
    connect: stormConnectRuntime(env),
    budget:
      typeof body.budget === 'object' && body.budget !== null
        ? (body.budget as { max_tool_calls?: number; max_model_calls?: number; max_duration_ms?: number; max_tokens?: number })
        : undefined,
    cache: env.CACHE,
  });
  return Response.json(result, { status: result.status === 'failed' ? 502 : 200, headers: CORS });
}

/** True when the caller asked for SSE streaming (checked before heavy work). */
function useStreamEarly(body: Record<string, unknown>): boolean {
  return body.stream === true;
}

/** POST /v1/orchestrate/agents — automatic agent calling + multi-agent run. */
async function handleMultiAgent(request: Request, env: Env): Promise<Response> {
  if (!env.DB) return apiErrorResponse('D1 binding (DB) is not available', 'configuration_error', 503);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return apiErrorResponse('Request body must be JSON', 'invalid_request_error', 400);
  }
  if (typeof body.request !== 'string' || body.request.trim().length === 0) {
    return apiErrorResponse("'request' must be a non-empty string", 'invalid_request_error', 400);
  }
  // Same channel rule as /v1/chat/completions and /v1/team/run: an absent or
  // `auto` model runs on the CLI bridge; the HTTP pool only runs when the
  // caller names a specific provider model.
  const requestedModel = typeof body.model === 'string' && body.model.trim().length > 0 ? body.model : null;
  if (teamChannelUsesFreepi(requestedModel)) {
    // CLI channel: run the request through the local execution bridge.
    try {
      const freepiResult = await runFreepiViaBridge(env, body.request, 240_000);
      const result = {
        run_id: crypto.randomUUID(),
        status: 'completed' as const,
        plan: null,
        task_results: [
          {
            task_id: 't1',
            agent_id: 'specialist',
            content: freepiResult.text,
            status: 'completed' as const,
            error: null,
            attempts: 1,
            duration_ms: freepiResult.latency_ms,
          },
        ],
        review: null,
        correction_cycles: 0,
        summary: freepiResult.text,
        usage: {
          prompt_tokens: freepiResult.usage?.input ?? 0,
          completion_tokens: freepiResult.usage?.output ?? 0,
        },
        events: [],
        error: null,
        context_snapshot: null,
        channel: freepiResult.channel,
        model: freepiResult.model ?? freepiSelection(requestedModel) ?? FREEPI_PROVIDER_ID,
      };
      if (useStreamEarly(body)) {
        // Streamed clients get a single final event on this channel.
        const encoder = new TextEncoder();
        return new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'run_final', run_id: result.run_id, data: result })}\n\n`));
              c.close();
            },
          }),
          { headers: { ...CORS, 'content-type': 'text/event-stream', 'cache-control': 'no-cache' } },
        );
      }
      return Response.json(result, { status: 200, headers: CORS });
    } catch (err) {
      const code = err instanceof FreepiBridgeError ? err.code : 'bridge_error';
      return apiErrorResponse(
        `FreePi CLI channel failure (${code}): ${err instanceof Error ? err.message : String(err)}`,
        'invalid_request_error',
        502,
      );
    }
  }
  let pushEvent: ((ev: unknown) => void) | null = null;
  let finishStream: (() => void) | null = null;
  let streamResponse: Response | null = null;
  if (body.stream === true) {
    const encoder = new TextEncoder();
    streamResponse = new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          pushEvent = (ev: unknown) => c.enqueue(encoder.encode(`data: ${JSON.stringify(ev)}\n\n`));
          finishStream = () => c.close();
        },
      }),
      { headers: { ...CORS, 'content-type': 'text/event-stream', 'cache-control': 'no-cache' } },
    );
  }
  const useStream = body.stream === true && streamResponse !== null && pushEvent !== null;
  const result = await runMultiAgent(body.request, {
    db: env.DB,
    env,
    model: typeof body.model === 'string' && body.model.length > 0 && !body.model.toLowerCase().startsWith('auto') ? body.model : null,
    allowSensitive: body.allow_sensitive === true,
    cache: env.CACHE,
    maxAgentTasks: typeof body.max_agent_tasks === 'number' ? body.max_agent_tasks : undefined,
    ...(useStream
      ? {
          onEvent: (ev: unknown) => {
            const emit = pushEvent as (ev: unknown) => void;
            emit(ev);
          },
        }
      : {}),
  });
  if (useStream && streamResponse) {
    const emit = pushEvent as unknown as (ev: unknown) => void;
    emit({ type: 'run_final', run_id: result.run_id, data: result as unknown as Record<string, unknown> });
    const done = finishStream as unknown as () => void;
    done();
    return streamResponse;
  }
  return Response.json(result, { status: result.status === 'failed' ? 502 : 200, headers: CORS });
}

export type { Env };

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type, x-api-key, x-admin-key',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
};

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    hubNamespace = env.FREEPI_BRIDGE_HUB ?? null;
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    if (url.pathname === '/health' || url.pathname === '/api/health') {
      let db = 'pending';
      if (env.DB) {
        try {
          await env.DB.prepare('SELECT 1').first();
          db = 'ok';
        } catch {
          db = 'unavailable';
        }
      }
      return Response.json({
        status: 'ok',
        service: 'freellmapi',
        runtime: 'cloudflare-workers',
        db,
        time: new Date().toISOString(),
      }, { headers: CORS });
    }

    if (url.pathname === '/v1/models' && request.method === 'GET') {
      if (env.DB) {
        try {
          const { results } = await env.DB.prepare(
            'SELECT id, platform, model_id, display_name FROM models WHERE enabled = 1 ORDER BY platform, model_id LIMIT 1000',
          ).all<{ id: number; platform: string; model_id: string; display_name: string }>();
          return Response.json(
            {
              object: 'list',
              data: (results ?? []).map((r) => ({
                id: r.model_id,
                object: 'model',
                owned_by: r.platform,
                display_name: r.display_name,
              })),
            },
            { headers: CORS },
          );
        } catch {
          return Response.json({ object: 'list', data: [] }, { headers: CORS });
        }
      }
      return Response.json({ object: 'list', data: [] }, { headers: CORS });
    }

    if (url.pathname === '/v1/providers' && request.method === 'GET') return handleProviders();

    if (url.pathname === '/v1/providers/freepi' && request.method === 'GET') {
      const status = await freepiBridgeStatus(env);
      return Response.json(
        { object: 'provider', data: { ...freepiProviderSummary(), bridge: publicBridgeStatus(status) } },
        { headers: CORS },
      );
    }

    // FreePi CLI channel: bridge status monitoring + the bridge's own
    // outbound WebSocket (token-checked inside the Durable Object).
    if (url.pathname === '/v1/freepi/bridge/status' && request.method === 'GET') {
      const status = await freepiBridgeStatus(env);
      return Response.json({ ...publicBridgeStatus(status), service: 'freepi-cli-bridge' }, { headers: CORS });
    }

    const bridgeWs = url.pathname === '/v1/freepi/bridge' && request.headers.get('upgrade') === 'websocket';
    if (bridgeWs) {
      if (!env.FREEPI_BRIDGE_HUB) {
        return apiErrorResponse('FREEPI_BRIDGE_HUB durable object binding is not configured', 'configuration_error', 503);
      }
      const stub = env.FREEPI_BRIDGE_HUB.get(env.FREEPI_BRIDGE_HUB.idFromName('primary'));
      return stub.fetch(request);
    }

    // Public agent WebSocket channel (Ubuntu inside Termux dials out; no
    // inbound port on the phone). The upgrade is routed to the agent's own
    // Durable Object by id, and the first frame must be an authenticated
    // `register`. A plain GET gets 426 instead of the SPA fallback.
    if (url.pathname === '/ws' || url.pathname === '/ws/') {
      if (request.headers.get('upgrade') !== 'websocket') {
        return new Response(
          JSON.stringify({
            error: {
              code: 'upgrade_required',
              message: 'Connect with a WebSocket upgrade to /ws?agent_id=<id>; send {"type":"register"} with the agent secret first',
            },
          }),
          { status: 426, headers: { ...CORS, upgrade: 'websocket', connection: 'Upgrade' } },
        );
      }
      const agentId = (url.searchParams.get('agent_id') ?? request.headers.get('x-agent-id') ?? '').trim();
      if (!isValidAgentId(agentId)) {
        return apiErrorResponse(
          'agent_id (1-64 chars: A-Z a-z 0-9 . _ -) is required on the WebSocket URL',
          'invalid_request_error',
          400,
        );
      }
      if (!env.AGENT_SOCKET) {
        return apiErrorResponse('AGENT_SOCKET durable object binding is not configured', 'configuration_error', 503);
      }
      const stub = env.AGENT_SOCKET.get(env.AGENT_SOCKET.idFromName(agentId));
      return stub.fetch(request);
    }

    // Server -> agent tool_request, awaited until the agent's tool_result.
    if (url.pathname === '/ws/request' && request.method === 'POST') {
      const denied = requireInferenceAuth(request, env);
      if (denied) return denied;
      if (!env.AGENT_SOCKET) {
        return apiErrorResponse('AGENT_SOCKET durable object binding is not configured', 'configuration_error', 503);
      }
      const raw = await request.text();
      let target: Record<string, unknown>;
      try {
        target = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        return apiErrorResponse('invalid JSON body', 'invalid_request_error', 400);
      }
      const agentId = typeof target.agent_id === 'string' ? target.agent_id.trim() : '';
      if (!isValidAgentId(agentId)) {
        return apiErrorResponse('agent_id is required', 'invalid_request_error', 400);
      }
      const stub = env.AGENT_SOCKET.get(env.AGENT_SOCKET.idFromName(agentId));
      return stub.fetch(
        new Request('https://agent-socket/request', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: raw,
        }),
      );
    }

    if (url.pathname === '/ws/status' && request.method === 'GET') {
      const denied = requireInferenceAuth(request, env);
      if (denied) return denied;
      if (!env.AGENT_SOCKET) {
        return apiErrorResponse('AGENT_SOCKET durable object binding is not configured', 'configuration_error', 503);
      }
      const agentId = (url.searchParams.get('agent_id') ?? '').trim();
      if (!isValidAgentId(agentId)) {
        return apiErrorResponse('agent_id query parameter is required', 'invalid_request_error', 400);
      }
      const stub = env.AGENT_SOCKET.get(env.AGENT_SOCKET.idFromName(agentId));
      const res = await stub.fetch(new Request('https://agent-socket/status'));
      const status = (await res.json()) as Record<string, unknown>;
      return Response.json({ ...status, agent_id: agentId }, { status: res.status, headers: CORS });
    }

    const freepiDetail = url.pathname.match(/^\/v1\/providers\/([a-z_-]+)$/);
    if (freepiDetail && request.method === 'GET') {
      const entry = catalogEntryFor(freepiDetail[1]!);
      if (!entry) return apiErrorResponse(`Unknown provider '${freepiDetail[1]}'`, 'invalid_request_error', 404);
      return Response.json({ object: 'provider', data: entry }, { headers: CORS });
    }

    if (url.pathname === '/v1/chat/completions' && request.method === 'POST') {
      const denied = requireInferenceAuth(request, env);
      if (denied) return denied;
      return handleChatCompletions(request, env);
    }

    if (url.pathname === '/v1/orchestrate' && request.method === 'POST') {
      const denied = requireInferenceAuth(request, env);
      if (denied) return denied;
      return handleOrchestrate(request, env);
    }

    if (url.pathname === '/v1/agents' && request.method === 'GET') {
      return Response.json({ object: 'list', data: Object.values(AGENTS).map(({ rolePrompt: _r, ...a }) => ({ ...a, tools: listTools(a.id).map((t) => t.id) })) }, { headers: CORS });
    }

    if (url.pathname === '/v1/orchestrate/agents' && request.method === 'POST') {
      const denied = requireInferenceAuth(request, env);
      if (denied) return denied;
      return handleMultiAgent(request, env);
    }

    // Workspace disk read for the UI: the FreePi CLI often executes file tools
    // inside its own session (no server tool events), so the only real content
    // source left is the file itself. Same sandbox rules as the file tools.
    if (url.pathname === '/v1/workspace/file' && request.method === 'GET') {
      const denied = requireInferenceAuth(request, env);
      if (denied) return denied;
      return handleWorkspaceFile(url, env);
    }

    // Workspace IDE: same workspace port as the file tools, no second filesystem.
    if (url.pathname === '/v1/workspace/tree' && request.method === 'GET') return handleWorkspaceTree(url, request, env);
    if (url.pathname === '/v1/workspace/meta' && request.method === 'GET') return handleWorkspaceMeta(url, request, env);
    if (url.pathname === '/v1/workspace/file' && request.method === 'PUT') return handleWorkspaceWrite(request, env);
    if (url.pathname === '/v1/workspace/file' && request.method === 'DELETE') return handleWorkspaceDelete(url, request, env);
    if (url.pathname === '/v1/workspace/dir' && request.method === 'POST') return handleWorkspaceDir(request, env);
    if (url.pathname === '/v1/workspace/move' && request.method === 'POST') return handleWorkspaceMove(request, env);
    if (url.pathname === '/v1/workspace/upload' && request.method === 'POST') return handleWorkspaceUpload(request, env);
    if (url.pathname === '/v1/workspace/preview' && request.method === 'POST') return handleWorkspacePreview(request, env);
    // Live Preview proxy: HTTP + assets + HMR WebSocket for one project's dev
    // server, same origin as the IDE. The signed base path is the capability.
    if (url.pathname.startsWith('/v1/workspace/preview/')) {
      const proxied = await handlePreviewProxy(url, request, env);
      if (proxied) return proxied;
    }

    // Binary path for attachment references: a signed capability URL serves the
    // bytes with the sniffed Content-Type (what <img> uses), while an
    // authenticated `meta=1` call issues a fresh reference for a workspace path.
    if (url.pathname === '/v1/workspace/attachment' && request.method === 'GET') {
      return handleWorkspaceAttachment(request, url, env);
    }

    if (url.pathname === '/v1/team/agents' && request.method === 'GET') return handleTeamAgents();

    const teamPromptsRoute = url.pathname.match(/^\/v1\/team\/agents\/([a-z_]+)\/prompts$/);
    if (teamPromptsRoute && request.method === 'GET') return handleTeamPrompts(teamPromptsRoute[1]!);

    if (url.pathname === '/v1/team/run' && request.method === 'POST') {
      const denied = requireInferenceAuth(request, env);
      if (denied) return denied;
      return handleTeamRun(request, env);
    }

    // Phase F restart recovery: same inference auth as the run it continues.
    const missionResume = url.pathname.match(/^\/v1\/missions\/([^/]+)\/resume$/);
    if (missionResume && request.method === 'POST') {
      const denied = requireInferenceAuth(request, env);
      if (denied) return denied;
      return handleMissionResume(request, env, decodeURIComponent(missionResume[1]!));
    }

    // Phase G1 mission read API: the same inference key as resume, read-only.
    const missionRead = url.pathname.match(/^\/v1\/missions\/([^/]+)(?:\/(tasks|events))?$/);
    if (missionRead && request.method === 'GET') {
      const denied = requireInferenceAuth(request, env);
      if (denied) return denied;
      const missionId = decodeURIComponent(missionRead[1]!);
      const sub = missionRead[2];
      if (sub === 'tasks') return handleMissionTasks(request, env, missionId);
      if (sub === 'events') return handleMissionEvents(request, env, missionId);
      return handleMissionGet(request, env, missionId);
    }

    if (url.pathname === '/v1/tools' && request.method === 'GET') {
      const noraAuth = await verifyNoraRequest(request, env, '');
      if (noraAuth.status === 'rejected') {
        return apiErrorResponse(noraAuth.reason, 'authentication_error', noraAuth.httpStatus);
      }
      if (noraAuth.status === 'verified') {
        return Response.json({ object: 'list', data: listToolsForNora() }, { headers: CORS });
      }
      return Response.json({ object: 'list', data: listTools() }, { headers: CORS });
    }

    // Nora-owned tool adapter execution path (AMX-NORA-UI-INTEGRATION §1): one
    // registry, one runtime — external callers execute the same registered
    // tools under the same permission gates the mission path uses. No parallel
    // engine is introduced; denial is a tool-level record, not a fake result.
    const toolInvoke = url.pathname.match(/^\/v1\/tools\/([^/]+)\/invoke$/);
    if (toolInvoke && request.method === 'POST') {
      const denied = requireInferenceAuth(request, env);
      if (denied) return denied;
      const toolId = decodeURIComponent(toolInvoke[1]!);
      const tool = TOOL_REGISTRY[toolId];
      if (!tool) return apiErrorResponse(`Unknown tool '${toolId}'`, 'invalid_request_error', 404);
      const rawBody = await request.text();
      let body: Record<string, unknown> = {};
      try {
        const parsed: unknown = JSON.parse(rawBody);
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
      } catch {
        return apiErrorResponse("'body' must be a JSON object", 'invalid_request_error', 400);
      }
      const noraAuth = await verifyNoraRequest(request, env, rawBody);
      if (noraAuth.status === 'rejected') {
        return apiErrorResponse(noraAuth.reason, 'authentication_error', noraAuth.httpStatus);
      }
      const nora = noraAuth.status === 'verified' ? noraAuth.request : undefined;
      const args = typeof body['arguments'] === 'object' && body['arguments'] !== null && !Array.isArray(body['arguments'])
        ? { ...(body['arguments'] as Record<string, unknown>) }
        : {};
      const contextId = (key: string): string | undefined => {
        const value = body[key];
        return typeof value === 'string' && /^[a-zA-Z0-9._:@-]{1,128}$/.test(value) ? value : undefined;
      };

      let approvedTools: string[] | undefined;
      let rawOwner: string;
      let botId: string | undefined;
      let groupId: string | undefined;
      let executionId: string | undefined;
      let effectiveAgentId: string;
      let allowSensitive: boolean;
      let connectOwner: string | undefined;
      let allowedHosts: string[] | undefined;
      let noraPrincipal: import('./nora-auth').NoraRequestContext | undefined;
      let noraSecrets: import('./nora-secrets').NoraSecretReader | undefined;
      const bodyAgentId = typeof body['agent_id'] === 'string' && body['agent_id'].length > 0 ? body['agent_id'] : undefined;

      if (nora) {
        // Verified Nora execution: identity and permissions come from the
        // signed context, never from body/header claims. Body fields, when
        // present, must agree with the signed context.
        const signed = nora.context;
        const bodyOwner = typeof body['owner'] === 'string' ? body['owner'].trim() : '';
        const headerOwner = request.headers.get('x-storm-user')?.trim() ?? '';
        if ((bodyOwner.length > 0 && bodyOwner !== signed.owner) || (headerOwner.length > 0 && headerOwner !== signed.owner)) {
          return apiErrorResponse('signed Nora identity does not match the request owner', 'authentication_error', 401);
        }
        const bodyExecution = contextId('execution_id');
        const bodyBot = contextId('bot_id');
        const bodyGroup = contextId('group_id');
        if (bodyExecution !== undefined && bodyExecution !== signed.executionId) {
          return apiErrorResponse('signed Nora identity does not match execution_id', 'authentication_error', 401);
        }
        if (bodyBot !== undefined && bodyBot !== signed.botId) {
          return apiErrorResponse('signed Nora identity does not match bot_id', 'authentication_error', 401);
        }
        if (bodyGroup !== undefined && bodyGroup !== signed.groupId) {
          return apiErrorResponse('signed Nora identity does not match group_id', 'authentication_error', 401);
        }
        if (bodyAgentId !== undefined && bodyAgentId !== signed.agentId) {
          return apiErrorResponse('signed Nora identity does not match agent_id', 'authentication_error', 401);
        }
        rawOwner = signed.owner;
        botId = signed.botId.length > 0 ? signed.botId : undefined;
        groupId = signed.groupId.length > 0 ? signed.groupId : undefined;
        executionId = signed.executionId;
        effectiveAgentId = signed.agentId;
        approvedTools = [...NORA_APPROVED_TOOL_IDS];
        allowSensitive = true;
        // Server-side principal mapping: the signed Nora principal resolves to
        // the configured workspace Connect owner (CONNECT_OWNER_ID or the
        // existing 'owner' default) — never the model-supplied owner.
        connectOwner = connectOwnerIdFrom(env as unknown as { CONNECT_OWNER_ID?: string });
        noraPrincipal = signed;
        noraSecrets = createNoraSecretReader(env);
        const configuredHosts = (env as unknown as { NORA_BROWSER_ALLOWED_HOSTS?: unknown }).NORA_BROWSER_ALLOWED_HOSTS;
        if (typeof configuredHosts === 'string') {
          const parsedHosts = configuredHosts
            .split(',')
            .map((host) => host.trim())
            .filter((host) => /^[a-zA-Z0-9.-]{1,253}$/.test(host));
          if (parsedHosts.length > 0) allowedHosts = parsedHosts;
        }
      } else {
        approvedTools = Array.isArray(body['approved_tools'])
          ? body['approved_tools'].filter((id): id is string => typeof id === 'string')
          : undefined;
        rawOwner = request.headers.get('x-storm-user')?.trim() || (typeof body['owner'] === 'string' ? body['owner'].trim() : '');
        if (rawOwner && !/^[a-zA-Z0-9._@-]{1,64}$/.test(rawOwner)) {
          return apiErrorResponse("'x-storm-user' must match [a-zA-Z0-9._@-] (1-64 characters)", 'invalid_request_error', 400);
        }
        connectOwner = rawOwner ? rawOwner.toLowerCase() : undefined;
        botId = contextId('bot_id');
        groupId = contextId('group_id');
        executionId = contextId('execution_id');
        effectiveAgentId = bodyAgentId ?? 'nora-http';
        allowSensitive = body['allow_sensitive'] === true;
        allowedHosts = Array.isArray(body['allowed_hosts'])
          ? body['allowed_hosts'].filter((host): host is string => typeof host === 'string' && /^[a-zA-Z0-9.-]{1,253}$/.test(host))
          : undefined;
      }
      const connectContext: Record<string, string> = {};
      const rawConnectContext = body['connect_context'];
      if (rawConnectContext && typeof rawConnectContext === 'object' && !Array.isArray(rawConnectContext)) {
        for (const key of ['mission_id', 'team_id', 'task_id', 'execution_id', 'run_id'] as const) {
          const value = (rawConnectContext as Record<string, unknown>)[key];
          if (typeof value === 'string' && value.length > 0 && value.length <= 200) connectContext[key] = value;
        }
      }
      if (nora && noraPrincipal) connectContext['execution_id'] = noraPrincipal.executionId;
      const { record } = await runThroughGateway(
        {
          call_id: typeof body['call_id'] === 'string' && body['call_id'].length > 0 ? body['call_id'] : crypto.randomUUID(),
          tool_id: toolId,
          agent_id: effectiveAgentId,
          arguments: args,
        },
        {
          runId: executionId !== undefined ? `nora-${executionId}` : `nora-${toolId}-${Date.now()}`,
          agentId: effectiveAgentId,
          ...(rawOwner.length > 0 && { ownerId: rawOwner }),
          ...(botId !== undefined && { botId }),
          ...(groupId !== undefined && { groupId }),
          ...(executionId !== undefined && { executionId }),
          allowSensitive,
          ...(approvedTools !== undefined && { approvedTools }),
          policy: 'manual',
          ...(typeof body['workspace_prefix'] === 'string' && { workspacePrefix: body['workspace_prefix'] }),
          ...(env.WORKSPACE_ROOT ? { workspace: createBridgeWorkspace(env, env.WORKSPACE_ROOT) } : {}),
          ...(connectOwner !== undefined && {
            connect: stormConnectRuntimeForOwner(env, connectOwner),
            connectContext,
          }),
          ...(env.DB ? { apiTuning: apiTuningRunner(env.DB, env) } : {}),
          ...(allowedHosts !== undefined && { allowedResourceHosts: allowedHosts }),
          ...(noraPrincipal !== undefined && { noraPrincipal }),
          ...(noraSecrets !== undefined && { noraSecrets }),
          signal: request.signal,
        },
      );
      return Response.json({ record }, { headers: CORS });
    }

    // Storm Connect (Phase 1): connector registry, connections, grants, audit
    // and the Tool Gateway. Auth and principal scoping live in connect/api.ts.
    if (url.pathname === '/v1/connect' || url.pathname.startsWith('/v1/connect/')) {
      return handleConnectRoute(request, env, url, { moduleRunner: runBridgeModule });
    }

    // Storm Runtime: the panel's commands and status for the Ubuntu/Termux
    // device, forwarded over the device's outbound bridge WebSocket.
    const runtimeResponse = await handleRuntimeRoute(request, env);
    if (runtimeResponse) return runtimeResponse;

    // Storm watchdog: read-only view of the host services (Worker, FreePi CLI,
    // bridge) for the panel. The watchdog itself runs beside the services.
    const watchdogResponse = await handleWatchdogRoute(request, env);
    if (watchdogResponse) return watchdogResponse;

    // Execution Infrastructure Module — control plane only: the worker validates
    // auth and forwards {engine, op, args} to the hub; execution happens on the
    // host bridge inside the workspace sandbox. terminal | test_runner are the
    // bridge-backed engines; api_tuning runs worker-side below.
    if (url.pathname === '/v1/modules/run' && request.method === 'POST') {
      const denied = requireInferenceAuth(request, env);
      if (denied) return denied;
      if (!env.FREEPI_BRIDGE_HUB) {
        return apiErrorResponse('FREEPI_BRIDGE_HUB durable object binding is not configured', 'configuration_error', 503);
      }
      let body: Record<string, unknown>;
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return apiErrorResponse('Request body must be JSON', 'invalid_request_error', 400);
      }
      // api_tuning runs worker-side on D1; the other engines go to the host bridge.
      if (body.engine === 'api_tuning') {
        if (!env.DB) return apiErrorResponse('D1 binding (DB) is not available', 'configuration_error', 503);
        if (typeof body.op !== 'string') return apiErrorResponse("'op' is required", 'invalid_request_error', 400);
        return runApiTuningOp(env.DB, body.op, (body.args as Record<string, unknown>) ?? {}, env);
      }
      const stub = env.FREEPI_BRIDGE_HUB.get(env.FREEPI_BRIDGE_HUB.idFromName('primary'));
      const hubRequest = new Request('https://hub/module', {
        method: 'POST',
        body: JSON.stringify({ engine: body.engine, op: body.op, args: body.args }),
        headers: { 'content-type': 'application/json' },
      });
      return stub.fetch(hubRequest);
    }

    if (url.pathname === '/v1/modules' && request.method === 'GET') {
      return Response.json({
        object: 'list',
        data: [
          { id: 'terminal', version: 1, runtime: 'bridge-host', ops: ['terminal_exec', 'dev_server_start', 'dev_server_status', 'dev_server_logs', 'dev_server_stop', 'dev_server_diagnostics', 'dev_server_list'], description: 'Workspace-isolated shell execution on the host (argv-only, no shell, output cap, redaction); dev_server_* supervises the project dev script and its real port' },
          { id: 'test_runner', version: 1, runtime: 'bridge-host', ops: ['test_run'], description: 'Real tests/typecheck/lint/build runs with structured pass-fail reports' },
          { id: 'browser', version: 1, runtime: 'bridge-host', ops: ['browser_navigate', 'browser_screenshot'], description: 'Playwright over the host headless Chromium: navigate, console errors, workspace-confined screenshot (bridge also implements snapshot/close, not exposed as registry tools)' },
          { id: 'api_tuning', version: 1, runtime: 'worker', ops: ['provider_health', 'key_status', 'tune_model'], description: 'Provider registry, key health checks and model tuning on D1' },
        ],
      }, { headers: CORS });
    }

    if (url.pathname === '/api/keys') {
      if (!env.DB) return apiErrorResponse('D1 binding (DB) is not available', 'configuration_error', 503);
      const denied = requireAdminAuth(request, env);
      if (denied) return denied;
      if (request.method === 'POST') {
        let payload: Record<string, unknown>;
        try {
          payload = (await request.json()) as Record<string, unknown>;
        } catch {
          return apiErrorResponse('Request body must be JSON', 'invalid_request_error', 400);
        }
        return createProviderKey(env.DB, env, payload);
      }
      if (request.method === 'GET') return listProviderKeys(env.DB);
    }

    const keyDelete = url.pathname.match(/^\/api\/keys\/(\d+)$/);
    if (keyDelete && request.method === 'DELETE') {
      if (!env.DB) return apiErrorResponse('D1 binding (DB) is not available', 'configuration_error', 503);
      const denied = requireAdminAuth(request, env);
      if (denied) return denied;
      return deleteProviderKey(env.DB, Number(keyDelete[1]));
    }

    // NeuroMesh mission host (Agent Pro). Missions persist in D1 and execute
    // through the same team-run path as every other run.
    if (url.pathname === '/v1/neuromesh' || url.pathname.startsWith('/v1/neuromesh/')) {
      const bridge = env.FREEPI_BRIDGE_HUB ? await freepiBridgeStatus(env).catch(() => null) : null;
      // Bridge WebSocket open ≠ CLI alive: probe the dedicated tmux session
      // through the bridge's runtime channel, bounded so a slow bridge never
      // blocks mission creation. The probe never throws; a failure keeps its
      // typed diagnostic (session missing / CLI down / timeout / bridge
      // offline) so the menu can say *why* FreePi is not runnable.
      let cli = null as CliReadiness | null;
      if (bridge?.connected) {
        cli = await probeCliReadiness(env);
      }
      return handleNeuromesh(request, env.DB, {
        cors: CORS,
        freepi: { connected: bridge?.connected === true, cli },
        waitUntil: (promise) => {
          if (ctx) ctx.waitUntil(promise);
        },
        learningDb: env.DB,
        // The cognitive runtime thinks through the same planner model path the
        // mission runs on; a non-FreePi route simply keeps cognition off.
        cognitive: {
          modelFor: (route, session) => {
            const selected = freepiSelection(route);
            return selected ? freepiPlannerModel(env, freepiCliModelId(selected), session ?? null) : null;
          },
        },
        // Stage 2 collaboration mesh: nodes run their own FreePi route through
        // the same CLI bridge, and their invocation events carry the model the
        // bridge reported actually running.
        mesh: env.DB ? { db: env.DB, model: freepiMeshNodeModel(env) } : undefined,
        // A mission that reaches a terminal lifecycle (including a cancel from
        // the UI) gives its CLI pane back; the release is idempotent.
        releaseCliSession: (key: string) => releaseFreepiSession(env, key),
        launch: (body, launchOverrides) =>
          executeTeamRun(env, body, { resumeMissionId: null, ...launchOverrides }),
      });
    }

    return apiErrorResponse(
      `Not implemented yet in the Workers port: ${request.method} ${url.pathname}`,
      'invalid_request_error',
      404,
    );
  },
} satisfies ExportedHandler<Env>;
