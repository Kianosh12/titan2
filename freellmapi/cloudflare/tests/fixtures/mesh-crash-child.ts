/**
 * Consumer A for the genuine crash test (defect E).
 *
 * A standalone OS process — a plain module, no test framework — so the process
 * the parent spawns is the process that dies. It claims one delivery through
 * the production `MeshHost`, records that the handler started (durable effect
 * row, marker file, one line on stdout), and SIGKILLs itself before the
 * delivery can be acknowledged. No exception is thrown, no cleanup runs, the
 * lease stays.
 *
 * The parent (`tests/neuromesh-mesh-crash.test.ts`) runs it with
 * `node node_modules/vite-node/vite-node.mjs tests/fixtures/mesh-crash-child.ts`
 * and observes that process's exit status directly.
 */
import { writeFileSync, writeSync } from 'node:fs';
import { SqliteD1 } from './d1-sqlite.js';
import { MeshHost } from '../../src/neuromesh/mesh-host.js';

const NODES = [
  {
    node_id: 'brn_team_backend',
    node_type: 'team' as const,
    team: 'backend',
    domain: 'backend',
    capabilities: [{ capability_id: 'evidence_exchange', actions: ['provide'] }],
    model_route: 'freepi:particle',
  },
  {
    node_id: 'brn_team_frontend',
    node_type: 'team' as const,
    team: 'frontend',
    domain: 'frontend',
    capabilities: [{ capability_id: 'evidence_exchange', actions: ['provide'] }],
    model_route: 'freepi:particle',
  },
];

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

async function main(): Promise<void> {
  const db = new SqliteD1(required('MESH_CRASH_DB'));
  const marker = required('MESH_CRASH_MARKER');
  const mesh = new MeshHost({
    db: db as unknown as D1Database,
    mission_id: required('MESH_CRASH_MISSION'),
    nodes: NODES,
    now: () => process.env.MESH_CRASH_NOW ?? new Date().toISOString(),
  });

  const handled = await mesh.deliver('brn_team_frontend', async (message) => {
    db.db.prepare('INSERT OR IGNORE INTO crash_effects (message_id, runs) VALUES (?, 1)').run(message.message_id);
    writeFileSync(marker, `${process.pid} ${message.message_id}\n`);
    writeSync(1, `handler reached pid=${process.pid} message=${message.message_id}\n`);
    process.kill(process.pid, 'SIGKILL');
    return { ok: true };
  });

  // Reached only if SIGKILL did not fire; the parent reads this as a failure.
  writeSync(2, `consumer A survived the handler and acknowledged: ${JSON.stringify(handled)}\n`);
  process.exit(1);
}

main().catch((error: unknown) => {
  const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
  writeSync(2, `consumer A failed before the crash point: ${detail}\n`);
  process.exit(1);
});
