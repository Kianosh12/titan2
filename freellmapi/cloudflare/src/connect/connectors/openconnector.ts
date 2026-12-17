/**
 * Storm Connect — Phase 4A OpenConnector source adapter.
 *
 * Turns an OpenConnector-style provider catalog into Storm capabilities without
 * a second credential store or a second execution path:
 *
 *   catalog document (one JSON GET)
 *     { version, providers: [{ provider_id, name, description?, base_url,
 *        auth: 'api_key' | 'oauth2' | 'none', auth_header?, required_scopes?,
 *        actions: [{ id, description, method, path, access, input_schema?,
 *                    output_schema?, risk_level?, idempotent? }] }] }
 *
 * The catalog describes *what exists*; nothing in it is treated as usable until
 * the connection is validated and an action really runs through the gateway
 * (verification evidence stays in the Phase 3B ladder). Credentials live only
 * in Storm's vault: the catalog never carries them, and the connection config
 * only names the provider plus the token header the provider expects.
 *
 * Execution is least-privilege by construction: only declared actions run, the
 * method is taken from the declaration (never from the caller), every argument
 * is schema-checked before the request, and statuses map to the shared error
 * codes (401/403 authentication, 404 not_found, 429 rate limit, 5xx provider).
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
import { assertPublicHttpUrl, httpCall } from './http';
import { validateAgainstSchema } from '../schema';

const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_TIMEOUT_MS = 60_000;
const CATALOG_TTL_MS = 5 * 60_000;
const MAX_ACTIONS = 200;

interface CatalogAction {
  id: string;
  description?: string;
  method?: string;
  path?: string;
  access?: ConnectorCapability['access'];
  input_schema?: Record<string, unknown>;
  output_schema?: Record<string, unknown>;
  risk_level?: ConnectorCapability['risk_level'];
  idempotent?: boolean;
}

interface CatalogProvider {
  provider_id: string;
  name?: string;
  description?: string;
  base_url?: string;
  auth?: 'api_key' | 'oauth2' | 'none';
  auth_header?: string;
  required_scopes?: string[];
  actions?: CatalogAction[];
}

interface Catalog {
  version?: string;
  providers?: CatalogProvider[];
}

interface Cached {
  at: number;
  catalog: Catalog;
}

const cache = new Map<string, Cached>();

function catalogUrl(ctx: ConnectorContext): string {
  const raw = String(ctx.config.catalog_url ?? '').trim();
  if (!raw) throw new ConnectError('invalid_request', 'config.catalog_url is required for an OpenConnector connection', 400);
  return raw;
}

function timeoutOf(ctx: ConnectorContext): number {
  const configured = Number(ctx.config.timeout_ms);
  return Number.isFinite(configured) && configured > 0 ? Math.min(configured, MAX_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS;
}

async function loadCatalog(ctx: ConnectorContext, refresh = false): Promise<Catalog> {
  const cached = cache.get(ctx.connection_id);
  if (!refresh && cached && Date.now() - cached.at < CATALOG_TTL_MS) return cached.catalog;
  const result = await httpCall({
    fetchImpl: ctx.fetchImpl,
    url: catalogUrl(ctx),
    method: 'GET',
    timeoutMs: timeoutOf(ctx),
    maxRetries: 1,
    signal: ctx.signal,
    label: 'catalog_url',
  });
  if (result.status === 401 || result.status === 403) {
    throw new ConnectError('connector_error', `catalog: HTTP ${result.status} — the catalog refused the request`, 502);
  }
  if (result.status < 200 || result.status >= 300) {
    throw new ConnectError('connector_error', `catalog: HTTP ${result.status} from ${result.url}`, 502);
  }
  const body = result.json;
  if (!body || typeof body !== 'object' || !Array.isArray((body as Catalog).providers)) {
    throw new ConnectError('connector_error', 'catalog: the document has no providers array', 502);
  }
  const catalog = body as Catalog;
  cache.set(ctx.connection_id, { at: Date.now(), catalog });
  return catalog;
}

function providerOf(ctx: ConnectorContext, catalog: Catalog): CatalogProvider {
  const wanted = String(ctx.config.provider_id ?? '').trim();
  if (!wanted) throw new ConnectError('invalid_request', 'config.provider_id is required', 400);
  const provider = (catalog.providers ?? []).find((p) => p && p.provider_id === wanted);
  if (!provider) throw new ConnectError('not_found', `catalog has no provider '${wanted}'`, 404);
  if (!provider.base_url) throw new ConnectError('connector_error', `provider '${wanted}' has no base_url`, 502);
  return provider;
}

function actionsOf(provider: CatalogProvider): CatalogAction[] {
  return (provider.actions ?? []).filter((a): a is CatalogAction => Boolean(a && typeof a.id === 'string' && a.id)).slice(0, MAX_ACTIONS);
}

/** Declared actions become Storm capabilities; the catalog is a claim, evidence stays Phase 3B. */
function capabilitiesOf(provider: CatalogProvider): ConnectorCapability[] {
  return actionsOf(provider).map((action) => ({
    id: `action.${action.id}`,
    description: action.description ?? `${String(action.method ?? 'GET').toUpperCase()} ${action.path ?? ''}`.trim(),
    access: action.access ?? 'write',
    provider: provider.provider_id,
    action: action.id,
    required_scopes: provider.required_scopes ?? [],
    input_schema: action.input_schema,
    output_schema: action.output_schema,
    risk_level: action.risk_level ?? 'medium',
    availability: 'unknown',
    verification_status: 'documented',
  }));
}

