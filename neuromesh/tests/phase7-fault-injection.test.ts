/**
 * Phase 7 fault injection and durable recovery revalidation (§6, §7).
 *
 * Every injected failure is deterministic. The assertions check classification,
 * absence of silent success, absence of uncommitted side effects and that
 * recovery never restores expired authority.
 */
import { describe, expect, it } from 'vitest';
import { IntegratedMissionLifecycle } from '../src/integration/lifecycle.js';
import type { CancellationPort, LifecycleRequest } from '../src/integration/contracts.js';
import { recoverMission, planResume } from '../src/hierarchy/recovery.js';
import { OrganizationRegistry } from '../src/hierarchy/registry.js';
import { InMemoryMemoryPort, MemoryFabric } from '../src/memory/fabric.js';
import { CENTRAL, P7_NOW, phase7Stack, p7Brief, p7MissionPlan } from './phase7-fixtures.js';
import { agentNode, centralNode, teamNode, MISSION } from './phase3-fixtures.js';

function lesson(overrides: Partial<NonNullable<LifecycleRequest['memory_candidates']>[number]> = {}) {
  return {
    memory_id: 'mry_fault_lesson',
    category: 'procedural' as const,
    subject: 'retry isolation',
    statement: 'isolating the retry queue shortened recovery time',
    confidence: 0.7,
    uncertainty: 0.2,
    evidence_ids: ['evd_ind_t1', 'evd_ind_t2'],
    domains: ['analysis'],
    team_ids: ['brn_team_alpha'],
    owner_brain_id: 'brn_team_alpha',
    task_id: 't1',
    validator_id: 'brn_team_beta',
    independent_sources: 2,
    ...overrides,
  };
}

function lifecycleFor(stack: Awaited<ReturnType<typeof phase7Stack>>) {
  return new IntegratedMissionLifecycle({
    planning: stack.planning,
    hierarchy: stack.runtime,
    memory: stack.memory,
    plasticity: stack.plasticity,
    central_brain_id: CENTRAL,
    now: () => P7_NOW,
  });
}

describe('Phase 7 fault injection: execution failure', () => {
  it('keeps committed evidence, refuses the failed task and never promotes it', async () => {
    const stack = await phase7Stack({ failTask: 't2' });
    const result = await lifecycleFor(stack).run({
      brief: p7Brief(),
      mission_plan: p7MissionPlan({ failTask: 't2' }),
      memory_candidates: [lesson({ memory_id: 'mry_failed_task', task_id: 't2' })],
    });
    expect(result.status).toBe('failed');
    expect(result.traceability.rejected_tasks).toEqual(['t2']);
    expect(result.traceability.accepted_tasks.sort()).toEqual(['t1', 't3']);
    expect(result.learning.promoted).toEqual([]);
    expect(result.learning.refused.some((entry) => entry.memory_id === 'mry_failed_task')).toBe(true);
    expect(result.stages.find((stage) => stage.stage === 'execution')?.status).toBe('failed');
    // No silent success: the audit records the refusal.
    expect(result.audit.some((entry) => entry.kind === 'refusal')).toBe(true);
  });

  it('reports a delegation rejection as an authority error and runs nothing', async () => {
    const stack = await phase7Stack();
    const broken = {
      ...stack.runtime,
      run: async () => {
        throw new Error('delegated scope exceeds the delegator scope');
      },
    } as unknown as typeof stack.runtime;
    const lifecycle = new IntegratedMissionLifecycle({
      planning: stack.planning,
      hierarchy: broken,
      memory: stack.memory,
      central_brain_id: CENTRAL,
      now: () => P7_NOW,
    });
    const result = await lifecycle.run({ brief: p7Brief(), mission_plan: p7MissionPlan(), memory_candidates: [lesson()] });
    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('authority_rejected');
    expect(result.memory_ids).toEqual([]);
    expect(stack.calls).toEqual([]);
  });
});

