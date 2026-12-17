/**
 * Phase 7.2 WP-03 — memory provenance under cancellation.
 *
 * Retention rule: a cancelled mission keeps every memory record it already
 * committed, and each retained record carries mission identity and provenance.
 * Knowledge rule: a cancelled mission promotes nothing, so a partial or
 * cancelled outcome is never recorded as verified successful knowledge.
 */
import { describe, expect, it } from 'vitest';
import { IntegratedMissionLifecycle } from '../src/integration/lifecycle.js';
import { InMemoryMemoryPort, MemoryFabric } from '../src/memory/fabric.js';
import type { CancellationPort, LifecycleRequest } from '../src/integration/contracts.js';
import { P7_NOW, CENTRAL, phase7Stack, p7Brief, p7MissionPlan } from './phase7-fixtures.js';

function candidate(index: number) {
  return {
    memory_id: `mry_lesson_t${index}`,
    category: 'procedural' as const,
    subject: 'hardening the payment pipeline',
    statement: `lesson from task t${index}`,
    confidence: 0.7,
    uncertainty: 0.2,
    evidence_ids: ['evd_ind_t1', 'evd_ind_t2'],
    domains: ['analysis'],
    team_ids: ['brn_team_alpha'],
    owner_brain_id: 'brn_team_alpha',
    task_id: `t${index}`,
    validator_id: 'brn_team_beta',
    independent_sources: 2,
  };
}

const CANDIDATES = [candidate(1), candidate(2)] as NonNullable<LifecycleRequest['memory_candidates']>;

function gatePort(read: () => boolean): CancellationPort {
  return { isCancelled: read, reason: () => 'operator cancelled' };
}

function lifecycleFor(
  stack: Awaited<ReturnType<typeof phase7Stack>>,
  memory: Awaited<ReturnType<typeof phase7Stack>>['memory'] = stack.memory,
  cancellation?: CancellationPort,
) {
  return {
    lifecycle: new IntegratedMissionLifecycle({
      planning: stack.planning,
      hierarchy: stack.runtime,
      memory,
      plasticity: stack.plasticity,
      central_brain_id: CENTRAL,
      now: () => P7_NOW,
    }),
    cancellation,
  };
}

async function retained(port: InMemoryMemoryPort) {
  return port.list();
}

function expectMissionProvenance(record: Awaited<ReturnType<InMemoryMemoryPort['list']>>[number]) {
  expect(record.mission_id).toBe(p7Brief().mission_id);
  expect(record.provenance.sources.length).toBeGreaterThan(0);
  expect(record.attributes.mission_status).toBe('in_progress');
}

describe('WP-03 cancellation during memory capture', () => {
  it('keeps the record committed before cancellation and promotes nothing', async () => {
    const stack = await phase7Stack();
    let cancelledNow = false;
    let captures = 0;
    const memory = {
      capture: async (request: Parameters<typeof stack.memory.capture>[0]) => {
        const result = await stack.memory.capture(request);
        captures += 1;
        cancelledNow = true;
        return result;
      },
      evaluate: stack.memory.evaluate.bind(stack.memory),
    } as unknown as typeof stack.memory;

    const { lifecycle } = lifecycleFor(stack, memory, gatePort(() => cancelledNow));
    const result = await lifecycle.run({
      brief: p7Brief(),
      mission_plan: p7MissionPlan(),
      memory_candidates: CANDIDATES,
      cancellation: gatePort(() => cancelledNow),
    });

    expect(captures).toBe(1);
    expect(result.status).toBe('cancelled');
    expect(result.error?.code).toBe('cancelled');
    expect(result.memory_ids).toEqual(['mry_lesson_t1']);
    expect(result.validated_memory_ids).toEqual([]);
    expect(result.learning.promoted).toEqual([]);
    expect(result.learning.cancelled.map((entry) => entry.memory_id)).toEqual(['mry_lesson_t2']);
    expect(result.stages.find((stage) => stage.stage === 'memory_capture')?.status).toBe('cancelled');
    expect(result.stages.find((stage) => stage.stage === 'learning_evaluation')?.status).toBe('cancelled');

    const records = await retained(stack.port);
    expect(records).toHaveLength(1);
    expectMissionProvenance(records[0]!);
    expect(records[0]!.lifecycle).toBe('candidate');
  });

  it('promotes nothing when cancellation arrives after every record is committed', async () => {
    const stack = await phase7Stack();
    let cancelledNow = false;
    const memory = {
      capture: async (request: Parameters<typeof stack.memory.capture>[0]) => {
        const result = await stack.memory.capture(request);
        if (result.status === 'created' && (await stack.port.count()) === CANDIDATES.length) cancelledNow = true;
        return result;
      },
      evaluate: stack.memory.evaluate.bind(stack.memory),
    } as unknown as typeof stack.memory;

    const { lifecycle } = lifecycleFor(stack, memory, gatePort(() => cancelledNow));
    const result = await lifecycle.run({
      brief: p7Brief(),
      mission_plan: p7MissionPlan(),
      memory_candidates: CANDIDATES,
      cancellation: gatePort(() => cancelledNow),
    });

    expect(result.status).toBe('cancelled');
    expect(result.memory_ids.sort()).toEqual(['mry_lesson_t1', 'mry_lesson_t2']);
    expect(result.validated_memory_ids).toEqual([]);
    expect(result.learning.promoted).toEqual([]);
    expect(result.stages.find((stage) => stage.stage === 'memory_capture')?.status).toBe('ok');
    expect(result.stages.find((stage) => stage.stage === 'knowledge_validation')?.status).toBe('cancelled');
    expect(result.stages.find((stage) => stage.stage === 'monitoring_adaptation')?.status).toBe('cancelled');

    const records = await retained(stack.port);
    expect(records).toHaveLength(CANDIDATES.length);
    for (const record of records) {
      expectMissionProvenance(record);
      expect(record.lifecycle).toBe('candidate');
    }
  });
});

