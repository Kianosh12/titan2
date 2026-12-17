import { describe, expect, it } from 'vitest';
import { IncompatibleContractError } from '../src/errors.js';
import type { ExtensionManifest } from '../src/learning/registry.js';
import {
  LearningExtensionRegistry,
  extensionIsUsable,
  resolveDependencies,
  validateExtensionManifest,
} from '../src/learning/registry.js';
import { stableHash, type LearningAlgorithm, type PatternCandidate } from '../src/learning/learning.js';
import { LearningEngine } from '../src/learning/learning.js';
import { experience, NOW, policy, SCOPE, world } from './learning-fixtures.js';

const SCHEMA = { schema_id: 'neuromesh.learning.probe', version: '1.0.0', dialect: 'custom' as const };

function manifest(overrides: Partial<ExtensionManifest> = {}): ExtensionManifest {
  return {
    extension_id: 'ext_probe',
    contract_version: '1.0.0',
    kind: 'reward_function',
    display_name: 'Probe reward function',
    capabilities: ['multi_objective', 'deterministic'],
    schemas: { input: SCHEMA, output: SCHEMA },
    resources: { max_records: 100, max_ms: 1000, max_bytes: 10_000 },
    dependencies: [],
    provenance_requirements: { min_evidence_level: 'executed', require_independent: true },
    compatibility: { core_range: '^1.0.0' },
    effects: [{ effect: 'evaluate', protected: false }],
    deterministic: true,
    lifecycle: 'active',
    health: { status: 'healthy', checked_at: NOW, detail: 'ok' },
    ...overrides,
  };
}

