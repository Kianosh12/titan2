import { describe, expect, it } from 'vitest';
import {
  COGNITIVE_ENGINE_IDS,
  COGNITIVE_ENGINE_RESPONSIBILITIES,
  COGNITIVE_STAGE_ENGINES,
  COGNITIVE_STAGES,
  cognitiveError,
  validateEngineContract,
  validateEngineInput,
  validateEngineOutput,
  validateEngineRequest,
  validateEngineResult,
} from '../src/cognitive/contracts.js';
import type { CognitiveEngineId, CritiqueOutput, EngineResultOk, Plan } from '../src/cognitive/contracts.js';
import { validateCritiqueOutput } from '../src/cognitive/contracts.js';
import { CognitiveEngineRegistry } from '../src/cognitive/registry.js';
import { CognitiveRuntimeError } from '../src/cognitive/errors.js';
import { InMemoryCognitiveMemory, createMemoryEntry } from '../src/cognitive/memory.js';
import {
  NOW,
  criticEngine,
  deterministicRegistry,
  engineContract,
  engineContract as contract,
  perceptionEngine,
  testMission,
} from './cognitive-fixtures.js';

const VALID_OUTPUTS: Record<CognitiveEngineId, unknown> = {
  perception: {
    entities: [{ entity_id: 'ent_1', label: 'mission', kind: 'mission' }],
    signals: [{ signal_id: 'sig_1', kind: 'intent', description: 'do it', severity: 'low' }],
    facts: [{ fact_id: 'fact_1', statement: 'bounded', source: 'mission', confidence: 1 }],
    ambiguities: [],
    intent: 'do it',
    expected_outcomes: ['done'],
  },
  context: {
    mission_context: { objective: 'do it', constraints: [], criteria: ['done'] },
    organization_context: { brain_id: 'brn_local', parent_brain_id: null, domain: 'core' },
    ownership_context: { domains: ['core'], department_ids: [], unit_ids: [], team_ids: [] },
    execution_context: { budget_units: 10, max_retries: 1, allowed_domains: ['core'] },
    boundaries: ['ownership'],
    provenance: { origin: 'generated', sources: [] },
  },
  semantic: {
    concepts: [{ concept_id: 'cpt_1', label: 'bounded', kind: 'constraint', normalized: 'bounded' }],
    relations: [],
    terminology: { bounded: 'bounded' },
    conflicts: [],
  },
  knowledge: {
    evidence: [
      {
        evidence_id: 'evd_1',
        source: { kind: 'document', ref: 'brief.md' },
        statement: 'bounded plan',
        observed_at: NOW,
        confidence: 0.9,
        freshness: 'current',
        retrieved_by: 'test',
      },
    ],
    gaps: [],
  },
  hypothesis: {
    hypotheses: [
      {
        hypothesis_id: 'hyp_1',
        statement: 'a bounded change works',
        assumptions: [],
        supporting_evidence: ['evd_1'],
        contradicting_evidence: [],
        uncertainty: 0.2,
      },
    ],
  },
  planning: {
    plan: {
      plan_id: 'pln_test_1',
      version: 1,
      mission_id: 'msn_test',
      brain_id: 'brn_local',
      origin: 'initial',
      steps: [
        {
          step_id: 'stp_1',
          action: 'apply',
          depends_on: [],
          expected_outcome: 'applied',
          constraints: [],
          verification: 'tests pass',
          scope: { domains: ['core'], mission_ids: [], unit_ids: [], team_ids: [] },
        },
      ],
      created_at: NOW,
      provenance: { origin: 'generated', sources: [] },
    },
  },
  critic: {
    verdict: 'accept',
    findings: [],
    missing_evidence: [],
    contradictions: [],
    risks: [],
    failure_conditions: [],
  },
  decision: {
    decision: {
      decision_id: 'dec_1',
      mission_id: 'msn_test',
      brain_id: 'brn_local',
      decision_type: 'planning',
      authority_context: { right: 'mission.plan', area: 'local_planning' },
      scope: { domains: ['core'], mission_ids: [], unit_ids: [], team_ids: [] },
      input_references: [{ kind: 'mission', id: 'msn_test' }],
      evidence_references: ['evd_1'],
      rationale_summary: 'bounded plan',
      selected_action: 'execute',
      alternatives: ['escalate'],
      confidence: 0.8,
      created_at: NOW,
      version: '1.0.0',
      provenance: { origin: 'generated', sources: [] },
    },
    selected_plan_id: 'pln_test_1',
    rejected_plan_ids: [],
    criteria: [{ criterion: 'evidence', score: 0.8 }],
    action: 'execute',
  },
  executive: {
    report: {
      plan_id: 'pln_test_1',
      steps: [{ step_id: 'stp_1', status: 'succeeded', outcome: 'applied', evidence_refs: [], failure: null }],
      outcome: 'succeeded',
      failures: [],
    },
  },
  memory: {
    notes: [{ key: 'k', summary: 's' }],
    unresolved: [],
  },
};