function authHeaders(provider: CatalogProvider, ctx: ConnectorContext): Record<string, string> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if ((provider.auth ?? 'api_key') === 'none') return headers;
  const token = ctx.credentials.token ?? ctx.credentials.api_key;
  if (!token) throw new ConnectError('connector_error', 'the connection has no token in the vault', 502);
  const header = String(provider.auth_header ?? 'authorization').toLowerCase();
  headers[header] = header === 'authorization' ? `Bearer ${token}` : token;
  return headers;
}

function fillPath(template: string, args: Record<string, unknown>): { path: string; rest: Record<string, unknown> } {
  const rest: Record<string, unknown> = { ...args };
  const path = template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, key: string) => {
    const value = rest[key];
    if (value === undefined || value === null || value === '') {
      throw new ConnectError('invalid_request', `action needs '${key}' in its path`, 400);
    }
    delete rest[key];
    return encodeURIComponent(String(value));
  });
  return { path, rest };
}

export class OpenConnectorConnector implements Connector {
  readonly id = 'openconnector';
  readonly label = 'OpenConnector Provider';
  readonly description =
    'An OpenConnector catalog provider: declared actions become Storm capabilities and run through the gateway with the vault token.';
  readonly auth: ConnectorAuthMethod = 'api_token';

  getCapabilities(): ConnectorCapability[] {
    return [
      {
        id: 'provider.actions',
        description: 'List the provider actions the catalog declares',
        access: 'read',
      },
      {
        id: 'provider.call',
        description: 'Run one declared catalog action through the gateway',
        access: 'write',
        args: ['action', 'arguments'],
      },
    ];
  }

  async authenticate(ctx: ConnectorContext): Promise<AuthResult> {
    const catalog = await loadCatalog(ctx, true);
    const provider = providerOf(ctx, catalog);
    assertPublicHttpUrl(String(provider.base_url), 'provider.base_url');
    if ((provider.auth ?? 'api_key') !== 'none' && !ctx.credentials.token && !ctx.credentials.api_key) {
      throw new ConnectError('invalid_request', 'this provider needs a token credential', 400);
    }
    return { status: 'connected' };
  }

