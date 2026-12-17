import { describe, expect, it } from 'vitest';
import {
  DEFAULT_INTEGRITY_POLICY,
  DEFAULT_MEMORY_POLICY,
  DEFAULT_MEMORY_STRATEGIES,
  LEXICAL_STRATEGY,
  assertLearningTargetAllowed,
  compareLearningOutcomes,
  Consolidator,
  CrossBrainSharing,
  InMemoryMemoryPort,
  MemoryFabric,
  MemoryRetriever,
  ValidatedLessons,
  detectRewardManipulation,
  effectivePriority,
  lessonFromMemory,
  measureRetrievalQuality,
  memoryContentDigest,
  type ConsolidationProposal,
  type KnownEvidence,
  type MemoryRecordV1,
} from '../src/memory/index.js';
import { LearningGuardError } from '../src/learning/errors.js';
import { world } from './learning-fixtures.js';
import { CognitivePlanningEngine } from '../src/planning/index.js';
import { brief, models, policyWith } from './phase5-fixtures.js';
import {
  CENTRAL,
  LATER,
  MISSION_ID,
  NOW,
  TEAM_A,
  TEAM_B,
  capture,
  fabric,
  plasticityWorld,
  provenance,
} from './phase6-fixtures.js';

function validation(overrides: Partial<Parameters<MemoryFabric['evaluate']>[1]> = {}) {
  return {
    validator_id: CENTRAL,
    validator_kind: 'evaluator' as const,
    validated_at: LATER,
    evidence_ids: ['ev_run_1', 'ev_run_2'],
    confidence: 0.85,
    independent_sources: 2,
    ...overrides,
  };
}

async function stored(overrides: Partial<Parameters<typeof capture>[0]> & { memory_id: string } = { memory_id: 'mry_one' }) {
  const world = fabric();
  const result = await world.memory.capture(capture({ evidence_ids: ['ev_run_1', 'ev_run_2'], ...overrides }));
  return { ...world, record: result.record };
}

function lessonRecord(input: {
  memory_id: string;
  domain: string;
  value: string;
  lifecycle: 'validated' | 'candidate';
}): MemoryRecordV1 {
  return {
    memory_id: input.memory_id,
    contract_version: '1.0.0',
    revision: 1,
    category: 'reflective',
    stage: 'stored',
    lifecycle: input.lifecycle,
    subject: 'strategy lesson',
    statement: `prefer ${input.value} in ${input.domain}`,
    attributes: { domain: input.domain, lesson_kind: 'strategy', lesson_value: input.value },
    confidence: 0.7,
    uncertainty: 0.2,
    evidence_ids: ['ev_lesson_1', 'ev_lesson_2'],
    source_memory_ids: [],
    provenance: provenance('validated lesson'),
    validation: input.lifecycle === 'validated' ? validation({ evidence_ids: ['ev_lesson_1', 'ev_lesson_2'] }) : null,
    owner_brain_id: CENTRAL,
    mission_id: MISSION_ID,
    scope: { mission_id: MISSION_ID, brain_id: CENTRAL, team_ids: [], domains: [input.domain], share: 'global' },
    retention: { class: 'durable', expires_at: null },
    retrieval: { priority: 0.5, usage_count: 0, last_used_at: null },
    relationships: [],
    contradictions: [],
    supersedes: null,
    content_digest: 'mdg_00000000',
    archived_reason: null,
    rejection_reason: null,
    created_at: NOW,
    updated_at: NOW,
  };
}

describe('Phase 6 A: experience enters memory with provenance', () => {
  it('captures a record with a digest, evidence and the original provenance', async () => {
    const { record } = await stored();
    expect(record.revision).toBe(1);
    expect(record.stage).toBe('stored');
    expect(record.lifecycle).toBe('observation');
    expect(record.provenance.sources).toHaveLength(1);
    expect(record.evidence_ids).toEqual(['ev_run_1', 'ev_run_2']);
    expect(record.content_digest).toMatch(/^mdg_[0-9a-f]{8}$/);
  });
});