describe('M2.6 open extension architecture', () => {
  it('registers two implementations of the same interface and discovers them deterministically', () => {
    const registry = new LearningExtensionRegistry<{ id: string }>();
    registry.register(manifest({ extension_id: 'ext_b', capabilities: ['multi_objective'] }), { id: 'b' });
    registry.register(manifest({ extension_id: 'ext_a', capabilities: ['multi_objective', 'deterministic'] }), { id: 'a' });
    expect(registry.discover({ kind: 'reward_function', capabilities: ['multi_objective'] }).map((entry) => entry.manifest.extension_id)).toEqual([
      'ext_a',
      'ext_b',
    ]);
    const resolved = registry.resolve('reward_function', ['multi_objective']);
    expect('reason' in resolved ? resolved.reason : resolved.entry.manifest.extension_id).toContain('ambiguous');
    const exact = registry.resolve('reward_function', ['multi_objective', 'deterministic']);
    expect('entry' in exact && exact.entry.implementation.id).toBe('a');
    expect(registry.size()).toBe(2);
  });

  it('lets a new learning algorithm run without any change to the core engine', async () => {
    const { memory } = world();
    const custom: LearningAlgorithm = {
      algorithm_id: 'ext.mission_counter',
      capabilities: ['frequency_analysis'],
      discover: ({ experiences, max_patterns }) =>
        ([
          {
            pattern_id: `ptn_${stableHash('custom')}`,
            kind: 'success',
            tier: 'semantic',
            subject: 'custom:missions',
            statement: `Custom algorithm observed ${experiences.length} usable experience(s).`,
            strategy_id: null,
            capability_ids: [],
            context_signature: '',
            support: experiences.length,
            contra_support: 0,
            confidence: 0.6,
            evidence_ids: experiences.flatMap((record) => record.evidence_ids),
            algorithm_id: 'ext.mission_counter',
          },
        ] as PatternCandidate[]).slice(0, max_patterns),
    };
    const registry = new LearningExtensionRegistry<LearningAlgorithm>();
    registry.register(
      manifest({ extension_id: 'ext_counter', kind: 'learning_algorithm', capabilities: ['frequency_analysis'] }),
      custom,
    );
    const algorithm = registry.get('ext_counter').implementation;
    const engine = new LearningEngine(memory, [algorithm]);
    expect(engine.algorithms()).toEqual(['ext.mission_counter']);
    await memory.recordExperience(experience());
    await memory.recordExperience(experience());
    const learned = await engine.learn(SCOPE);
    expect(learned.proposed[0]?.algorithm_id).toBe('ext.mission_counter');
  });

  it('rejects an incompatible contract version and a protected effect', () => {
    const registry = new LearningExtensionRegistry<unknown>();
    expect(() => registry.register(manifest({ contract_version: '2.0.0' }), {})).toThrow(IncompatibleContractError);
    expect(() =>
      registry.register(manifest({ effects: [{ effect: 'authority', protected: false }] }), {}),
    ).toThrow(/protected effect/);
    expect(() =>
      registry.register(manifest({ effects: [{ effect: 'delete_memory', protected: false }] }), {}),
    ).toThrow(/must be declared protected/);
  });

  it('keeps destructive deletion behind a governance grant', () => {
    const registry = new LearningExtensionRegistry<unknown>();
    const deleting = manifest({ effects: [{ effect: 'delete_memory', protected: true }] });
    expect(() => registry.register(deleting, {})).toThrow(/governance grant/);
    const granted = manifest({ extension_id: 'ext_deleter', effects: [{ effect: 'delete_memory', protected: true }] });
    expect(
      registry.register(granted, {}, {
        governance_grant: { granted_by: 'human_operator', scope: 'memory_deletion' },
      }).manifest.extension_id,
    ).toBe('ext_deleter');
    registry.register(manifest({ extension_id: 'ext_other', effects: [{ effect: 'delete_memory', protected: true }] }), {}, { governance_grant: { granted_by: 'x', scope: 'memory_deletion' } });
  });

  it('refuses a duplicate registration and only replaces with a higher version', () => {
    const registry = new LearningExtensionRegistry<string>();
    registry.register(manifest(), 'v1');
    expect(() => registry.register(manifest(), 'v1-again')).toThrow(/already/);
    expect(() => registry.replace(manifest(), 'same')).toThrow(/higher contract version/);
    registry.replace(manifest({ contract_version: '1.1.0' }), 'v1.1');
    expect(registry.get('ext_probe').implementation).toBe('v1.1');
    expect(registry.get('ext_probe', '1.0.0').implementation).toBe('v1');
  });

  it('disables, reports health and resolves dependencies explicitly', () => {
    const registry = new LearningExtensionRegistry<unknown>();
    registry.register(manifest({ extension_id: 'ext_base', kind: 'memory_store' }), {});
    registry.register(manifest({ extension_id: 'ext_layer', kind: 'index_strategy', dependencies: ['ext_base'] }), {});
    expect(resolveDependencies(registry, registry.get('ext_layer').manifest)).toEqual({ ok: true, order: ['ext_base', 'ext_layer'] });
    const orphan = manifest({ extension_id: 'ext_orphan', dependencies: ['ext_missing'] });
    expect(resolveDependencies(registry, validateExtensionManifest(orphan))).toEqual({ ok: false, missing: ['ext_missing'] });

    registry.setLifecycle('ext_layer', 'disabled');
    expect(registry.discover({ kind: 'index_strategy' })).toHaveLength(0);
    expect(registry.discover({ kind: 'index_strategy', include_disabled: true })).toHaveLength(1);

    registry.setLifecycle('ext_layer', 'active');
    registry.reportHealth('ext_layer', { status: 'unhealthy', checked_at: NOW, detail: 'index rebuilt' });
    const stale = Date.parse(NOW) + 10 * 60_000;
    expect(extensionIsUsable(registry.get('ext_layer'), stale)).toBe(false);
    expect(extensionIsUsable(registry.get('ext_layer'), Date.parse(NOW))).toBe(false);

    registry.reportHealth('ext_layer', { status: 'healthy', checked_at: NOW, detail: 'ok' });
    expect(extensionIsUsable(registry.get('ext_layer'), Date.parse(NOW))).toBe(true);
  });

  it('lists registry capabilities without changing source', () => {
    const registry = new LearningExtensionRegistry<unknown>();
    registry.register(manifest(), {});
    const listed = registry.manifests();
    expect(listed[0]?.provenance_requirements.require_independent).toBe(true);
    expect(listed[0]?.resources.max_records).toBe(100);
    expect(policy().min_independent_sources).toBe(2);
  });
});