describe('WP-03 cancellation during promotion', () => {
  it('stops promotion at the cancellation boundary and keeps earlier validation honest', async () => {
    const stack = await phase7Stack();
    let cancelledNow = false;
    const memory = {
      capture: stack.memory.capture.bind(stack.memory),
      evaluate: async (...args: Parameters<typeof stack.memory.evaluate>) => {
        const result = await stack.memory.evaluate(...args);
        cancelledNow = true;
        return result;
      },
    } as unknown as typeof stack.memory;

    const { lifecycle } = lifecycleFor(stack, memory, gatePort(() => cancelledNow));
    const result = await lifecycle.run({
      brief: p7Brief(),
      mission_plan: p7MissionPlan(),
      memory_candidates: CANDIDATES,
      cancellation: gatePort(() => cancelledNow),
    });

    expect(result.status).toBe('cancelled');
    expect(result.validated_memory_ids).toEqual(['mry_lesson_t1']);
    expect(result.learning.promoted).toEqual(['mry_lesson_t1']);
    expect(result.learning.cancelled.map((entry) => entry.memory_id)).toEqual(['mry_lesson_t2']);
    expect(result.stages.find((stage) => stage.stage === 'learning_evaluation')?.status).toBe('cancelled');
    expect(result.stages.find((stage) => stage.stage === 'plasticity_proposal')?.status).toBe('cancelled');

    const records = await retained(stack.port);
    expect(records.map((record) => record.lifecycle)).toEqual(['validated', 'candidate']);
  });
});

describe('WP-03 idempotency and concurrency', () => {
  it('does not duplicate or re-promote records when a cancelled mission is retried', async () => {
    const stack = await phase7Stack();
    let cancelledNow = false;
    const memory = {
      capture: async (request: Parameters<typeof stack.memory.capture>[0]) => {
        const result = await stack.memory.capture(request);
        cancelledNow = true;
        return result;
      },
      evaluate: stack.memory.evaluate.bind(stack.memory),
    } as unknown as typeof stack.memory;

    const cancellation = gatePort(() => cancelledNow);
    const { lifecycle } = lifecycleFor(stack, memory, cancellation);
    const first = await lifecycle.run({
      brief: p7Brief(),
      mission_plan: p7MissionPlan(),
      memory_candidates: CANDIDATES,
      cancellation,
    });
    expect(first.status).toBe('cancelled');
    const countAfterFirst = await stack.port.count();
    expect(countAfterFirst).toBe(1);

    cancelledNow = false;
    const second = await lifecycle.run({
      brief: p7Brief(),
      mission_plan: p7MissionPlan(),
      memory_candidates: CANDIDATES,
      cancellation,
    });
    expect(second.learning.duplicates).toEqual(['mry_lesson_t1']);
    expect(second.memory_ids).toEqual([]);
    expect(second.validated_memory_ids).toEqual([]);
    expect(second.learning.promoted).toEqual([]);
    expect(await stack.port.count()).toBe(countAfterFirst);
  });

  it('never double-commits a candidate when two runs capture concurrently', async () => {
    const left = await phase7Stack();
    const right = await phase7Stack();
    const port = new InMemoryMemoryPort();
    const shared = (stack: typeof left) => new MemoryFabric(port, { central_brain_id: CENTRAL });
    const leftPort = shared(left);
    const rightPort = shared(right);

    const [a, b] = await Promise.all([
      lifecycleFor(left, leftPort).lifecycle.run({ brief: p7Brief(), mission_plan: p7MissionPlan(), memory_candidates: CANDIDATES }),
      lifecycleFor(right, rightPort).lifecycle.run({ brief: p7Brief(), mission_plan: p7MissionPlan(), memory_candidates: CANDIDATES }),
    ]);

    const capturedByLeft = new Set(a.memory_ids);
    const overlap = b.memory_ids.filter((id) => capturedByLeft.has(id));
    expect(overlap).toEqual([]);
    expect(new Set([...a.memory_ids, ...b.memory_ids]).size).toBe(CANDIDATES.length);
    expect(await port.count()).toBe(CANDIDATES.length);
    for (const record of await port.list()) {
      expect(record.mission_id).toBe(p7Brief().mission_id);
      expect(record.provenance.sources.length).toBeGreaterThan(0);
    }
  });
});