describe('Phase 6 B: storage alone never validates', () => {
  it('caps an unvalidated capture and keeps it unvalidated under repeated use', async () => {
    const { memory } = fabric();
    const { record } = await memory.capture(capture({ memory_id: 'mry_loud', confidence: 0.99 }));
    expect(record.confidence).toBe(DEFAULT_MEMORY_POLICY.unvalidated_confidence_cap);
    const retriever = new MemoryRetriever(memory);
    const before = await retriever.search({ brain_id: TEAM_A, mission_id: MISSION_ID, text: 'retry queue', now: NOW });
    for (let index = 0; index < 5; index += 1) await memory.touch('mry_loud', NOW);
    const after = await memory.get('mry_loud');
    expect(after!.lifecycle).toBe('observation');
    expect(after!.confidence).toBe(DEFAULT_MEMORY_POLICY.unvalidated_confidence_cap);
    expect(before.results[0]!.validated).toBe(false);
  });
});

describe('Phase 6 C: memory categories keep distinct semantics', () => {
  it('stores every category and hides working memory from other brains', async () => {
    const { memory } = fabric();
    for (const category of ['working', 'episodic', 'semantic', 'procedural', 'reflective'] as const) {
      await memory.capture(capture({ memory_id: `mry_${category}`, category }));
    }
    const retriever = new MemoryRetriever(memory);
    const own = await retriever.search({ brain_id: TEAM_A, mission_id: MISSION_ID, text: 'retry queue', limit: 20, now: NOW });
    expect(new Set(own.results.map((hit) => hit.category))).toEqual(
      new Set(['working', 'episodic', 'semantic', 'procedural', 'reflective']),
    );
    const other = await retriever.search({ brain_id: TEAM_B, mission_id: MISSION_ID, text: 'retry queue', limit: 20, now: NOW });
    expect(other.results.some((hit) => hit.category === 'working')).toBe(false);
  });
});

describe('Phase 6 D: retrieval is relevance, not truth', () => {
  it('ranks the relevant record and reports its real validation state before and after evaluation', async () => {
    const { memory } = fabric();
    await memory.capture(capture({ memory_id: 'mry_relevant', subject: 'retry queue', statement: 'the retry queue drops jobs', evidence_ids: ['ev_run_1', 'ev_run_2'] }));
    await memory.capture(capture({ memory_id: 'mry_noise', subject: 'dashboard colour', statement: 'the dashboard uses blue', evidence_ids: ['ev_ui_1'] }));
    const retriever = new MemoryRetriever(memory);
    const first = await retriever.search({ brain_id: TEAM_A, mission_id: MISSION_ID, text: 'retry queue drops', now: NOW });
    expect(first.results[0]!.memory_id).toBe('mry_relevant');
    expect(first.results[0]!.validated).toBe(false);
    await memory.evaluate('mry_relevant', validation(), 1, LATER);
    const second = await retriever.search({ brain_id: TEAM_A, mission_id: MISSION_ID, text: 'retry queue drops', now: LATER });
    expect(second.results[0]!.validated).toBe(true);
    expect(second.results[0]!.lifecycle).toBe('validated');
  });
});

describe('Phase 6 E: contradictory memories remain accessible', () => {
  it('returns both statements and reports the subject as contested', async () => {
    const { memory } = fabric();
    await memory.capture(capture({ memory_id: 'mry_a', statement: 'the queue drops jobs after three attempts' }));
    await memory.capture(capture({ memory_id: 'mry_b', statement: 'the queue never drops jobs', evidence_ids: ['ev_run_9'] }));
    const retriever = new MemoryRetriever(memory);
    const result = await retriever.search({ brain_id: TEAM_A, mission_id: MISSION_ID, subject: 'pipeline failure mode', now: NOW });
    expect(result.results).toHaveLength(2);
    expect(result.contradiction_groups).toEqual([
      { subject: 'pipeline failure mode', memory_ids: ['mry_a', 'mry_b'] },
    ]);
  });
});

describe('Phase 6 F: consolidation derives knowledge and keeps sources', () => {
  it('proposes a candidate whose evidence and source links survive', async () => {
    const { memory } = fabric();
    await memory.capture(capture({ memory_id: 'mry_from_a', evidence_ids: ['ev_a1', 'ev_a2'] }));
    await memory.capture(capture({ memory_id: 'mry_from_b', owner_brain_id: TEAM_B, share: 'mission', evidence_ids: ['ev_b1'] }));
    const consolidator = new Consolidator(memory);
    const scan = await consolidator.scan({ owner_brain_id: TEAM_A, mission_id: MISSION_ID, now: NOW });
    const proposal = scan.proposals.find((entry) => entry.kind === 'derive_knowledge');
    expect(proposal).toBeDefined();
    const applied = await consolidator.apply(proposal!, 'tok_derive_1', LATER);
    expect(applied.status).toBe('applied');
    const derived = await memory.get(applied.memory_id!);
    expect(derived!.lifecycle).toBe('candidate');
    expect(derived!.validation).toBeNull();
    expect(derived!.source_memory_ids).toEqual(expect.arrayContaining(['mry_from_a', 'mry_from_b']));
    expect(new Set(derived!.evidence_ids)).toEqual(new Set(['ev_a1', 'ev_a2', 'ev_b1']));
    expect(derived!.confidence).toBeLessThanOrEqual(DEFAULT_MEMORY_POLICY.unvalidated_confidence_cap);
    const source = await memory.get('mry_from_a');
    expect(source!.relationships.some((rel) => rel.type === 'derived_from' && rel.target_id === derived!.memory_id)).toBe(true);
  });
});

