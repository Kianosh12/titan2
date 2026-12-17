/**
 * Fault injection harness (test-only) — contract, adversarial and
 * production-isolation tests for Stage 3 operational validation.
 *
 * The isolation claims are proven here, not assumed: no production module
 * imports the harness, no production HTTP route or request-schema field can
 * activate a fault, and `TeamRunOptions` has no fault switch at compile time.
 */
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  createFaultInjectionHarness,
  FAULT_MARKER_PREFIX,
} from './helpers/fault-injection-harness';
import { scriptedInnerCaller } from './helpers/adaptive-fixtures';
import { LIVE_TRANSPORT_MARKER } from './helpers/live-freepi-transport';
import { SpecialistCallError, type SpecialistCaller, type TeamRunOptions } from '../src/agent-core/team-orchestrator';
import type { TaskResult } from '../src/agent-core/contracts';
import { AdaptiveExecutionRun } from '../src/agent-core/adaptive-execution';
import { defaultProfiles } from '../src/agent-core/personas';
import { planFor, registries } from './helpers/adaptive-fixtures';

const profile = defaultProfiles()[0]!;

function callOpts(over: { tools?: unknown[] } = {}) {
  return {
    profile,
    system: 'system prompt',
    user: 'user prompt',
    tools: (over.tools ?? []) as never,
    requestedModel: null,
    maxToolCalls: 4,
  };
}

function taskTurn(caller: SpecialistCaller): Promise<unknown> {
  return caller.call(callOpts({ tools: [{}] }));
}

function proseTurn(caller: SpecialistCaller): Promise<unknown> {
  return caller.call(callOpts());
}

function walkTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walkTs(full));
    else if (full.endsWith('.ts') && !full.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

const srcDir = fileURLToPath(new URL('../src', import.meta.url).href);

describe('fault injection harness (test-only seam)', () => {
  it('fails the first task turn deterministically, then delegates the recovery turn to the inner caller', async () => {
    const inner = scriptedInnerCaller();
    const session = createFaultInjectionHarness(inner.caller, { failTurns: 1, errorKind: 'provider_error' });
    try {
      await expect(taskTurn(session.caller)).rejects.toMatchObject({
        kind: 'provider_error',
        message: expect.stringContaining('injected transient provider error'),
      });

      // The very next task turn — the recovery attempt — reaches the real
      // inner caller unchanged.
      const recovery = (await taskTurn(session.caller)) as { content: string };
      expect(recovery.content).toContain('inner turn');
      expect(inner.delegatedCount()).toBe(1);

      const marker = session.readMarker();
      expect(marker?.faults).toEqual([1]);
      expect(marker?.task_turns).toBe(2);
    } finally {
      session.dispose();
    }
  });

  it('never fails reviewer or prose turns and does not spend the fault budget', async () => {
    const inner = scriptedInnerCaller();
    const session = createFaultInjectionHarness(inner.caller, { failTurns: 1 });
    try {
      for (let i = 0; i < 3; i += 1) {
        // The scripted inner caller answers a prose turn with its reviewer
        // verdict; the point here is that the harness never intercepts it.
        const result = (await proseTurn(session.caller)) as { content: string };
        expect(JSON.parse(result.content)).toMatchObject({ verdict: 'approved' });
      }
      expect(inner.delegatedCount()).toBe(3);
      // No fault was ever injected: no marker was written and the state is clean.
      expect(session.readMarker()).toBeNull();
      expect(session.state()).toBe('clean');
    } finally {
      session.dispose();
    }
  });

  it('records injection only as test evidence and leaves no active fault state after dispose', async () => {
    const inner = scriptedInnerCaller();
    const session = createFaultInjectionHarness(inner.caller, { failTurns: 1 });
    await expect(taskTurn(session.caller)).rejects.toBeInstanceOf(SpecialistCallError);
    expect(session.state()).toBe('fault-injected');
    const marker = session.readMarker();
    expect(marker?.marker_id.startsWith(FAULT_MARKER_PREFIX)).toBe(true);
    expect(existsSync(session.markerPath)).toBe(true);

    session.dispose();
    expect(existsSync(session.markerPath)).toBe(false);
    expect(session.readMarker()).toBeNull();
    expect(session.state()).toBe('inactive');

    // A disposed session keeps no fault state: later turns still delegate cleanly.
    const result = (await taskTurn(session.caller)) as { content: string };
    expect(result.content).toContain('inner turn');
    expect(existsSync(session.markerPath)).toBe(false);
  });

  it('isolates sessions: one test harness never observes another one', async () => {
    const innerA = scriptedInnerCaller();
    const innerB = scriptedInnerCaller();
    const a = createFaultInjectionHarness(innerA.caller, { failTurns: 1 });
    const b = createFaultInjectionHarness(innerB.caller, { failTurns: 1 });
    try {
      await expect(taskTurn(a.caller)).rejects.toBeInstanceOf(SpecialistCallError);
      expect(b.readMarker()).toBeNull();
      expect(b.state()).toBe('clean');
      expect(a.markerId).not.toBe(b.markerId);
    } finally {
      a.dispose();
      b.dispose();
    }
  });
});

describe('production isolation of the harness', () => {
  it('no production module imports the harness or contains its marker', () => {
    const files = walkTs(srcDir);
    expect(files.length).toBeGreaterThan(50);
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      expect(content, `${file} must not reference the harness`).not.toContain('fault-injection-harness');
      expect(content, `${file} must not contain the marker prefix`).not.toContain(FAULT_MARKER_PREFIX);
    }
  });

  it('the live FreePi transport is test-only: absent from source and from the Worker bundle', async () => {
    for (const file of walkTs(srcDir)) {
      const content = readFileSync(file, 'utf8');
      expect(content, `${file} must not reference the live transport`).not.toContain('live-freepi-transport');
      expect(content, `${file} must not contain the live transport marker`).not.toContain(LIVE_TRANSPORT_MARKER);
    }
    const { build } = await import('esbuild');
    const result = await build({
      entryPoints: [fileURLToPath(new URL('../src/worker.ts', import.meta.url).href)],
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'neutral',
      target: 'es2022',
      external: ['cloudflare:workers', 'node:*'],
      logLevel: 'silent',
      metafile: true,
    });
    const code = result.outputFiles[0]!.text;
    const inputs = Object.keys(result.metafile.inputs);
    expect(code.length).toBeGreaterThan(500_000);
    // The whole production graph, not just the entry: no test module is reachable.
    expect(inputs.filter((p) => /(^|\/)tests\//.test(p))).toEqual([]);
    for (const needle of ['createFaultInjectionHarness', 'live-freepi-transport', LIVE_TRANSPORT_MARKER, FAULT_MARKER_PREFIX]) {
      expect(code, `production bundle must not contain ${needle}`).not.toContain(needle);
    }
  }, 60_000);

  it('no production HTTP route exposes a fault, injection or harness control', () => {
    const worker = readFileSync(fileURLToPath(new URL('../src/worker.ts', import.meta.url).href), 'utf8');
    const routes = [...worker.matchAll(/pathname === '([^']+)'/g)].map((m) => m[1]!);
    expect(routes.length).toBeGreaterThan(20);
    for (const route of routes) {
      expect(route.startsWith('/v1/') || route === '/health' || route === '/api/health' || route === '/api/keys' || route.startsWith('/ws'), route).toBe(true);
      expect(route).not.toMatch(/fault|inject|harness/i);
    }
  });

  it('no request-schema, chat or organization field can activate a fault', () => {
    for (const rel of [
      'src/worker.ts',
      'src/chat.ts',
      'src/agent-core/contracts.ts',
      'src/agent-core/team-orchestrator.ts',
      'src/neuromesh/organization.ts',
      'src/neuromesh/runner.ts',
    ]) {
      const content = readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url).href), 'utf8');
      expect(content, rel).not.toMatch(/\bfaults?\b/i);
    }
  });

  it('TeamRunOptions exposes no fault-injection switch (compile-time)', () => {
    const opts = { db: null, env: {}, request: 'x', requestedModel: null } as unknown as TeamRunOptions;
    // The harness is only reachable by passing a decorated `specialistCaller`
    // from test code; this assignment must never compile. The directive is the
    // assertion: adding a `fault` member to `TeamRunOptions` makes it unused and
    // fails `npm run typecheck:tests` (verified by adding one and reverting).
    // @ts-expect-error the production options carry no fault-injection switch
    opts.fault = { failTurns: 1 };
    expect('fault' in opts).toBe(true); // the switch only exists on this test object
  });
});

