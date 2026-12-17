/**
 * Storm Connect — Adobe Firefly connector (Phase 4 universal integration).
 *
 * Firefly has no static API key: it is reached with an Adobe IMS bearer token.
 * This connector exchanges an Adobe Developer Console **OAuth Server-to-Server**
 * client id + client secret at `https://ims-na1.adobelogin.com/ims/token/v3`
 * (grant_type=client_credentials, scopes `firefly_api` and `ff_apis`), then
 * calls `https://firefly-api.adobe.io/v3` with that token and the client id as
 * `x-api-key` — the exact pair the Firefly docs require.
 *
 * Prerequisite the user must own: an Adobe Developer Console project with the
 * Firefly Services API added. Without it the token exchange fails with Adobe's
 * own 4xx and that answer is what the card shows.
 */
import { ConnectError, type AuthResult, type Connector, type ConnectorCapability, type ConnectorContext, type StatusResult, type TestResult } from '../contracts';
import { asConnectError } from './failure';
import { httpCall, optionalInt, optionalString, requireString, sanitize } from './http';

const IMS_TOKEN_URL = 'https://ims-na1.adobelogin.com/ims/token/v3';
const FIREFLY_BASE = 'https://firefly-api.adobe.io/v3';
const SCOPES = 'openid,AdobeID,session,additional_info,read_organizations,firefly_api,ff_apis';

const CAPABILITIES: ConnectorCapability[] = [
  { id: 'images.generate', description: 'Generate images synchronously from a prompt', access: 'write', args: ['prompt', 'num_variations', 'width', 'height'] },
  { id: 'images.generate_async', description: 'Start an asynchronous image generation job', access: 'write', args: ['prompt', 'num_variations'] },
  { id: 'jobs.status', description: 'Status (and result) of an asynchronous Firefly job', access: 'read', args: ['job_id'] },
  { id: 'jobs.cancel', description: 'Cancel a running Firefly job', access: 'write', args: ['job_id'] },
  { id: 'account.token', description: 'Local token metadata: expiry and scopes, never the token itself', access: 'read' },
];

interface ImsToken {
  access_token: string;
  expires_in: number;
  token_type?: string;
  scope?: string;
}

export class AdobeFireflyConnector implements Connector {
  readonly id = 'adobe-firefly';
  readonly label = 'Adobe Firefly';
  readonly description =
    'Adobe Firefly image generation and job control through an IMS Server-to-Server credential from Adobe Developer Console (client id + client secret).';
  readonly auth = 'oauth2' as const;
  readonly credential_fields = ['client_secret'] as const;
  readonly expiry_metadata = 'provider' as const;

  getCapabilities(): ConnectorCapability[] {
    return CAPABILITIES.map((capability) => ({ ...capability }));
  }

  async authenticate(ctx: ConnectorContext): Promise<AuthResult> {
    const { clientId, clientSecret } = adobeCredentials(ctx);
    const token = await exchangeToken(ctx, clientId, clientSecret);
    const expiresAt = new Date(Date.now() + token.expires_in * 1000).toISOString();
    return {
      status: 'connected',
      message: 'Adobe IMS accepted the client credentials; the Firefly token is stored sealed.',
      // Keep the inputs so a later execute/refresh can mint a fresh token, and
      // store the token itself for immediate use. All of it is re-sealed.
      credentials: {
        client_id: clientId,
        client_secret: clientSecret,
        access_token: token.access_token,
        token_expires_at: expiresAt,
      },
      expires_at: expiresAt,
    };
  }

  async refresh(ctx: ConnectorContext): Promise<AuthResult> {
    return this.authenticate(ctx);
  }