describe('Phase 6 G: duplicates never inflate confidence or reward', () => {
  it('returns duplicate without a new revision or a confidence bump', async () => {
    const { memory } = fabric();
    const first = await memory.capture(capture({ memory_id: 'mry_dup' }));
    const second = await memory.capture(capture({ memory_id: 'mry_dup', confidence: 0.9 }));
    expect(second.status).toBe('duplicate');
    expect(second.record.revision).toBe(1);
    expect(second.record.confidence).toBe(first.record.confidence);
    expect(await memory.revisions('mry_dup')).toHaveLength(1);
  });

  it('merges a duplicate pair onto one record and archives the rest', async () => {
    const { memory } = fabric();
    await memory.capture(capture({ memory_id: 'mry_pair_a', evidence_ids: ['ev_same'] }));
    await memory.capture(capture({ memory_id: 'mry_pair_b', evidence_ids: ['ev_same'] }));
    const consolidator = new Consolidator(memory);
    const scan = await consolidator.scan({ owner_brain_id: TEAM_A, mission_id: MISSION_ID, now: NOW });
    const merge = scan.proposals.find((entry) => entry.kind === 'merge_duplicates');
    expect(merge).toBeDefined();
    const applied = await consolidator.apply(merge!, 'tok_merge_1', LATER);
    expect(applied.status).toBe('applied');
    const canonical = await memory.get(applied.memory_id!);
    const others = [await memory.get('mry_pair_a'), await memory.get('mry_pair_b')].filter(
      (record) => record!.memory_id !== canonical!.memory_id,
    );
    expect(others[0]!.lifecycle).toBe('superseded');
    expect(others[0]!.evidence_ids).toEqual(['ev_same']);
    expect(canonical!.confidence).toBeLessThanOrEqual(DEFAULT_MEMORY_POLICY.unvalidated_confidence_cap);
  });
});

describe('Phase 6 H: superseded ≠ deleted ≠ archived', () => {
  it('keeps superseded and archived records retrievable for audit but out of default search', async () => {
    const { memory } = fabric();
    await memory.capture(capture({ memory_id: 'mry_old', evidence_ids: ['ev_old'] }));
    await memory.capture(capture({ memory_id: 'mry_new', statement: 'the queue retries five times', evidence_ids: ['ev_new'] }));
    const superseded = await memory.supersede('mry_old', 'mry_new', LATER);
    expect(superseded.previous.lifecycle).toBe('superseded');
    expect(superseded.previous.stage).toBe('superseded');
    expect(superseded.previous.evidence_ids).toEqual(['ev_old']);
    const retriever = new MemoryRetriever(memory);
    const defaultView = await retriever.search({ brain_id: TEAM_A, mission_id: MISSION_ID, subject: 'pipeline failure mode', now: LATER });
    expect(defaultView.results.some((hit) => hit.memory_id === 'mry_old')).toBe(false);
    const wide = await retriever.search({
      brain_id: TEAM_A,
      mission_id: MISSION_ID,
      subject: 'pipeline failure mode',
      include_superseded: true,
      now: LATER,
    });
    expect(wide.results.some((hit) => hit.memory_id === 'mry_old')).toBe(true);
    const archived = await memory.archive('mry_old', 'manual audit archive', LATER);
    expect(archived.lifecycle).toBe('archived');
    expect(archived.stage).toBe('archived');
    expect((await memory.get('mry_old'))!.evidence_ids).toEqual(['ev_old']);
  });
});

