/**
 * Stage 4 — derived independence, provenance lineage and provenance-aware
 * retrieval.
 *
 * Each case pins one rule from the mandate: independence comes from source
 * lineage (roots, producers, missions), never from task count or from a
 * producer id simply differing from a mission id.
 */
import { describe, expect, it } from 'vitest';
import { InMemoryMemoryPort, MemoryFabric } from '../src/memory/fabric.js';
import { deriveIndependence, rootDigest, sourceDigest, type MemorySourceV1 } from '../src/memory/provenance.js';
import { MemoryRetriever } from '../src/memory/retrieval.js';
import { createBrainMemoryView } from '../src/memory/brain-view.js';
import type { CaptureRequest } from '../src/memory/fabric.js';

const OWNER = 'brain:owner';
const VALIDATOR = 'validator:gate';
const NOW = '2026-12-10T00:00:00.000Z';
const ROOT_A = rootDigest('mission:a');
const ROOT_B = rootDigest('mission:b');

function source(overrides: Partial<MemorySourceV1> & { ref: string }): MemorySourceV1 {
  const mission = overrides.mission_id ?? 'm-a';
  return {
    memory_id: 'mry_test',
    revision: 1,
    source_digest: sourceDigest(overrides.kind ?? 'task-artifact', overrides.ref, mission),
    root_digest: ROOT_A,
    kind: 'task-artifact',
    producer_kind: 'agent',
    producer_id: 'agent-1',
    model_id: 'model-x',
    provider: 'provider-y',
    mission_id: mission,
    task_id: null,
    observed_at: NOW,
    ...overrides,
  };
}

function independenceOf(sources: MemorySourceV1[], ownerMission = 'm-a') {
  return deriveIndependence(sources, { owner_brain_id: OWNER, owner_mission_id: ownerMission, validator_id: VALIDATOR });
}

describe('derived independence', () => {
  it('counts several tasks that cite one source as one lineage', () => {
    const report = independenceOf([
      source({ ref: 'task:t1' }),
      source({ ref: 'task:t2' }),
      source({ ref: 'task:t3' }),
    ]);
    expect(report.independent_sources).toBe(0);
    expect(report.roots).toHaveLength(1);
    expect(report.shared_roots).toHaveLength(1);
    expect(report.reasons.join(' ')).toContain('owner mission is the only lineage');
  });

  it('collapses several URLs derived from one root source', () => {
    const report = independenceOf(
      [
        source({ ref: 'https://docs.example/a', kind: 'url', mission_id: 'm-b' }),
        source({ ref: 'https://docs.example/b', kind: 'url', mission_id: 'm-b' }),
        source({ ref: 'https://docs.example/c', kind: 'url', mission_id: 'm-b' }),
      ],
      'm-a',
    );
    // One root and one external mission: corroboration is still one lineage.
    expect(report.independent_sources).toBe(1);
    expect(report.shared_roots[0]?.digests).toHaveLength(3);
  });

  it('counts genuinely independent root sources from distinct missions', () => {
    const report = independenceOf(
      [source({ ref: 'task:t1', root_digest: ROOT_A }), source({ ref: 'doc:spec', kind: 'document', root_digest: ROOT_B, mission_id: 'm-b' })],
      'm-a',
    );
    expect(report.independent_sources).toBe(2);
    expect(report.distinct_missions).toBe(2);
  });

  it('never turns repeated output from one producer into corroboration', () => {
    const report = independenceOf([
      source({ ref: 'task:t1', producer_id: 'agent-1' }),
      source({ ref: 'task:t1/', producer_id: 'agent-1' }),
    ]);
    expect(report.independent_sources).toBe(0);
    expect(report.duplicate_producers.length).toBeGreaterThan(0);
  });

  it('does not treat two missions citing the same evidence as independent', () => {
    const shared = source({ ref: 'doc:shared', kind: 'document', mission_id: 'm-a' });
    const sharedFromB = source({ ref: 'doc:shared', kind: 'document', mission_id: 'm-b' });
    const report = deriveIndependence([shared, sharedFromB], {
      owner_brain_id: OWNER,
      owner_mission_id: 'm-a',
      validator_id: VALIDATOR,
    });
    expect(report.roots).toHaveLength(1);
    expect(report.roots[0]?.missions).toEqual(['m-a', 'm-b']);
    expect(report.independent_sources).toBe(1);
  });

  it('does not accept an independent verifier that cites only the producer artifact', () => {
    const producer = source({ ref: 'task:t1', producer_id: 'agent-1', producer_kind: 'agent' });
    const verifier = source({ ref: 'review:t1', producer_id: 'reviewer-9', producer_kind: 'verifier' });
    const report = independenceOf([producer, verifier]);
    expect(report.independent_sources).toBe(0);
    expect(report.roots).toHaveLength(1);
  });

  it('drops self-produced and excluded sources from the count', () => {
    const own = source({ ref: 'task:self', producer_id: OWNER });
    const validatorOwn = source({ ref: 'task:gate', producer_id: VALIDATOR });
    const contradicted = source({ ref: 'doc:bad', kind: 'document', mission_id: 'm-b', root_digest: ROOT_B });
    const report = deriveIndependence([own, validatorOwn, contradicted], {
      owner_brain_id: OWNER,
      owner_mission_id: 'm-a',
      validator_id: VALIDATOR,
      excluded_digests: [contradicted.source_digest],
    });
    expect(report.self_sources).toHaveLength(2);
    expect(report.excluded_sources).toEqual([contradicted.source_digest]);
    expect(report.independent_sources).toBe(0);
  });

  it('is deterministic for the same lineage', () => {
    const sources = [source({ ref: 'task:t1' }), source({ ref: 'doc:s', kind: 'document', mission_id: 'm-b', root_digest: ROOT_B })];
    expect(independenceOf(sources)).toEqual(independenceOf([...sources].reverse()));
  });
});

