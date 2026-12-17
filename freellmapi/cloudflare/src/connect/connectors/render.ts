/**
 * Storm Connect — Render connector (Phase 4 universal integration).
 *
 * Real calls to the Render REST API (`https://api.render.com/v1`) with a Render
 * API key (`Authorization: Bearer rnd_…`). Keys are created in Render →
 * Account Settings → API Keys and are scoped to the workspaces the user is a
 * member of; the connector never widens that. Triggers and env-var writes are
 * `restricted` capabilities.
 */
import { ConnectError, type AuthResult, type Connector, type ConnectorCapability, type ConnectorContext, type StatusResult, type TestResult } from '../contracts';
import { asConnectError } from './failure';
import { httpCall, optionalBoolean, optionalInt, optionalString, requireString, sanitize } from './http';

const API_BASE = 'https://api.render.com/v1';

const CAPABILITIES: ConnectorCapability[] = [
  { id: 'owners.list', description: 'Workspaces (owners) the API key belongs to', access: 'read', args: ['limit'] },
  { id: 'services.list', description: 'Services in the workspace', access: 'read', args: ['limit', 'name'] },
  { id: 'service.get', description: 'One service by id', access: 'read', args: ['service_id'] },
  { id: 'deploys.list', description: 'Recent deploys of one service', access: 'read', args: ['service_id', 'limit'] },
  { id: 'deploy.get', description: 'One deploy of one service', access: 'read', args: ['service_id', 'deploy_id'] },
  { id: 'deploy.create', description: 'Trigger a new deploy (destructive)', access: 'restricted', args: ['service_id', 'clear_cache'] },
  { id: 'env.list', description: 'Environment variables of one service', access: 'read', args: ['service_id', 'limit'] },
  { id: 'env.set', description: 'Create or update one environment variable (destructive)', access: 'restricted', args: ['service_id', 'key', 'value'] },
  { id: 'env.delete', description: 'Delete one environment variable (destructive)', access: 'restricted', args: ['service_id', 'key'] },
  { id: 'events.list', description: 'Workspace events, optionally for one resource', access: 'read', args: ['limit', 'resource_id'] },
  { id: 'logs.query', description: 'Recent logs of one resource (owner id + resource id)', access: 'read', args: ['owner_id', 'resource_id', 'limit'] },
];

export class RenderConnector implements Connector {
  readonly id = 'render';
  readonly label = 'Render';
  readonly description =
    'Render workspaces, services, deploys, environment variables and logs through an API key. Deploys and env-var writes are restricted capabilities.';
  readonly auth = 'api_token' as const;

  getCapabilities(): ConnectorCapability[] {
    return CAPABILITIES.map((capability) => ({ ...capability }));
  }

  async authenticate(ctx: ConnectorContext): Promise<AuthResult> {
    requiredToken(ctx);
    return {
      status: 'connected',
      message: 'Render API key accepted for storage; ownership is proven by the connection test.',
    };
  }

  async testConnection(ctx: ConnectorContext): Promise<TestResult> {
    try {
      const result = await this.call(ctx, 'GET', '/owners?limit=1');
      const owners = unwrapList<{ owner?: Record<string, unknown> }>(result.json);
      const owner = owners[0]?.owner ?? {};
      return {
        ok: true,
        message: `Render API key works${owner.name ? ` in ${String(owner.name)}` : ''}`,
        details: { owner_id: owner.id ?? null, owner_name: owner.name ?? null, http_status: result.status },
      };
    } catch (error) {
      const failure = asConnectError(error, 'Render');
      return { ok: false, message: failure.message, details: { http_status: statusOf(failure), code: 'unauthorized' } };
    }
  }

  async getStatus(ctx: ConnectorContext): Promise<StatusResult> {
    const test = await this.testConnection(ctx);
    return { status: test.ok ? 'connected' : 'error', message: test.message, details: test.details };
  }