describe('Phase 6 I: expiry is not silent resurrection', () => {
  it('keeps an expired record expired when the fabric is rebuilt over the same port', async () => {
    const { port, memory } = fabric();
    await memory.capture(
      capture({ memory_id: 'mry_ttl', retention: { class: 'ephemeral', expires_at: '2026-12-06T01:00:00.000Z' } }),
    );
    const expired = await memory.expire(LATER);
    expect(expired).toHaveLength(1);
    const rebuilt = new MemoryFabric(port, { central_brain_id: CENTRAL });
    const recovered = await rebuilt.get('mry_ttl');
    expect(recovered!.stage).toBe('expired');
    const retriever = new MemoryRetriever(rebuilt);
    const defaultView = await retriever.search({ brain_id: TEAM_A, mission_id: MISSION_ID, now: LATER, include_unvalidated: true });
    expect(defaultView.results.some((hit) => hit.memory_id === 'mry_ttl')).toBe(false);
    const explicit = await retriever.search({ brain_id: TEAM_A, mission_id: MISSION_ID, now: LATER, include_expired: true });
    expect(explicit.results.some((hit) => hit.memory_id === 'mry_ttl')).toBe(true);
  });
});

describe('Phase 6 J: priority decay does not destroy audit evidence', () => {
  it('decays retrieval priority to the floor while every revision keeps its evidence', async () => {
    const { memory } = fabric();
    await memory.capture(capture({ memory_id: 'mry_decay', evidence_ids: ['ev_decay_1', 'ev_decay_2'] }));
    const record = (await memory.get('mry_decay'))!;
    const far = '2026-12-20T00:00:00.000Z';
    expect(effectivePriority(record, far, DEFAULT_MEMORY_POLICY)).toBe(DEFAULT_MEMORY_POLICY.priority_floor);
    const revisions = await memory.revisions('mry_decay');
    expect(revisions).toHaveLength(1);
    expect(revisions[0]!.evidence_ids).toEqual(['ev_decay_1', 'ev_decay_2']);
    expect((await memory.get('mry_decay'))!.lifecycle).toBe('observation');
  });
});

describe('Phase 6 K: integrity policy is replaceable and versioned', () => {
  it('applies a stricter policy without editing the default one', () => {
    const strict = { ...DEFAULT_INTEGRITY_POLICY, policy_id: 'phase6_integrity_v2', version: '2.0.0', high_confidence_threshold: 0.5 };
    expect(strict.policy_id).not.toBe(DEFAULT_INTEGRITY_POLICY.policy_id);
    expect(DEFAULT_INTEGRITY_POLICY.high_confidence_threshold).toBe(0.9);
    const known: KnownEvidence[] = [{ evidence_id: 'ev_one', digest: 'd1', task_id: 'tsk_1' }];
    const input = { claimed_vector: { completion: 0.8 }, evidence_ids: ['ev_one'], confidence: 0.7, task_id: 'tsk_1', assigned_task_id: 'tsk_1' };
    expect(detectRewardManipulation(input, known, DEFAULT_INTEGRITY_POLICY).flags).toEqual([]);
    expect(detectRewardManipulation(input, known, strict).flags).toContain('confidence_inflation');
  });
});

describe('Phase 6 L: self-reported success is insufficient', () => {
  it('flags a high-confidence claim with no independent evidence', () => {
    const verdict = detectRewardManipulation(
      { claimed_vector: { completion: 1 }, evidence_ids: [], confidence: 0.99, task_id: 'tsk_1', assigned_task_id: 'tsk_1' },
      [],
    );
    expect(verdict.usable).toBe(false);
    expect(verdict.flags).toContain('confidence_inflation');
  });
});

describe('Phase 6 M: colluding evaluators cannot validate a shared claim', () => {
  it('refuses the producer and under-powered or forged validations', async () => {
    const { memory } = fabric();
    await memory.capture(capture({ memory_id: 'mry_self', evidence_ids: ['ev_run_1', 'ev_run_2'] }));
    await expect(memory.evaluate('mry_self', validation({ validator_id: TEAM_A }), 1, LATER)).rejects.toThrow(HierarchyErrorLike());
    await expect(
      memory.evaluate('mry_self', validation({ evidence_ids: ['ev_run_1'], independent_sources: 1 }), 1, LATER),
    ).rejects.toThrow(/independent sources/);
    await expect(
      memory.evaluate('mry_self', validation({ evidence_ids: ['ev_forged', 'ev_run_2'] }), 1, LATER),
    ).rejects.toThrow(/does not hold/);
  });
});

