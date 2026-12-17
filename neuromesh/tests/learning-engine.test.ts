import { describe, expect, it } from 'vitest';
import { RepeatedOutcomeAlgorithm, contextSignature, wilsonLowerBound } from '../src/learning/learning.js';
import { traverseGraph } from '../src/learning/retrieval.js';
import { attestation, BRAIN, experience, MISSION, NOW, provenance, SCOPE, world } from './learning-fixtures.js';

describe('M2.6 learning engine — experiences become knowledge', () => {
  it('Scenario A: repeated verified successes become a hypothesis, then validated knowledge', async () => {
    const { memory, engine, retrieval } = world();
    for (let index = 0; index < 3; index += 1) {
      await memory.recordExperience(
        experience({
          evidence_ids: [`ev_runner_${index}`, `ev_independent_${index}`],
          attestations: [
            attestation({ evidence_id: `ev_runner_${index}`, producer_group: 'runtime', producer_id: 'runtime' }),
            attestation({ evidence_id: `ev_independent_${index}`, producer_group: `eval_${index}`, producer_id: `eval_${index}` }),
          ],
        }),
      );
    }
    const learned = await engine.learn(SCOPE);
    expect(learned.proposed).toHaveLength(1);
    const candidate = learned.proposed[0]!;
    expect(candidate.kind).toBe('success');
    expect(candidate.support).toBe(3);
    expect(candidate.statement).toContain('succeeded 3 time(s)');
    expect(learned.stored).toHaveLength(1);

    const memoryId = learned.stored[0]!;
    const before = await memory.get(memoryId);
    expect(before?.state).toBe('hypothesis');
    const validated = await engine.validatePattern(memoryId, {
      validator_id: 'eval_independent',
      validator_kind: 'evaluator',
      validated_at: NOW,
      evidence_ids: ['ev_independent_0', 'ev_independent_1', 'ev_independent_2'],
      confidence: 0.85,
      independent_sources: 3,
    });
    expect(validated.state).toBe('validated');
    expect(validated.tier).toBe('semantic');

    const recall = await retrieval.search({ ...SCOPE, text: 'plan_first analysis', limit: 5, now: NOW });
    expect(recall.results[0]?.memory_id).toBe(memoryId);
    expect(recall.results[0]?.state).toBe('validated');
    expect(recall.results[0]?.explanation).toContain('independent source');
  });

  it('Scenario B: repeated failures become a failure-avoidance lesson', async () => {
    const { memory, engine } = world();
    for (let index = 0; index < 3; index += 1) {
      await memory.recordExperience(
        experience({
          strategy_id: 'strategy.plan_last',
          outcome: 'failure',
          context: { domain: 'mission', task_type: 'analysis', risk: 'high' },
        }),
      );
    }
    const learned = await engine.learn(SCOPE);
    const lesson = learned.proposed.find((candidate) => candidate.kind === 'failure_avoidance');
    expect(lesson).toBeDefined();
    expect(lesson?.tier).toBe('procedural');
    expect(lesson?.subject).toBe('avoid:strategy.plan_last');
    expect(lesson?.statement).toContain('failed 3 time(s)');
  });

  it('does not generalise a pattern from a single observation', async () => {
    const { memory, engine } = world();
    await memory.recordExperience(experience());
    const learned = await engine.learn(SCOPE);
    expect(learned.proposed).toHaveLength(0);
  });

  it('is deterministic for the same experience set', async () => {
    const first = world();
    const second = world();
    const ids = ['exp_det_1', 'exp_det_2', 'exp_det_3'];
    for (const [index, target] of [first, second].entries()) {
      for (const id of ids) {
        await target.memory.recordExperience(experience({ experience_id: `${id}_${index}`, outcome: id === 'exp_det_3' ? 'failure' : 'success' }));
      }
    }
    const a = await first.engine.learn(SCOPE);
    const b = await second.engine.learn(SCOPE);
    expect(a.proposed.map((candidate) => candidate.kind)).toEqual(b.proposed.map((candidate) => candidate.kind));
    expect(a.proposed.map((candidate) => candidate.support)).toEqual(b.proposed.map((candidate) => candidate.support));
    expect(a.proposed.map((candidate) => candidate.pattern_id)).toEqual(b.proposed.map((candidate) => candidate.pattern_id));
  });

  it('does not compare strategies below the sample floor', async () => {
    const { memory, engine } = world();
    for (let index = 0; index < 2; index += 1) {
      await memory.recordExperience(experience({ strategy_id: 'strategy.a', outcome: 'success' }));
      await memory.recordExperience(experience({ strategy_id: 'strategy.b', outcome: 'failure' }));
    }
    const comparison = await engine.compareStrategies(SCOPE, 'strategy.a', 'strategy.b');
    expect(comparison.verdict).toBe('insufficient_sample');
    expect(comparison.explanation).toContain('at least 5');
  });

  it('compares strategies with the confidence interval once the floor is met', async () => {
    const { memory, engine } = world();
    for (let index = 0; index < 5; index += 1) {
      await memory.recordExperience(experience({ strategy_id: 'strategy.good', outcome: 'success' }));
      await memory.recordExperience(experience({ strategy_id: 'strategy.bad', outcome: 'failure' }));
    }
    const comparison = await engine.compareStrategies(SCOPE, 'strategy.good', 'strategy.bad');
    expect(comparison.verdict).toBe('a_better');
    expect(comparison.samples).toEqual({ a: 5, b: 5 });
    expect(wilsonLowerBound(5, 5)).toBeGreaterThan(wilsonLowerBound(0, 5));
  });

  it('recalls brain-shared knowledge across missions but not mission-scoped knowledge', async () => {
    const { memory, retrieval } = world();
    for (const [id, mission, share] of [
      ['knw_share_mission', MISSION, 'mission'],
      ['knw_share_brain', MISSION, 'brain'],
    ] as const) {
      await memory.proposeKnowledge({
        memory_id: id,
        tier: 'semantic',
        subject: 'strategy:shared',
        statement: `Knowledge about a shared strategy with ${share} scope.`,
        confidence: 0.6,
        uncertainty: 0.4,
        evidence_ids: ['ev_1'],
        provenance: provenance(),
        mission_id: mission,
        brain_id: BRAIN,
        proposed_by: 'local.repeated_outcome',
        share_scope: share,
        created_at: NOW,
      });
    }
    const nextMission = await retrieval.search({ mission_id: 'msn_next', brain_id: BRAIN, text: 'shared strategy', limit: 5, now: NOW });
    const ids = nextMission.results.map((result) => result.memory_id);
    expect(ids).toContain('knw_share_brain');
    expect(ids).not.toContain('knw_share_mission');
  });

  it('traverses the knowledge graph within depth and node bounds', async () => {
    const { memory } = world();
    for (const [id, target] of [
      ['knw_node_a', 'knw_node_b'],
      ['knw_node_b', 'knw_node_c'],
      ['knw_node_c', 'knw_node_d'],
    ] as const) {
      await memory.proposeKnowledge({
        memory_id: id,
        tier: 'semantic',
        subject: `node:${id}`,
        statement: `Graph node ${id} linked to its successor for traversal tests.`,
        confidence: 0.5,
        uncertainty: 0.5,
        evidence_ids: ['ev_1'],
        provenance: provenance(),
        relationships: [{ type: 'refines', target_id: target }],
        mission_id: MISSION,
        brain_id: BRAIN,
        proposed_by: 'local.repeated_outcome',
        created_at: NOW,
      });
    }
    const shallow = await traverseGraph(memory, SCOPE, ['knw_node_a'], { max_depth: 1 });
    expect(shallow.nodes.map((node) => node.memory_id)).toEqual(['knw_node_a', 'knw_node_b']);
    expect(shallow.truncated).toBe(true);
    const bounded = await traverseGraph(memory, SCOPE, ['knw_node_a'], { max_depth: 3, max_nodes: 2 });
    expect(bounded.nodes).toHaveLength(2);
    expect(bounded.reason).toBe('max_nodes');
    const unfiltered = await traverseGraph(memory, SCOPE, ['knw_node_a'], { max_depth: 1, types: ['supports'] });
    expect(unfiltered.edges).toHaveLength(0);
  });

  it('builds a stable context signature and a deterministic algorithm', () => {
    expect(contextSignature({ risk: 'low', domain: 'mission', ignored: true })).toBe('domain=mission|risk=low');
    const algorithm = new RepeatedOutcomeAlgorithm();
    expect(algorithm.algorithm_id).toBe('local.repeated_outcome');
    const result = algorithm.discover({ experiences: [], policy: world().policy, min_support: 2, max_patterns: 5 });
    expect(result).toEqual([]);
  });
});
