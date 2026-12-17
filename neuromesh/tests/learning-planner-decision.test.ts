/**
 * Planner specialty decision from learning (Mission step 2.7).
 *
 * These tests drive the real lifecycle: a validated capability lesson is
 * loaded from Phase 6 memory, reaches Phase 5 planning, and changes which team
 * owns the covered task kinds. Scope, acceptance criteria and completion
 * criteria must stay untouched, and a lesson that does not cover a node kind
 * must change nothing.
 */
import { describe, expect, it } from 'vitest';
import { IntegratedMissionLifecycle } from '../src/integration/lifecycle.js';
import type { LifecycleRequest } from '../src/integration/contracts.js';
import type { MemoryRecordV1 } from '../src/memory/contracts.js';
import type { PlanNode } from '../src/planning/contracts.js';
import { phase7Stack, p7Brief, p7MissionPlan, P7_NOW, CENTRAL } from './phase7-fixtures.js';

const DOMAIN = 'engineering';

const PROVENANCE = {
  origin: 'authored' as const,
  sources: [{ kind: 'internal-note' as const, title: 'prior mission transcript' }],
};

async function seedCapability(
  stack: Awaited<ReturnType<typeof phase7Stack>>,
  options: { value?: string; replacement?: string; taskKinds?: string[]; confidence?: number; memoryId?: string },
): Promise<MemoryRecordV1> {
  const memoryId = options.memoryId ?? 'mry_capability_1';
  const confidence = options.confidence ?? 0.85;
  const captured = await stack.memory.capture({
    memory_id: memoryId,
    category: 'reflective',
    subject: `lesson for ${DOMAIN}`,
    statement: 'a prior mission showed this team underperforming for a task kind',
    attributes: {
      domain: DOMAIN,
      lesson_kind: 'capability',
      lesson_value: options.value ?? 'brn_team_alpha',
      lesson_replacement: options.replacement ?? 'brn_team_gamma',
      task_kinds: JSON.stringify(options.taskKinds ?? ['reasoning']),
    },
    confidence,
    uncertainty: 0.1,
    evidence_ids: ['evd_prior_1', 'evd_prior_2'],
    provenance: PROVENANCE,
    owner_brain_id: 'brn_team_alpha',
    mission_id: 'msn_prior_mission',
    team_ids: [],
    domains: [DOMAIN],
    created_at: P7_NOW,
    lifecycle: 'candidate',
  });
  return stack.memory.evaluate(
    memoryId,
    {
      validator_id: 'brn_team_beta',
      validator_kind: 'evaluator',
      validated_at: P7_NOW,
      evidence_ids: ['evd_prior_1', 'evd_prior_2'],
      confidence,
      independent_sources: 2,
    },
    captured.record.revision,
    P7_NOW,
  );
}

async function runMission(
  stack: Awaited<ReturnType<typeof phase7Stack>>,
  overrides: Partial<LifecycleRequest> = {},
) {
  const lifecycle = new IntegratedMissionLifecycle({
    planning: stack.planning,
    hierarchy: stack.runtime,
    memory: stack.memory,
    plasticity: stack.plasticity,
    central_brain_id: CENTRAL,
    now: () => P7_NOW,
  });
  return lifecycle.run({ brief: p7Brief(), mission_plan: p7MissionPlan(), ...overrides });
}

function planningNodes(result: Awaited<ReturnType<typeof runMission>>): PlanNode[] {
  const plan = result.planning?.plan;
  expect(plan).toBeTruthy();
  return plan!.nodes;
}

function workNodes(nodes: PlanNode[]): PlanNode[] {
  return nodes.filter((node) => node.kind !== 'mission' && node.kind !== 'verification');
}

