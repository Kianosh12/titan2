/**
 * Phase 7 — universal connection discovery.
 *
 * The agent must learn *which service* the user means, then *which connection
 * methods really exist* for it — implemented in this codebase, runnable in this
 * environment — and hand the choice to the user. Nothing here may invent a
 * method, pick one on the user's behalf, or put a credential in a payload.
 */
import { describe, expect, it } from 'vitest';

import '../src/connect/connectors';
import { handleConnectRoute } from '../src/connect/api';
import { connectorRegistry } from '../src/connect/registry';
import { registerServiceAliases, resolveConnectionIntent } from '../src/connect/intent';
import { discoverConnectionMethods, selectConnectionMethod, registerMethodProvider } from '../src/connect/methods';
import { ConnectError } from '../src/connect/contracts';
import type { Env } from '../src/chat';

const KEY = 'fixture-inference-key';

function env(): Env {
  return { UNIFIED_API_KEY: KEY, DB: {} as never } as unknown as Env;
}

let seq = 0;
function req(path: string, init: RequestInit = {}): Request {
  seq += 1;
  return new Request(`https://worker.test/v1/connect${path}`, {
    ...init,
    headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json', 'x-storm-request-id': `req-${seq}`, ...(init.headers ?? {}) },
  });
}

async function call(path: string, body?: unknown): Promise<Response> {
  const request = req(path, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) });
  return handleConnectRoute(request, env(), new URL(request.url));
}

describe('Phase 7 — connection intent', () => {
  it('resolves a Persian sentence to the registered connector', () => {
    const result = resolveConnectionIntent({ query: 'اکانت GitHub من را متصل کن', run_id: 'run-7' }, connectorRegistry);
    expect(result.status).toBe('resolved');
    if (result.status !== 'resolved') return;
    expect(result.intent.connector_id).toBe('github');
    expect(result.intent.run_id).toBe('run-7');
    expect(result.intent.intent_id).toContain('run-7');
    expect(result.needs_clarification).toBe(false);
  });

  it('classifies connect intent: setup for "connect my account", use for an existing connection, manage for status', () => {
    const setup = resolveConnectionIntent({ query: 'اکانت GitHub من را متصل کن' }, connectorRegistry);
    const use = resolveConnectionIntent({ query: 'با اتصال GitHub موجود ریپو بساز' }, connectorRegistry);
    const manage = resolveConnectionIntent({ query: 'وضعیت اتصال GitHub من را بررسی کن' }, connectorRegistry);
    for (const r of [setup, use, manage]) expect(r.status).toBe('resolved');
    if (setup.status !== 'resolved' || use.status !== 'resolved' || manage.status !== 'resolved') return;
    expect(setup.intent.kind).toBe('connect_setup');
    expect(use.intent.kind).toBe('connect_use');
    expect(manage.intent.kind).toBe('connect_manage');
  });

  it('resolves "سرور من" to the SSH connector without guessing a method', () => {
    const result = resolveConnectionIntent({ query: 'به سرور من وصل شو' }, connectorRegistry);
    expect(result.status).toBe('resolved');
    if (result.status !== 'resolved') return;
    expect(result.intent.connector_id).toBe('ssh');
  });

  it('separates Telegram bot, Telegram personal (MTProto) and TeleBotHost for natural wording', () => {
    for (const [query, id] of [
      ['وضعیت ربات تلگرام', 'telegram-bot'],
      ['حساب تلگرام شخصی MTProto', 'telegram-mtproto'],
      ['وضعیت TeleBotHost', 'telebothost'],
    ] as const) {
      const result = resolveConnectionIntent({ query }, connectorRegistry);
      expect(result.status, query).toBe('resolved');
      if (result.status !== 'resolved') continue;
      expect(result.intent.connector_id, query).toBe(id);
    }
  });

  it('asks exactly one clarifying question for an unknown service', () => {
    const result = resolveConnectionIntent({ query: 'این سرویس را به Agent اضافه کن' }, connectorRegistry);
    expect(result.status).toBe('unknown');
    expect(result.needs_clarification).toBe(true);
    if (result.needs_clarification) {
      expect(result.question.length).toBeGreaterThan(0);
      expect(result.question.split('؟').length).toBe(2);
    }
  });

  it('treats a genuine tie as ambiguous instead of picking one', () => {
    registerServiceAliases('alpha-service', ['alpha']);
    registerServiceAliases('alpha-tool', ['alpha']);
    const registry = {
      list: () => [
        { id: 'alpha-service', label: 'Alpha Service', description: '', auth: 'api_token', capabilities: [], supports: {} },
        { id: 'alpha-tool', label: 'Alpha Tool', description: '', auth: 'api_token', capabilities: [], supports: {} },
      ],
      get: () => null,
    };
    const result = resolveConnectionIntent({ query: 'connect alpha please' }, registry as never);
    expect(result.status).toBe('ambiguous');
    expect(result.candidates.map((c) => c.connector_id).sort()).toEqual(['alpha-service', 'alpha-tool']);
  });
});

