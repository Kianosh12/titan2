/**
 * `api_tuning` through the existing Tool Registry + Shared Gateway (Phase B).
 * Real SQLite behind a D1-shaped adapter; no second engine and no second path.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { apiTuningRunner } from '../src/api-tuning';
import { runThroughGateway, type GatewayContext } from '../src/tools/gateway';
import { TOOL_REGISTRY, listTools } from '../src/tools/registry';
import type { Env } from '../src/chat';

const schema = readFileSync(fileURLToPath(new URL('../d1/schema.sql', import.meta.url).href), 'utf8');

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

function setup() {
  const sqlite = new Database(':memory:');
  sqlite.exec(schema);
  sqlite
    .prepare(
      "INSERT INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, enabled) VALUES ('openrouter', 'x/y', 'X', 1, 1, 1)",
    )
    .run();
  const db = d1(sqlite);
  return { sqlite, db };
}

const call = (args: Record<string, unknown>, ctx: Partial<GatewayContext>) => {
  const context = { agentId: 'backend_engineer', ...ctx } as unknown as GatewayContext;
  return runThroughGateway({ call_id: 'c1', tool_id: 'api_tuning', agent_id: 'backend_engineer', arguments: args }, context);
};

describe('api_tuning is registered in the existing Tool Registry', () => {
  it('is discoverable, approval-gated, and lists the three real ops', () => {
    const tool = TOOL_REGISTRY.api_tuning;
    expect(tool).toBeDefined();
    if (!tool) throw new Error('api_tuning must be registered');
    expect(tool.permission).toBe('approval');
    expect(tool.parameters.op?.enum).toEqual(['provider_health', 'key_status', 'tune_model']);
    expect(listTools().some((t) => t.id === 'api_tuning')).toBe(true);
  });

  it('keeps every pre-existing tool intact', () => {
    const ids = listTools().map((t) => t.id);
    const preExisting = [
      'now', 'sha256', 'web_fetch', 'kv_get', 'kv_put', 'list_files', 'read_file', 'write_file',
      'edit_file', 'delete_file', 'create_directory', 'move_file', 'terminal_exec', 'test_run',
      'browser_navigate', 'browser_screenshot', 'api_tuning',
    ];
    for (const id of preExisting) {
      expect(ids).toContain(id);
    }
    // 17 original tools + 4 Storm Connect agent tools (Phase 3 discover,
    // execute, Phase 5 connect_request, Phase 7 connect_methods) + 3 Storm
    // Runtime tools + the 3 Agent Pro verification tools (browser_eval, and the
    // preview pair dev_server_start/dev_server_status) + tool discovery's
    // tool_search + 5 shared-workspace tools (search_files, stat_file,
    // preview_file, copy_file, apply_patch) -> 28 + 5 = 33.
    expect(ids).toHaveLength(33);
    for (const id of ['connect_discover', 'connect_methods', 'connect_execute', 'connect_request', 'runtime_info', 'runtime_exec', 'runtime_processes', 'browser_eval', 'dev_server_start', 'dev_server_status']) {
      expect(ids).toContain(id);
    }
  });
});

describe('api_tuning through the shared gateway', () => {
  it('is denied without the explicit approval that already gates sensitive tools', async () => {
    const { db } = setup();
    const { record } = await call({ op: 'tune_model', args: { model_id: '1', enabled: false } }, {
      allowSensitive: false,
      apiTuning: apiTuningRunner(db, {} as Env),
    });
    expect(record.status).toBe('permission_denied');
  });

  it('fails loudly (never fake) when the engine is not wired into this context', async () => {
    const { record } = await call({ op: 'key_status' }, { allowSensitive: true });
    expect(record.status).toBe('error');
    expect(record.error).toMatch(/not available in this environment/);
  });

  it('runs a real op against D1 and the row actually changes', async () => {
    const { sqlite, db } = setup();
    const before = sqlite.prepare('SELECT enabled FROM models WHERE id = 1').get() as { enabled: number };
    expect(before.enabled).toBe(1);

    const { record } = await call({ op: 'tune_model', args: { model_id: '1', enabled: false } }, {
      allowSensitive: true,
      apiTuning: apiTuningRunner(db, {} as Env),
    });
    expect(record.status).toBe('ok');
    expect(record.output).toMatchObject({ engine: 'api_tuning', op: 'tune_model' });
    const after = sqlite.prepare('SELECT enabled FROM models WHERE id = 1').get() as { enabled: number };
    expect(after.enabled).toBe(0);
  });

  it('surfaces the engine error for an unknown model instead of reporting success', async () => {
    const { db } = setup();
    const { record } = await call({ op: 'tune_model', args: { model_id: '999', enabled: true } }, {
      allowSensitive: true,
      apiTuning: apiTuningRunner(db, {} as Env),
    });
    expect(record.status).toBe('error');
    expect(record.error).toMatch(/not found/);
  });
});