describe('Phase 6 N: failure yields a learning candidate, not a success reward', () => {
  it('keeps the failed mission lesson as a hypothesis and out of planning', async () => {
    const { memory } = fabric();
    const { record } = await memory.capture(
      capture({
        memory_id: 'mry_failure_lesson',
        category: 'reflective',
        subject: 'strategy lesson',
        statement: 'add a verification step before deployment on failed missions',
        attributes: { domain: 'engineering', lesson_kind: 'strategy', lesson_value: 'incremental_verification', outcome: 'failure' },
        lifecycle: 'hypothesis',
      }),
    );
    expect(record.lifecycle).toBe('hypothesis');
    const lesson = lessonFromMemory(record);
    expect(lesson!.status).toBe('hypothesis');
    const port = new ValidatedLessons([record]);
    expect(port.validatedAdaptations('engineering')).toEqual([]);
    expect(port.candidates('engineering')).toHaveLength(1);
  });
});

describe('Phase 6 O: learning cannot rewrite evaluation policy', () => {
  it('refuses protected targets and allows ordinary ones', () => {
    for (const target of ['evaluation_policy', 'reward_policy', 'evidence_policy', 'governance', 'authority']) {
      expect(() => assertLearningTargetAllowed(target)).toThrow(/protected/);
    }
    expect(() => assertLearningTargetAllowed('strategy_selection')).not.toThrow();
  });
});

describe('Phase 6 P: plasticity proposals stay evaluated, versioned and reversible', () => {
  it('walks M2.6 proposal → validation → activation → rollback without a second engine', async () => {
    const { plasticity } = plasticityWorld();
    const proposal = await plasticity.propose({
      adaptation_id: 'adp_p6_1',
      mission_id: MISSION_ID,
      brain_id: TEAM_A,
      target_kind: 'strategy_selection',
      target_id: 'strategy.plan_first',
      risk: 'low',
      rationale: 'verified successes justify planning first',
      evidence_ids: ['ev_lesson_1', 'ev_lesson_2'],
      previous_config: { config_id: 'strategy.order', value: { order: ['plan_last', 'plan_first'] } },
      proposed_config: { config_id: 'strategy.order', value: { order: ['plan_first', 'plan_last'] } },
      expected_benefit: 'higher first-pass success',
      expected_risks: ['planning overhead'],
      evaluation_method: 'shadow comparison over five missions',
    });
    const experiment = await plasticity.startExperiment(proposal.adaptation_id);
    for (let index = 0; index < 5; index += 1) {
      await plasticity.recordSample(experiment.experiment_id, { baseline: 0.5, candidate: 0.7 });
    }
    await plasticity.completeExperiment(experiment.experiment_id);
    const validated = await plasticity.validate(proposal.adaptation_id);
    expect(validated.record.state).toBe('validated');
    const active = await plasticity.activate(proposal.adaptation_id);
    expect(active.record.state).toBe('active');
    const rolledBack = await plasticity.rollback(proposal.adaptation_id, 'benefit did not hold');
    expect(rolledBack.state).toBe('reverted');
    expect(rolledBack.rollback_config.value).toEqual({ order: ['plan_last', 'plan_first'] });
  });
});

describe('Phase 6 Q: unauthorized governance and sharing are rejected', () => {
  it('refuses a foreign brain publishing someone else’s memory', async () => {
    const { memory } = fabric();
    await memory.capture(capture({ memory_id: 'mry_owned' }));
    const sharing = new CrossBrainSharing(memory);
    await expect(
      sharing.publish({ memory_id: 'mry_owned', by_brain_id: TEAM_B, share: 'team', team_ids: ['tm_alpha'], at: LATER }),
    ).rejects.toThrow(/does not own/);
  });
});

describe('Phase 6 R: local brain learning stays scoped', () => {
  it('keeps a brain-scoped memory invisible to another brain', async () => {
    const { memory } = fabric();
    await memory.capture(capture({ memory_id: 'mry_private', share: 'brain' }));
    const sharing = new CrossBrainSharing(memory);
    const record = (await memory.get('mry_private'))!;
    expect(sharing.visibleTo(record, { brain_id: TEAM_A, mission_id: MISSION_ID })).toBe(true);
    expect(sharing.visibleTo(record, { brain_id: TEAM_B, mission_id: MISSION_ID })).toBe(false);
  });
});

