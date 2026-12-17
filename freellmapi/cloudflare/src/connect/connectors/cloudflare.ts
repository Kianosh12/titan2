/**
 * Storm Connect — Cloudflare connector (Phase 2).
 *
 * Real calls to the Cloudflare API v4 with an API token. The connector never
 * asks for account-wide permissions itself: a Cloudflare API token is scoped by
 * the user's policies, and `token.verify` reports the token's own status so an
 * over-broad token is visible rather than assumed.
 *
 * Implemented surfaces: accounts, zones, Workers (list / settings / deploy /
 * delete / routes / deployments), D1 (list / get / query / create), KV
 * (namespaces, keys get/put/delete), R2 (buckets, object listing).
 *
 * R2 object bodies are only reachable through the S3-compatible API with a
 * separate key pair; this connector deliberately does not fake them.
 */

import { ConnectError, type AuthResult, type Connector, type ConnectorCapability, type ConnectorContext, type StatusResult, type TestResult } from '../contracts';
import { httpCall, optionalInt, optionalString, pick, requireString, sanitize } from './http';

const API_BASE = 'https://api.cloudflare.com/client/v4';

const CAPABILITIES: ConnectorCapability[] = [
  { id: 'token.verify', description: 'Token status reported by Cloudflare', access: 'read' },
  { id: 'account.list', description: 'Accounts the token can see', access: 'read' },
  { id: 'zone.list', description: 'Zones the token can see', access: 'read', args: ['account_id', 'per_page'] },
  { id: 'zone.get', description: 'One zone', access: 'read', args: ['zone_id'] },
  { id: 'workers.list', description: 'Workers scripts of an account', access: 'read', args: ['account_id'] },
  { id: 'workers.get', description: 'Settings and bindings of one Worker script', access: 'read', args: ['account_id', 'script'] },
  { id: 'workers.deployments', description: 'Deployment status of one Worker script', access: 'read', args: ['account_id', 'script'] },
  { id: 'workers.deploy', description: 'Upload a Worker module as a new version (destructive)', access: 'restricted', args: ['account_id', 'script', 'content', 'compatibility_date'] },
  { id: 'workers.delete', description: 'Delete a Worker script (destructive)', access: 'restricted', args: ['account_id', 'script'] },
  { id: 'workers.routes', description: 'Worker routes of a zone', access: 'read', args: ['zone_id'] },
  { id: 'workers.route.create', description: 'Attach a Worker to a zone route', access: 'write', args: ['zone_id', 'pattern', 'script'] },
  { id: 'd1.list', description: 'D1 databases of an account', access: 'read', args: ['account_id'] },
  { id: 'd1.get', description: 'One D1 database', access: 'read', args: ['account_id', 'database_id'] },
  { id: 'd1.query', description: 'Run SQL against a D1 database (destructive)', access: 'restricted', args: ['account_id', 'database_id', 'sql', 'params'] },
  { id: 'd1.create', description: 'Create a D1 database', access: 'restricted', args: ['account_id', 'name'] },
  { id: 'kv.namespace.list', description: 'KV namespaces of an account', access: 'read', args: ['account_id'] },
  { id: 'kv.key.list', description: 'Keys in a KV namespace', access: 'read', args: ['account_id', 'namespace_id', 'prefix', 'limit'] },
  { id: 'kv.key.get', description: 'Read one KV value', access: 'read', args: ['account_id', 'namespace_id', 'key'] },
  { id: 'kv.key.put', description: 'Write one KV value', access: 'write', args: ['account_id', 'namespace_id', 'key', 'value', 'ttl'] },
  { id: 'kv.key.delete', description: 'Delete one KV key (destructive)', access: 'restricted', args: ['account_id', 'namespace_id', 'key'] },
  { id: 'r2.bucket.list', description: 'R2 buckets of an account', access: 'read', args: ['account_id'] },
  { id: 'r2.bucket.get', description: 'One R2 bucket', access: 'read', args: ['account_id', 'bucket'] },
  { id: 'r2.bucket.create', description: 'Create an R2 bucket', access: 'restricted', args: ['account_id', 'bucket'] },
  { id: 'r2.object.list', description: 'List objects in an R2 bucket', access: 'read', args: ['account_id', 'bucket', 'prefix', 'limit'] },
];

interface CfResponse {
  status: number;
  json: unknown;
  text: string;
}

