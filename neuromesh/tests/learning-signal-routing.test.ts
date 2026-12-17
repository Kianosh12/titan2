/**
 * Learning signal routing (Mission step 2.6).
 *
 * The lifecycle loads validated lessons from Phase 6 memory and hands them to
 * Phase 5 planning. These tests drive the real lifecycle, memory fabric and
 * planner — nothing here re-implements any of them.
 */
import { describe, expect, it } from 'vitest';
import { IntegratedMissionLifecycle } from '../src/integration/lifecycle.js';
import { ValidatedLessons } from '../src/memory/planning-bridge.js';
import { CognitivePlanningEngine } from '../src/planning/engine.js';
import { policyWith, models } from './phase5-fixtures.js';
import type { LifecycleRequest } from '../src/integration/contracts.js';
import type { MemoryRecordV1 } from '../src/memory/contracts.js';
import { phase7Stack, p7Brief, p7MissionPlan, P7_NOW, CENTRAL } from './phase7-fixtures.js';

const PROVENANCE = {
  origin: 'authored' as const,
  sources: [{ kind: 'internal-note' as const, title: 'prior mission transcript' }],
};
/** First domain of the Phase 7 brief scope: the domain learning is looked up in. */
const DOMAIN = 'engineering';

interface SeedOptions {
  memory_id?: string;
  domain?: string;
  kind?: string;
  value?: string;
  confidence?: number;
  evidence_ids?: string[];
  task_kinds?: string[];
  attributes?: Record<string, unknown>;
  mission_id?: string;
  lifecycle?: 'candidate' | 'validated';
}

async function seedLesson(stack: Awaited<ReturnType<typeof phase7Stack>>, options: SeedOptions = {}): Promise<MemoryRecordV1> {
  const memoryId = options.memory_id ?? 'mry_lesson_1';
  const evidenceIds = options.evidence_ids ?? ['evd_prior_1', 'evd_prior_2'];
  const confidence = options.confidence ?? 0.8;
  const captured = await stack.memory.capture({
    memory_id: memoryId,
    category: 'reflective',
    subject: `lesson for ${options.domain ?? DOMAIN}`,
    statement: 'a prior mission left this lesson',
    attributes: {
      domain: options.domain ?? DOMAIN,
      lesson_kind: options.kind ?? 'strategy',
      lesson_value: options.value ?? 'incremental_verification',
      ...(options.task_kinds ? { task_kinds: JSON.stringify(options.task_kinds) } : {}),
      ...options.attributes,
    },
    confidence,
    uncertainty: 0.1,
    evidence_ids: evidenceIds,
    provenance: PROVENANCE,
    owner_brain_id: 'brn_team_alpha',
    mission_id: options.mission_id ?? 'msn_prior_mission',
    team_ids: [],
    domains: [options.domain ?? DOMAIN],
    created_at: P7_NOW,
    lifecycle: 'candidate',
  });
  if ((options.lifecycle ?? 'validated') === 'validated') {
    return stack.memory.evaluate(
      memoryId,
      {
        validator_id: 'brn_team_beta',
        validator_kind: 'evaluator',
        validated_at: P7_NOW,
        evidence_ids: evidenceIds,
        confidence,
        independent_sources: 2,
      },
      captured.record.revision,
      P7_NOW,
    );
  }
  return captured.record;
}