function request(engineId: CognitiveEngineId) {
  return {
    engine_id: engineId,
    engine_version: '1.0.0',
    mission_id: 'msn_test',
    brain_id: 'brn_local',
    cycle_id: 'cyc_test_1',
    stage: COGNITIVE_STAGES[0],
    attempt: 1,
    input: {},
  };
}

describe('cognitive engine contracts', () => {
  it('declares all ten responsibilities and a stage mapping for every stage', () => {
    expect(COGNITIVE_ENGINE_IDS).toHaveLength(10);
    expect(Object.keys(COGNITIVE_ENGINE_RESPONSIBILITIES).sort()).toEqual([...COGNITIVE_ENGINE_IDS].sort());
    for (const stage of COGNITIVE_STAGES) {
      expect(COGNITIVE_STAGE_ENGINES[stage].length).toBeGreaterThan(0);
      for (const engine of COGNITIVE_STAGE_ENGINES[stage]) expect(COGNITIVE_ENGINE_IDS).toContain(engine);
    }
  });

  it('validates each engine contract, its version and its capability declaration', () => {
    for (const engineId of COGNITIVE_ENGINE_IDS) {
      const parsed = validateEngineContract(engineContract(engineId));
      expect(parsed.engine_id).toBe(engineId);
      expect(parsed.capabilities.deterministic).toBe(true);
    }
    expect(() => validateEngineContract({ ...contract('planning'), engine_version: 'not-a-version' })).toThrow();
    expect(() => validateEngineContract({ ...contract('planning'), engine_id: 'unknown' })).toThrow();
    expect(() =>
      validateEngineContract({ ...contract('planning'), contract_version: '9.0.0' }),
    ).toThrow(/major version/);
    expect(() =>
      validateEngineContract({ ...contract('planning'), capabilities: { deterministic: 'yes' } }),
    ).toThrow();
  });

  it('validates the request and result envelopes with structured failures', () => {
    expect(validateEngineRequest(request('planning'))).toMatchObject({ engine_id: 'planning', attempt: 1 });
    expect(() => validateEngineRequest({ ...request('planning'), attempt: 0 })).toThrow();
    expect(() => validateEngineRequest({ ...request('planning'), stage: 'nope' })).toThrow();
    const failed = {
      status: 'failed',
      error: cognitiveError('execution_failed', 'step failed'),
      capabilities_used: [],
      evidence_refs: [],
      provenance: {
        engine_id: 'executive',
        engine_version: '1.0.0',
        stage: 'execution',
        attempt: 1,
        order: 1,
        at: NOW,
      },
    };
    expect(validateEngineResult(failed)).toMatchObject({ status: 'failed' });
    expect(() => validateEngineResult({ ...failed, error: undefined })).toThrow();
    expect(() =>
      validateEngineResult({ ...failed, status: 'ok', output: {}, error: cognitiveError('cancelled', 'x') }),
    ).toThrow();
    expect(() =>
      validateEngineResult({ ...failed, status: 'ok', output: {}, confidence: 2 }),
    ).toThrow(/between 0 and 1/);
  });

  it('validates every engine output boundary and rejects empty payloads', () => {
    for (const engineId of COGNITIVE_ENGINE_IDS) {
      expect(() => validateEngineOutput(engineId, VALID_OUTPUTS[engineId])).not.toThrow();
      expect(() => validateEngineOutput(engineId, {})).toThrow();
    }
  });

  it('validates every engine input boundary and rejects empty payloads', () => {
    for (const engineId of COGNITIVE_ENGINE_IDS) {
      expect(() => validateEngineInput(engineId, {})).toThrow();
    }
    expect(() =>
      validateEngineInput('planning', {
        mission: VALID_OUTPUTS.perception,
        context: VALID_OUTPUTS.context,
        semantic: VALID_OUTPUTS.semantic,
        hypothesis: VALID_OUTPUTS.hypothesis,
        evidence: [],
        previous_plan: null,
        critique: null,
        revision_reason: null,
      }),
    ).toThrow();
  });

  it('rejects plans with cycles or dangling dependencies', () => {
    const plan = structuredClone((VALID_OUTPUTS.planning as { plan: Record<string, unknown> }).plan) as {
      steps: { step_id: string; depends_on: string[] }[];
    };
    plan.steps[0]!.depends_on = ['missing'];
    expect(() => validateEngineOutput('planning', { plan })).toThrow(/unknown step/);
    plan.steps[0]!.depends_on = ['stp_1'];
    expect(() => validateEngineOutput('planning', { plan })).toThrow(/cannot depend on itself/);
  });
});