  async testConnection(ctx: ConnectorContext): Promise<TestResult> {
    try {
      const catalog = await loadCatalog(ctx, true);
      const provider = providerOf(ctx, catalog);
      const actions = actionsOf(provider);
      return {
        ok: true,
        message: `${provider.provider_id}: ${actions.length} action${actions.length === 1 ? '' : 's'} declared${
          provider.required_scopes?.length ? ` (scopes: ${provider.required_scopes.join(', ')})` : ''
        }`,
      };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message.slice(0, 300) : 'catalog test failed' };
    }
  }

  async execute(capability: string, args: Record<string, unknown>, ctx: ConnectorContext): Promise<unknown> {
    if (capability === 'provider.actions') {
      const catalog = await loadCatalog(ctx);
      const provider = providerOf(ctx, catalog);
      return {
        provider: provider.provider_id,
        base_url: provider.base_url,
        auth: provider.auth ?? 'api_key',
        actions: actionsOf(provider).map((a) => ({
          id: a.id,
          method: (a.method ?? 'GET').toUpperCase(),
          path: a.path ?? '',
          access: a.access ?? 'write',
          required_scopes: provider.required_scopes ?? [],
        })),
      };
    }
    if (capability !== 'provider.call' && !capability.startsWith('action.')) {
      throw new ConnectError('unknown_capability', `openconnector has no capability '${capability}'`, 400);
    }
    const actionId = capability.startsWith('action.') ? capability.slice('action.'.length) : String(args.action ?? '').trim();
    if (!actionId) throw new ConnectError('invalid_request', "'action' is required", 400);
    const rawArgs = args.arguments && typeof args.arguments === 'object' && !Array.isArray(args.arguments)
      ? (args.arguments as Record<string, unknown>)
      : {};

    const catalog = await loadCatalog(ctx);
    const provider = providerOf(ctx, catalog);
    const action = actionsOf(provider).find((a) => a.id === actionId);
    if (!action) throw new ConnectError('not_found', `provider '${provider.provider_id}' declares no action '${actionId}'`, 404);
    if (action.input_schema) {
      const check = validateAgainstSchema(action.input_schema, rawArgs);
      if (!check.ok) {
        const detail = check.errors.slice(0, 3).map((e) => `${e.path || '$'}: ${e.message}`).join('; ');
        throw new ConnectError('invalid_request', `arguments do not match the schema: ${detail}`, 400);
      }
    }
    const method = String(action.method ?? 'GET').toUpperCase();
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      throw new ConnectError('connector_error', `action '${actionId}' declares unsupported method '${method}'`, 502);
    }
    const { path, rest } = fillPath(String(action.path ?? ''), rawArgs);
    const base = String(provider.base_url).replace(/\/$/, '');
    const query = new URLSearchParams();
    if (method === 'GET' || method === 'DELETE') {
      for (const [key, value] of Object.entries(rest)) {
        if (value === undefined || value === null) continue;
        query.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
      }
    }
    const url = `${base}${path.startsWith('/') ? '' : '/'}${path}${query.size ? `?${query.toString()}` : ''}`;
    const headers = authHeaders(provider, ctx);
    let body: string | null = null;
    if (method !== 'GET' && method !== 'DELETE' && Object.keys(rest).length) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(rest);
    }
    const result = await httpCall({
      fetchImpl: ctx.fetchImpl,
      url,
      method,
      headers,
      body,
      timeoutMs: timeoutOf(ctx),
      maxRetries: action.idempotent ? 1 : 0,
      signal: ctx.signal,
      acceptStatus: [404],
      label: 'provider.base_url',
    });
    if (result.status === 401 || result.status === 403) {
      throw new ConnectError('connector_error', `action '${actionId}': HTTP ${result.status} — the provider rejected the credential`, 502);
    }
    if (result.status === 404) {
      throw new ConnectError('not_found', `action '${actionId}': HTTP 404 — the endpoint does not exist`, 404);
    }
    if (result.status === 429) {
      throw new ConnectError('connector_error', `action '${actionId}': rate limited by the provider`, 502);
    }
    if (result.status >= 500) {
      throw new ConnectError('connector_error', `action '${actionId}': HTTP ${result.status} from the provider`, 502);
    }
    return { status: result.status, data: result.json ?? result.text };
  }
}