async function runMission(
  stack: NonNullable<Awaited<ReturnType<typeof phase7Stack>>> | Awaited<ReturnType<typeof phase7Stack>>,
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

describe('step 2.6: learning signal reaches planning through the lifecycle', () => {
  it('loads a validated lesson from memory and applies it to the plan decision', async () => {
    const stack = await phase7Stack();
    await seedLesson(stack);

    const result = await runMission(stack);

    expect(result.status).toBe('completed');
    expect(result.learning_inputs.status).toBe('loaded');
    expect(result.learning_inputs.domain).toBe(DOMAIN);
    expect(result.learning_inputs.loaded).toBe(1);
    // The signal kept its identity: source memory record, mission, confidence and evidence.
    const applied = result.learning_inputs.accepted;
    expect(applied).toHaveLength(1);
    expect(applied[0]).toMatchObject({
      adaptation_id: 'mry_lesson_1',
      kind: 'strategy',
      confidence: 0.8,
      evidence_ids: ['evd_prior_1', 'evd_prior_2'],
    });
    expect(result.planning?.learning.considered[0]?.source).toMatchObject({
      memory_id: 'mry_lesson_1',
      mission_id: 'msn_prior_mission',
      domain: DOMAIN,
    });
    expect(result.learning_inputs.decision_refs).toEqual([
      { adaptation_id: 'mry_lesson_1', node_id: null, effect: 'strategy_selected' },
    ]);
  });

  it('refuses a low-confidence lesson instead of acting on it', async () => {
    const stack = await phase7Stack();
    await seedLesson(stack, { confidence: 0.3 });

    const result = await runMission(stack);

    expect(result.learning_inputs.accepted).toEqual([]);
    expect(result.learning_inputs.refused).toEqual([{ memory_id: 'mry_lesson_1', reason: 'low_confidence' }]);
    expect(result.planning?.learning.applied).toEqual([]);
  });

  it('refuses a validated lesson that carries no evidence', () => {
    // Capture itself refuses evidence-free records, so this guard matters for
    // records written by older stores or migrations: the adapter still refuses them.
    const record = {
      memory_id: 'mry_no_evidence',
      lifecycle: 'validated',
      attributes: { domain: DOMAIN, lesson_kind: 'strategy', lesson_value: 'incremental_verification' },
      evidence_ids: [],
      confidence: 0.9,
      mission_id: 'msn_prior_mission',
      owner_brain_id: 'brn_team_alpha',
      updated_at: P7_NOW,
    } as unknown as MemoryRecordV1;

    const port = new ValidatedLessons([record]);

    expect(port.report().refused).toEqual([{ memory_id: 'mry_no_evidence', reason: 'no_evidence' }]);
    expect(port.validatedAdaptations(DOMAIN)).toEqual([]);
  });

  it('keeps an unrelated lesson out of the decision but records why', async () => {
    const stack = await phase7Stack();
    await seedLesson(stack, { task_kinds: ['frontend-mobile-app'] });

    const result = await runMission(stack);

    expect(result.planning?.learning.ignored).toEqual([{ adaptation_id: 'mry_lesson_1', reason: 'irrelevant_task_kind' }]);
    expect(result.planning?.learning.applied).toEqual([]);
    expect(result.learning_inputs.accepted).toEqual([]);
  });

  it('keeps both revisions of one lesson out of the plan (duplicates are not doubled)', async () => {
    const stack = await phase7Stack();
    const first = await seedLesson(stack, { memory_id: 'mry_dup_a', confidence: 0.7 });
    const second = await seedLesson(stack, { memory_id: 'mry_dup_b', confidence: 0.9 });
    expect(first.memory_id).not.toBe(second.memory_id);

    const result = await runMission(stack);

    expect(result.learning_inputs.duplicates).toEqual(['mry_dup_a']);
    expect(result.learning_inputs.accepted.map((entry) => entry.adaptation_id)).toEqual(['mry_dup_b']);
    // Dedupe keeps the better-supported revision, not both.
    expect(result.planning?.learning.considered).toHaveLength(1);
  });

  it('runs exactly as before when memory holds no lesson', async () => {
    const baseline = await runMission(await phase7Stack());
    const empty = await phase7Stack();
    const withoutLearning = await runMission(empty);

    expect(withoutLearning.learning_inputs.status).toBe('empty');
    expect(withoutLearning.learning_inputs.accepted).toEqual([]);
    expect(withoutLearning.status).toBe(baseline.status);
    expect(withoutLearning.planning?.decision).toBe(baseline.planning?.decision);
    expect(withoutLearning.planning?.plan.strategy_id).toBe(baseline.planning?.plan.strategy_id);
    expect(withoutLearning.planning?.plan.nodes.map((node) => node.kind)).toEqual(
      baseline.planning?.plan.nodes.map((node) => node.kind),
    );
  });

  it('survives a broken memory port: mission runs, learning is marked unavailable', async () => {
    const stack = await phase7Stack();
    await seedLesson(stack);
    const broken = {
      ...stack,
      memory: Object.assign(Object.create(Object.getPrototypeOf(stack.memory)), stack.memory, {
        list: async () => {
          throw new Error('memory store offline');
        },
      }),
    } as typeof stack;

    const result = await runMission(broken);

    expect(result.status).toBe('completed');
    expect(result.learning_inputs.status).toBe('unavailable');
    expect(result.learning_inputs.reason).toBe('memory store offline');
    expect(result.planning?.learning.applied).toEqual([]);
  });
});

describe('step 2.6: the planner still works on its own learning port', () => {
  it('accepts a per-request port and reports what it ignored', () => {
    const built = models();
    const engine = new CognitivePlanningEngine({
      model_intelligence: { profiles: built.profiles, evaluations: built.evaluations, policy: policyWith() },
      now: () => P7_NOW,
    });
    const port = {
      validatedAdaptations: () => [
        { adaptation_id: 'adt_low', kind: 'strategy' as const, value: 'incremental_verification', status: 'validated' as const, evidence_ids: ['evd_a'], confidence: 0.2 },
        { adaptation_id: 'adt_other', kind: 'strategy' as const, value: 'incremental_verification', status: 'validated' as const, evidence_ids: ['evd_b'], task_kinds: ['frontend-mobile-app'] },
      ],
    };

    const outcome = engine.plan({ brief: p7Brief(), learning: port });

    expect(outcome.learning.domain).toBe(DOMAIN);
    expect(outcome.learning.applied).toEqual([]);
    expect(outcome.learning.ignored.map((entry) => entry.reason)).toEqual(['low_confidence', 'irrelevant_task_kind']);
  });
});