describe('Phase 7 — method discovery', () => {
  it('lists GitHub methods honestly: token ready, OAuth not implemented', () => {
    const discovery = discoverConnectionMethods({ query: 'GitHub' }, connectorRegistry, { has_module_runner: false });
    expect(discovery.connector_id).toBe('github');
    const token = discovery.methods.find((m) => m.id === 'api_token')!;
    const oauth = discovery.methods.find((m) => m.id === 'oauth2')!;
    expect(token.implemented).toBe(true);
    expect(token.runnable_now).toBe(true);
    expect(token.recommended).toBe(true);
    expect(discovery.recommended_method).toBe('api_token');
    expect(oauth.implemented).toBe(false);
    expect(oauth.unavailable_reason).toMatch(/oauth_not_implemented/);
    expect(oauth.requires_provider_setup).toBe(true);
  });

  it('reports SSH runnable only when a bridge module runner exists', () => {
    const without = discoverConnectionMethods({ query: 'server' }, connectorRegistry, { has_module_runner: false });
    const withRunner = discoverConnectionMethods({ query: 'server' }, connectorRegistry, { has_module_runner: true });
    const sshWithout = without.methods.find((m) => m.id === 'ssh')!;
    const sshWith = withRunner.methods.find((m) => m.id === 'ssh')!;
    expect(sshWithout.implemented).toBe(true);
    expect(sshWithout.runnable_now).toBe(false);
    expect(sshWith.runnable_now).toBe(true);
    expect(sshWith.recommended).toBe(true);
  });

  it('discovers a method for every built-in service without a service-specific panel', () => {
    for (const [query, id] of [
      ['GitHub', 'github'],
      ['Cloudflare', 'cloudflare'],
      ['TeleBotHost', 'telebothost'],
      ['generic REST API', 'http'],
      ['MCP server', 'mcp'],
      ['ssh', 'ssh'],
    ] as const) {
      const discovery = discoverConnectionMethods({ query }, connectorRegistry, { has_module_runner: true });
      expect(discovery.connector_id, query).toBe(id);
      expect(discovery.methods.length, query).toBeGreaterThan(0);
      expect(discovery.methods.some((m) => m.implemented && m.unavailable_reason === null), query).toBe(true);
    }
  });

  it('never carries a credential value, only field names', () => {
    const discovery = discoverConnectionMethods({ query: 'GitHub' }, connectorRegistry);
    const serialized = JSON.stringify(discovery);
    expect(serialized).not.toMatch(/token"\s*:\s*"[^"]{8,}/);
    for (const method of discovery.methods) {
      for (const field of method.credential_fields) expect(serialized).not.toContain(`"${field}":"`);
    }
  });

  it('refuses to select an unimplemented method and names the limitation', () => {
    const discovery = discoverConnectionMethods({ query: 'GitHub' }, connectorRegistry);
    expect(() => selectConnectionMethod(discovery, 'oauth2')).toThrow(ConnectError);
    try {
      selectConnectionMethod(discovery, 'oauth2');
    } catch (error) {
      expect((error as ConnectError).code).toBe('method_not_supported');
      expect((error as ConnectError).message).toMatch(/oauth_not_implemented/);
    }
    expect(selectConnectionMethod(discovery, 'api_token').id).toBe('api_token');
  });

  it('lets a new service register its own method provider without touching the core', () => {
    // A service-specific provider plugin, registered for an unrelated connector
    // so the shared GitHub provider is untouched for later tests.
    registerMethodProvider('mcp', (ctx) => {
      const base = ctx.connector.capabilities.map((c) => c.id);
      return [
        {
          id: 'oauth2',
          label: 'OAuth App',
          description: 'custom provider',
          implemented: true,
          runnable_now: true,
          requires_credential: true,
          requires_provider_setup: true,
          prerequisites: ['OAuth App'],
          credential_fields: ['access_token'],
          capabilities: base,
          limitations: [],
          requires_user_action: true,
          security: 'high',
          score: 0,
          recommended: false,
          unavailable_reason: null,
        },
      ];
    });
    const discovery = discoverConnectionMethods({ query: 'MCP server' }, connectorRegistry);
    expect(discovery.connector_id).toBe('mcp');
    expect(discovery.methods.map((m) => m.id)).toEqual(['oauth2']);
    expect(discovery.recommended_method).toBe('oauth2');
  });
});

describe('Phase 7 — discovery over HTTP', () => {
  it('returns methods for a service request and a clarifying question when unsure', async () => {
    const ok = await call('/discovery', { query: 'GitHub', user_goal: 'خواندن مخزن‌ها', run_id: 'run-9' });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { object: string; connector_id: string; methods: unknown[]; recommended_method: string };
    expect(body.object).toBe('connection_discovery');
    expect(body.connector_id).toBe('github');
    expect(body.methods.length).toBeGreaterThan(1);
    expect(body.recommended_method).toBe('api_token');

    const unsure = await call('/discovery', { query: 'این سرویس را اضافه کن' });
    const unsureBody = (await unsure.json()) as { needs_clarification: boolean; question: string };
    expect(unsureBody.needs_clarification).toBe(true);
    expect(unsureBody.question.length).toBeGreaterThan(0);
  });

  it('validates the selection server-side: ready method 200, unimplemented 409', async () => {
    // A request id is now required to *tie* the choice to a request; without
    // one the server still validates the method (the HTTP contract test for a
    // real request id lives in phase4-connection-method-persistence).
    const ready = await call('/discovery/select', { service: 'GitHub', method: 'api_token' });
    expect(ready.status).toBe(200);
    const readyBody = (await ready.json()) as { method: string; credential_fields: string[]; authorization: { method: string } };
    expect(readyBody.method).toBe('api_token');
    expect(readyBody.credential_fields).toEqual(['token']);
    expect(readyBody.authorization.method).toBe('api_token');

    const refused = await call('/discovery/select', { service: 'GitHub', method: 'oauth2' });
    expect(refused.status).toBe(409);
    const refusedBody = (await refused.json()) as { error?: { code: string }; code?: string };
    const code = refusedBody.error?.code ?? refusedBody.code;
    expect(code).toBe('method_not_supported');
  });

  it('requires the inference key like every other connect route', async () => {
    const unauth = new Request('https://worker.test/v1/connect/discovery', {
      method: 'POST',
      body: JSON.stringify({ query: 'GitHub' }),
      headers: { 'content-type': 'application/json' },
    });
    const denied = await handleConnectRoute(unauth, env(), new URL(unauth.url));
    expect(denied.status).toBe(401);
  });
});
