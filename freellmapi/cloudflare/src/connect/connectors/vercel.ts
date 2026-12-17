/**
 * Storm Connect — Vercel connector (Phase 4 universal integration).
 *
 * Real calls to the Vercel REST API (`https://api.vercel.com`) with a personal
 * or team access token. The token is scoped in the Vercel dashboard; the
 * connector asks for no permission of its own. Writes (deploy, cancel,
 * env var) are declared `restricted` so the approval gate decides, never this
 * class. A team scope is optional: put `teamId` (or the team slug) in the
 * connection config and every call carries it.
 */
import { ConnectError, type AuthResult, type Connector, type ConnectorCapability, type ConnectorContext, type StatusResult, type TestResult } from '../contracts';
import { asConnectError } from './failure';
import { httpCall, optionalInt, optionalString, requireString, sanitize } from './http';

const API_BASE = 'https://api.vercel.com';

const CAPABILITIES: ConnectorCapability[] = [
  { id: 'user.get', description: 'The authenticated Vercel user', access: 'read' },
  { id: 'projects.list', description: 'Projects visible to the token', access: 'read', args: ['limit', 'search'] },
  { id: 'project.get', description: 'One project by id or name', access: 'read', args: ['project'] },
  { id: 'deployments.list', description: 'Deployments, optionally of one project', access: 'read', args: ['project', 'limit', 'state'] },
  { id: 'deployment.get', description: 'One deployment by id or URL', access: 'read', args: ['deployment'] },
  { id: 'deployment.logs', description: 'Build/runtime events of one deployment', access: 'read', args: ['deployment', 'limit'] },
  { id: 'deployment.create', description: 'Create a deployment from a git source (destructive)', access: 'restricted', args: ['project', 'ref', 'target'] },
  { id: 'deployment.cancel', description: 'Cancel a running deployment', access: 'write', args: ['deployment'] },
  { id: 'project.domains', description: 'Domains attached to a project', access: 'read', args: ['project'] },
  { id: 'project.env.list', description: 'Environment variables of a project (values are never returned)', access: 'read', args: ['project'] },
  { id: 'project.env.create', description: 'Add an environment variable to a project (destructive)', access: 'restricted', args: ['project', 'key', 'value', 'target'] },
];

export class VercelConnector implements Connector {
  readonly id = 'vercel';
  readonly label = 'Vercel';
  readonly description =
    'Vercel projects, deployments, build logs, domains and environment variables through an access token. Deploying, cancelling and writing env vars are restricted capabilities.';
  readonly auth = 'api_token' as const;

  getCapabilities(): ConnectorCapability[] {
    return CAPABILITIES.map((capability) => ({ ...capability }));
  }

  async authenticate(ctx: ConnectorContext): Promise<AuthResult> {
    requiredToken(ctx);
    return {
      status: 'connected',
      message: 'Vercel access token accepted for storage; ownership is proven by the connection test.',
    };
  }