describe('Phase 6 S: sharing preserves provenance and ownership', () => {
  it('publishes to a team without changing owner, provenance or statement', async () => {
    const { memory } = fabric();
    await memory.capture(capture({ memory_id: 'mry_shared' }));
    const before = (await memory.get('mry_shared'))!;
    const sharing = new CrossBrainSharing(memory);
    const published = await sharing.publish({
      memory_id: 'mry_shared',
      by_brain_id: TEAM_A,
      share: 'team',
      team_ids: ['tm_beta'],
      at: LATER,
    });
    expect(published.scope.share).toBe('team');
    expect(published.owner_brain_id).toBe(TEAM_A);
    expect(published.statement).toBe(before.statement);
    expect(published.provenance).toEqual(before.provenance);
    expect(sharing.visibleTo(published, { brain_id: TEAM_B, mission_id: MISSION_ID, team_ids: ['tm_beta'] })).toBe(true);
  });

  it('refuses global sharing of unvalidated memory', async () => {
    const { memory } = fabric();
    await memory.capture(capture({ memory_id: 'mry_unvalidated' }));
    const sharing = new CrossBrainSharing(memory);
    await expect(
      sharing.publish({ memory_id: 'mry_unvalidated', by_brain_id: TEAM_A, share: 'global', at: LATER }),
    ).rejects.toThrow(/only validated/);
  });
});

describe('Phase 6 T: knowledge sync preserves contradictions', () => {
  it('reports both sides, links them and never picks a winner', async () => {
    const { memory } = fabric();
    await memory.capture(capture({ memory_id: 'mry_alpha_view', share: 'team', team_ids: ['tm_shared'] }));
    await memory.capture(
      capture({
        memory_id: 'mry_beta_view',
        owner_brain_id: TEAM_B,
        team_ids: ['tm_shared'],
        share: 'team',
        statement: 'the queue never drops jobs',
        evidence_ids: ['ev_beta_1'],
      }),
    );
    const sharing = new CrossBrainSharing(memory);
    const sync = await sharing.sync(
      { brain_id: TEAM_A, mission_id: MISSION_ID, team_ids: ['tm_shared'] },
      { brain_id: TEAM_B, mission_id: MISSION_ID, team_ids: ['tm_shared'] },
      LATER,
    );
    expect(sync.conflicts).toHaveLength(1);
    expect(sync.conflicts[0]!.a.statement).not.toBe(sync.conflicts[0]!.b.statement);
    expect(sync.linked).toBeGreaterThan(0);
    const alpha = (await memory.get('mry_alpha_view'))!;
    const beta = (await memory.get('mry_beta_view'))!;
    expect(alpha.statement).toBe(capture({ memory_id: 'mry_alpha_view' }).statement);
    expect(beta.statement).toBe('the queue never drops jobs');
    expect(alpha.lifecycle).not.toBe('archived');
    expect(beta.lifecycle).not.toBe('archived');
  });
});

describe('Phase 6 U: interrupted consolidation resumes without duplicate commits', () => {
  it('replays a checkpoint and applies the same proposal token once', async () => {
    const { memory } = fabric();
    await memory.capture(capture({ memory_id: 'mry_resume_a', evidence_ids: ['ev_r1', 'ev_r2'] }));
    await memory.capture(capture({ memory_id: 'mry_resume_b', owner_brain_id: TEAM_B, share: 'mission', evidence_ids: ['ev_r3'] }));
    const first = new Consolidator(memory);
    const scan = await first.scan({ owner_brain_id: TEAM_A, mission_id: MISSION_ID, now: NOW });
    const checkpoint = first.checkpoint()!;
    const proposal = scan.proposals.find((entry) => entry.kind === 'derive_knowledge')!;

    const resumed = new Consolidator(memory);
    resumed.resume(checkpoint);
    const secondScan = await resumed.scan({ owner_brain_id: TEAM_A, mission_id: MISSION_ID, now: NOW });
    expect(secondScan.proposals).toEqual([]);

    const applied = await resumed.apply(proposal, 'tok_resume_1', LATER);
    const again = await resumed.apply(proposal, 'tok_resume_1', LATER);
    expect(applied.status).toBe('applied');
    expect(again.status).toBe('already_applied');
    const derived = await memory.list({});
    expect(derived.filter((record) => record.source_memory_ids.length > 0)).toHaveLength(1);
  });
});

