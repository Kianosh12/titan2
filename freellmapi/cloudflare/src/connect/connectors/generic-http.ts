/**
 * Storm Connect — Generic HTTP / OpenAPI connector (Phase 2).
 *
 * One connector for "anything with a REST API": bearer auth, API-key auth
 * (header or query), static headers, JSON in/out, OpenAPI 3.x and Swagger 2.0
 * discovery, and operation calls by `operationId`.
 *
 * Security is inherited from `httpCall`: only public http(s) targets, every
 * redirect hop re-validated, hard timeout, bounded retries with `Retry-After`,
 * capped response size. Credentials live in the Vault credential map; `config`
 * may not carry a header that looks like a secret (checked in `authenticate`).
 */

import { ConnectError, type AuthResult, type Connector, type ConnectorCapability, type ConnectorContext, type StatusResult, type TestResult } from '../contracts';
import { looksLikeSecret } from '../vault';
import {
  assertPublicHttpUrl,
  httpCall,
  optionalString,
  requireString,
  sanitize,
} from './http';

const ALL_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;
type Method = (typeof ALL_METHODS)[number];

const CAPABILITIES: ConnectorCapability[] = [
  { id: 'http.read', description: 'GET/HEAD a path or absolute URL', access: 'read', args: ['path', 'url', 'query', 'headers'] },
  { id: 'http.request', description: 'Any REST method with JSON or text body', access: 'write', args: ['method', 'path', 'url', 'query', 'headers', 'body', 'content_type'] },
  { id: 'spec.describe', description: 'Import an OpenAPI/Swagger spec and list its operations', access: 'read', args: ['spec_url'] },
  { id: 'openapi.read', description: 'Run a discovered GET operation by operationId', access: 'read', args: ['operation_id', 'path_params', 'query'] },
  { id: 'openapi.write', description: 'Run a discovered non-GET operation by operationId', access: 'write', args: ['operation_id', 'path_params', 'query', 'body'] },
];

interface SpecCacheEntry {
  operations: Map<string, Operation>;
  spec_url: string;
  expires_at: number;
}

interface Operation {
  operation_id: string;
  method: Method;
  path: string;
  summary?: string;
  parameters: Array<{ name: string; in: 'query' | 'header' | 'path' | 'cookie'; required: boolean }>;
  request_body: boolean;
}

const specCache = new Map<string, SpecCacheEntry>();
const SPEC_TTL_MS = 5 * 60_000;
const SPEC_MAX_BYTES = 3_000_000;
const SPEC_CACHE_MAX = 20;

export class GenericHttpConnector implements Connector {
  readonly id = 'http';
  readonly label = 'Generic HTTP / OpenAPI';
  readonly description =
    'Any public REST API: bearer or API-key auth, static headers, JSON payloads, OpenAPI/Swagger discovery and operationId calls. Redirects are validated hop by hop and private networks are refused.';
  readonly auth = 'generic' as const;

  getCapabilities(): ConnectorCapability[] {
    return CAPABILITIES.map((capability) => ({ ...capability }));
  }

  async authenticate(ctx: ConnectorContext): Promise<AuthResult> {
    this.validateConfig(ctx);
    const mode = this.authMode(ctx);
    if (mode === 'bearer' && !credential(ctx, 'bearer_token')) {
      throw new ConnectError('invalid_request', "auth_mode 'bearer' needs the 'bearer_token' credential", 400);
    }
    if (mode === 'api_key' && !credential(ctx, 'api_key')) {
      throw new ConnectError('invalid_request', "auth_mode 'api_key' needs the 'api_key' credential", 400);
    }
    return { status: 'connected', message: `auth mode '${mode}'` };
  }

  async testConnection(ctx: ConnectorContext): Promise<TestResult> {
    this.validateConfig(ctx);
    const base = this.baseUrl(ctx);
    if (!base) {
      return { ok: true, message: 'no base_url configured; absolute URLs only', details: { auth_mode: this.authMode(ctx) } };
    }
    const started = Date.now();
    const response = await httpCall({
      fetchImpl: ctx.fetchImpl,
      method: 'HEAD',
      url: base,
      headers: this.authHeaders(ctx),
      timeoutMs: this.timeoutMs(ctx),
      maxRetries: 0,
      signal: ctx.signal,
      acceptStatus: [401, 403, 405, 404],
      label: 'http health check',
    });
    return {
      ok: response.status < 500,
      message: `base_url answered ${response.status}`,
      details: {
        status: response.status,
        auth_mode: this.authMode(ctx),
        latency_ms: Date.now() - started,
        // 401/403 means reachable but not authorised — reported, not hidden.
        reachable: true,
      },
    };
  }

