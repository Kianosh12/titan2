import { describe, expect, it } from 'vitest';
import { COGNITIVE_STAGES } from '../src/cognitive/contracts.js';
import {
  CYCLE_TERMINAL_NODES,
  applyCycleTransition,
  assertStageSequence,
  assertStagesCovered,
  createCycleState,
  isTerminalNode,
  validateStageTransition,
} from '../src/cognitive/cycle.js';
import { NOW } from './cognitive-fixtures.js';
import {
  assertTraceSafe,
  assembleTrace,
  buildTraceEntry,
  summarizeForTrace,
  validateCycleTrace,
} from '../src/cognitive/trace.js';

function traceEntry(overrides: Record<string, unknown> = {}) {
  return buildTraceEntry({
    mission_id: 'msn_test',
    brain_id: 'brn_local',
    brain_type: 'local',
    cycle_id: 'cyc_test_1',
    stage_id: 'context',
    engine_id: 'context',
    engine_version: '1.0.0',
    attempt: 1,
    status: 'ok',
    input: { objective: 'bounded' },
    output: { boundaries: ['ownership'] },
    evidence_refs: [],
    decision_refs: [],
    retry_count: 0,
    failure: null,
    order: 1,
    at: NOW,
    ...overrides,
  });
}

describe('cognitive cycle state machine', () => {
  it('accepts the forward sequence through all ten stages', () => {
    expect(() => assertStageSequence(COGNITIVE_STAGES)).not.toThrow();
    expect(() =>
      assertStageSequence([...COGNITIVE_STAGES, 'evidence_critique', 'decision', 'execution', 'evaluation', 'completed']),
    ).not.toThrow();
    expect(() => assertStagesCovered(COGNITIVE_STAGES)).not.toThrow();
    expect(() => assertStagesCovered(['context', 'intent_outcome'])).toThrow(/skipped required stages/);
  });

  it('rejects invalid transitions and keeps score of the reason', () => {
    expect(validateStageTransition('context', 'planning').ok).toBe(false);
    expect(validateStageTransition('evaluation', 'context').ok).toBe(false);
    expect(validateStageTransition('completed', 'planning').ok).toBe(false);
    expect(validateStageTransition('context', 'failed').ok).toBe(true);
    expect(validateStageTransition('constraints_unknowns', 'cancelled').ok).toBe(true);
    expect(validateStageTransition('evidence_critique', 'planning').ok).toBe(true);
    expect(validateStageTransition('evaluation', 'replanning').ok).toBe(true);
    expect(validateStageTransition('replanning', 'evidence_critique').ok).toBe(true);
    expect(validateStageTransition('decision', 'execution').ok).toBe(true);
  });

  it('applies transitions immutably and refuses an illegal step', () => {
    const state = createCycleState({
      cycle_id: 'cyc_test_1',
      mission_id: 'msn_test',
      brain_id: 'brn_local',
      brain_type: 'local',
    });
    const next = applyCycleTransition(state, 'intent_outcome', { reason: 'context done', at: NOW });
    expect(next.stage).toBe('intent_outcome');
    expect(next.order).toBe(1);
    expect(next.transitions).toHaveLength(1);
    expect(state.stage).toBe('context');
    expect(() => applyCycleTransition(state, 'execution', { reason: 'skip', at: NOW })).toThrow(/may not transition/);
    expect(() => createCycleState({ cycle_id: 'bad', mission_id: 'msn_test', brain_id: 'brn_local', brain_type: 'local' })).toThrow();
    expect(isTerminalNode('completed')).toBe(true);
    expect(CYCLE_TERMINAL_NODES).toContain('cancelled');
  });
});

describe('cycle trace contract', () => {
  it('redacts secret-looking keys and omits raw reasoning before anything is stored', () => {
    const summary = summarizeForTrace({
      authorization: 'Bearer abc',
      api_key: 'sk-live',
      thoughts: 'the raw chain of thought',
      nested: { reasoning: 'step by step', safe: 'visible' },
    });
    expect(summary).not.toContain('Bearer');
    expect(summary).not.toContain('sk-live');
    expect(summary).not.toContain('step by step');
    expect(summary).not.toContain('authorization');
    expect(summary).not.toContain('api_key');
    expect(summary).toContain('redacted_field_count');
    expect(summary).toContain('omitted_reasoning_field_count');
    expect(summary).toContain('visible');
  });

  it('rejects a trace payload that still carries raw reasoning or a live secret', () => {
    expect(() => assertTraceSafe({ chain_of_thought: 'raw' })).toThrow(/raw reasoning/);
    expect(() => assertTraceSafe({ token: 'live-secret' })).toThrow(/sensitive key/);
    expect(() => assertTraceSafe({ reasoning: 'private' })).toThrow(/raw reasoning key/);
    expect(() => assertTraceSafe({ redacted_field_count: 1 })).not.toThrow();
  });

  it('builds ordered, inspectable entries and validates completeness', () => {
    const entries = [
      traceEntry(),
      traceEntry({ stage_id: 'intent_outcome', engine_id: 'perception', order: 2 }),
      traceEntry({
        stage_id: 'decision',
        engine_id: 'decision',
        order: 3,
        decision_refs: ['dec_1'],
        output: { selected_plan_id: 'pln_test_1' },
      }),
    ];
    const trace = assembleTrace({
      cycle_id: 'cyc_test_1',
      mission_id: 'msn_test',
      brain_id: 'brn_local',
      brain_type: 'local',
      entries,
      final_status: 'running',
    });
    expect(trace.stages_executed).toEqual(['context', 'intent_outcome', 'decision']);
    expect(trace.complete).toBe(true);
    expect(() => validateCycleTrace(trace, { required_stages: trace.stages_executed })).not.toThrow();
    expect(() => validateCycleTrace(trace)).toThrow(/missing required stage/);

    const outOfOrder = assembleTrace({
      cycle_id: 'cyc_test_1',
      mission_id: 'msn_test',
      brain_id: 'brn_local',
      brain_type: 'local',
      entries: [traceEntry({ order: 2 }), traceEntry({ order: 1 })],
      final_status: 'running',
    });
    expect(() => validateCycleTrace(outOfOrder, { required_stages: ['context'] })).toThrow(/order must increase/);

    const missingDecision = assembleTrace({
      cycle_id: 'cyc_test_1',
      mission_id: 'msn_test',
      brain_id: 'brn_local',
      brain_type: 'local',
      entries: [
        traceEntry({
          stage_id: 'decision',
          engine_id: 'decision',
          order: 1,
          decision_refs: [],
        }),
      ],
      final_status: 'running',
    });
    expect(() => validateCycleTrace(missingDecision, { required_stages: ['decision'] })).toThrow(/must reference its decision/);
  });

  it('requires failure information on failed entries only', () => {
    const trace = assembleTrace({
      cycle_id: 'cyc_test_1',
      mission_id: 'msn_test',
      brain_id: 'brn_local',
      brain_type: 'local',
      entries: [traceEntry({ status: 'failed', failure: null })],
      final_status: 'failed',
    });
    expect(() => validateCycleTrace(trace, { required_stages: ['context'] })).toThrow(/needs failure information/);
  });
});
