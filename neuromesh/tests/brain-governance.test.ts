import { describe, expect, it } from 'vitest';
import { validateBrainContract, validateBrainHierarchy } from '../src/contracts/brain.js';
import { brain, teamBrain } from './fixtures.js';

describe('brain governance', () => {
  it('central brain has no parent; team brain requires one', () => {
    expect(validateBrainContract(brain()).type).toBe('central');
    expect(() =>
      validateBrainContract(
        brain({
          governance: {
            parent_brain_id: 'brn_other' as never,
            child_brain_ids: [],
            arbitration: 'central_decides',
            policy_inheritance: 'inherit_then_override',
          },
        }),
      ),
    ).toThrow(/central brain cannot have a parent/);

    expect(validateBrainContract(teamBrain()).type).toBe('team');
    expect(() =>
      validateBrainContract(
        teamBrain({
          governance: {
            parent_brain_id: null,
            child_brain_ids: [],
            arbitration: 'escalate',
            policy_inheritance: 'inherit_then_override',
          },
        } as never),
      ),
    ).toThrow(/team brain must be governed/);
  });

  it('a team brain may not exceed its parent decision rights', () => {
    const core = brain();
    const team = teamBrain({ decision_rights: ['policy.set'] });
    expect(() => validateBrainHierarchy([core, team])).toThrow(/"policy.set" exceeds parent/);
    expect(() => validateBrainHierarchy([core, teamBrain({ decision_rights: ['mission.plan'] })])).not.toThrow();
  });

  it('a team brain may not exceed its parent scope', () => {
    const core = brain();
    const team = teamBrain({
      scope: { domains: ['outside'], mission_ids: [], unit_ids: [], team_ids: [] },
    });
    expect(() => validateBrainHierarchy([core, team])).toThrow(/domain "outside" exceeds parent/);
  });

  it('hierarchy cycle and unknown parent are rejected', () => {
    const core = brain();
    const a = teamBrain({
      brain_id: 'brn_a' as never,
      governance: {
        parent_brain_id: 'brn_b' as never,
        child_brain_ids: [],
        arbitration: 'escalate',
        policy_inheritance: 'inherit_then_override',
      },
    });
    const b = teamBrain({
      brain_id: 'brn_b' as never,
      governance: {
        parent_brain_id: 'brn_a' as never,
        child_brain_ids: [],
        arbitration: 'escalate',
        policy_inheritance: 'inherit_then_override',
      },
    });
    expect(() => validateBrainHierarchy([core, a, b])).toThrow(/cycle/);
    const orphan = teamBrain({
      governance: {
        parent_brain_id: 'brn_missing' as never,
        child_brain_ids: [],
        arbitration: 'escalate',
        policy_inheritance: 'inherit_then_override',
      },
    });
    expect(() => validateBrainHierarchy([core, orphan])).toThrow(/unknown parent brain/);
  });

  it('exactly one central brain is required', () => {
    expect(() => validateBrainHierarchy([brain(), brain({ brain_id: 'brn_core2' as never })])).toThrow(/exactly one central brain/);
  });

  it('locally autonomous teams keep bounded autonomy and escalation rules', () => {
    const team = teamBrain({
      autonomy: {
        level: 'autonomous',
        decisions_within_budget: true,
        escalation_rules: ['escalate cross-team conflicts'],
      },
    });
    expect(validateBrainContract(team).autonomy.level).toBe('autonomous');
    expect(() =>
      validateBrainContract(teamBrain({ autonomy: { level: 'bounded', decisions_within_budget: true, escalation_rules: [] } })),
    ).toThrow(/escalation_rules/);
  });
});