  async testConnection(ctx: ConnectorContext): Promise<TestResult> {
    try {
      const result = await this.call(ctx, 'GET', '/v2/user');
      const user = (result.json as { user?: Record<string, unknown> })?.user ?? {};
      return {
        ok: true,
        message: `Vercel token works${user.username ? ` as ${String(user.username)}` : ''}`,
        details: { username: user.username ?? null, http_status: result.status },
      };
    } catch (error) {
      const failure = asConnectError(error, 'Vercel');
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
        case 'user.get':
          return sanitize((await this.call(ctx, 'GET', '/v2/user')).json);
        case 'projects.list': {
          const query = new URLSearchParams();
          const limit = optionalInt(args, 'limit', 1, 100);
          if (limit) query.set('limit', String(limit));
          const search = optionalString(args, 'search', { max: 200 });
          if (search) query.set('search', search);
          const result = await this.call(ctx, 'GET', `/v9/projects${qs(query)}`);
          return sanitize(projects(result.json));
        }
        case 'project.get': {
          const project = requireString(args, 'project', { max: 200 });
          return sanitize((await this.call(ctx, 'GET', `/v9/projects/${encodeURIComponent(project)}`)).json);
        }
        case 'deployments.list': {
          const query = new URLSearchParams();
          const limit = optionalInt(args, 'limit', 1, 100);
          if (limit) query.set('limit', String(limit));
          const state = optionalString(args, 'state', { max: 40 });
          if (state) query.set('state', state);
          const project = optionalString(args, 'project', { max: 200 });
          if (project) query.set('projectId', project);
          const result = await this.call(ctx, 'GET', `/v6/deployments${qs(query)}`);
          const body = result.json as { deployments?: unknown[] } | null;
          return sanitize({ deployments: body?.deployments ?? [] });
        }
        case 'deployment.get': {
          const deployment = requireString(args, 'deployment', { max: 300 });
          return sanitize((await this.call(ctx, 'GET', `/v13/deployments/${encodeURIComponent(deployment)}`)).json);
        }
        case 'deployment.logs': {
          const deployment = requireString(args, 'deployment', { max: 300 });
          const limit = optionalInt(args, 'limit', 1, 100);
          const query = new URLSearchParams();
          if (limit) query.set('limit', String(limit));
          const result = await this.call(ctx, 'GET', `/v3/deployments/${encodeURIComponent(deployment)}/events${qs(query)}`);
          const body = result.json as unknown[] | { events?: unknown[] } | null;
          const events = Array.isArray(body) ? body : (body?.events ?? []);
          return sanitize({ events });
        }
        case 'deployment.create': {
          const project = requireString(args, 'project', { max: 200 });
          const ref = optionalString(args, 'ref', { max: 200 }) ?? 'main';
          const target = optionalString(args, 'target', { max: 20 }) ?? 'production';
          if (target !== 'production' && target !== 'preview') {
            throw new ConnectError('invalid_request', "'target' must be 'production' or 'preview'", 400);
          }
          const result = await this.call(ctx, 'POST', '/v13/deployments', {
            name: project,
            target,
            gitSource: { type: 'github', ref },
          });
          return sanitize(result.json);
        }
        case 'deployment.cancel': {
          const deployment = requireString(args, 'deployment', { max: 300 });
          return sanitize((await this.call(ctx, 'PATCH', `/v12/deployments/${encodeURIComponent(deployment)}/cancel`)).json);
        }
        case 'project.domains': {
          const project = requireString(args, 'project', { max: 200 });
          const result = await this.call(ctx, 'GET', `/v9/projects/${encodeURIComponent(project)}/domains`);
          const body = result.json as { domains?: unknown[] } | null;
          return sanitize({ domains: body?.domains ?? [] });
        }
        case 'project.env.list': {
          const project = requireString(args, 'project', { max: 200 });
          const result = await this.call(ctx, 'GET', `/v9/projects/${encodeURIComponent(project)}/env`);
          const body = result.json as { envs?: Array<Record<string, unknown>> } | null;
          // Vercel returns encrypted values; drop them even when they are only
          // ciphertext so a secret never travels further than this call.
          const envs = (body?.envs ?? []).map((env) => ({ key: env.key, target: env.target, type: env.type }));
          return sanitize({ envs });
        }
        case 'project.env.create': {
          const project = requireString(args, 'project', { max: 200 });
          const key = requireString(args, 'key', { max: 200, pattern: /^[A-Za-z_][A-Za-z0-9_]*$/ });
          const value = requireString(args, 'value', { max: 10_000 });
          const target = optionalString(args, 'target', { max: 20 }) ?? 'production';
          if (!['production', 'preview', 'development'].includes(target)) {
            throw new ConnectError('invalid_request', "'target' must be production, preview or development", 400);
          }
          const result = await this.call(ctx, 'POST', `/v10/projects/${encodeURIComponent(project)}/env`, {
            key,
            value,
            type: 'encrypted',
            target: [target],
          });
          const body = (result.json as { created?: Record<string, unknown> })?.created ?? {};
          return sanitize({ created: { key: body.key ?? key, target } });
        }
        default:
          throw new ConnectError('unknown_capability', `Vercel has no capability '${capability}'`, 404);
      }
    } catch (error) {
      throw asConnectError(error, `Vercel ${capability}`);
    }
  }

  private async call(ctx: ConnectorContext, method: string, path: string, body?: Record<string, unknown>) {
    const teamId = optionalString(ctx.config, 'teamId', { max: 200 });
    const url = new URL(`${API_BASE}${path}`);
    if (teamId) url.searchParams.set('teamId', teamId);
    const result = await httpCall({
      fetchImpl: ctx.fetchImpl,
      method,
      url: url.toString(),
      headers: {
        authorization: `Bearer ${requiredToken(ctx)}`,
        accept: 'application/json',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      label: 'Vercel API',
    });
    return result;
  }
}

function requiredToken(ctx: ConnectorContext): string {
  const token = typeof ctx.credentials.token === 'string' ? ctx.credentials.token.trim() : '';
  if (!token) throw new ConnectError('invalid_request', "credential 'token' is required for Vercel", 400);
  if (token.length < 16) throw new ConnectError('invalid_request', 'Vercel access token is too short to be valid', 400);
  return token;
}

function qs(query: URLSearchParams): string {
  const text = query.toString();
  return text ? `?${text}` : '';
}

function projects(json: unknown): { projects: unknown[] } {
  const body = json as { projects?: unknown[] } | null;
  return { projects: body?.projects ?? [] };
}

function statusOf(error: Error): number | null {
  return error instanceof ConnectError ? error.status : null;
}