describe('replanning budget and revision idempotency (adversarial)', () => {
  const failed = (taskId: string, agentId: TaskResult['agent_id'], attempts: number): TaskResult => ({
    task_id: taskId,
    agent_id: agentId,
    content: null,
    status: 'failed',
    error: 'injected transient provider error',
    attempts,
    duration_ms: 5,
  });

  it('repeated failures cannot bypass the revision budget', () => {
    const { registry } = registries();
    const plan = planFor([
      { task_id: 't1', agent_id: 'software_engineer' },
      { task_id: 't2', agent_id: 'qa_engineer' },
    ]);
    const run = new AdaptiveExecutionRun(plan, registry, {
      mission_id: 'msn_budget',
      revision_policy: { max_revisions: 1 },
    });
    const first = run.revise(new Map([['t1', failed('t1', 'software_engineer', 1)]]));
    expect(first.applied).toBe(true);
    expect(run.taskVersion('t1')).toBe(2);

    const second = run.revise(new Map([['t2', failed('t2', 'qa_engineer', 1)]]));
    expect(second.applied).toBe(false);
    expect(run.taskVersion('t2')).toBe(1);
  });

  it('duplicate revision attempts remain idempotent', () => {
    const { registry } = registries();
    const plan = planFor([{ task_id: 't1', agent_id: 'software_engineer' }]);
    const run = new AdaptiveExecutionRun(plan, registry, { mission_id: 'msn_idem' });
    const result = failed('t1', 'software_engineer', 1);
    const first = run.revise(new Map([['t1', result]]));
    expect(first.applied).toBe(true);
    const versionAfterFirst = run.taskVersion('t1');
    const recordsAfterFirst = run.records().length;

    const duplicate = run.revise(new Map([['t1', { ...result, attempts: 2 }]]));
    const duplicateAgain = run.revise(new Map([['t1', { ...result, attempts: 3 }]]));
    for (const outcome of [duplicate, duplicateAgain]) {
      expect(outcome.applied).toBe(false);
    }
    expect(run.taskVersion('t1')).toBe(versionAfterFirst);
    expect(run.records().length).toBe(recordsAfterFirst);
  });
});
