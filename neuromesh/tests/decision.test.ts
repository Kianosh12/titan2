import { describe, expect, it } from 'vitest';
import { MAX_RATIONALE_CHARS, findRawReasoningFields, validateBrainDecision } from '../src/contracts/decision.js';
import { AuthorityEnforcer } from '../src/authority/enforcer.js';
import { brainDecision, brainMessage, localBrain } from './m2-fixtures.js';
import { NOW } from './fixtures.js';

describe('brain decision contract', () => {
  it('accepts a well-formed decision and preserves provenance', () => {
    const decision = validateBrainDecision(brainDecision());
    expect(decision.decision_id).toBe('dec_1');
    expect(decision.provenance).toEqual({ origin: 'authored', sources: [] });
  });

  it('rejects a decision without a valid authority context', () => {
    expect(() =>
      validateBrainDecision(
        brainDecision({ authority_context: { right: 'mission.dance' as never, area: 'local_planning' } }),
      ),
    ).toThrow(/authority_context\.right/);
  });

  it('rejects an unknown evidence reference', () => {
    expect(() =>
      validateBrainDecision(brainDecision({ evidence_references: ['evd_missing' as never] }), {
        known_evidence_ids: ['evd_1'],
      }),
    ).toThrow(/unknown evidence reference/);
  });

  it('rejects a decision whose scope is refused by the authority gate', () => {
    const decision = brainDecision();
    const refused = new AuthorityEnforcer().check({
      request_id: 'req_decision_1',
      brain: localBrain(),
      area: decision.authority_context.area as never,
      action: 'decide',
      target: { domains: ['finance'] },
      now: NOW,
    });
    expect(refused.outcome).toBe('requires_escalation');
  });

  it('keeps the decision tied to mission, event/evidence and message references', () => {
    const decision = validateBrainDecision(
      brainDecision({
        input_references: [
          { kind: 'mission', id: 'msn_test' },
          { kind: 'event', id: 'evt_1' },
          { kind: 'message', id: 'msg_1' },
        ],
      }),
    );
    expect(decision.input_references.map((reference) => reference.kind)).toEqual(['mission', 'event', 'message']);
  });

  it('rejects an input reference with the wrong id shape', () => {
    expect(() =>
      validateBrainDecision(
        brainDecision({ input_references: [{ kind: 'mission', id: 'artifact-1' }] }),
      ),
    ).toThrow(/input_references\[0\]\.id/);
  });

  it('refuses to store a raw chain of thought', () => {
    const smuggled = { ...brainDecision(), chain_of_thought: 'step 1: think...' };
    expect(() => validateBrainDecision(smuggled)).toThrow(/raw reasoning traces/);
    expect(findRawReasoningFields(smuggled)).toContain('$.chain_of_thought');
    expect(
      findRawReasoningFields({ decision: { meta: { scratchpad: 'x' } } }),
    ).toEqual(['$.decision.meta.scratchpad']);
  });

  it('refuses a rationale longer than the auditable summary limit', () => {
    expect(() => validateBrainDecision(brainDecision({ rationale_summary: 'x'.repeat(MAX_RATIONALE_CHARS + 1) }))).toThrow(
      /auditable|summary of at most/,
    );
  });

  it('rejects out-of-range confidence', () => {
    expect(() => validateBrainDecision(brainDecision({ confidence: 1.2 }))).toThrow(/confidence/);
  });

  it('is not confused by a message contract next to it', () => {
    expect(() => validateBrainDecision(brainMessage() as never)).toThrow();
  });
});
