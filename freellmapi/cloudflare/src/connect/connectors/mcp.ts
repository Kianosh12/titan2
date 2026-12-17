/**
 * Storm Connect — Phase 4B universal MCP adapter.
 *
 * One connector for every Model Context Protocol server: tools, resources and
 * prompts are discovered over JSON-RPC and every call runs through the same
 * gateway, permission, vault, audit and verification path as the built-in
 * connectors. No second credential store and no second execution path.
 *
 * Transports:
 *   - `streamable_http` (one endpoint, JSON or `text/event-stream` answers) —
 *     supported over the Worker's own fetch, with the SSRF gate applied.
 *   - `stdio` — NOT supported: an MCP stdio server is a local process, which
 *     must run on the bridge (Terminal/CLI adapter), so the connection is
 *     refused with an explicit error instead of pretending to work.
 *
 * Honesty rules:
 *   - tools found through `tools/list` are `documented` (via parseMcpTools);
 *     `tested`/`verified` only appear after a real `tools/call` through the
 *     gateway.
 *   - server errors keep the JSON-RPC code in the message, and nothing from the
 *     credential is ever echoed back.
 */
import { ConnectError } from '../contracts';
import type {
  AuthResult,
  Connector,
  ConnectorAuthMethod,
  ConnectorCapability,
  ConnectorContext,
  StatusResult,
  TestResult,
} from '../contracts';
import { assertPublicHttpUrl } from './http';

const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_TIMEOUT_MS = 60_000;
const MAX_ITEMS = 200;
const SESSION_TTL_MS = 10 * 60_000;

interface RpcError {
  code: number;
  message: string;
  data?: unknown;
}

interface RpcMessage {
  jsonrpc: '2.0';
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: RpcError;
}

interface ToolLike {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
}

interface Session {
  id: string;
  at: number;
}

const sessions = new Map<string, Session>();

function capability(id: string, description: string, access: ConnectorCapability['access'], args: string[] = []): ConnectorCapability {
  return { id, description, access, args };
}

function transportOf(ctx: ConnectorContext): 'streamable_http' | 'sse' | 'stdio' {
  const raw = String(ctx.config.transport ?? 'streamable_http').toLowerCase();
  if (raw === 'stdio') return 'stdio';
  if (raw === 'sse') return 'sse';
  return 'streamable_http';
}

/**
 * SSRF gate. Public http(s) only; a loopback endpoint is reachable only with
 * the explicit `development_loopback` opt-in, which a test connection sets —
 * production connections keep the public-address rule.
 */
function endpoint(ctx: ConnectorContext): string {
  const raw = String(ctx.config.server_url ?? '').trim();
  if (!raw) throw new ConnectError('invalid_request', "config.server_url is required for an MCP connection", 400);
  try {
    return assertPublicHttpUrl(raw, 'config.server_url').toString();
  } catch (error) {
    const host = (() => {
      try {
        return new URL(raw).hostname;
      } catch {
        return '';
      }
    })();
    const loopback = host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
    if (loopback && ctx.config.development_loopback === true) return raw;
    throw error;
  }
}

function headersFor(ctx: ConnectorContext, sessionId?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
  const token = ctx.credentials.token ?? ctx.credentials.api_key;
  if (token) headers.authorization = `Bearer ${token}`;
  const extra = ctx.config.headers;
  if (extra && typeof extra === 'object') {
    for (const [key, value] of Object.entries(extra as Record<string, unknown>)) {
      if (typeof value === 'string' && key.toLowerCase() !== 'authorization') headers[key.toLowerCase()] = value;
    }
  }
  if (sessionId) headers['mcp-session-id'] = sessionId;
  return headers;
}