  async getStatus(ctx: ConnectorContext): Promise<StatusResult> {
    try {
      const result = await this.testConnection(ctx);
      return { status: result.ok ? 'connected' : 'error', message: result.message, details: result.details };
    } catch (error) {
      return { status: 'error', message: error instanceof Error ? error.message : 'unreachable' };
    }
  }

  async execute(capability: string, args: Record<string, unknown>, ctx: ConnectorContext): Promise<unknown> {
    switch (capability) {
      case 'http.read':
        return this.request(args, ctx, ['GET', 'HEAD']);
      case 'http.request':
        return this.request(args, ctx, [...ALL_METHODS] as Method[]);
      case 'spec.describe':
        return this.describe(args, ctx);
      case 'openapi.read':
        return this.openapiCall(args, ctx, 'read');
      case 'openapi.write':
        return this.openapiCall(args, ctx, 'write');
      default:
        throw new ConnectError('unknown_capability', `http has no capability '${capability}'`, 400);
    }
  }

  /* ---------------------------------------------------------------- */

  private config(ctx: ConnectorContext): Record<string, unknown> {
    return ctx.config ?? {};
  }

  private baseUrl(ctx: ConnectorContext): string | null {
    const raw = this.config(ctx).base_url;
    if (typeof raw !== 'string' || raw.trim() === '') return null;
    return assertPublicHttpUrl(raw, 'config.base_url').href.replace(/\/+$/, '');
  }

  private authMode(ctx: ConnectorContext): 'none' | 'bearer' | 'api_key' {
    const raw = this.config(ctx).auth_mode;
    if (raw === undefined || raw === null || raw === '') return credential(ctx, 'bearer_token') ? 'bearer' : credential(ctx, 'api_key') ? 'api_key' : 'none';
    if (raw !== 'none' && raw !== 'bearer' && raw !== 'api_key') {
      throw new ConnectError('invalid_request', "config.auth_mode must be 'none', 'bearer' or 'api_key'", 400);
    }
    return raw;
  }

