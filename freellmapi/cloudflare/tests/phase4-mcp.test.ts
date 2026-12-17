/**
 * Storm Connect — Phase 4B acceptance tests (MCP adapter).
 *
 * A real Node HTTP server speaks JSON-RPC (JSON and SSE answers); the adapter
 * goes through a real SQLite-backed ConnectionStore, ConnectionManager, gateway
 * and execution ledger. Nothing is stubbed except the bridge, which MCP does
 * not need (it is the transport that must NOT run in the Worker: stdio).
 */
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConnectorRegistry } from '../src/connect/registry';
import { ConnectionStore } from '../src/connect/store';
import { ConnectionManager } from '../src/connect/connection-manager';
import { ConnectGateway } from '../src/connect/gateway';
import { McpConnector } from '../src/connect/connectors/mcp';
import { ExecutionLedger, UniversalActionExecutor, type LedgerDb } from '../src/connect/executor';
import { VerificationLog, type VerificationDb } from '../src/connect/verification';
import { ConnectError } from '../src/connect/contracts';

const migrations = ['0004_storm_connect.sql', '0006_connect_lifecycle_capabilities.sql', '0007_connect_execution_intelligence.sql'].map(
  (file) => readFileSync(fileURLToPath(new URL(`../d1/migrations/${file}`, import.meta.url).href), 'utf8'),
);
const KEY = 'cd'.repeat(32);

function d1(db: Database.Database): D1Database {
  return {
    prepare(sql: string) {
      const positional = sql.replace(/\?\d+/g, '?');
      let params: unknown[] = [];
      const stmt = {
        bind: (...args: unknown[]) => {
          params = args;
          return stmt;
        },
        first: async () => db.prepare(positional).get(...(params as never[])) ?? null,
        run: async () => ({ meta: { changes: db.prepare(positional).run(...(params as never[])).changes } }),
        all: async () => ({ results: db.prepare(positional).all(...(params as never[])) }),
      };
      return stmt;
    },
  } as unknown as D1Database;
}

function stack() {
  const db = new Database(':memory:');
  for (const sql of migrations) db.exec(sql);
  const adapter = d1(db);
  const store = new ConnectionStore(adapter);
  const registry = new ConnectorRegistry();
  registry.register(new McpConnector());
  const manager = new ConnectionManager({ store, registry, encryptionKey: KEY });
  const gateway = new ConnectGateway(manager, store);
  const ledger = new ExecutionLedger(adapter as unknown as LedgerDb);
  const verification = new VerificationLog(adapter as unknown as VerificationDb);
  const executor = new UniversalActionExecutor({
    gateway,
    manager,
    ledger,
    verification,
    sleep: async () => undefined,
    refresh: async () => undefined,
  });
  return { db, store, manager, gateway, executor, ledger };
}

const TOOLS = [
  {
    name: 'echo',
    description: 'Echo a message back',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  },
  { name: 'ping', description: 'Liveness probe', inputSchema: { type: 'object', properties: {} } },
];

let server: Server;
let base = '';
let sse = false;

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      const msg = JSON.parse(raw || '{}') as { id?: number; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } };
      const answer = (body: unknown) => {
        if (sse) {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 'sess-1' });
          res.end(`event: message\ndata: ${JSON.stringify(body)}\n\n`);
        } else {
          res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-1' });
          res.end(JSON.stringify(body));
        }
      };
      if (msg.method !== 'initialize' && req.headers['mcp-session-id'] !== 'sess-1') {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'missing session' }));
        return;
      }
      if (msg.method === 'initialize') {
        answer({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } } });
        return;
      }
      if (msg.method === 'notifications/initialized') {
        res.writeHead(202);
        res.end();
        return;
      }
      if (msg.method === 'tools/list') {
        answer({ jsonrpc: '2.0', id: msg.id, result: { tools: TOOLS } });
        return;
      }
      if (msg.method === 'tools/call') {
        if (msg.params?.name === 'ping') {
          answer({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'pong' }] } });
          return;
        }
        if (msg.params?.name === 'echo') {
          answer({
            jsonrpc: '2.0',
            id: msg.id,
            result: { structuredContent: { echo: msg.params?.arguments?.text ?? null } },
          });
          return;
        }
        answer({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'unknown tool' } });
        return;
      }
      answer({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not found' } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  base = typeof address === 'object' && address ? `http://127.0.0.1:${address.port}` : '';
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

let createdCount = 0;
async function connection(manager: ConnectionManager, overrides: Record<string, unknown> = {}) {
  createdCount += 1;
  return manager.create({
    ownerId: 'owner-1',
    connectorId: 'mcp',
    name: `Fixture MCP ${createdCount}`,
    config: { server_url: `${base}/mcp`, development_loopback: true, ...overrides },
    credentials: { token: 'mcp-test-token' },
  });
}

describe('Phase 4B — MCP adapter', () => {
  it('validates the connection by really listing tools over JSON-RPC', async () => {
    sse = false;
    const { manager, store } = stack();
    const created = await connection(manager);
    const validated = await manager.validate('owner-1', created.id);
    expect(validated.status).toBe('connected');
    expect(validated.last_error).toBeNull();
    const audit = await store.listAudit('owner-1', created.id);
    expect(JSON.stringify(audit[0]?.detail ?? {})).toContain('2 MCP tools');
  });

  it('discovers tools and calls one through the gateway, recording history', async () => {
    sse = false;
    const { manager, gateway, executor, ledger } = stack();
    const created = await connection(manager);
    const id = created.id;
    await manager.validate('owner-1', id);

    const listed = await gateway.execute({
      ownerId: 'owner-1',
      connectionId: id,
      capability: 'tools.list',
      actor: { kind: 'user', id: 'owner-1' },
    });
    expect((listed.data as { tools: unknown[] }).tools.map((t) => (t as { name: string }).name)).toEqual(['echo', 'ping']);

    const called = await executor.execute({
      ownerId: 'owner-1',
      connectionId: id,
      capability: 'tools.call',
      args: { tool: 'echo', arguments: { text: 'hello' } },
      agentId: 'user:owner-1',
    });
    expect(called.ok).toBe(true);
    expect((called.data as { structured: { echo: string } }).structured.echo).toBe('hello');

    const last = await ledger.lastFor('owner-1', id, 'tools.call');
    expect(last?.status).toBe('ok');
  });

  it('reads SSE-framed answers from the same endpoint', async () => {
    sse = true;
    try {
      const { manager } = stack();
      const created = await connection(manager);
      const validated = await manager.validate('owner-1', created.id);
      expect(validated.status).toBe('connected');
    } finally {
      sse = false;
    }
  });

  it('maps a JSON-RPC error and refuses stdio explicitly', async () => {
    sse = false;
    const { manager, gateway } = stack();
    const created = await connection(manager);
    await manager.validate('owner-1', created.id);
    await expect(
      gateway.execute({
        ownerId: 'owner-1',
        connectionId: created.id,
        capability: 'tools.call',
        args: { tool: 'nope', arguments: {} },
        actor: { kind: 'user', id: 'owner-1' },
      }),
    ).rejects.toBeInstanceOf(ConnectError);

    // stdio is refused at creation time: an MCP stdio server is a bridge process.
    await expect(connection(manager, { transport: 'stdio', server_url: 'http://example.com/mcp' })).rejects.toThrow(/stdio/);
  });
});
