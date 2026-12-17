import { describe, expect, it } from 'vitest';
import { validateBrainContract } from '../src/contracts/brain.js';
import {
  LOCAL_BRAIN_MARKER,
  classifyRollbackReadiness,
  hasLocalBrainMarker,
  quarantineBrainRecords,
  shadowValidateBrain,
  validateBrainContractV2,
  validateBrainHierarchyV2,
} from '../src/contracts/local-brain.js';
import { brain, teamBrain } from './fixtures.js';
import { centralBrain, localBrain } from './m2-fixtures.js';

describe('brain identity', () => {
  it('keeps the central brain contract valid', () => {
    expect(validateBrainContractV2(brain()).type).toBe('central');
  });

  it('keeps the team brain contract valid', () => {
    expect(validateBrainContractV2(teamBrain()).type).toBe('team');
  });

  it('accepts a local brain carrying the extension marker', () => {
    const local = validateBrainContractV2(localBrain());
    expect(local.type).toBe('local');
    expect(hasLocalBrainMarker(local)).toBe(true);
  });

  it('rejects a local brain without the marker', () => {
    const local = localBrain({ extensions: { capabilities: [] } });
    expect(() => validateBrainContractV2(local)).toThrow(/local_brain/);
  });

  it('rejects an unknown brain type even with a marker', () => {
    const unknown = { ...localBrain(), type: 'regional' };
    expect(() => validateBrainContractV2(unknown)).toThrow();
  });

  it('lets the Phase 1 validator detect the incompatible local structure', () => {
    expect(() => validateBrainContract(localBrain())).toThrow(/type/);
  });

  it('rejects the local marker on a non-local brain', () => {
    const central = centralBrain({ extensions: { capabilities: [LOCAL_BRAIN_MARKER] } });
    expect(() => validateBrainContractV2(central)).toThrow(/only valid on a local brain/);
  });

  it('forbids governance rights on a local brain', () => {
    const local = localBrain({ decision_rights: ['mission.plan', 'policy.set'] });
    expect(() => validateBrainContractV2(local)).toThrow(/policy\.set/);
  });

  it('requires a parent for a local brain', () => {
    const local = localBrain({
      governance: {
        parent_brain_id: null,
        child_brain_ids: [],
        arbitration: 'escalate',
        policy_inheritance: 'inherit_then_override',
      },
    });
    expect(() => validateBrainContractV2(local)).toThrow();
  });
});

describe('shadow validation and rollback quarantine', () => {
  it('classifies a central brain as readable by both validators', () => {
    const report = shadowValidateBrain(brain());
    expect(report.verdict).toBe('legacy_and_v2');
    expect(report.rollback).toBe('legacy_readable');
    expect(report.recommendation).toBe('accept');
  });

  it('quarantines a local brain for the legacy validator instead of upgrading it', () => {
    const report = shadowValidateBrain(localBrain());
    expect(report.legacy.accepted).toBe(false);
    expect(report.v2.accepted).toBe(true);
    expect(report.verdict).toBe('v2_only');
    expect(report.rollback).toBe('v2_only_quarantine');
    expect(report.recommendation).toBe('quarantine');
  });

  it('classifies a broken document as invalid', () => {
    expect(classifyRollbackReadiness({ brain_id: 'brn_x' })).toBe('invalid');
  });

  it('splits stored records into readable, quarantined and invalid buckets', () => {
    const buckets = quarantineBrainRecords([
      brain(),
      localBrain(),
      { brain_id: 'brn_broken', type: 'central' },
    ]);
    expect(buckets.readable).toEqual(['brn_core']);
    expect(buckets.quarantined).toEqual(['brn_local']);
    expect(buckets.invalid).toEqual(['brn_broken']);
  });
});

describe('hierarchy governance for every brain type', () => {
  it('accepts central -> team -> local', () => {
    expect(() => validateBrainHierarchyV2([centralBrain(), teamBrain(), localBrain()])).not.toThrow();
  });

  it('rejects a local brain parented by another local brain', () => {
    const first = localBrain();
    const second = localBrain({
      brain_id: 'brn_local2' as never,
      governance: {
        parent_brain_id: 'brn_local' as never,
        child_brain_ids: [],
        arbitration: 'escalate',
        policy_inheritance: 'inherit_then_override',
      },
    });
    expect(() => validateBrainHierarchyV2([centralBrain(), teamBrain(), first, second])).toThrow(/cannot parent another brain/);
  });

  it('rejects rights the parent does not hold', () => {
    const local = localBrain({
      decision_rights: ['mission.plan', 'mission.approve'],
      governance: {
        parent_brain_id: 'brn_team' as never,
        child_brain_ids: [],
        arbitration: 'escalate',
        policy_inheritance: 'inherit_then_override',
      },
    });
    const parent = teamBrain({ decision_rights: ['mission.plan'] });
    expect(() => validateBrainHierarchyV2([centralBrain(), parent, local])).toThrow(/not held by parent/);
  });

  it('rejects a domain outside a team parent scope', () => {
    const local = localBrain({
      scope: { domains: ['finance'], mission_ids: [], unit_ids: [], team_ids: [] },
      governance: {
        parent_brain_id: 'brn_team' as never,
        child_brain_ids: [],
        arbitration: 'escalate',
        policy_inheritance: 'inherit_then_override',
      },
    });
    const parent = teamBrain({ scope: { domains: ['core'], mission_ids: [], unit_ids: [], team_ids: [] } });
    expect(() => validateBrainHierarchyV2([centralBrain(), parent, local])).toThrow(/domains outside the parent scope/);
  });

  it('rejects a brain hierarchy cycle', () => {
    const parent = teamBrain();
    const child = teamBrain({
      brain_id: 'brn_team2' as never,
      governance: {
        parent_brain_id: 'brn_team2' as never,
        child_brain_ids: [],
        arbitration: 'escalate',
        policy_inheritance: 'inherit_then_override',
      },
    });
    expect(() => validateBrainHierarchyV2([centralBrain(), parent, child])).toThrow(/cycle/);
  });
});