  private timeoutMs(ctx: ConnectorContext): number {
    const raw = this.config(ctx).timeout_ms;
    const value = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(value) || value <= 0) return 20_000;
    return Math.min(Math.max(value, 1000), 120_000);
  }

  private retries(ctx: ConnectorContext): number {
    const raw = this.config(ctx).max_retries;
    const value = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(value) || value < 0) return 2;
    return Math.min(Math.floor(value), 5);
  }

  private validateConfig(ctx: ConnectorContext): void {
    const config = this.config(ctx);
    if (config.base_url !== undefined) this.baseUrl(ctx);
    const headers = config.default_headers;
    if (headers !== undefined) {
      if (!headers || typeof headers !== 'object' || Array.isArray(headers)) {
        throw new ConnectError('invalid_request', 'config.default_headers must be an object of strings', 400);
      }
      for (const [name, value] of Object.entries(headers as Record<string, unknown>)) {
        if (typeof value !== 'string') {
          throw new ConnectError('invalid_request', `config.default_headers['${name}'] must be a string`, 400);
        }
        if (/^(authorization|cookie|x-api-key|api-key|proxy-authorization)$/i.test(name) || looksLikeSecret(value)) {
          throw new ConnectError(
            'invalid_request',
            `config.default_headers['${name}'] looks like a credential; put secrets in the connection's credentials, not in config`,
            400,
          );
        }
      }
    }
  }

  private authHeaders(ctx: ConnectorContext): Record<string, string> {
    const headers: Record<string, string> = {};
    const configured = this.config(ctx).default_headers;
    if (configured && typeof configured === 'object' && !Array.isArray(configured)) {
      for (const [name, value] of Object.entries(configured as Record<string, string>)) headers[name] = value;
    }
    const mode = this.authMode(ctx);
    if (mode === 'bearer') {
      headers.authorization = `Bearer ${credential(ctx, 'bearer_token')}`;
    } else if (mode === 'api_key' && this.apiKeyLocation(ctx) === 'header') {
      headers[this.apiKeyHeader(ctx)] = credential(ctx, 'api_key');
    }
    return headers;
  }

  private apiKeyHeader(ctx: ConnectorContext): string {
    const raw = this.config(ctx).api_key_header;
    const name = typeof raw === 'string' && raw.trim() ? raw.trim() : 'x-api-key';
    if (!/^[A-Za-z0-9-]{1,64}$/.test(name)) {
      throw new ConnectError('invalid_request', 'config.api_key_header must be a plain header name', 400);
    }
    return name;
  }

  private apiKeyLocation(ctx: ConnectorContext): 'header' | 'query' {
    const raw = this.config(ctx).api_key_location;
    if (raw === undefined || raw === null || raw === '') return 'header';
    if (raw !== 'header' && raw !== 'query') {
      throw new ConnectError('invalid_request', "config.api_key_location must be 'header' or 'query'", 400);
    }
    return raw;
  }

  private targetUrl(ctx: ConnectorContext, args: Record<string, unknown>, query: Record<string, string>): string {
    const absolute = optionalString(args, 'url', { max: 2048 });
    const rawPath = optionalString(args, 'path', { max: 2048 });
    if (!absolute && rawPath === undefined) throw new ConnectError('invalid_request', "'path' or 'url' is required", 400);
    let target: URL;
    if (absolute) {
      target = assertPublicHttpUrl(absolute, 'url');
    } else {
      const base = this.baseUrl(ctx);
      if (!base) throw new ConnectError('invalid_request', "this connection has no config.base_url; pass an absolute 'url'", 400);
      const path = rawPath ?? '';
      if (!path.startsWith('/') && !path.startsWith('?')) {
        throw new ConnectError('invalid_request', "'path' must start with '/' when base_url is set", 400);
      }
      target = assertPublicHttpUrl(`${base}${path}`, 'path');
    }
    const mode = this.authMode(ctx);
    if (mode === 'api_key' && this.apiKeyLocation(ctx) === 'query') {
      target.searchParams.set('api_key', credential(ctx, 'api_key'));
    }
    for (const [key, value] of Object.entries(query)) target.searchParams.set(key, value);
    return target.href;
  }

  private async request(args: Record<string, unknown>, ctx: ConnectorContext, allowed: Method[]): Promise<unknown> {
    const method = (optionalString(args, 'method', { max: 8 })?.toUpperCase() ?? 'GET') as Method;
    if (!ALL_METHODS.includes(method)) throw new ConnectError('invalid_request', `unsupported method '${method}'`, 400);
    if (!allowed.includes(method)) {
      throw new ConnectError('forbidden', `'http.read' only allows GET and HEAD; use 'http.request' for ${method}`, 403);
    }

    const query = stringRecord(args.query);
    const headers = { ...stringRecord(args.headers) };
    for (const name of Object.keys(headers)) {
      if (/^(authorization|cookie|proxy-authorization)$/i.test(name)) {
        throw new ConnectError('invalid_request', `header '${name}' is managed by the connection's credentials`, 400);
      }
    }

    let body: string | undefined;
    if (args.body !== undefined && args.body !== null) {
      const contentType = optionalString(args, 'content_type', { max: 120 }) ?? 'application/json';
      if (typeof args.body === 'string') {
        body = args.body;
      } else if (typeof args.body === 'object') {
        body = JSON.stringify(args.body);
      } else {
        throw new ConnectError('invalid_request', "'body' must be a JSON object or a string", 400);
      }
      headers['content-type'] = contentType;
    }

    return this.send(ctx, method, this.targetUrl(ctx, args, query), this.mergeHeaders(ctx, headers), body);
  }

  private mergeHeaders(ctx: ConnectorContext, extra: Record<string, string>): Record<string, string> {
    const headers = this.authHeaders(ctx);
    for (const [name, value] of Object.entries(extra)) headers[name] = value;
    headers.accept = headers.accept ?? 'application/json, text/plain;q=0.9, */*;q=0.5';
    return headers;
  }

  private async send(ctx: ConnectorContext, method: string, url: string, headers: Record<string, string>, body: string | undefined): Promise<unknown> {
    const started = Date.now();
    const response = await httpCall({
      fetchImpl: ctx.fetchImpl,
      method,
      url,
      headers,
      body,
      timeoutMs: this.timeoutMs(ctx),
      maxRetries: this.retries(ctx),
      signal: ctx.signal,
      label: `http ${method}`,
    });
    return {
      status: response.status,
      url: response.url,
      method,
      json: response.json ?? null,
      text: response.json === undefined ? response.text.slice(0, 250_000) : null,
      truncated: response.text.length > 250_000,
      headers: safeHeaders(response.headers),
      latency_ms: Date.now() - started,
      attempts: response.attempts,
    };
  }

  /* ---------------------------------------------------------------- */
  /* OpenAPI                                                           */
  /* ---------------------------------------------------------------- */

  private specUrl(ctx: ConnectorContext, args: Record<string, unknown>): string {
    const explicit = optionalString(args, 'spec_url', { max: 2048 });
    if (explicit) return assertPublicHttpUrl(explicit, 'spec_url').href;
    const base = this.baseUrl(ctx);
    if (!base) throw new ConnectError('invalid_request', "'spec_url' is required when no base_url is configured", 400);
    return assertPublicHttpUrl(`${base}/openapi.json`, 'spec_url').href;
  }

  private async loadSpec(ctx: ConnectorContext, url: string): Promise<SpecCacheEntry> {
    const key = `${ctx.connection_id}|${url}`;
    const cached = specCache.get(key);
    if (cached && cached.expires_at > Date.now()) return cached;

    const response = await httpCall({
      fetchImpl: ctx.fetchImpl,
      url,
      headers: this.authHeaders(ctx),
      timeoutMs: this.timeoutMs(ctx),
      maxRetries: 0,
      signal: ctx.signal,
      label: 'openapi spec import',
      maxBytes: SPEC_MAX_BYTES,
    });
    const spec = response.json as Record<string, unknown> | undefined;
    if (!spec || typeof spec !== 'object') {
      throw new ConnectError('connector_error', 'the spec URL did not return a JSON document', 502);
    }
    const operations = parseOperations(spec, this.baseUrl(ctx));
    if (operations.size === 0) throw new ConnectError('connector_error', 'no operations found in the OpenAPI document', 502);

    if (specCache.size >= SPEC_CACHE_MAX) {
      const oldest = [...specCache.entries()].sort((a, b) => a[1].expires_at - b[1].expires_at)[0];
      if (oldest) specCache.delete(oldest[0]);
    }
    const entry: SpecCacheEntry = { operations, spec_url: url, expires_at: Date.now() + SPEC_TTL_MS };
    specCache.set(key, entry);
    return entry;
  }

  private async describe(args: Record<string, unknown>, ctx: ConnectorContext) {
    const url = this.specUrl(ctx, args);
    const entry = await this.loadSpec(ctx, url);
    return sanitize({
      spec_url: entry.spec_url,
      operation_count: entry.operations.size,
      operations: [...entry.operations.values()]
        .sort((a, b) => a.operation_id.localeCompare(b.operation_id))
        .slice(0, 500)
        .map((operation) => ({
          operation_id: operation.operation_id,
          method: operation.method,
          path: operation.path,
          summary: operation.summary,
          parameters: operation.parameters,
          request_body: operation.request_body,
        })),
    });
  }

  private async openapiCall(args: Record<string, unknown>, ctx: ConnectorContext, kind: 'read' | 'write') {
    const url = this.specUrl(ctx, args);
    const entry = await this.loadSpec(ctx, url);
    const operationId = requireString(args, 'operation_id', { max: 200 });
    const operation = entry.operations.get(operationId);
    if (!operation) throw new ConnectError('invalid_request', `operation '${operationId}' is not in the imported spec`, 400);
    const isRead = operation.method === 'GET' || operation.method === 'HEAD';
    if (kind === 'read' && !isRead) {
      throw new ConnectError('forbidden', `operation '${operationId}' is ${operation.method}; use 'openapi.write'`, 403);
    }
    if (kind === 'write' && isRead) {
      throw new ConnectError('invalid_request', `operation '${operationId}' is read-only; use 'openapi.read'`, 400);
    }

    const pathParams = stringRecord(args.path_params);
    const query = stringRecord(args.query);
    const headers: Record<string, string> = {};

    for (const parameter of operation.parameters) {
      if (parameter.in === 'path' && pathParams[parameter.name] === undefined && parameter.required) {
        throw new ConnectError('invalid_request', `path parameter '${parameter.name}' is required`, 400);
      }
      if (parameter.in === 'query' && query[parameter.name] === undefined && parameter.required) {
        throw new ConnectError('invalid_request', `query parameter '${parameter.name}' is required`, 400);
      }
    }

    let path = operation.path;
    for (const [name, value] of Object.entries(pathParams)) {
      if (!path.includes(`{${name}}`)) continue;
      path = path.split(`{${name}}`).join(encodeURIComponent(value));
    }
    if (path.includes('{')) throw new ConnectError('invalid_request', `missing path parameter in '${operation.path}'`, 400);

    const base = this.baseUrl(ctx);
    const target = path.startsWith('http') ? assertPublicHttpUrl(path, 'operation URL') : (() => {
      if (!base) throw new ConnectError('invalid_request', 'this connection needs config.base_url to run spec operations', 400);
      return assertPublicHttpUrl(`${base}${path}`, 'operation path');
    })();

    for (const [key, value] of Object.entries(query)) target.searchParams.set(key, value);
    if (this.authMode(ctx) === 'api_key' && this.apiKeyLocation(ctx) === 'query') {
      target.searchParams.set('api_key', credential(ctx, 'api_key'));
    }

    let body: string | undefined;
    if (args.body !== undefined && args.body !== null) {
      if (!operation.request_body) {
        throw new ConnectError('invalid_request', `operation '${operationId}' takes no request body`, 400);
      }
      body = typeof args.body === 'string' ? args.body : JSON.stringify(args.body);
      headers['content-type'] = 'application/json';
    }

    return this.send(ctx, operation.method, target.href, this.mergeHeaders(ctx, headers), body);
  }
}

