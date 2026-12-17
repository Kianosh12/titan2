import { describe, expect, it } from 'vitest';
import { IntegratedMissionLifecycle } from '../src/integration/lifecycle.js';
import {
  IntegrationError,
  LIFECYCLE_STAGES,
  stageIndexOf,
  stagesFrom,
  type CancellationPort,
} from '../src/integration/contracts.js';
import { CENTRAL, P7_NOW, p7Brief, p7MissionPlan, phase7Stack } from './phase7-fixtures.js';

const make = (stack: Awaited<ReturnType<typeof phase7Stack>>, hierarchy = stack.runtime) =>
  new IntegratedMissionLifecycle({
    planning: stack.planning,
    hierarchy,
    memory: stack.memory,
    central_brain_id: CENTRAL,
    now: () => P7_NOW,
  });

/**
 * WP-02: stage boundaries are named, not numbered. These tests move stages
 * around the documented order and prove the boundary still lands on the same
 * stage identity — the failure mode literal indices had.
 */
describe('lifecycle stage identity', () => {
  it('resolves a stage tail by identity in the documented order', () => {
    expect(stageIndexOf('delegation')).toBe(5);
    expect(stageIndexOf('memory_capture')).toBe(10);
    expect(stagesFrom('delegation')).toEqual(LIFECYCLE_STAGES.slice(5));
    expect(stagesFrom('delegation')[0]).toBe('delegation');
  });

  it('keeps the boundary on the named stage when an earlier stage is inserted', () => {
    const withInsertion = [
      'objective_received',
      'understanding',
      'planning',
      'plan_evaluation',
      'preflight',
      'model_selection',
      'delegation',
      'execution',
      'collaboration',
      'evidence_collection',
      'central_evaluation',
      'memory_capture',
      'learning_evaluation',
      'knowledge_validation',
      'plasticity_proposal',
      'monitoring_adaptation',
    ];

    // The position moved; the semantic boundary did not.
    expect(stageIndexOf('delegation', withInsertion)).toBe(6);
    expect(stageIndexOf('delegation', withInsertion)).not.toBe(stageIndexOf('delegation'));
    expect(stagesFrom('delegation', withInsertion)[0]).toBe('delegation');
    expect(stagesFrom('delegation', withInsertion)).toEqual(withInsertion.slice(6));
  });

  it('resolves the same stage when the order is reversed', () => {
    const reversed = [...LIFECYCLE_STAGES].reverse();
    const tail = stagesFrom('delegation', reversed);

    expect(tail[0]).toBe('delegation');
    expect(tail).toEqual(reversed.slice(reversed.indexOf('delegation')));
    // Position 5 no longer names delegation, yet the boundary still does.
    expect(reversed[stageIndexOf('delegation')]).not.toBe('delegation');
    expect(tail).toHaveLength(reversed.length - reversed.indexOf('delegation'));
  });

  it('refuses an unknown stage identifier instead of falling back to a position', () => {
    expect(() => stageIndexOf('not_a_stage' as never)).toThrowError(IntegrationError);
    try {
      stageIndexOf('not_a_stage' as never);
    } catch (error) {
      expect((error as IntegrationError).code).toBe('contract_mismatch');
    }
  });

  it('skips exactly the semantic tail when delegation fails', async () => {
    const stack = await phase7Stack();
    const broken = { ...stack.runtime, run: async () => { throw new Error('denied'); } } as never;
    const result = await make(stack, broken).run({ brief: p7Brief(), mission_plan: p7MissionPlan() });

    const skipped = result.stages.filter((stage) => stage.status === 'skipped').map((stage) => stage.stage);
    expect(skipped).toEqual(stagesFrom('execution'));
    expect(result.stages.find((stage) => stage.stage === 'delegation')?.status).toBe('failed');
  });

  it('cancels exactly the semantic tail after central evaluation', async () => {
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

    const cancelled = result.stages.filter((stage) => stage.status === 'cancelled').map((stage) => stage.stage);
    expect(cancelled).toEqual(stagesFrom('memory_capture'));
  });
});