describe('Phase 7 fault injection: memory boundary', () => {
  it('survives a storage failure without claiming a stored record', async () => {
    const stack = await phase7Stack();
    const failingPort = {
      ...new InMemoryMemoryPort(),
      write: async () => {
        throw new Error('storage unavailable');
      },
      read: async () => null,
      list: async () => [],
      append: async () => {
        throw new Error('storage unavailable');
      },
    } as unknown as ConstructorParameters<typeof MemoryFabric>[0];
    const memory = new MemoryFabric(failingPort, { central_brain_id: CENTRAL });
    const lifecycle = new IntegratedMissionLifecycle({
      planning: stack.planning,
      hierarchy: stack.runtime,
      memory,
      central_brain_id: CENTRAL,
      now: () => P7_NOW,
    });
    const result = await lifecycle.run({ brief: p7Brief(), mission_plan: p7MissionPlan(), memory_candidates: [lesson()] });
    expect(result.status).toBe('completed');
    expect(result.memory_ids).toEqual([]);
    expect(result.validated_memory_ids).toEqual([]);
    expect(result.learning.refused.length).toBe(1);
    expect(result.stages.find((stage) => stage.stage === 'memory_capture')?.status).toBe('refused');
  });

  it('refuses a duplicate capture instead of overwriting a validated record', async () => {
    const stack = await phase7Stack();
    const lifecycle = lifecycleFor(stack);
    const first = await lifecycle.run({ brief: p7Brief(), mission_plan: p7MissionPlan(), memory_candidates: [lesson()] });
    expect(first.validated_memory_ids).toEqual(['mry_fault_lesson']);
    const beforeReplay = await stack.memory.get('mry_fault_lesson');
    const second = await lifecycle.run({ brief: p7Brief(), mission_plan: p7MissionPlan(), memory_candidates: [lesson()] });
    expect(second.memory_ids).toEqual([]);
    expect(second.validated_memory_ids).toEqual([]);
    expect(second.learning.duplicates).toEqual(['mry_fault_lesson']);
    const stored = await stack.memory.get('mry_fault_lesson');
    expect(stored?.revision).toBe(beforeReplay?.revision);
    expect(stored?.lifecycle).toBe('validated');
  });
});

describe('Phase 7 fault injection: cancellation mid-mission', () => {
  it('cancels between planning and execution without executing or promoting', async () => {
    const stack = await phase7Stack();
    let checks = 0;
    const cancellation: CancellationPort = {
      isCancelled: () => {
        checks += 1;
        return checks > 1;
      },
      reason: () => 'policy stopped the mission',
    };
    const result = await lifecycleFor(stack).run({
      brief: p7Brief(),
      mission_plan: p7MissionPlan(),
      cancellation,
      memory_candidates: [lesson()],
    });
    expect(result.status).toBe('cancelled');
    expect(stack.calls).toEqual([]);
    expect(result.memory_ids).toEqual([]);
    expect(result.stages.find((stage) => stage.stage === 'execution')?.status).toBe('cancelled');
  });
});

describe('Phase 7 durable recovery revalidation', () => {
  it('restores committed work and refuses expired delegations on recovery', async () => {
    const stack = await phase7Stack();
    const outcome = await stack.runtime.run(p7MissionPlan());
    const checkpoint = stack.runtime.checkpoint({ taken_at: P7_NOW });
    expect(outcome.tasks.every((task) => task.status === 'succeeded')).toBe(true);

    const fresh = new OrganizationRegistry({ now: () => '2026-12-07T00:00:00.000Z' });
    fresh.register(centralNode());
    fresh.register(teamNode('brn_team_alpha', 'analysis'));
    fresh.register(agentNode('agt_alpha1', 'brn_team_alpha', 'analysis', ['analyze']));

    // The recovered organization no longer has a live delegation to the removed team.
    const recovery = recoverMission(checkpoint, {
      registry: fresh,
      brains: stack.brains.filter((brain) => brain.brain_id !== 'brn_team_alpha'),
      now: '2026-12-07T00:00:00.000Z',
      mission_id: MISSION,
    });
    expect(recovery.authority_revalidation_required).toBe(true);
    expect(recovery.completed_task_ids.sort()).toEqual(['t1', 't2', 't3']);
    expect(recovery.evidence_ids).toEqual([...outcome.evidence_ids].sort());
    const resume = planResume(['t1', 't2', 't3'], recovery);
    // Committed work is never re-run, so no duplicate commit can happen.
    expect(resume.resume_task_ids).toEqual([]);
    expect(resume.skipped_committed_task_ids.sort()).toEqual(['t1', 't2', 't3']);
  });

  it('refuses a checkpoint that belongs to another mission', async () => {
    const stack = await phase7Stack();
    await stack.runtime.run(p7MissionPlan());
    const checkpoint = stack.runtime.checkpoint();
    expect(() =>
      recoverMission(checkpoint, { registry: new OrganizationRegistry(), brains: [], now: P7_NOW, mission_id: 'msn_other' }),
    ).toThrow(/another mission/);
  });
});
