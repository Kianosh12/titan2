/**
 * Storm Connect — multi-service connectors (Vercel, Render, Adobe Firefly,
 * Telegram Bot API, Telegram MTProto).
 *
 * Each connector is driven against an injected fetch that records the real
 * request (method, URL, headers, body) and answers like the provider, so the
 * wire contract of every call is pinned: base URL, auth header shape, query
 * parameters, body fields, and what a provider failure becomes.
 *
 * Every credential below is a fake fixture that no provider accepts.
 */
import { describe, expect, it } from 'vitest';
import { ConnectError, type ConnectorContext } from '../src/connect/contracts';
import { VercelConnector } from '../src/connect/connectors/vercel';
import { RenderConnector } from '../src/connect/connectors/render';
import { AdobeFireflyConnector } from '../src/connect/connectors/adobe-firefly';
import { TelegramBotConnector } from '../src/connect/connectors/telegram-bot';
import { TelegramMtprotoConnector } from '../src/connect/connectors/telegram-mtproto';

interface Recorded {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  bodyText: string;
}

function fakeFetch(respond: (request: Recorded) => Response) {
  const calls: Recorded[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers ?? {}).forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    const bodyText = typeof init?.body === 'string' ? init.body : '';
    const recorded: Recorded = {
      method: init?.method ?? 'GET',
      url: typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
      headers,
      body: (headers['content-type'] ?? '').includes('json') && bodyText ? JSON.parse(bodyText) : null,
      bodyText,
    };
    calls.push(recorded);
    return respond(recorded);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function at(calls: Recorded[], index: number): Recorded {
  const call = calls[index];
  if (!call) throw new Error(`expected request #${index + 1}, saw ${calls.length}`);
  return call;
}

function ctx(credentials: Record<string, string>, fetchImpl: typeof fetch, config: Record<string, unknown> = {}): ConnectorContext {
  return { connection_id: 'conn_test', config, credentials, fetchImpl };
}

const VERCEL_FIXTURE = 'fake-vercel-access-token-000000';
const RENDER_FIXTURE = 'fake-render-api-key-00000000';
const BOT_FIXTURE = '100000000:FAKEfixtureTokenValueForTests0000';
const ADOBE_ID_FIXTURE = 'firefly-client@AdobeOrg';
const ADOBE_SECRET_FIXTURE = 'fake-adobe-client-secret';

describe('vercel connector', () => {
  it('calls /v2/user with a bearer token and the configured teamId', async () => {
    const { fetchImpl, calls } = fakeFetch(() => Response.json({ user: { username: 'kian' } }));
    const connector = new VercelConnector();
    const result = await connector.execute('user.get', {}, ctx({ token: VERCEL_FIXTURE }, fetchImpl, { teamId: 'team_1' }));

    expect(calls).toHaveLength(1);
    const url = new URL(at(calls, 0).url);
    expect(url.origin + url.pathname).toBe('https://api.vercel.com/v2/user');
    expect(url.searchParams.get('teamId')).toBe('team_1');
    expect(at(calls, 0).headers.authorization).toBe(`Bearer ${VERCEL_FIXTURE}`);
    expect(result).toMatchObject({ user: { username: 'kian' } });
  });

  it('never returns environment-variable values from project.env.list', async () => {
    const { fetchImpl } = fakeFetch(() =>
      Response.json({
        envs: [{ key: 'DATABASE_URL', value: 'postgres://secret', target: ['production'], type: 'encrypted' }],
      }),
    );
    const connector = new VercelConnector();
    const result = await connector.execute('project.env.list', { project: 'app' }, ctx({ token: VERCEL_FIXTURE }, fetchImpl));
    expect(JSON.stringify(result)).not.toContain('postgres://secret');
    expect(result).toEqual({ envs: [{ key: 'DATABASE_URL', target: ['production'], type: 'encrypted' }] });
  });

  it('maps a provider 403 to a ConnectError carrying that status', async () => {
    const { fetchImpl } = fakeFetch(() => Response.json({ error: { message: 'forbidden' } }, { status: 403 }));
    const connector = new VercelConnector();
    await expect(connector.execute('projects.list', {}, ctx({ token: VERCEL_FIXTURE }, fetchImpl))).rejects.toMatchObject({
      status: 403,
      code: 'connector_error',
    });
  });
});

describe('render connector', () => {
  it('calls /v1/services with the bearer key and unwraps the {service} rows', async () => {
    const { fetchImpl, calls } = fakeFetch(() => Response.json([{ service: { id: 'srv-abc123', name: 'api' } }]));
    const connector = new RenderConnector();
    const result = await connector.execute('services.list', { limit: 25 }, ctx({ token: RENDER_FIXTURE }, fetchImpl));

    const url = new URL(at(calls, 0).url);
    expect(url.origin + url.pathname).toBe('https://api.render.com/v1/services');
    expect(url.searchParams.get('limit')).toBe('25');
    expect(at(calls, 0).headers.authorization).toBe(`Bearer ${RENDER_FIXTURE}`);
    expect(result).toEqual({ services: [{ id: 'srv-abc123', name: 'api' }] });
  });

  it('rejects a service id that is not a real Render id before any request', async () => {
    const { fetchImpl, calls } = fakeFetch(() => Response.json({}));
    const connector = new RenderConnector();
    await expect(
      connector.execute('service.get', { service_id: '../owners' }, ctx({ token: RENDER_FIXTURE }, fetchImpl)),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    expect(calls).toHaveLength(0);
  });
});

describe('adobe firefly connector', () => {
  it('exchanges client credentials at IMS with a urlencoded body and no secret in the URL', async () => {
    const { fetchImpl, calls } = fakeFetch((request) => {
      if (request.url.startsWith('https://ims-na1.adobelogin.com/')) {
        return Response.json({ access_token: 'ims-token', expires_in: 86_399, token_type: 'bearer' });
      }
      return Response.json({ outputs: [{ seed: 1 }] }, { status: 202 });
    });
    const connector = new AdobeFireflyConnector();
    const auth = await connector.authenticate(ctx({ client_id: ADOBE_ID_FIXTURE, client_secret: ADOBE_SECRET_FIXTURE }, fetchImpl));

    expect(auth.status).toBe('connected');
    expect(auth.credentials?.access_token).toBe('ims-token');
    const tokenCall = at(calls, 0);
    expect(tokenCall.method).toBe('POST');
    expect(tokenCall.url).toBe('https://ims-na1.adobelogin.com/ims/token/v3');
    expect(tokenCall.url).not.toContain(ADOBE_SECRET_FIXTURE);
    expect(tokenCall.headers['content-type']).toContain('application/x-www-form-urlencoded');
    const form = new URLSearchParams(tokenCall.bodyText);
    expect(form.get('grant_type')).toBe('client_credentials');
    expect(form.get('client_id')).toBe(ADOBE_ID_FIXTURE);
    expect(form.get('client_secret')).toBe(ADOBE_SECRET_FIXTURE);
  });

  it('calls Firefly with the stored token and x-api-key = client id', async () => {
    const { fetchImpl, calls } = fakeFetch(() => Response.json({ outputs: [{ seed: 1 }] }, { status: 202 }));
    const connector = new AdobeFireflyConnector();
    const result = await connector.execute(
      'images.generate',
      { prompt: 'a quiet harbour at dawn' },
      ctx(
        {
          client_id: ADOBE_ID_FIXTURE,
          client_secret: ADOBE_SECRET_FIXTURE,
          access_token: 'ims-token',
          token_expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        },
        fetchImpl,
      ),
    );

    const fireflyCall = at(calls, 0);
    expect(fireflyCall.url).toBe('https://firefly-api.adobe.io/v3/images/generate');
    expect(fireflyCall.headers.authorization).toBe('Bearer ims-token');
    expect(fireflyCall.headers['x-api-key']).toBe(ADOBE_ID_FIXTURE);
    expect(fireflyCall.body).toMatchObject({ prompt: 'a quiet harbour at dawn' });
    expect(result).toEqual({ outputs: [{ seed: 1 }] });
  });
});

describe('telegram bot connector', () => {
  it('calls /bot<token>/getMe and returns only the bot identity', async () => {
    const { fetchImpl, calls } = fakeFetch(() => Response.json({ ok: true, result: { id: 42, username: 'storm_bot' } }));
    const connector = new TelegramBotConnector();
    const test = await connector.testConnection(ctx({ token: BOT_FIXTURE }, fetchImpl));

    expect(test.ok).toBe(true);
    expect(test.message).toContain('@storm_bot');
    expect(at(calls, 0).url).toBe(`https://api.telegram.org/bot${BOT_FIXTURE}/getMe`);
    expect(at(calls, 0).method).toBe('POST');
  });

  it('never lets the token reach an error message, even when the provider echoes it', async () => {
    const { fetchImpl } = fakeFetch(() =>
      Response.json({ ok: false, error_code: 401, description: `Unauthorized: token ${BOT_FIXTURE} rejected` }, { status: 401 }),
    );
    const connector = new TelegramBotConnector();
    const error = await connector
      .execute('message.send', { chat_id: '1', text: 'hi' }, ctx({ token: BOT_FIXTURE }, fetchImpl))
      .catch((caught: unknown) => caught as ConnectError);
    expect(error).toBeInstanceOf(ConnectError);
    expect((error as ConnectError).status).toBe(401);
    expect((error as ConnectError).message).not.toContain(BOT_FIXTURE.split(':')[1]);
    expect((error as ConnectError).message).toContain('[redacted]');
  });
});

describe('telegram mtproto connector', () => {
  it('fails loudly when the worker has no bridge module runner', async () => {
    const { fetchImpl, calls } = fakeFetch(() => Response.json({}));
    const connector = new TelegramMtprotoConnector();
    await expect(connector.execute('dialogs.list', {}, ctx({}, fetchImpl))).rejects.toMatchObject({
      code: 'connector_error',
      status: 503,
    });
    expect(calls).toHaveLength(0);
  });

  it('routes login through the bridge telegram engine and never through the network', async () => {
    const { fetchImpl, calls } = fakeFetch(() => Response.json({}));
    const seen: Array<{ engine: string; op: string; args: Record<string, unknown> }> = [];
    const context: ConnectorContext = {
      ...ctx({}, fetchImpl, { session: 'work' }),
      module: async (engine, op, args) => {
        seen.push({ engine, op, args });
        return { phone_code_hash: 'hash_1', authorized: false };
      },
    };
    const connector = new TelegramMtprotoConnector();
    const result = await connector.execute('session.login_start', { phone: '+15551234567' }, context);

    expect(seen).toEqual([{ engine: 'telegram', op: 'login.start', args: { session_name: 'work', phone: '+15551234567' } }]);
    expect(calls).toHaveLength(0);
    expect(result).toEqual({ phone_code_hash: 'hash_1', authorized: false });
  });

  it('rejects a config session name that could escape the session folder', async () => {
    const connector = new TelegramMtprotoConnector();
    await expect(
      connector.execute('session.status', {}, {
        ...ctx({}, fetch, { session: '../../etc' }),
        module: async () => ({}),
      }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
  });
});