/* ------------------------------------------------------------------ */

function credential(ctx: ConnectorContext, name: string): string {
  return (ctx.credentials[name] ?? '').trim();
}

function stringRecord(value: unknown): Record<string, string> {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new ConnectError('invalid_request', 'expected an object of string values', 400);
  }
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (typeof item === 'string') out[key] = item;
    else if (typeof item === 'number' || typeof item === 'boolean') out[key] = String(item);
    else throw new ConnectError('invalid_request', `value for '${key}' must be a string, number or boolean`, 400);
  }
  return out;
}

function safeHeaders(headers: Headers): Record<string, string> {
  const allowed = [
    'content-type',
    'date',
    'server',
    'x-request-id',
    'x-ratelimit-limit',
    'x-ratelimit-remaining',
    'x-ratelimit-reset',
    'retry-after',
    'cache-control',
    'etag',
  ];
  const out: Record<string, string> = {};
  for (const name of allowed) {
    const value = headers.get(name);
    if (value) out[name] = value;
  }
  return out;
}

/** Reads OpenAPI 3.x and Swagger 2.0 into one operation map. */
export function parseOperations(spec: Record<string, unknown>, fallbackBase: string | null): Map<string, Operation> {
  const operations = new Map<string, Operation>();
  const paths = spec.paths;
  if (!paths || typeof paths !== 'object') return operations;

  const serverBase = specServerBase(spec, fallbackBase);

  for (const [rawPath, methods] of Object.entries(paths as Record<string, unknown>)) {
    if (!methods || typeof methods !== 'object') continue;
    for (const [rawMethod, definition] of Object.entries(methods as Record<string, unknown>)) {
      const method = rawMethod.toUpperCase() as Method;
      if (!ALL_METHODS.includes(method)) continue;
      if (!definition || typeof definition !== 'object') continue;
      const op = definition as Record<string, unknown>;
      const operationId = typeof op.operationId === 'string' && op.operationId.trim()
        ? op.operationId.trim()
        : `${method.toLowerCase()}_${rawPath.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '')}`;
      const parameters: Operation['parameters'] = [];
      const rawParams = Array.isArray(op.parameters) ? (op.parameters as Array<Record<string, unknown>>) : [];
      for (const parameter of rawParams) {
        const where = parameter.in;
        if (where !== 'query' && where !== 'header' && where !== 'path' && where !== 'cookie') continue;
        if (typeof parameter.name !== 'string') continue;
        parameters.push({ name: parameter.name, in: where, required: parameter.required === true });
      }
      operations.set(operationId, {
        operation_id: operationId,
        method,
        path: `${serverBase}${rawPath}`,
        summary: typeof op.summary === 'string' ? op.summary : undefined,
        parameters,
        request_body: op.requestBody !== undefined || Array.isArray(op.consumes),
      });
    }
  }
  return operations;
}

function specServerBase(spec: Record<string, unknown>, fallbackBase: string | null): string {
  const servers = spec.servers;
  if (Array.isArray(servers) && servers.length > 0) {
    const first = servers[0] as Record<string, unknown> | undefined;
    if (first && typeof first.url === 'string' && first.url.trim()) {
      const url = first.url.trim().replace(/\/+$/, '');
      if (/^https?:\/\//.test(url)) return url;
      // Relative server URLs are resolved against the connection's base_url.
      return `${fallbackBase ?? ''}${url.startsWith('/') ? url : `/${url}`}`;
    }
  }
  if (typeof spec.host === 'string' && spec.host) {
    const schemes = Array.isArray(spec.schemes) ? (spec.schemes as string[]) : ['https'];
    const scheme = schemes[0] === 'http' ? 'http' : 'https';
    const basePath = typeof spec.basePath === 'string' ? spec.basePath.replace(/\/+$/, '') : '';
    return `${scheme}://${spec.host}${basePath}`;
  }
  return fallbackBase ?? '';
}