export class CloudflareConnector implements Connector {
  readonly id = 'cloudflare';
  readonly label = 'Cloudflare';
  readonly description =
    'Cloudflare accounts, zones, Workers, D1, KV and R2 through a least-privilege API token. Destructive operations (deploy, delete, SQL, bucket create) are restricted capabilities.';
  readonly auth = 'api_token' as const;

  getCapabilities(): ConnectorCapability[] {
    return CAPABILITIES.map((capability) => ({ ...capability }));
  }

  async authenticate(ctx: ConnectorContext): Promise<AuthResult> {
    const token = requiredToken(ctx);
    if (token.length < 20) throw new ConnectError('invalid_request', 'Cloudflare API token is too short to be valid', 400);
    return { status: 'connected', message: 'token present' };
  }

  async testConnection(ctx: ConnectorContext): Promise<TestResult> {
    const started = Date.now();
    const verify = await this.cf(ctx, 'GET', '/user/tokens/verify');
    const data = (verify.json ?? {}) as Record<string, unknown>;
    const result = (data.result ?? {}) as Record<string, unknown>;
    const ok = data.success === true && result.status === 'active';
    return {
      ok,
      message: ok ? `token ${String(result.status)}` : `Cloudflare reported token status '${String(result.status ?? 'unknown')}'`,
      details: {
        token_status: result.status,
        expires_on: result.expires_on,
        latency_ms: Date.now() - started,
        accounts_visible: await this.visibleAccountCount(ctx),
      },
    };
  }

  async getStatus(ctx: ConnectorContext): Promise<StatusResult> {
    const verify = await this.cf(ctx, 'GET', '/user/tokens/verify');
    const data = (verify.json ?? {}) as Record<string, unknown>;
    const result = (data.result ?? {}) as Record<string, unknown>;
    if (data.success === true && result.status === 'active') return { status: 'connected', message: 'token active' };
    return { status: 'expired', message: `token status '${String(result.status ?? 'unknown')}'` };
  }

  async execute(capability: string, args: Record<string, unknown>, ctx: ConnectorContext): Promise<unknown> {
    switch (capability) {
      case 'token.verify':
        return this.tokenVerify(ctx);
      case 'account.list':
        return this.accountList(ctx);
      case 'zone.list': {
        const accountId = optionalString(args, 'account_id', { max: 64 });
        const perPage = optionalInt(args, 'per_page', 1, 50) ?? 20;
        return this.zoneList(ctx, accountId, perPage);
      }
      case 'zone.get':
        return this.zoneGet(ctx, requireString(args, 'zone_id', { pattern: /^[a-f0-9]{32}$/ }));
      case 'workers.list':
        return this.workersList(ctx, await this.accountFor(ctx, args));
      case 'workers.get': {
        const accountId = await this.accountFor(ctx, args);
        return this.workersGet(ctx, accountId, scriptArg(args));
      }
      case 'workers.deployments': {
        const accountId = await this.accountFor(ctx, args);
        return this.workersDeployments(ctx, accountId, scriptArg(args));
      }
      case 'workers.deploy': {
        const accountId = await this.accountFor(ctx, args);
        return this.workersDeploy(ctx, accountId, args);
      }
      case 'workers.delete': {
        const accountId = await this.accountFor(ctx, args);
        return this.workersDelete(ctx, accountId, scriptArg(args));
      }
      case 'workers.routes':
        return this.workerRoutes(ctx, requireString(args, 'zone_id', { pattern: /^[a-f0-9]{32}$/ }));
      case 'workers.route.create': {
        const zoneId = requireString(args, 'zone_id', { pattern: /^[a-f0-9]{32}$/ });
        return this.workerRouteCreate(ctx, zoneId, requireString(args, 'pattern', { max: 500 }), scriptArg(args));
      }
      case 'd1.list':
        return this.d1List(ctx, await this.accountFor(ctx, args));
      case 'd1.get': {
        const accountId = await this.accountFor(ctx, args);
        return this.d1Get(ctx, accountId, requireString(args, 'database_id', { pattern: /^[A-Za-z0-9-]{1,64}$/ }));
      }
      case 'd1.query': {
        const accountId = await this.accountFor(ctx, args);
        return this.d1Query(ctx, accountId, args);
      }
      case 'd1.create': {
        const accountId = await this.accountFor(ctx, args);
        return this.d1Create(ctx, accountId, requireString(args, 'name', { max: 64 }));
      }
      case 'kv.namespace.list':
        return this.kvNamespaces(ctx, await this.accountFor(ctx, args));
      case 'kv.key.list': {
        const accountId = await this.accountFor(ctx, args);
        return this.kvKeys(ctx, accountId, args);
      }
      case 'kv.key.get': {
        const accountId = await this.accountFor(ctx, args);
        return this.kvGet(ctx, accountId, args);
      }
      case 'kv.key.put': {
        const accountId = await this.accountFor(ctx, args);
        return this.kvPut(ctx, accountId, args);
      }
      case 'kv.key.delete': {
        const accountId = await this.accountFor(ctx, args);
        return this.kvDelete(ctx, accountId, args);
      }
      case 'r2.bucket.list':
        return this.r2Buckets(ctx, await this.accountFor(ctx, args));
      case 'r2.bucket.get': {
        const accountId = await this.accountFor(ctx, args);
        return this.r2Bucket(ctx, accountId, bucketArg(args));
      }
      case 'r2.bucket.create': {
        const accountId = await this.accountFor(ctx, args);
        return this.r2BucketCreate(ctx, accountId, bucketArg(args));
      }
      case 'r2.object.list': {
        const accountId = await this.accountFor(ctx, args);
        return this.r2Objects(ctx, accountId, args);
      }
      default:
        throw new ConnectError('unknown_capability', `cloudflare has no capability '${capability}'`, 400);
    }
  }