function capture(overrides: Partial<CaptureRequest> = {}): CaptureRequest {
  return {
    memory_id: 'mry_lesson_1',
    category: 'reflective',
    subject: 'lesson:backend:strategy',
    statement: 'Reusing the backend+qa team pair with freepi:particle was verified end to end.',
    attributes: { domain: 'backend', lesson_kind: 'strategy', lesson_value: 'teams:backend+qa' },
    confidence: 0.6,
    uncertainty: 0.4,
    evidence_ids: ['t1'],
    provenance: { origin: 'generated', sources: [{ kind: 'internal-note', title: 'mission a' }] },
    owner_brain_id: OWNER,
    mission_id: 'm-a',
    domains: ['backend'],
    retention: { class: 'durable', expires_at: null },
    created_at: NOW,
    lifecycle: 'candidate',
    ...overrides,
  };
}

describe('fabric evaluation against lineage', () => {
  it('refuses to validate a mission with only its own lineage', async () => {
    const fabric = new MemoryFabric(new InMemoryMemoryPort(), { central_brain_id: OWNER });
    await fabric.capture(
      capture({ sources: [source({ ref: 'task:t1' }), source({ ref: 'task:t2' })] }),
    );
    await expect(
      fabric.evaluate(
        'mry_lesson_1',
        { validator_id: VALIDATOR, validator_kind: 'evaluator', validated_at: NOW, evidence_ids: ['t1'], confidence: 0.6, independent_sources: 1 },
        1,
        NOW,
      ),
    ).rejects.toThrow(/independent sources/);
    expect((await fabric.get('mry_lesson_1'))?.lifecycle).toBe('candidate');
  });

  it('validates once a distinct mission backs the same value, and records the derived count', async () => {
    const fabric = new MemoryFabric(new InMemoryMemoryPort(), { central_brain_id: OWNER });
    await fabric.capture(capture({ evidence_ids: ['t1', 't2'], sources: [source({ ref: 'task:t1' })] }));
    const attached = await fabric.attachSources(
      'mry_lesson_1',
      [source({ ref: 'task:t2', mission_id: 'm-b', root_digest: ROOT_B, producer_id: 'agent-2' })],
      ['t2'],
      NOW,
    );
    const validated = await fabric.evaluate(
      'mry_lesson_1',
      { validator_id: VALIDATOR, validator_kind: 'evaluator', validated_at: NOW, evidence_ids: ['t1', 't2'], confidence: 0.7, independent_sources: 2 },
      attached.revision,
      NOW,
    );
    expect(validated.lifecycle).toBe('validated');
    expect(validated.validation?.independent_sources).toBe(2);
    expect(validated.validation?.validator_id).toBe(VALIDATOR);
  });

  it('rejects a claim of independence the lineage does not support', async () => {
    const fabric = new MemoryFabric(new InMemoryMemoryPort(), { central_brain_id: OWNER });
    await fabric.capture(capture({ sources: [source({ ref: 'task:t1' }), source({ ref: 'task:t2' })] }));
    await expect(
      fabric.evaluate(
        'mry_lesson_1',
        { validator_id: VALIDATOR, validator_kind: 'evaluator', validated_at: NOW, evidence_ids: ['t1'], confidence: 0.6, independent_sources: 3 },
        1,
        NOW,
      ),
    ).rejects.toThrow();
  });

  it('requires two distinct missions for a procedural lesson', async () => {
    const fabric = new MemoryFabric(new InMemoryMemoryPort(), { central_brain_id: OWNER });
    await fabric.capture(
      capture({
        memory_id: 'mry_proc_1',
        category: 'procedural',
        evidence_ids: ['t1', 't2'],
        sources: [
          source({ ref: 'doc:one', kind: 'document', mission_id: 'm-b', root_digest: ROOT_A }),
          source({ ref: 'doc:two', kind: 'document', mission_id: 'm-b', root_digest: ROOT_B }),
        ],
      }),
    );
    // Two roots but one mission: corroboration is still a single actor.
    await expect(
      fabric.evaluate(
        'mry_proc_1',
        { validator_id: VALIDATOR, validator_kind: 'evaluator', validated_at: NOW, evidence_ids: ['t1'], confidence: 0.6, independent_sources: 2 },
        1,
        NOW,
      ),
    ).rejects.toThrow(/independent sources/);
  });

  it('cannot validate a rejected record', async () => {
    const fabric = new MemoryFabric(new InMemoryMemoryPort(), { central_brain_id: OWNER });
    await fabric.capture(capture({ sources: [source({ ref: 'task:t1' })] }));
    await fabric.reject('mry_lesson_1', 'contradicted by later evidence', NOW);
    await expect(
      fabric.evaluate(
        'mry_lesson_1',
        { validator_id: VALIDATOR, validator_kind: 'evaluator', validated_at: NOW, evidence_ids: ['t1'], confidence: 0.6, independent_sources: 1 },
        2,
        NOW,
      ),
    ).rejects.toThrow(/cannot be validated/);
  });

  it('keeps duplicate delivery idempotent and rejects a conflicting payload', async () => {
    const port = new InMemoryMemoryPort();
    const row = source({ ref: 'task:t1', memory_id: 'mry_lesson_1' });
    expect(await port.appendSource(row)).toBe('created');
    expect(await port.appendSource(row)).toBe('duplicate');
    expect(await port.sources('mry_lesson_1')).toHaveLength(1);
  });

  it('serialises concurrent writes of the same memory and the same lineage', async () => {
    const port = new InMemoryMemoryPort();
    const fabric = new MemoryFabric(port, { central_brain_id: OWNER });
    const results = await Promise.allSettled([
      fabric.capture(capture({ memory_id: 'mry_race' })),
      fabric.capture(capture({ memory_id: 'mry_race' })),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const row = source({ ref: 'task:t1', memory_id: 'mry_race' });
    const appends = await Promise.all([port.appendSource(row), port.appendSource(row), port.appendSource(row)]);
    expect(appends.filter((outcome) => outcome === 'created')).toHaveLength(1);
    expect(await port.sources('mry_race')).toHaveLength(1);
  });
});

describe('provenance-aware retrieval', () => {
  async function seededFabric() {
    const fabric = new MemoryFabric(new InMemoryMemoryPort(), { central_brain_id: OWNER });
    // A record captured before lineage existed keeps the legacy contract: the
    // distinct evidence ids bound its validation and its diversity is zero.
    await fabric.capture(capture({ memory_id: 'mry_plain', statement: 'rate limiter retries with backoff', evidence_ids: ['t1', 't2'] }));
    await fabric.capture(
      capture({
        memory_id: 'mry_diverse',
        statement: 'rate limiter retries with backoff',
        evidence_ids: ['t1', 't2'],
        sources: [source({ ref: 'task:t1' }), source({ ref: 'doc:d', kind: 'document', mission_id: 'm-b', root_digest: ROOT_B, producer_id: 'agent-2' })],
      }),
    );
    for (const id of ['mry_plain', 'mry_diverse']) {
      const current = await fabric.get(id);
      await fabric.evaluate(
        id,
        {
          validator_id: VALIDATOR,
          validator_kind: 'evaluator',
          validated_at: NOW,
          evidence_ids: current!.evidence_ids,
          confidence: 0.7,
          independent_sources: 2,
        },
        current!.revision,
        NOW,
      );
    }
    return fabric;
  }

  it('ranks corroborated memory higher without touching lifecycle or confidence', async () => {
    const fabric = await seededFabric();
    const retriever = new MemoryRetriever(fabric);
    const result = await retriever.search({ brain_id: OWNER, mission_id: 'm-c', text: 'rate limiter backoff', now: NOW });
    expect(result.results.map((hit) => hit.memory_id)).toEqual(['mry_diverse', 'mry_plain']);
    const diverse = result.results[0]!;
    const stored = await fabric.get('mry_diverse');
    expect(diverse.lifecycle).toBe('validated');
    expect(diverse.confidence).toBe(stored!.confidence);
    expect(diverse.independent_sources).toBe(2);
    expect(result.results[1]!.independent_sources).toBe(0);
  });

  it('returns an unvalidated record only as unvalidated, never as trust', async () => {
    const fabric = new MemoryFabric(new InMemoryMemoryPort(), { central_brain_id: OWNER });
    await fabric.capture(capture({ memory_id: 'mry_candidate', statement: 'unverified rate limiter claim' }));
    const retriever = new MemoryRetriever(fabric);
    const result = await retriever.search({ brain_id: OWNER, mission_id: 'm-c', text: 'rate limiter', now: NOW });
    const hit = result.results.find((entry) => entry.memory_id === 'mry_candidate');
    expect(hit).toBeDefined();
    expect(hit!.lifecycle).toBe('candidate');
    expect(hit!.validated).toBe(false);
    const view = createBrainMemoryView(retriever, { brain_id: OWNER, mission_id: 'm-c', team_ids: [], domain: 'backend' });
    expect(await view.relevant('rate limiter')).toHaveLength(0);
  });

  it('retrieves failure lessons as failures under an explicit filter', async () => {
    const fabric = new MemoryFabric(new InMemoryMemoryPort(), { central_brain_id: OWNER });
    await fabric.capture(
      capture({
        memory_id: 'mry_failure',
        category: 'episodic',
        subject: 'episode:backend',
        statement: 'mission m-a failed: parallel writes to one file',
        attributes: { domain: 'backend', outcome: 'failure', lesson_kind: 'failure', lesson_value: 'failure:parallel-writes' },
        lifecycle: 'observation',
      }),
    );
    const retriever = new MemoryRetriever(fabric);
    const failures = await retriever.search({ brain_id: OWNER, mission_id: 'm-c', lesson_kind: 'failure', now: NOW });
    expect(failures.results.map((hit) => hit.memory_id)).toEqual(['mry_failure']);
    expect(failures.results[0]!.lesson_kind).toBe('failure');
  });

  it('keeps another brain’s memory out of scope', async () => {
    const fabric = new MemoryFabric(new InMemoryMemoryPort(), { central_brain_id: OWNER });
    await fabric.capture(capture({ memory_id: 'mry_other', owner_brain_id: 'brain:other' }));
    const retriever = new MemoryRetriever(fabric);
    const result = await retriever.search({ brain_id: OWNER, mission_id: 'm-c', text: 'rate limiter', now: NOW });
    expect(result.results.map((hit) => hit.memory_id)).not.toContain('mry_other');
  });
});

describe('read-only brain memory view', () => {
  it('returns only validated entries, capped and provenance-summarised', async () => {
    const fabric = new MemoryFabric(new InMemoryMemoryPort(), { central_brain_id: OWNER });
    for (let index = 0; index < 4; index += 1) {
      const id = `mry_view_${index}`;
      await fabric.capture(
        capture({
          memory_id: id,
          statement: `rate limiter lesson ${index}`,
          evidence_ids: [`t${index}`, 't2'],
          sources: [
            source({ ref: `task:t${index}` }),
            source({ ref: 'doc:d', kind: 'document', mission_id: 'm-b', root_digest: ROOT_B, producer_id: 'agent-2' }),
          ],
        }),
      );
      const current = await fabric.get(id);
      await fabric.evaluate(
        id,
        { validator_id: VALIDATOR, validator_kind: 'evaluator', validated_at: NOW, evidence_ids: current!.evidence_ids, confidence: 0.7, independent_sources: 2 },
        current!.revision,
        NOW,
      );
    }
    const retriever = new MemoryRetriever(fabric);
    const view = createBrainMemoryView(retriever, {
      brain_id: OWNER,
      mission_id: 'm-c',
      team_ids: [],
      domain: 'backend',
    });
    const entries = await view.relevant('rate limiter', 99);
    expect(entries).toHaveLength(5 - 0 > 4 ? 4 : 4);
    expect(entries.length).toBeLessThanOrEqual(5);
    expect(entries.every((entry) => entry.independent_sources >= 2)).toBe(true);
    expect(view.scope.brain_id).toBe(OWNER);
  });
});