describe('step 2.7: learning changes a real planner decision', () => {
  it('assigns the covered task kinds to the validated replacement team', async () => {
    const baseline = await runMission(await phase7Stack());
    const baselineNodes = workNodes(planningNodes(baseline));
    expect(baselineNodes.length).toBeGreaterThan(0);
    expect(baselineNodes.every((node) => node.assigned_team === null)).toBe(true);

    const stack = await phase7Stack();
    await seedCapability(stack, { value: 'brn_team_alpha', replacement: 'brn_team_gamma', taskKinds: ['reasoning'] });
    const learned = await runMission(stack);
    const learnedNodes = workNodes(planningNodes(learned));

    const covered = learnedNodes.filter((node) => node.required_capabilities.includes('reasoning'));
    expect(covered.length).toBeGreaterThan(0);
    for (const node of covered) {
      expect(node.assigned_team).toBe('brn_team_gamma');
      expect(node.constraints).toContain(`learning:mry_capability_1:brn_team_alpha->brn_team_gamma`);
    }
    const verification = learnedNodes.filter((node) => node.kind === 'verification');
    for (const node of verification) {
      expect(node.assigned_team).toBeNull();
    }
  });

  it('keeps objective, scope and acceptance criteria untouched by the reassignment', async () => {
    const baseline = await runMission(await phase7Stack());
    const baselineById = new Map(planningNodes(baseline).map((node) => [node.node_id, node]));

    const stack = await phase7Stack();
    await seedCapability(stack, {});
    const learned = await runMission(stack);

    for (const node of planningNodes(learned)) {
      const before = baselineById.get(node.node_id);
      if (!before) continue;
      expect(node.objective).toBe(before.objective);
      expect(node.completion_criteria).toEqual(before.completion_criteria);
      expect(node.required_capabilities).toEqual(before.required_capabilities);
      expect(node.expected_evidence).toEqual(before.expected_evidence);
    }
    expect(learned.planning?.plan.scope).toEqual(baseline.planning?.plan.scope);
    expect(learned.status).toBe('completed');
  });

  it('records the reassignment as a decision with its lesson and node ids', async () => {
    const stack = await phase7Stack();
    await seedCapability(stack, {});
    const result = await runMission(stack);

    expect([...new Set(result.learning_inputs.accepted.map((record) => record.adaptation_id))]).toEqual(['mry_capability_1']);
    expect(result.learning_inputs.accepted.length).toBe(3);
    const refs = result.learning_inputs.decision_refs.filter((ref) => ref.effect === 'team_reassigned');
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      expect(ref.adaptation_id).toBe('mry_capability_1');
      expect(ref.node_id).toBeTruthy();
    }
    const reassigned = result.planning?.learning.applied.filter((use) => use.effect === 'team_reassigned') ?? [];
    expect(reassigned.length).toBe(refs.length);
    expect(reassigned[0]?.source).toMatchObject({ memory_id: 'mry_capability_1', mission_id: 'msn_prior_mission' });
    expect(reassigned[0]?.evidence_ids).toEqual(['evd_prior_1', 'evd_prior_2']);
  });

  it('does nothing when the lesson covers no node of this plan', async () => {
    const baseline = await runMission(await phase7Stack());

    const stack = await phase7Stack();
    await seedCapability(stack, { taskKinds: ['never_matches'] });
    const learned = await runMission(stack);

    const assignments = (result: typeof baseline) =>
      planningNodes(result).map((node) => [node.node_id, node.assigned_team] as const);
    expect(assignments(learned)).toEqual(assignments(baseline));
    expect(learned.learning_inputs.decision_refs.filter((ref) => ref.effect === 'team_reassigned')).toEqual([]);
  });

  it('ignores a low-confidence lesson and keeps the normal assignment', async () => {
    const stack = await phase7Stack();
    await seedCapability(stack, { confidence: 0.2 });
    const result = await runMission(stack);

    expect(result.learning_inputs.accepted).toEqual([]);
    expect(result.planning?.learning.applied).toEqual([]);
    expect(planningNodes(result).every((node) => node.assigned_team === null)).toBe(true);
  });

  it('produces a before/after pair: same plan shape, different specialist', async () => {
    const missionA = await runMission(await phase7Stack());
    const nodesA = planningNodes(missionA);

    const stackB = await phase7Stack();
    await seedCapability(stackB, { value: 'brn_team_alpha', replacement: 'brn_team_gamma', taskKinds: ['reasoning'] });
    const missionB = await runMission(stackB);
    const nodesB = planningNodes(missionB);

    expect(nodesB.map((node) => node.node_id)).toEqual(nodesA.map((node) => node.node_id));
    expect(nodesA.every((node) => node.assigned_team === null)).toBe(true);

    let reassigned = 0;
    for (const [index, nodeB] of nodesB.entries()) {
      const nodeA = nodesA[index]!;
      expect(nodeB.objective).toBe(nodeA.objective);
      expect(nodeB.kind).toBe(nodeA.kind);
      expect(nodeB.completion_criteria).toEqual(nodeA.completion_criteria);
      expect(nodeB.verification).toEqual(nodeA.verification);
      if (nodeB.assigned_team === 'brn_team_gamma') {
        reassigned += 1;
        expect(nodeA.assigned_team).toBeNull();
      } else {
        expect(nodeB.assigned_team).toBe(nodeA.assigned_team);
      }
    }
    expect(reassigned).toBeGreaterThan(0);

    const verificationA = nodesA.filter((node) => node.kind === 'verification');
    const verificationB = nodesB.filter((node) => node.kind === 'verification');
    expect(verificationB.map((node) => node.node_id)).toEqual(verificationA.map((node) => node.node_id));
    expect(missionB.planning?.plan.scope).toEqual(missionA.planning?.plan.scope);
  });
});