  /* ---------------------------------------------------------------- */

  private async cf(ctx: ConnectorContext, method: string, path: string, body?: unknown, opts: { contentType?: string; acceptStatus?: number[] } = {}): Promise<CfResponse> {
    const token = requiredToken(ctx);
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    if (body !== undefined) headers['content-type'] = opts.contentType ?? 'application/json';
    const response = await httpCall({
      fetchImpl: ctx.fetchImpl,
      method,
      url: `${API_BASE}${path}`,
      headers,
      body: body === undefined ? undefined : typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body),
      signal: ctx.signal,
      acceptStatus: opts.acceptStatus,
      label: `cloudflare ${method} ${path.split('?')[0]}`,
      maxBytes: 4_000_000,
    });
    return { status: response.status, json: response.json, text: response.text };
  }

  private envelope(response: CfResponse, what: string): unknown {
    const data = (response.json ?? {}) as Record<string, unknown>;
    if (data.success === false) {
      const errors = Array.isArray(data.errors) ? (data.errors as Array<Record<string, unknown>>) : [];
      const message = errors.map((error) => String(error.message ?? error.code ?? 'error')).join('; ') || 'request failed';
      throw new ConnectError('connector_error', `cloudflare ${what} failed: ${message}`, 502);
    }
    return data.result;
  }

  private async visibleAccountCount(ctx: ConnectorContext): Promise<number> {
    try {
      const response = await this.cf(ctx, 'GET', '/accounts?per_page=5', undefined, { acceptStatus: [403] });
      if (response.status === 403) return 0;
      const result = this.envelope(response, 'account list');
      return Array.isArray(result) ? result.length : 0;
    } catch {
      return 0;
    }
  }

  private async accountFor(ctx: ConnectorContext, args: Record<string, unknown>): Promise<string> {
    const explicit = optionalString(args, 'account_id', { pattern: /^[a-f0-9]{32}$/ })
      ?? (typeof ctx.config.account_id === 'string' ? ctx.config.account_id : undefined);
    if (explicit) return explicit;
    const response = await this.cf(ctx, 'GET', '/accounts?per_page=50');
    const result = this.envelope(response, 'account discovery');
    const accounts = Array.isArray(result) ? (result as Array<Record<string, unknown>>) : [];
    if (accounts.length === 1) {
      const only = accounts[0];
      if (only && typeof only.id === 'string') return only.id;
    }
    if (accounts.length === 0) throw new ConnectError('connector_error', 'this token cannot see any account', 502);
    throw new ConnectError(
      'invalid_request',
      `'account_id' is required: this token sees ${accounts.length} accounts (${accounts.map((a) => a.name).join(', ')})`,
      400,
    );
  }

  private async tokenVerify(ctx: ConnectorContext) {
    const response = await this.cf(ctx, 'GET', '/user/tokens/verify');
    return sanitize(this.envelope(response, 'token verify'));
  }

  private async accountList(ctx: ConnectorContext) {
    const response = await this.cf(ctx, 'GET', '/accounts?per_page=50');
    const result = this.envelope(response, 'account list');
    const accounts = Array.isArray(result) ? (result as Array<Record<string, unknown>>) : [];
    return { accounts: accounts.map((account) => pick(account, ['id', 'name', 'type'])) };
  }

  private async zoneList(ctx: ConnectorContext, accountId: string | undefined, perPage: number) {
    const query = new URLSearchParams({ per_page: String(perPage) });
    if (accountId) query.set('account.id', accountId);
    const response = await this.cf(ctx, 'GET', `/zones?${query.toString()}`);
    const result = this.envelope(response, 'zone list');
    const zones = Array.isArray(result) ? (result as Array<Record<string, unknown>>) : [];
    return { zones: zones.map((zone) => pick(zone, ['id', 'name', 'status', 'paused', 'type', 'plan'])) };
  }

  private async zoneGet(ctx: ConnectorContext, zoneId: string) {
    const response = await this.cf(ctx, 'GET', `/zones/${zoneId}`);
    return sanitize(pick((this.envelope(response, 'zone get') ?? {}) as Record<string, unknown>, ['id', 'name', 'status', 'paused', 'type', 'plan', 'nameservers']));
  }

  private async workersList(ctx: ConnectorContext, accountId: string) {
    const response = await this.cf(ctx, 'GET', `/accounts/${accountId}/workers/scripts`);
    const result = this.envelope(response, 'workers list');
    const scripts = Array.isArray(result) ? (result as Array<Record<string, unknown>>) : [];
    return { scripts: scripts.map((script) => pick(script, ['id', 'created_on', 'modified_on'])) };
  }

  private async workersGet(ctx: ConnectorContext, accountId: string, script: string) {
    const response = await this.cf(ctx, 'GET', `/accounts/${accountId}/workers/scripts/${encodeURIComponent(script)}/settings`);
    return sanitize(this.envelope(response, 'workers get'));
  }

  private async workersDeployments(ctx: ConnectorContext, accountId: string, script: string) {
    const response = await this.cf(
      ctx,
      'GET',
      `/accounts/${accountId}/workers/scripts/${encodeURIComponent(script)}/deployments`,
      undefined,
      { acceptStatus: [404] },
    );
    if (response.status === 404) return { found: false, script };
    const result = this.envelope(response, 'workers deployments');
    const deployments = Array.isArray(result) ? (result as Array<Record<string, unknown>>) : [];
    return {
      script,
      deployments: deployments.map((deployment) => pick(deployment, ['id', 'created_on', 'source', 'strategy', 'versions'])),
    };
  }

  private async workersDeploy(ctx: ConnectorContext, accountId: string, args: Record<string, unknown>) {
    const script = scriptArg(args);
    const content = requireString(args, 'content', { max: 1_000_000 });
    const compatibilityDate = optionalString(args, 'compatibility_date', { pattern: /^\d{4}-\d{2}-\d{2}$/ })
      ?? new Date().toISOString().slice(0, 10);
    const metadata = {
      main_module: 'worker.js',
      compatibility_date: compatibilityDate,
      bindings: [],
    };
    const boundary = `----storm${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
    const body = multipart(boundary, [
      { name: 'metadata', value: JSON.stringify(metadata) },
      { name: 'worker.js', filename: 'worker.js', contentType: 'application/javascript+module', value: content },
    ]);
    const response = await this.cf(ctx, 'PUT', `/accounts/${accountId}/workers/scripts/${encodeURIComponent(script)}`, body, {
      contentType: `multipart/form-data; boundary=${boundary}`,
    });
    const result = this.envelope(response, 'workers deploy');
    return sanitize({ script, deployed: true, compatibility_date: compatibilityDate, result });
  }

  private async workersDelete(ctx: ConnectorContext, accountId: string, script: string) {
    const response = await this.cf(ctx, 'DELETE', `/accounts/${accountId}/workers/scripts/${encodeURIComponent(script)}`);
    this.envelope(response, 'workers delete');
    return { script, deleted: true };
  }

  private async workerRoutes(ctx: ConnectorContext, zoneId: string) {
    const response = await this.cf(ctx, 'GET', `/zones/${zoneId}/workers/routes`);
    const result = this.envelope(response, 'worker routes');
    const routes = Array.isArray(result) ? (result as Array<Record<string, unknown>>) : [];
    return { routes: routes.map((route) => pick(route, ['id', 'pattern', 'script'])) };
  }

  private async workerRouteCreate(ctx: ConnectorContext, zoneId: string, pattern: string, script: string) {
    const response = await this.cf(ctx, 'POST', `/zones/${zoneId}/workers/routes`, { pattern, script });
    return sanitize(pick((this.envelope(response, 'worker route create') ?? {}) as Record<string, unknown>, ['id', 'pattern', 'script']));
  }

  private async d1List(ctx: ConnectorContext, accountId: string) {
    const response = await this.cf(ctx, 'GET', `/accounts/${accountId}/d1/database`);
    const result = this.envelope(response, 'd1 list');
    const databases = Array.isArray(result) ? (result as Array<Record<string, unknown>>) : [];
    return { databases: databases.map((db) => pick(db, ['uuid', 'name', 'version', 'created_at', 'num_tables', 'file_size'])) };
  }

  private async d1Get(ctx: ConnectorContext, accountId: string, databaseId: string) {
    const response = await this.cf(ctx, 'GET', `/accounts/${accountId}/d1/database/${databaseId}`);
    return sanitize(this.envelope(response, 'd1 get'));
  }

  private async d1Query(ctx: ConnectorContext, accountId: string, args: Record<string, unknown>) {
    const databaseId = requireString(args, 'database_id', { pattern: /^[A-Za-z0-9-]{1,64}$/ });
    const sql = requireString(args, 'sql', { max: 20_000 });
    const params = Array.isArray(args.params) ? (args.params as unknown[]) : [];
    for (const param of params) {
      if (typeof param !== 'string' && typeof param !== 'number' && param !== null && typeof param !== 'boolean') {
        throw new ConnectError('invalid_request', "'params' entries must be strings, numbers, booleans or null", 400);
      }
    }
    if (params.length > 100) throw new ConnectError('invalid_request', "'params' accepts at most 100 values", 400);
    const response = await this.cf(ctx, 'POST', `/accounts/${accountId}/d1/database/${databaseId}/query`, { sql, params });
    const result = this.envelope(response, 'd1 query') as Array<Record<string, unknown>> | undefined;
    const first = Array.isArray(result) ? result[0] ?? {} : {};
    return sanitize({
      results: (first as Record<string, unknown>).results ?? [],
      meta: (first as Record<string, unknown>).meta ?? {},
      raw_result_count: Array.isArray(result) ? result.length : 0,
    });
  }

  private async d1Create(ctx: ConnectorContext, accountId: string, name: string) {
    const response = await this.cf(ctx, 'POST', `/accounts/${accountId}/d1/database`, { name });
    return sanitize(this.envelope(response, 'd1 create'));
  }

  private async kvNamespaces(ctx: ConnectorContext, accountId: string) {
    const response = await this.cf(ctx, 'GET', `/accounts/${accountId}/storage/kv/namespaces?per_page=50`);
    const result = this.envelope(response, 'kv namespaces');
    const namespaces = Array.isArray(result) ? (result as Array<Record<string, unknown>>) : [];
    return { namespaces: namespaces.map((namespace) => pick(namespace, ['id', 'title', 'supports_url_encoding'])) };
  }

  private kvNamespace(args: Record<string, unknown>): string {
    return requireString(args, 'namespace_id', { pattern: /^[A-Za-z0-9_-]{1,64}$/ });
  }

  private async kvKeys(ctx: ConnectorContext, accountId: string, args: Record<string, unknown>) {
    const namespaceId = this.kvNamespace(args);
    const limit = optionalInt(args, 'limit', 1, 1000) ?? 100;
    const prefix = optionalString(args, 'prefix', { max: 256 });
    const query = new URLSearchParams({ limit: String(limit) });
    if (prefix) query.set('prefix', prefix);
    const response = await this.cf(ctx, 'GET', `/accounts/${accountId}/storage/kv/namespaces/${namespaceId}/keys?${query.toString()}`);
    const result = this.envelope(response, 'kv key list');
    const keys = Array.isArray(result) ? (result as Array<Record<string, unknown>>) : [];
    return { keys: keys.map((key) => pick(key, ['name', 'expiration', 'metadata'])), limit };
  }

  private async kvGet(ctx: ConnectorContext, accountId: string, args: Record<string, unknown>) {
    const namespaceId = this.kvNamespace(args);
    const key = requireString(args, 'key', { max: 512 });
    const response = await this.cf(
      ctx,
      'GET',
      `/accounts/${accountId}/storage/kv/namespaces/${namespaceId}/values/${encodeURIComponent(key)}`,
      undefined,
      { acceptStatus: [404] },
    );
    if (response.status === 404) return { found: false, key };
    return { found: true, key, value: response.text.slice(0, 250_000), truncated: response.text.length > 250_000 };
  }

  private async kvPut(ctx: ConnectorContext, accountId: string, args: Record<string, unknown>) {
    const namespaceId = this.kvNamespace(args);
    const key = requireString(args, 'key', { max: 512 });
    const value = requireString(args, 'value', { max: 500_000 });
    const ttl = optionalInt(args, 'ttl', 60, 31_536_000);
    const query = ttl ? `?expiration_ttl=${ttl}` : '';
    const response = await this.cf(
      ctx,
      'PUT',
      `/accounts/${accountId}/storage/kv/namespaces/${namespaceId}/values/${encodeURIComponent(key)}${query}`,
      value,
      { contentType: 'text/plain' },
    );
    this.envelope(response, 'kv put');
    return { key, written: true, ttl: ttl ?? null };
  }

  private async kvDelete(ctx: ConnectorContext, accountId: string, args: Record<string, unknown>) {
    const namespaceId = this.kvNamespace(args);
    const key = requireString(args, 'key', { max: 512 });
    const response = await this.cf(
      ctx,
      'DELETE',
      `/accounts/${accountId}/storage/kv/namespaces/${namespaceId}/values/${encodeURIComponent(key)}`,
    );
    this.envelope(response, 'kv delete');
    return { key, deleted: true };
  }

  private async r2Buckets(ctx: ConnectorContext, accountId: string) {
    const response = await this.cf(ctx, 'GET', `/accounts/${accountId}/r2/buckets`);
    const result = this.envelope(response, 'r2 bucket list');
    const buckets = ((result ?? {}) as Record<string, unknown>).buckets;
    return {
      buckets: Array.isArray(buckets)
        ? (buckets as Array<Record<string, unknown>>).map((bucket) => pick(bucket, ['name', 'creation_date', 'location', 'storage_class']))
        : [],
    };
  }

  private async r2Bucket(ctx: ConnectorContext, accountId: string, bucket: string) {
    const response = await this.cf(ctx, 'GET', `/accounts/${accountId}/r2/buckets/${encodeURIComponent(bucket)}`);
    return sanitize(this.envelope(response, 'r2 bucket get'));
  }

  private async r2BucketCreate(ctx: ConnectorContext, accountId: string, bucket: string) {
    const response = await this.cf(ctx, 'POST', `/accounts/${accountId}/r2/buckets`, { name: bucket });
    return sanitize({ bucket, created: true, result: this.envelope(response, 'r2 bucket create') });
  }

  private async r2Objects(ctx: ConnectorContext, accountId: string, args: Record<string, unknown>) {
    const bucket = bucketArg(args);
    const limit = optionalInt(args, 'limit', 1, 1000) ?? 100;
    const prefix = optionalString(args, 'prefix', { max: 512 });
    const query = new URLSearchParams({ per_page: String(limit) });
    if (prefix) query.set('prefix', prefix);
    const response = await this.cf(ctx, 'GET', `/accounts/${accountId}/r2/buckets/${encodeURIComponent(bucket)}/objects?${query.toString()}`);
    const result = (this.envelope(response, 'r2 object list') ?? {}) as Record<string, unknown>;
    const objects = Array.isArray(result.objects) ? (result.objects as Array<Record<string, unknown>>) : [];
    return {
      bucket,
      objects: objects.map((object) => pick(object, ['key', 'size', 'etag', 'last_modified', 'storage_class'])),
      truncated: result.truncated,
    };
  }
}

function requiredToken(ctx: ConnectorContext): string {
  const token = (ctx.credentials.token ?? ctx.credentials.api_token ?? '').trim();
  if (!token) throw new ConnectError('invalid_request', "credential 'token' is required for Cloudflare", 400);
  return token;
}

function scriptArg(args: Record<string, unknown>): string {
  return requireString(args, 'script', { pattern: /^[A-Za-z0-9._-]{1,128}$/ });
}

function bucketArg(args: Record<string, unknown>): string {
  return requireString(args, 'bucket', { pattern: /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/ });
}

function multipart(
  boundary: string,
  parts: Array<{ name: string; value: string; filename?: string; contentType?: string }>,
): Uint8Array {
  const chunks: Uint8Array[] = [];
  const encoder = new TextEncoder();
  for (const part of parts) {
    const header = part.filename
      ? `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"; filename="${part.filename}"\r\nContent-Type: ${part.contentType ?? 'application/octet-stream'}\r\n\r\n`
      : `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"\r\n\r\n`;
    chunks.push(encoder.encode(header));
    chunks.push(encoder.encode(part.value));
    chunks.push(encoder.encode('\r\n'));
  }
  chunks.push(encoder.encode(`--${boundary}--\r\n`));
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}