function timeoutOf(ctx: ConnectorContext): number {
  const configured = Number(ctx.config.timeout_ms);
  return Number.isFinite(configured) && configured > 0 ? Math.min(configured, MAX_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS;
}

/** Picks the JSON-RPC answer out of an SSE-framed body. */
function fromEventStream(body: string, id: number): RpcMessage | null {
  let found: RpcMessage | null = null;
  for (const event of body.split(/\n\n/)) {
    for (const line of event.split('\n')) {
      if (!line.startsWith('data:')) continue;
      const raw = line.slice(5).trim();
      if (!raw) continue;
      let parsed: RpcMessage;
      try {
        parsed = JSON.parse(raw) as RpcMessage;
      } catch {
        continue;
      }
      if (parsed.id === id && (parsed.result !== undefined || parsed.error !== undefined)) found = parsed;
    }
  }
  return found;
}

let nextId = 1;

async function rpc(ctx: ConnectorContext, method: string, params: unknown, wait = true): Promise<unknown> {
  const url = endpoint(ctx);
  const id = nextId++;
  const session = sessions.get(ctx.connection_id);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutOf(ctx));
  const onAbort = () => controller.abort();
  ctx.signal?.addEventListener('abort', onAbort, { once: true });
  let response: Response;
  try {
    response = await ctx.fetchImpl(url, {
      method: 'POST',
      headers: headersFor(ctx, session && Date.now() - session.at < SESSION_TTL_MS ? session.id : undefined),
      body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }),
      signal: controller.signal,
    });
  } catch (error) {
    if (ctx.signal?.aborted) throw new ConnectError('connector_error', `mcp ${method}: cancelled`, 502);
    if (controller.signal.aborted) throw new ConnectError('connector_error', `mcp ${method}: timed out after ${timeoutOf(ctx)}ms`, 504);
    const message = error instanceof Error ? error.message : String(error);
    throw new ConnectError('connector_error', `mcp ${method}: network error (${message.slice(0, 160)})`, 502);
  } finally {
    clearTimeout(timer);
    ctx.signal?.removeEventListener('abort', onAbort);
  }

  const sessionId = response.headers.get('mcp-session-id');
  if (sessionId) sessions.set(ctx.connection_id, { id: sessionId, at: Date.now() });

  if (response.status === 401 || response.status === 403) {
    throw new ConnectError('connector_error', `mcp ${method}: HTTP ${response.status} — the MCP server rejected the credential`, 502);
  }
  if (!response.ok) {
    throw new ConnectError('connector_error', `mcp ${method}: HTTP ${response.status} from the MCP server`, 502);
  }
  if (!wait) return null;

  const text = await response.text();
  const contentType = response.headers.get('content-type') ?? '';
  let message: RpcMessage | null = null;
  if (contentType.includes('text/event-stream')) {
    message = fromEventStream(text, id);
  } else {
    try {
      const parsed = JSON.parse(text) as RpcMessage | RpcMessage[];
      const list = Array.isArray(parsed) ? parsed : [parsed];
      message = list.find((m) => m.id === id) ?? null;
    } catch {
      throw new ConnectError('connector_error', `mcp ${method}: the server answered with a non-JSON body`, 502);
    }
  }
  if (!message) throw new ConnectError('connector_error', `mcp ${method}: no JSON-RPC answer for id ${id}`, 502);
  if (message.error) {
    const detail = `${message.error.message || 'error'} (JSON-RPC ${message.error.code})`;
    throw new ConnectError('connector_error', `mcp ${method}: ${detail.slice(0, 200)}`, 502);
  }
  return message.result;
}

async function initialize(ctx: ConnectorContext): Promise<void> {
  await rpc(ctx, 'initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'storm-connect', version: '4B' },
  });
  await rpc(ctx, 'notifications/initialized', undefined, false).catch(() => undefined);
}

async function listTools(ctx: ConnectorContext): Promise<ToolLike[]> {
  await initialize(ctx);
  const tools: ToolLike[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 5; page += 1) {
    const result = (await rpc(ctx, 'tools/list', cursor ? { cursor } : {})) as { tools?: unknown; nextCursor?: unknown };
    const batch = Array.isArray(result?.tools) ? (result.tools as ToolLike[]) : [];
    for (const tool of batch) {
      if (tool && typeof tool.name === 'string' && tool.name) tools.push(tool);
      if (tools.length >= MAX_ITEMS) break;
    }
    cursor = typeof result?.nextCursor === 'string' && result.nextCursor ? result.nextCursor : undefined;
    if (!cursor || tools.length >= MAX_ITEMS) break;
  }
  return tools;
}

