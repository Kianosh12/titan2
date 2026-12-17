/**
 * Storm Connect — TeleBotHost connector (Phase 2).
 *
 * TeleBotHost documents a Developer API: base `https://api.telebothost.com/api/v1`
 * with `Authorization: Bearer sk_…` keys, covering bots, env vars, logs,
 * analytics, commands and storage. Only those documented paths are used here;
 * nothing is invented — see the Phase 2 report for what the API does not expose
 * (file upload, arbitrary command execution, terminal).
 */

import { ConnectError, type AuthResult, type Connector, type ConnectorCapability, type ConnectorContext, type StatusResult, type TestResult } from '../contracts';
import { httpCall, optionalInt, optionalString, pick, requireString, sanitize } from './http';

const API_BASE = 'https://api.telebothost.com/api/v1';

const CAPABILITIES: ConnectorCapability[] = [
  { id: 'status.get', description: 'API status for the account', access: 'read' },
  { id: 'bot.list', description: 'Bots on the account', access: 'read', args: ['page', 'limit'] },
  { id: 'bot.get', description: 'One bot', access: 'read', args: ['bot_id'] },
  { id: 'env.list', description: 'Environment variables of a bot (values are masked by the API)', access: 'read', args: ['bot_id'] },
  { id: 'env.get', description: 'One environment variable', access: 'read', args: ['bot_id', 'env_id'] },
  { id: 'env.create', description: 'Create an environment variable', access: 'write', args: ['bot_id', 'name', 'value', 'placeholder'] },
  { id: 'env.update', description: 'Update an environment variable', access: 'write', args: ['bot_id', 'env_id', 'name', 'value', 'placeholder'] },
  { id: 'env.delete', description: 'Delete an environment variable (destructive)', access: 'restricted', args: ['bot_id', 'env_id'] },
  { id: 'logs.get', description: 'Build/runtime logs of a bot', access: 'read', args: ['bot_id', 'limit'] },
  { id: 'analytics.get', description: 'Bot analytics', access: 'read', args: ['bot_id'] },
  { id: 'command.list', description: 'Commands defined on a bot', access: 'read', args: ['bot_id'] },
  { id: 'command.create', description: 'Create a command handler on a bot', access: 'write', args: ['bot_id', 'name', 'answer', 'code'] },
  { id: 'storage.data.get', description: 'Bot storage data', access: 'read', args: ['bot_id'] },
];

export class TelebotHostConnector implements Connector {
  readonly id = 'telebothost';
  readonly label = 'TeleBotHost';
  readonly description =
    'TeleBotHost bots through its documented Developer API (Bearer sk_* key): bots, env vars, logs, analytics, commands and storage. No file upload or terminal — the API exposes none.';
  readonly auth = 'api_token' as const;

  getCapabilities(): ConnectorCapability[] {
    return CAPABILITIES.map((capability) => ({ ...capability }));
  }

  async authenticate(ctx: ConnectorContext): Promise<AuthResult> {
    const key = requiredKey(ctx);
    if (!/^sk_[A-Za-z0-9_]{8,}$/.test(key)) {
      throw new ConnectError('invalid_request', "TeleBotHost API keys start with 'sk_'", 400);
    }
    return { status: 'connected', message: 'key present' };
  }

  async testConnection(ctx: ConnectorContext): Promise<TestResult> {
    const started = Date.now();
    const response = await this.call(ctx, 'GET', '/status', undefined, [401, 403]);
    if (response.status === 401 || response.status === 403) {
      return { ok: false, message: `TeleBotHost rejected the key (HTTP ${response.status})`, details: { status: response.status } };
    }
    return { ok: true, message: 'key accepted', details: { status: response.status, latency_ms: Date.now() - started } };
  }

  async getStatus(ctx: ConnectorContext): Promise<StatusResult> {
    const response = await this.call(ctx, 'GET', '/status', undefined, [401, 403]);
    if (response.status === 401 || response.status === 403) return { status: 'expired', message: 'key rejected by TeleBotHost' };
    return { status: 'connected', message: 'key accepted' };
  }