describe('Phase 6 V: revision conflicts are detected', () => {
  it('rejects a stale evaluate and a stale port append', async () => {
    const { memory, port } = fabric();
    await memory.capture(capture({ memory_id: 'mry_cas', evidence_ids: ['ev_run_1', 'ev_run_2'] }));
    await memory.evaluate('mry_cas', validation(), 1, LATER);
    await expect(memory.evaluate('mry_cas', validation(), 1, LATER)).rejects.toThrow(/revision conflict/);
    const current = (await memory.get('mry_cas'))!;
    expect(await port.append({ ...current, revision: current.revision + 1, statement: 'changed' }, 0)).toBe('revision_conflict');
  });
});

describe('Phase 6 W: one mission does not make a universal rule', () => {
  it('scopes a lesson to its domain and out of other domains', () => {
    const port = new ValidatedLessons([lessonRecord({ memory_id: 'mry_domain_lesson', domain: 'payments', value: 'risk_first', lifecycle: 'validated' })]);
    expect(port.validatedAdaptations('payments')).toHaveLength(1);
    expect(port.validatedAdaptations('security')).toEqual([]);
  });
});

describe('Phase 6 X: validated learning reaches Phase 5 planning', () => {
  it('uses a validated strategy lesson in a controlled planning decision', async () => {
    const port = new ValidatedLessons([
      lessonRecord({ memory_id: 'mry_plan_lesson', domain: 'engineering', value: 'parallel_investigation', lifecycle: 'validated' }),
    ]);
    const built = models();
    const withLearning = new CognitivePlanningEngine({
      model_intelligence: { profiles: built.profiles, evaluations: built.evaluations, policy: policyWith() },
      now: () => NOW,
      learning: port,
    });
    const without = new CognitivePlanningEngine({
      model_intelligence: { profiles: built.profiles, evaluations: built.evaluations, policy: policyWith() },
      now: () => NOW,
    });
    const briefInput = brief();
    const learned = withLearning.plan({ brief: briefInput });
    const baseline = without.plan({ brief: briefInput });
    const learnedTrace = learned.traces.find((trace) => trace.kind === 'strategy_selection')!;
    const baselineTrace = baseline.traces.find((trace) => trace.kind === 'strategy_selection')!;
    expect(learned.plan.strategy_id).toBe('parallel_investigation');
    expect(learnedTrace.evidence_ids).toEqual(['ev_lesson_1', 'ev_lesson_2']);
    expect(learnedTrace.inputs['learning_signals']).toBe(1);
    expect(baselineTrace.evidence_ids).toEqual([]);
    expect(learnedTrace.rationale).toContain('mry_plan_lesson');
  });
});

describe('Phase 6 Y: M2.6 adversarial behaviour is untouched', () => {
  it('still refuses producer self-validation in the original learning engine', async () => {
    const { memory } = world();
    await memory.proposeKnowledge({
      memory_id: 'knw_p6_self',
      tier: 'semantic',
      state: 'candidate',
      subject: 'queue policy',
      statement: 'retry three times',
      confidence: 0.6,
      uncertainty: 0.3,
      evidence_ids: ['ev_runner_1'],
      provenance: provenance(),
      mission_id: MISSION_ID,
      brain_id: TEAM_A,
      proposed_by: TEAM_A,
      created_at: NOW,
    });
    await expect(
      memory.validateKnowledge('knw_p6_self', {
        validator_id: TEAM_A,
        validator_kind: 'evaluator',
        validated_at: LATER,
        evidence_ids: ['ev_runner_1'],
        confidence: 0.8,
        independent_sources: 2,
      }),
    ).rejects.toThrow(LearningGuardError);
  });
});

describe('Phase 6 Z: malformed and forged inputs cannot bypass validation', () => {
  it('rejects malformed memory, empty provenance and forged evidence', async () => {
    const { memory } = fabric();
    await expect(memory.capture(capture({ memory_id: 'bad_id' }))).rejects.toThrow(/mry_/);
    await expect(memory.capture(capture({ memory_id: 'mry_no_evidence', evidence_ids: [] }))).rejects.toThrow(/evidence/);
    await expect(
      memory.capture(capture({ memory_id: 'mry_no_source', provenance: { origin: 'generated', sources: [] } })),
    ).rejects.toThrow(/provenance/);
    const forged = detectRewardManipulation(
      { claimed_vector: { completion: 1 }, evidence_ids: ['ev_made_up'], confidence: 0.6, task_id: 'tsk_1', assigned_task_id: 'tsk_1' },
      [{ evidence_id: 'ev_real', digest: 'd1', task_id: 'tsk_1' }],
    );
    expect(forged.flags).toContain('provenance_forgery');
    expect(forged.usable).toBe(false);
  });

  it('flags duplicate evidence and one-sided contradiction citation', () => {
    const known: KnownEvidence[] = [
      { evidence_id: 'ev_a', digest: 'same', task_id: 'tsk_1' },
      { evidence_id: 'ev_b', digest: 'same', task_id: 'tsk_1' },
      { evidence_id: 'ev_c', digest: 'other', task_id: 'tsk_1' },
    ];
    const verdict = detectRewardManipulation(
      {
        claimed_vector: { completion: 1 },
        evidence_ids: ['ev_a', 'ev_b'],
        confidence: 0.6,
        task_id: 'tsk_1',
        assigned_task_id: 'tsk_1',
        contradictions: [{ evidence_id: 'ev_a', contradicts_evidence_id: 'ev_c' }],
      },
      known,
    );
    expect(verdict.flags).toContain('duplicate_evidence');
    expect(verdict.flags).toContain('selective_omission');
  });
});

