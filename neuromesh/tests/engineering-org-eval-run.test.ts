import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { regradeResultFile, runDriver, type DriverMode } from '../src/engineering-org/evaluation/driver.js';
import { nodeDriverFs } from './node-fs-port.js';

/**
 * The real run. Opt-in on purpose: it calls a provider and its results depend on
 * the model named in ORG_EVAL_MODEL, so it must never fire in a plain `npm test`.
 *
 *   ORG_EVAL=1 ORG_EVAL_MODE=pilot ORG_EVAL_MODEL=... npx vitest run tests/engineering-org-eval-run.test.ts
 *   ORG_EVAL=1 ORG_EVAL_MODE=regrade ORG_EVAL_INPUT=evals/engineering-org/results/<file>.json npx vitest run ...
 *
 * Without a provider key the driver still runs and records NOT EXECUTED — that is
 * a valid outcome and the assertions accept it.
 */
const enabled = process.env['ORG_EVAL'] === '1';
const mode = (process.env['ORG_EVAL_MODE'] ?? 'pilot') as DriverMode | 'regrade';
const root = process.cwd();

describe.skipIf(!enabled)('engineering organization evaluation (real provider)', () => {
  it.skipIf(mode === 'regrade')(
    'runs the requested mode and writes artifacts',
    async () => {
      const rolesEnv = process.env['ORG_EVAL_ROLES'];
      const baseUrl = process.env['ORG_EVAL_BASE_URL'];
      const provider = (process.env['ORG_EVAL_PROVIDER'] ?? (baseUrl ? 'freepi' : undefined)) as
        | 'openrouter'
        | 'freepi'
        | undefined;
      const result = await runDriver({
        fs: nodeDriverFs,
        mode: mode as DriverMode,
        model: process.env['ORG_EVAL_MODEL'] ?? 'openai/gpt-oss-120b',
        apiKey: process.env['ORG_EVAL_API_KEY'] ?? process.env['OPENROUTER_API_KEY'] ?? null,
        ...(baseUrl ? { baseUrl } : {}),
        ...(provider ? { provider } : {}),
        ...(process.env['ORG_EVAL_SCENARIO_OFFSET']
          ? { scenarioOffset: Number(process.env['ORG_EVAL_SCENARIO_OFFSET']) }
          : {}),
        outDir: join(root, 'evals', 'engineering-org'),
        concurrency: Number(process.env['ORG_EVAL_CONCURRENCY'] ?? '6'),
        maxCalls: Number(process.env['ORG_EVAL_MAX_CALLS'] ?? '100000'),
        reportPath: join(root, 'research', 'engineering-org-phase2-evaluation.md'),
        roles: rolesEnv ? (rolesEnv.split(',') as ('lead' | 'builder' | 'verifier')[]) : undefined,
        log: (line) => console.log(line),
      });
      expect(existsSync(result.reportPath)).toBe(true);
      expect(existsSync(result.resultPath)).toBe(true);
      expect(result.metadata.scenario_count).toBeGreaterThan(0);
      for (const evaluation of result.evaluations) {
        if (evaluation.execution !== 'executed') expect(evaluation.total).toBeNull();
      }
    },
    3_600_000,
  );

  it.skipIf(mode !== 'regrade')(
    're-grades a stored run from its transcripts without calling a provider',
    async () => {
      const input = process.env['ORG_EVAL_INPUT'];
      expect(input).toBeTruthy();
      const result = regradeResultFile(
        nodeDriverFs,
        join(root, input ?? ''),
        join(root, 'evals', 'engineering-org'),
        join(root, 'research', 'engineering-org-phase2-evaluation.md'),
      );
      expect(existsSync(result.resultPath)).toBe(true);
      expect(result.evaluations).toBeGreaterThan(0);
    },
    600_000,
  );
});
