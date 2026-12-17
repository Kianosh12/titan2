import { describe, expect, it } from 'vitest';
import { IntegratedMissionLifecycle } from '../src/integration/lifecycle.js';
import { LIFECYCLE_STAGES, type CancellationPort } from '../src/integration/contracts.js';
import { CENTRAL, P7_NOW, p7Brief, p7MissionPlan, phase7Stack } from './phase7-fixtures.js';

const make = (stack: Awaited<ReturnType<typeof phase7Stack>>, hierarchy = stack.runtime) =>
  new IntegratedMissionLifecycle({
    planning: stack.planning,
    hierarchy,
    memory: stack.memory,
    central_brain_id: CENTRAL,
    now: () => P7_NOW,
  });

describe('lifecycle stage integrity on premature exits', () => {
  it('reports the execution stage as skipped when delegation fails', async () => {
    const stack = await phase7Stack();
    const broken = { ...stack.runtime, run: async () => { throw new Error('denied'); } } as never;
    const result = await make(stack, broken).run({ brief: p7Brief(), mission_plan: p7MissionPlan() });

    expect(result.status).toBe('failed');
    expect(result.stages.map((stage) => stage.stage)).toEqual([...LIFECYCLE_STAGES]);
    expect(result.stages.find((stage) => stage.stage === 'execution')?.status).toBe('skipped');
    expect(result.stages.find((stage) => stage.stage === 'delegation')?.status).toBe('failed');
  });

  it('reports memory_capture as skipped when no evaluation exists', async () => {
    const stack = await phase7Stack();
    const noEvaluation = {
      ...stack.runtime,
      run: async () => ({ ...(await stack.runtime.run(p7MissionPlan())), evaluation: null }),
    } as never;
    const result = await make(stack, noEvaluation).run({ brief: p7Brief(), mission_plan: p7MissionPlan() });

    expect(result.status).toBe('failed');
    expect(result.stages.map((stage) => stage.stage)).toEqual([...LIFECYCLE_STAGES]);
    expect(result.stages.find((stage) => stage.stage === 'memory_capture')?.status).toBe('skipped');
  });

  it('stops on a cancellation after evaluation and reports it once per stage', async () => {
    const stack = await phase7Stack();
    let checks = 0;
    const cancellation: CancellationPort = {
      isCancelled: () => {
        checks += 1;
        return checks >= 3;
      },
      reason: () => 'operator cancelled late',
    };
    const result = await make(stack).run({
      brief: p7Brief(),
      mission_plan: p7MissionPlan(),
      cancellation,
      memory_candidates: [],
    });

    expect(result.status).toBe('cancelled');
    expect(result.error?.code).toBe('cancelled');
    expect(result.stages.map((stage) => stage.stage)).toEqual([...LIFECYCLE_STAGES]);
    expect(result.stages.filter((stage) => stage.stage === 'monitoring_adaptation')).toHaveLength(1);
    expect(result.stages.find((stage) => stage.stage === 'memory_capture')?.status).toBe('cancelled');
  });

  it('reports cancelled when the cancellation arrives during terminal evaluation', async () => {
    const stack = await phase7Stack();
    let checks = 0;
    const cancellation: CancellationPort = {
      isCancelled: () => {
        checks += 1;
        return checks >= 4;
      },
      reason: () => 'operator cancelled at the terminal check',
    };
    const result = await make(stack).run({
      brief: p7Brief(),
      mission_plan: p7MissionPlan(),
      cancellation,
      memory_candidates: [],
    });

    expect(result.status).toBe('cancelled');
    expect(result.error?.code).toBe('cancelled');
    expect(result.stages.map((stage) => stage.stage)).toEqual([...LIFECYCLE_STAGES]);
    expect(result.stages.find((stage) => stage.stage === 'monitoring_adaptation')?.status).toBe('cancelled');
  });
});