  async testConnection(ctx: ConnectorContext): Promise<TestResult> {
    try {
      const { clientId, clientSecret } = adobeCredentials(ctx);
      const token = await exchangeToken(ctx, clientId, clientSecret);
      return {
        ok: true,
        message: 'Adobe IMS issued a Firefly token',
        details: {
          token_type: token.token_type ?? 'bearer',
          expires_in: token.expires_in,
          scopes: token.scope ?? SCOPES,
          http_status: 200,
        },
      };
    } catch (error) {
      const failure = asConnectError(error, 'Adobe Firefly');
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
        case 'images.generate': {
          const payload: Record<string, unknown> = { prompt: requireString(args, 'prompt', { max: 1024 }) };
          const variations = optionalInt(args, 'num_variations', 1, 4);
          if (variations !== undefined) payload.numVariations = variations;
          const width = optionalInt(args, 'width', 512, 2048);
          const height = optionalInt(args, 'height', 512, 2048);
          if (width && height) payload.size = { width, height };
          return sanitize(await this.firefly(ctx, 'POST', '/images/generate', payload));
        }
        case 'images.generate_async': {
          const payload: Record<string, unknown> = { prompt: requireString(args, 'prompt', { max: 1024 }) };
          const variations = optionalInt(args, 'num_variations', 1, 4);
          if (variations !== undefined) payload.numVariations = variations;
          return sanitize(await this.firefly(ctx, 'POST', '/images/generate-async', payload));
        }
        case 'jobs.status': {
          const jobId = requireString(args, 'job_id', { max: 300 });
          return sanitize(await this.firefly(ctx, 'GET', `/status/${encodeURIComponent(jobId)}`));
        }
        case 'jobs.cancel': {
          const jobId = requireString(args, 'job_id', { max: 300 });
          return sanitize(await this.firefly(ctx, 'POST', `/cancel/${encodeURIComponent(jobId)}`, {}));
        }
        case 'account.token': {
          const expiresAt = ctx.credentials.token_expires_at ?? null;
          const valid = typeof expiresAt === 'string' ? Date.parse(expiresAt) > Date.now() + 30_000 : false;
          return {
            client_id_suffix: suffix(ctx.credentials.client_id ?? String(ctx.config.client_id ?? '')),
            expires_at: expiresAt,
            valid,
            scopes: SCOPES,
          };
        }
        default:
          throw new ConnectError('unknown_capability', `Adobe Firefly has no capability '${capability}'`, 404);
      }
    } catch (error) {
      throw asConnectError(error, `Adobe Firefly ${capability}`);
    }
  }

  private async firefly(ctx: ConnectorContext, method: string, path: string, body?: Record<string, unknown>) {
    const { clientId, clientSecret } = adobeCredentials(ctx);
    let accessToken = typeof ctx.credentials.access_token === 'string' ? ctx.credentials.access_token : '';
    const expiresAt = typeof ctx.credentials.token_expires_at === 'string' ? Date.parse(ctx.credentials.token_expires_at) : 0;
    if (!accessToken || !(expiresAt > Date.now() + 30_000)) {
      accessToken = (await exchangeToken(ctx, clientId, clientSecret)).access_token;
    }
    const orgId = optionalString(ctx.config, 'org_id', { max: 200 });
    return httpCall({
      fetchImpl: ctx.fetchImpl,
      method,
      url: `${FIREFLY_BASE}${path}`,
      headers: {
        authorization: `Bearer ${accessToken}`,
        'x-api-key': clientId,
        accept: 'application/json',
        ...(orgId ? { 'x-gw-ims-org-id': orgId } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      acceptStatus: [202],
      timeoutMs: 120_000,
      label: 'Adobe Firefly API',
    }).then((result) => result.json ?? { status: result.status });
  }
}

function adobeCredentials(ctx: ConnectorContext): { clientId: string; clientSecret: string } {
  const clientId = String(ctx.credentials.client_id ?? ctx.config.client_id ?? '').trim();
  const clientSecret = String(ctx.credentials.client_secret ?? ctx.credentials.token ?? '').trim();
  if (!clientId) {
    throw new ConnectError(
      'invalid_request',
      "an Adobe Developer Console client id is required: set it as 'client_id' in the connection config (Console → Firefly Services project → OAuth Server-to-Server credentials)",
      400,
    );
  }
  if (!clientSecret) {
    throw new ConnectError('invalid_request', "credential 'client_secret' is required for Adobe Firefly", 400);
  }
  return { clientId, clientSecret };
}

async function exchangeToken(ctx: ConnectorContext, clientId: string, clientSecret: string): Promise<ImsToken> {
  const form = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: 'client_credentials',
    scope: SCOPES,
  });
  const result = await httpCall({
    fetchImpl: ctx.fetchImpl,
    method: 'POST',
    url: IMS_TOKEN_URL,
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: form.toString(),
    acceptStatus: [400, 401, 403],
    label: 'Adobe IMS',
  });
  const body = (result.json ?? {}) as Partial<ImsToken> & { error?: string; error_description?: string };
  if (result.status !== 200 || typeof body.access_token !== 'string') {
    const message = body.error_description ?? body.error ?? `Adobe IMS answered HTTP ${result.status}`;
    throw new ConnectError('connector_error', `Adobe IMS: ${message}`, result.status === 200 ? 401 : result.status);
  }
  return {
    access_token: body.access_token,
    expires_in: typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 86_400,
    token_type: body.token_type,
    scope: body.scope,
  };
}

function suffix(value: string): string | null {
  return value ? `…${value.slice(-6)}` : null;
}

function statusOf(error: Error): number | null {
  return error instanceof ConnectError ? error.status : null;
}