  async execute(capability: string, args: Record<string, unknown>, ctx: ConnectorContext): Promise<unknown> {
    switch (capability) {
      case 'status.get':
        return sanitize(await this.json(this.call(ctx, 'GET', '/status')));
      case 'bot.list': {
        const page = optionalInt(args, 'page', 1, 10_000);
        const limit = optionalInt(args, 'limit', 1, 100);
        const query = new URLSearchParams();
        if (page) query.set('page', String(page));
        if (limit) query.set('limit', String(limit));
        const suffix = query.toString();
        return sanitize(await this.json(this.call(ctx, 'GET', `/bot${suffix ? `?${suffix}` : ''}`)));
      }
      case 'bot.get':
        return sanitize(await this.json(this.call(ctx, 'GET', `/bot/${botId(args)}`)));
      case 'env.list':
        return this.listEnv(args, ctx);
      case 'env.get':
        return sanitize(await this.json(this.call(ctx, 'GET', `/bot/${botId(args)}/envs/${envId(args)}`)));
      case 'env.create': {
        const body: Record<string, unknown> = {
          name: requireString(args, 'name', { pattern: /^[A-Za-z_][A-Za-z0-9_]{0,127}$/ }),
        };
        const value = optionalString(args, 'value', { max: 10_000 });
        if (value !== undefined) body.value = value;
        const placeholder = optionalString(args, 'placeholder', { max: 500 });
        if (placeholder !== undefined) body.placeholder = placeholder;
        return sanitize(await this.json(this.call(ctx, 'POST', `/bot/${botId(args)}/envs`, body)));
      }
      case 'env.update': {
        const body: Record<string, unknown> = {};
        const value = optionalString(args, 'value', { max: 10_000 });
        if (value !== undefined) body.value = value;
        const name = optionalString(args, 'name', { pattern: /^[A-Za-z_][A-Za-z0-9_]{0,127}$/ });
        if (name !== undefined) body.name = name;
        const placeholder = optionalString(args, 'placeholder', { max: 500 });
        if (placeholder !== undefined) body.placeholder = placeholder;
        if (Object.keys(body).length === 0) throw new ConnectError('invalid_request', 'nothing to update', 400);
        return sanitize(await this.json(this.call(ctx, 'PATCH', `/bot/${botId(args)}/envs/${envId(args)}`, body)));
      }
      case 'env.delete':
        return sanitize(await this.json(this.call(ctx, 'DELETE', `/bot/${botId(args)}/envs/${envId(args)}`)));
      case 'logs.get': {
        const limit = optionalInt(args, 'limit', 1, 500);
        const suffix = limit ? `?limit=${limit}` : '';
        return sanitize(await this.json(this.call(ctx, 'GET', `/bot/${botId(args)}/logs${suffix}`)));
      }
      case 'analytics.get':
        return sanitize(await this.json(this.call(ctx, 'GET', `/bot/${botId(args)}/analytics`)));
      case 'command.list':
        return sanitize(await this.json(this.call(ctx, 'GET', `/bot/${botId(args)}/commands`)));
      case 'command.create': {
        const body: Record<string, unknown> = {
          name: requireString(args, 'name', { max: 64 }),
          answer: optionalString(args, 'answer', { max: 20_000 }) ?? '',
        };
        const code = optionalString(args, 'code', { max: 100_000 });
        if (code !== undefined) body.code = code;
        return sanitize(await this.json(this.call(ctx, 'POST', `/bot/${botId(args)}/commands`, body)));
      }
      case 'storage.data.get':
        return sanitize(await this.json(this.call(ctx, 'GET', `/bot/${botId(args)}/storage/data`)));
      default:
        throw new ConnectError('unknown_capability', `telebothost has no capability '${capability}'`, 400);
    }
  }

  /** Env values are masked by TeleBotHost itself; this only trims the payload. */
  private async listEnv(args: Record<string, unknown>, ctx: ConnectorContext) {
    const data = await this.json(this.call(ctx, 'GET', `/bot/${botId(args)}/envs`));
    if (Array.isArray(data)) {
      return (data as Array<Record<string, unknown>>).map((entry) => pick(entry, ['id', 'name', 'placeholder', 'created_at', 'updated_at']));
    }
    return data;
  }

  private async call(ctx: ConnectorContext, method: string, path: string, body?: unknown, acceptStatus?: number[]) {
    const response = await httpCall({
      fetchImpl: ctx.fetchImpl,
      method,
      url: `${API_BASE}${path}`,
      headers: {
        authorization: `Bearer ${requiredKey(ctx)}`,
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctx.signal,
      acceptStatus,
      label: `telebothost ${method} ${path.split('?')[0]}`,
      maxBytes: 2_000_000,
    });
    if (response.status >= 200 && response.status < 300) return response;
    // An explicitly accepted status (e.g. 401/403 while testing a key) is for the
    // caller to inspect, not a failure of the call itself.
    if (acceptStatus?.includes(response.status)) return response;
    throw new ConnectError('connector_error', `TeleBotHost ${method} ${path.split('?')[0]} failed with HTTP ${response.status}`, 502);
  }

  /** TeleBotHost answers `{ data: … }`; the data payload is what callers get. */
  private async json(promise: Promise<{ json: unknown }>): Promise<unknown> {
    const response = await promise;
    const payload = response.json;
    if (payload && typeof payload === 'object' && !Array.isArray(payload) && 'data' in (payload as Record<string, unknown>)) {
      return (payload as Record<string, unknown>).data;
    }
    return payload;
  }
}

function requiredKey(ctx: ConnectorContext): string {
  const key = String(ctx.credentials.api_key ?? ctx.credentials.token ?? '').trim();
  if (!key) throw new ConnectError('invalid_request', "credential 'api_key' is required for TeleBotHost", 400);
  return key;
}

function botId(args: Record<string, unknown>): string {
  return requireString(args, 'bot_id', { pattern: /^[A-Za-z0-9_-]{1,64}$/ });
}

function envId(args: Record<string, unknown>): string {
  return requireString(args, 'env_id', { pattern: /^[A-Za-z0-9_-]{1,64}$/ });
}