  async execute(capability: string, args: Record<string, unknown>, ctx: ConnectorContext): Promise<unknown> {
    try {
      switch (capability) {
        case 'owners.list': {
          const result = await this.call(ctx, 'GET', `/owners${limitQuery(args)}`);
          return sanitize({ owners: unwrapList(result.json).map((row) => row.owner ?? row) });
        }
        case 'services.list': {
          const query = new URLSearchParams();
          const limit = optionalInt(args, 'limit', 1, 100);
          if (limit) query.set('limit', String(limit));
          const name = optionalString(args, 'name', { max: 200 });
          if (name) query.set('name', name);
          const result = await this.call(ctx, 'GET', `/services${qs(query)}`);
          return sanitize({ services: unwrapList(result.json).map((row) => row.service ?? row) });
        }
        case 'service.get': {
          const serviceId = serviceArg(args);
          return sanitize((await this.call(ctx, 'GET', `/services/${encodeURIComponent(serviceId)}`)).json);
        }
        case 'deploys.list': {
          const serviceId = serviceArg(args);
          const result = await this.call(ctx, 'GET', `/services/${encodeURIComponent(serviceId)}/deploys${limitQuery(args)}`);
          return sanitize({ deploys: unwrapList(result.json).map((row) => row.deploy ?? row) });
        }
        case 'deploy.get': {
          const serviceId = serviceArg(args);
          const deployId = requireString(args, 'deploy_id', { max: 100 });
          return sanitize((await this.call(ctx, 'GET', `/services/${encodeURIComponent(serviceId)}/deploys/${encodeURIComponent(deployId)}`)).json);
        }
        case 'deploy.create': {
          const serviceId = serviceArg(args);
          const clearCache = optionalBoolean(args, 'clear_cache') ?? false;
          return sanitize((await this.call(ctx, 'POST', `/services/${encodeURIComponent(serviceId)}/deploys`, { clearCache })).json);
        }
        case 'env.list': {
          const serviceId = serviceArg(args);
          const result = await this.call(ctx, 'GET', `/services/${encodeURIComponent(serviceId)}/env-vars${limitQuery(args)}`);
          return sanitize({ env_vars: unwrapList(result.json).map((row) => row.envVar ?? row) });
        }
        case 'env.set': {
          const serviceId = serviceArg(args);
          const key = requireString(args, 'key', { max: 200, pattern: /^[A-Za-z_][A-Za-z0-9_.-]*$/ });
          const value = requireString(args, 'value', { max: 20_000 });
          const result = await this.call(ctx, 'PUT', `/services/${encodeURIComponent(serviceId)}/env-vars/${encodeURIComponent(key)}`, { value });
          const body = (result.json as Record<string, unknown> | null) ?? {};
          return sanitize({ env_var: { key: body.key ?? key } });
        }
        case 'env.delete': {
          const serviceId = serviceArg(args);
          const key = requireString(args, 'key', { max: 200 });
          await this.call(ctx, 'DELETE', `/services/${encodeURIComponent(serviceId)}/env-vars/${encodeURIComponent(key)}`);
          return { deleted: key };
        }
        case 'events.list': {
          const query = new URLSearchParams();
          const limit = optionalInt(args, 'limit', 1, 100);
          if (limit) query.set('limit', String(limit));
          const resourceId = optionalString(args, 'resource_id', { max: 100 });
          if (resourceId) query.set('resourceId', resourceId);
          const result = await this.call(ctx, 'GET', `/events${qs(query)}`);
          return sanitize({ events: unwrapList(result.json).map((row) => row.event ?? row) });
        }
        case 'logs.query': {
          const query = new URLSearchParams();
          query.set('ownerId', requireString(args, 'owner_id', { max: 100 }));
          query.set('resourceId', requireString(args, 'resource_id', { max: 100 }));
          const limit = optionalInt(args, 'limit', 1, 500);
          if (limit) query.set('limit', String(limit));
          return sanitize((await this.call(ctx, 'GET', `/logs${qs(query)}`)).json);
        }
        default:
          throw new ConnectError('unknown_capability', `Render has no capability '${capability}'`, 404);
      }
    } catch (error) {
      throw asConnectError(error, `Render ${capability}`);
    }
  }

  private async call(ctx: ConnectorContext, method: string, path: string, body?: Record<string, unknown>) {
    const result = await httpCall({
      fetchImpl: ctx.fetchImpl,
      method,
      url: `${API_BASE}${path}`,
      headers: {
        authorization: `Bearer ${requiredToken(ctx)}`,
        accept: 'application/json',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      label: 'Render API',
    });
    return result;
  }
}

function requiredToken(ctx: ConnectorContext): string {
  const token = typeof ctx.credentials.token === 'string' ? ctx.credentials.token.trim() : '';
  if (!token) throw new ConnectError('invalid_request', "credential 'token' is required for Render", 400);
  if (token.length < 16) throw new ConnectError('invalid_request', 'Render API key is too short to be valid', 400);
  return token;
}

function serviceArg(args: Record<string, unknown>): string {
  return requireString(args, 'service_id', { max: 100, pattern: /^srv-[A-Za-z0-9]+$/ });
}

function limitQuery(args: Record<string, unknown>): string {
  const limit = optionalInt(args, 'limit', 1, 100);
  return limit ? `?limit=${limit}` : '';
}

function qs(query: URLSearchParams): string {
  const text = query.toString();
  return text ? `?${text}` : '';
}

/** Render list endpoints answer `[{service|cursor}, …]`; tolerate a bare array too. */
function unwrapList<T = Record<string, unknown>>(json: unknown): Array<T & Record<string, unknown>> {
  if (!Array.isArray(json)) return [];
  return json.filter((row): row is T & Record<string, unknown> => Boolean(row) && typeof row === 'object');
}

function statusOf(error: Error): number | null {
  return error instanceof ConnectError ? error.status : null;
}