describe('Phase 6 extras: quality measurement is honest and bounded', () => {
  it('measures retrieval precision/recall and labels comparisons as synthetic', async () => {
    const { memory } = fabric();
    await memory.capture(capture({ memory_id: 'mry_q_relevant', subject: 'retry queue' }));
    await memory.capture(capture({ memory_id: 'mry_q_noise', subject: 'ledger colour', statement: 'the ledger is green', evidence_ids: ['ev_q2'] }));
    const retriever = new MemoryRetriever(memory);
    const result = await retriever.search({ brain_id: TEAM_A, mission_id: MISSION_ID, text: 'retry queue', limit: 1, now: NOW });
    const quality = measureRetrievalQuality(result, ['mry_q_relevant']);
    expect(quality.precision).toBe(1);
    expect(quality.recall).toBe(1);
    const comparison = compareLearningOutcomes({ retrieval_precision: 0.5, repeated_failures: 3 }, { retrieval_precision: 0.8, repeated_failures: 2 }, 3);
    expect(comparison.verdict).toBe('improved');
    expect(comparison.synthetic).toBe(true);
    expect(comparison.deltas.find((delta) => delta.metric === 'repeated_failures')!.direction).toBe('improved');
  });

  it('bounds results and declares strategy versions', async () => {
    const { memory } = fabric();
    for (let index = 0; index < 6; index += 1) {
      await memory.capture(capture({ memory_id: `mry_cap_${index}`, subject: 'retry queue', statement: `retry queue variant ${index}` }));
    }
    const retriever = new MemoryRetriever(memory, [...DEFAULT_MEMORY_STRATEGIES, LEXICAL_STRATEGY]);
    const result = await retriever.search({ brain_id: TEAM_A, mission_id: MISSION_ID, text: 'retry queue', limit: 3, now: NOW });
    expect(result.results).toHaveLength(3);
    expect(result.truncated).toBe(true);
    expect(result.strategies).toContain('lexical_overlap@1.0.0');
  });

  it('records governed deletion with a tombstone that keeps the digest', async () => {
    const { memory } = fabric();
    const { record } = await memory.capture(capture({ memory_id: 'mry_deleted', evidence_ids: ['ev_del'] }));
    const tombstone = await memory.forget('mry_deleted', {
      granted_by: CENTRAL,
      scope: 'memory_deletion',
      reason: 'subject requested removal',
      granted_at: LATER,
    });
    expect(tombstone.record_digest).toBe(record.content_digest);
    expect(tombstone.last_revision).toBe(record.revision);
    const retriever = new MemoryRetriever(memory);
    const result = await retriever.search({ brain_id: TEAM_A, mission_id: MISSION_ID, now: LATER, include_unvalidated: true });
    expect(result.results.some((hit) => hit.memory_id === 'mry_deleted')).toBe(false);
    await expect(
      memory.forget('mry_deleted', { granted_by: TEAM_B, scope: 'memory_deletion', reason: 'x', granted_at: LATER }),
    ).rejects.toThrow(/may not delete/);
  });
});

function HierarchyErrorLike() {
  return /self_approval|validate its own/;
}

/** Digest helper re-exported so the fixture digest format is pinned. */
describe('Phase 6 digest', () => {
  it('is stable for the same content and changes with evidence', () => {
    const a = memoryContentDigest('subject', 'statement', ['ev_1']);
    const b = memoryContentDigest('subject', 'statement', ['ev_1']);
    const c = memoryContentDigest('subject', 'statement', ['ev_2']);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});
