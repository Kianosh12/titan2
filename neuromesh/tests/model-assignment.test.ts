import { describe, expect, it } from 'vitest';
import {
  ModelAssignmentRefused,
  assertAssignmentAllowed,
  evaluateAssignments,
  evaluateRoleAssignment,
  normalizeModelId,
  providerOfRoute,
  requestedModelOfRoute,
  type AssignmentInvocation,
  type RoleModelPolicy,
} from '../src/integration/model-assignment.js';

function policy(overrides: Partial<RoleModelPolicy> = {}): RoleModelPolicy {
  return {
    role: 'central_brain',
    required_model: 'deepseek-v4.1-flash',
    requested_model: 'deepseek-v4.1-flash',
    provider: 'freepi',
    critical: true,
    on_mismatch: 'report',
    require_exact: false,
    fallback_models: [],
    ...overrides,
  };
}

function call(model_id: string | null, status = 'attributed', extra: Partial<AssignmentInvocation> = {}): AssignmentInvocation {
  return { model_id, status, channel: 'cli-bridge', ok: true, ...extra };
}

describe('model assignment contract (WP-01)', () => {
  it('confirms a role only when invocation evidence names the required model', () => {
    const assignment = evaluateRoleAssignment(policy(), [call('DeepSeek-V4.1-Flash', 'attributed', { source: 'cli-transcript' })]);

    expect(assignment.assignment_status).toBe('confirmed');
    expect(assignment.actual_model).toBe('deepseek-v4.1-flash');
    expect(assignment.required_model).toBe('deepseek-v4.1-flash');
    expect(assignment.requested_model).toBe('deepseek-v4.1-flash');
    expect(assignment.provider).toBe('cli-bridge');
    expect(assignment.attribution_status).toBe('attributed');
    expect(assignment.evidence.sources).toEqual(['cli-transcript']);
    expect(() => assertAssignmentAllowed(assignment)).not.toThrow();
  });

  it('reports a mismatch from evidence, not from the route label', () => {
    const assignment = evaluateRoleAssignment(policy(), [call('particle')]);

    expect(assignment.assignment_status).toBe('mismatch');
    expect(assignment.actual_model).toBe('particle');
    expect(assignment.reason).toContain('deepseek-v4.1-flash');
    expect(assignment.reason).toContain('particle');
  });

  it('does not refuse a mismatch unless the owner mandated exact identity', () => {
    const critical = evaluateRoleAssignment(policy(), [call('particle')]);
    expect(() => assertAssignmentAllowed(critical)).not.toThrow();

    const exact = evaluateRoleAssignment(policy({ require_exact: true }), [call('particle')]);
    let refused: unknown = null;
    try {
      assertAssignmentAllowed(exact);
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(ModelAssignmentRefused);
    expect((refused as ModelAssignmentRefused).code).toBe('model_assignment_refused');
    expect((refused as ModelAssignmentRefused).assignment.actual_model).toBe('particle');
    expect((refused as Error).message).toContain('central_brain');
    expect((refused as Error).message).toContain('require_exact');
  });

  it('keeps critical and on_mismatch as recorded policy, never as an implicit refusal', () => {
    const assignment = evaluateRoleAssignment(policy({ critical: true, on_mismatch: 'refuse' }), [call('particle')]);

    expect(assignment.critical).toBe(true);
    expect(assignment.on_mismatch).toBe('refuse');
    expect(assignment.require_exact).toBe(false);
    expect(assignment.assignment_status).toBe('mismatch');
    expect(() => assertAssignmentAllowed(assignment)).not.toThrow();
  });

  it('never lets a non-critical role veto a mission, but still records the mismatch', () => {
    const assignment = evaluateRoleAssignment(
      policy({ role: 'specialist', required_model: 'glm-5.3-flash', critical: false }),
      [call('particle')],
    );
    expect(assignment.assignment_status).toBe('mismatch');
    expect(() => assertAssignmentAllowed(assignment)).not.toThrow();
  });

  it('never treats an inferred or unknown identity as attribution', () => {
    const inferred = evaluateRoleAssignment(policy({ require_exact: true }), [call(null, 'inferred', { model_id: null })]);
    const unknown = evaluateRoleAssignment(policy({ require_exact: true }), [call(null, 'unknown')]);

    expect(inferred.assignment_status).toBe('unattributed');
    expect(inferred.actual_model).toBeNull();
    expect(inferred.attribution_status).toBe('unknown');
    expect(unknown.assignment_status).toBe('unattributed');
    expect(unknown.attributed).toBe(0);
    expect(() => assertAssignmentAllowed(unknown)).not.toThrow();
  });

  it('reports unmeasured — not unavailable — when nothing was invoked', () => {
    const assignment = evaluateRoleAssignment(policy({ require_exact: true }), []);

    expect(assignment.assignment_status).toBe('unmeasured');
    expect(assignment.measurement_status).toBe('unmeasured');
    expect(assignment.attribution_status).toBe('none');
    expect(assignment.actual_model).toBeNull();
    expect(() => assertAssignmentAllowed(assignment)).not.toThrow();
  });

  it('never confirms identity from a cached measurement', () => {
    const assignment = evaluateRoleAssignment(policy({ require_exact: true }), [], { status: 'cached' });

    expect(assignment.assignment_status).toBe('unmeasured');
    expect(assignment.measurement_status).toBe('cached');
    expect(assignment.actual_model).toBeNull();
    expect(assignment.reason).toContain('cached');
    expect(() => assertAssignmentAllowed(assignment)).not.toThrow();
  });

  it('ignores identity carried by a cached measurement even when it names the required model', () => {
    const assignment = evaluateRoleAssignment(policy({ require_exact: true }), [call('deepseek-v4.1-flash')], {
      status: 'cached',
    });
    expect(assignment.assignment_status).toBe('unmeasured');
    expect(assignment.actual_model).toBeNull();
  });

  it('reports unavailable only after every permitted invocation failed', () => {
    const exhausted = evaluateRoleAssignment(policy({ require_exact: true }), [
      call(null, 'unknown', { ok: false, model_id: null }),
      call(null, 'unknown', { ok: false, model_id: null }),
    ]);
    expect(exhausted.assignment_status).toBe('unavailable');
    expect(exhausted.evidence.failed).toBe(2);
    expect(exhausted.reason).toContain('every permitted invocation failed');
    expect(() => assertAssignmentAllowed(exhausted)).toThrowError(ModelAssignmentRefused);

    const transient = evaluateRoleAssignment(policy({ require_exact: true }), [
      call(null, 'unknown', { ok: false, model_id: null }),
      call(null, 'unknown'),
    ]);
    expect(transient.assignment_status).toBe('unattributed');
    expect(transient.evidence.failed).toBe(1);
    expect(() => assertAssignmentAllowed(transient)).not.toThrow();
  });

  it('keeps per-invocation results distinct from the role result', () => {
    const assignment = evaluateRoleAssignment(policy({ require_exact: true }), [
      call(null, 'unknown', { ok: false, model_id: null }),
      call('deepseek-v4.1-flash'),
    ]);
    expect(assignment.assignment_status).toBe('confirmed');
    expect(assignment.evidence).toEqual({
      invocations: 2,
      attributed: 1,
      failed: 1,
      sources: [],
    });
  });

  it('accepts only a declared fallback model, and labels it as a fallback', () => {
    const permitted = evaluateRoleAssignment(policy({ fallback_models: ['particle'], require_exact: true }), [call('particle')]);
    const undeclared = evaluateRoleAssignment(policy(), [call('particle')]);

    expect(permitted.assignment_status).toBe('fallback');
    expect(permitted.fallback_used).toBe(true);
    expect(permitted.fallback_from).toBe('deepseek-v4.1-flash');
    expect(permitted.fallback_to).toBe('particle');
    expect(permitted.required_model).toBe('deepseek-v4.1-flash');
    expect(permitted.requested_model).toBe('deepseek-v4.1-flash');
    expect(permitted.actual_model).toBe('particle');
    expect(() => assertAssignmentAllowed(permitted)).not.toThrow();
    expect(undeclared.assignment_status).toBe('mismatch');
    expect(undeclared.fallback_used).toBe(false);
  });

  it('records the answering model when no requirement is declared', () => {
    const assignment = evaluateRoleAssignment(policy({ required_model: null }), [call('glm-5.3-flash')]);
    expect(assignment.assignment_status).toBe('not_required');
    expect(assignment.actual_model).toBe('glm-5.3-flash');
  });

  it('refuses only the roles whose own policy mandates exact identity', () => {
    const assignments = evaluateAssignments(
      [
        policy({ require_exact: true }),
        policy({ role: 'specialist', required_model: 'glm-5.3-flash', critical: false }),
      ],
      { central_brain: [call('deepseek-v4.1-flash')], specialist: [call('particle')] },
    );

    expect(assignments.map((entry) => entry.assignment_status)).toEqual(['confirmed', 'mismatch']);
  });

  it('normalises channel prefixes, case and auto routes', () => {
    expect(normalizeModelId('FreePI:Particle ')).toBe('particle');
    expect(normalizeModelId('freepi/glm-5.3-flash')).toBe('glm-5.3-flash');
    expect(normalizeModelId('auto')).toBeNull();
    expect(normalizeModelId('  ')).toBeNull();
    expect(requestedModelOfRoute('freepi:deepseek-v4.1-flash')).toBe('deepseek-v4.1-flash');
    expect(providerOfRoute('freepi:particle')).toBe('freepi');
    expect(providerOfRoute(undefined)).toBe('freepi');
    expect(providerOfRoute('openrouter/anthropic/claude')).toBe('pool');
  });
});