export class McpConnector implements Connector {
  readonly id = 'mcp';
  readonly label = 'MCP Server';
  readonly description =
    'Any Model Context Protocol server over Streamable HTTP/SSE: discovers tools, resources and prompts and calls them through the gateway.';
  readonly auth: ConnectorAuthMethod = 'api_token';

  getCapabilities(): ConnectorCapability[] {
    return [
      capability('tools.list', 'List the MCP tools the server publishes (tools/list)', 'read'),
      capability('tools.call', 'Call one MCP tool through the gateway (tools/call)', 'write', ['tool', 'arguments']),
      capability('resources.list', 'List the MCP resources the server publishes (resources/list)', 'read'),
      capability('prompts.list', 'List the MCP prompts the server publishes (prompts/list)', 'read'),
    ];
  }

  async authenticate(ctx: ConnectorContext): Promise<AuthResult> {
    const transport = transportOf(ctx);
    if (transport === 'stdio') {
      throw new ConnectError(
        'invalid_request',
        "MCP transport 'stdio' runs a local process and is not supported inside the Worker; point the connection at a Streamable HTTP endpoint or use the CLI adapter on the bridge",
        400,
      );
    }
    endpoint(ctx);
    return { status: 'connected' };
  }

  async testConnection(ctx: ConnectorContext): Promise<TestResult> {
    try {
      const tools = await listTools(ctx);
      return { ok: true, message: `${tools.length} MCP tool${tools.length === 1 ? '' : 's'} listed` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message.slice(0, 300) : 'MCP test failed' };
    }
  }

  async getStatus(ctx: ConnectorContext): Promise<StatusResult> {
    try {
      const tools = await listTools(ctx);
      return { status: 'connected', details: { tools: tools.length } };
    } catch (error) {
      return { status: 'error', message: error instanceof Error ? error.message.slice(0, 200) : 'MCP server unreachable' };
    }
  }

  async execute(capability: string, args: Record<string, unknown>, ctx: ConnectorContext): Promise<unknown> {
    switch (capability) {
      case 'mcp.tool': {
        const tool = String(args.tool ?? args.name ?? '').trim();
        if (!tool) throw new ConnectError('invalid_request', "'tool' is required", 400);
        return this.callTool(tool, args.arguments, ctx);
      }
      case 'tools.call': {
        const tool = String(args.tool ?? args.name ?? '').trim();
        if (!tool) throw new ConnectError('invalid_request', "'tool' is required", 400);
        return this.callTool(tool, args.arguments, ctx);
      }
      case 'tools.list':
        return { tools: await listTools(ctx) };
      case 'resources.list':
        await initialize(ctx);
        return (await rpc(ctx, 'resources/list', {})) as unknown;
      case 'prompts.list':
        await initialize(ctx);
        return (await rpc(ctx, 'prompts/list', {})) as unknown;
      default:
        throw new ConnectError('unknown_capability', `mcp has no capability '${capability}'`, 400);
    }
  }

  private async callTool(tool: string, rawArgs: unknown, ctx: ConnectorContext): Promise<unknown> {
    const toolArgs =
      rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? (rawArgs as Record<string, unknown>) : {};
    await initialize(ctx);
    const result = (await rpc(ctx, 'tools/call', { name: tool, arguments: toolArgs })) as {
      isError?: boolean;
      content?: unknown;
      structuredContent?: unknown;
    };
    if (result?.isError === true) {
      const first = Array.isArray(result.content) ? (result.content[0] as { text?: unknown } | undefined) : undefined;
      const text = typeof first?.text === 'string' ? first.text : 'tool reported an error';
      throw new ConnectError('connector_error', `mcp tool '${tool}': ${text.slice(0, 200)}`, 502);
    }
    // Normalised result: structured content when the server sends it, else the
    // content blocks — one shape for every MCP server.
    return result?.structuredContent !== undefined
      ? { tool, structured: result.structuredContent }
      : { tool, content: result?.content ?? [] };
  }
}