describe('critic evidence rules', () => {
  it('flags missing evidence and semantic contradictions, and only blocks on blocking findings', () => {
    const engine = criticEngine();
    const plan = (VALID_OUTPUTS.planning as { plan: Plan }).plan;
    const result = engine.run({
      engine_id: 'critic',
      engine_version: '1.0.0',
      mission_id: 'msn_test',
      brain_id: 'brn_local',
      cycle_id: 'cyc_test_1',
      stage: 'evidence_critique',
      attempt: 1,
      input: {
        mission: testMission(),
        context: VALID_OUTPUTS.context,
        plan,
        hypothesis: VALID_OUTPUTS.hypothesis,
        evidence: [],
        semantic: {
          ...(VALID_OUTPUTS.semantic as Record<string, unknown>),
          conflicts: [{ conflict_id: 'sem_1', terms: ['increase', 'decrease'], description: 'both', severity: 'high' }],
        },
      } as never,
    }) as EngineResultOk<CritiqueOutput>;
    expect(result.status).toBe('ok');
    const output = result.output;
    expect(output.findings.map((finding) => finding.code)).toEqual(
      expect.arrayContaining(['missing_evidence', 'contradiction']),
    );
    expect(output.missing_evidence).toHaveLength(1);
    expect(output.contradictions).toHaveLength(1);
    expect(output.verdict).toBe('accept');
    expect(() => validateCritiqueOutput(output)).not.toThrow();
  });
});

describe('cognitive engine registry', () => {
  it('registers the ten deterministic fixtures and resolves them by id', () => {
    const registry = deterministicRegistry();
    expect(registry.contracts()).toHaveLength(10);
    for (const engineId of COGNITIVE_ENGINE_IDS) expect(registry.has(engineId)).toBe(true);
    expect(registry.require('planning').contract.engine_id).toBe('planning');
    expect(() => registry.require('knowledge', '9.9.9')).toThrow(/no knowledge engine registered/);
  });

  it('refuses model-inference, non-deterministic and external-side-effect engines by default', () => {
    const registry = new CognitiveEngineRegistry();
    const inferring = { ...perceptionEngine(), contract: engineContract('perception', { uses_model_inference: true }) };
    expect(() => registry.register(inferring)).toThrow(CognitiveRuntimeError);
    try {
      registry.register(inferring);
    } catch (error) {
      expect((error as CognitiveRuntimeError).code).toBe('model_inference_unavailable');
    }
    expect(() => registry.register(inferring, { allowModelInference: true })).not.toThrow();

    const nondeterministic = { ...perceptionEngine(), contract: engineContract('perception', { deterministic: false }) };
    expect(() => registry.register(nondeterministic)).toThrow(/deterministic/);

    const external = { ...perceptionEngine(), contract: engineContract('perception', { side_effects: 'declared_external' }) };
    expect(() => registry.register(external)).toThrow(/external side effects/);
  });

  it('rejects duplicates unless replacement is explicit, and replaces without touching the runtime', () => {
    const registry = new CognitiveEngineRegistry();
    const engine = perceptionEngine();
    registry.register(engine);
    expect(() => registry.register(perceptionEngine())).toThrow(/already registered/);
    registry.register(perceptionEngine(), { replace: true });
    expect(registry.contracts()).toHaveLength(1);

    const upgraded = { ...perceptionEngine(), contract: { ...engineContract('perception'), engine_version: '1.1.0' } };
    registry.register(upgraded);
    expect(registry.versions('perception')).toEqual(['1.0.0', '1.1.0']);
    expect(registry.get('perception')!.contract.engine_version).toBe('1.1.0');
    expect(registry.get('perception', '1.0.0')!.contract.engine_version).toBe('1.0.0');

    const copy = registry.clone();
    copy.register(perceptionEngine(), { replace: true });
    expect(copy.contracts()).toHaveLength(2);
  });
});

describe('cognitive memory contract', () => {
  const scope = { mission_id: 'msn_test', brain_id: 'brn_local' };
  const entry = (tier: 'working' | 'durable', key: string) =>
    createMemoryEntry({
      tier,
      mission_id: 'msn_test',
      brain_id: 'brn_local',
      key,
      summary: `${tier} ${key}`,
      created_at: NOW,
      provenance: { origin: 'generated', sources: [] },
    });

  it('separates working context from durable records and scopes them to mission and brain', () => {
    const memory = new InMemoryCognitiveMemory();
    memory.write(entry('working', 'stage:context'), scope);
    memory.write(entry('durable', 'decision:1'), scope);
    expect(memory.list('working', scope)).toHaveLength(1);
    expect(memory.list('durable', scope)).toHaveLength(1);
    expect(memory.read('working', 'stage:context', scope)?.tier).toBe('working');
    expect(memory.list('working', { mission_id: 'msn_other', brain_id: 'brn_local' })).toHaveLength(0);
    expect(memory.clearWorking(scope)).toBe(1);
    expect(memory.list('working', scope)).toHaveLength(0);
    expect(memory.list('durable', scope)).toHaveLength(1);
  });

  it('refuses a write that crosses its mission or brain boundary', () => {
    const memory = new InMemoryCognitiveMemory();
    expect(() => memory.write(entry('working', 'x'), { mission_id: 'msn_other', brain_id: 'brn_local' })).toThrow(
      /crosses its mission or brain boundary/,
    );
  });
});
