import { describe, expect, it } from 'vitest';
import {
  MINIMUM_LOCAL_READER_VERSION,
  QUARANTINE_CAPABILITY,
  QUARANTINE_ENVELOPE_VERSION,
  QUARANTINE_KIND,
  isQuarantineEnvelope,
  quarantineBrain,
  readerSupportsLocalBrain,
  recoverQuarantined,
  resolveStoredBrain,
} from '../src/contracts/quarantine.js';
import type { ReaderCapability } from '../src/contracts/quarantine.js';
import { validateBrainContract } from '../src/contracts/brain.js';
import { validateBrainContractV2, validateBrainHierarchyV2 } from '../src/contracts/local-brain.js';
import { AuthorityEnforcer } from '../src/authority/enforcer.js';
import { NOW, centralBrain, localBrain } from './m2-fixtures.js';
import { teamBrain } from './fixtures.js';

const LOCAL_READER: ReaderCapability = { version: '2.0.0', capabilities: [QUARANTINE_CAPABILITY] };
const CAPABLE_BUT_OLD: ReaderCapability = { version: '1.9.0', capabilities: [QUARANTINE_CAPABILITY] };
const LEGACY_READER: ReaderCapability = { version: '1.0.0', capabilities: [] };

describe('rollback quarantine envelope', () => {
  it('wraps the original document verbatim without rewriting it', () => {
    const brain = localBrain();
    const snapshot = structuredClone(brain);
    const envelope = quarantineBrain(brain, 'rolled back to a Phase 1 reader', { now: NOW });
    expect(envelope.kind).toBe(QUARANTINE_KIND);
    expect(envelope.envelope_version).toBe(QUARANTINE_ENVELOPE_VERSION);
    expect(envelope.required_capability).toBe('local_brain');
    expect(envelope.minimum_reader_version).toBe(MINIMUM_LOCAL_READER_VERSION);
    expect(envelope.quarantined_at).toBe(NOW);
    expect(envelope.payload).toEqual(snapshot);
    expect(brain).toEqual(snapshot);
    expect(isQuarantineEnvelope(envelope)).toBe(true);
  });

  it('reads a non-local brain as active for any reader', () => {
    const resolved = resolveStoredBrain(teamBrain(), LEGACY_READER);
    expect(resolved.state).toBe('active');
    expect(resolved.brain?.brain_id).toBe('brn_team');
  });

  it('quarantines a local brain for readers without the capability or version', () => {
    for (const reader of [LEGACY_READER, CAPABLE_BUT_OLD]) {
      const resolved = resolveStoredBrain(localBrain(), reader);
      expect(resolved.state, reader.version).toBe('quarantined');
      expect(resolved.brain).toBeNull();
      expect(resolved.recoverable).toBe(true);
    }
    expect(readerSupportsLocalBrain(CAPABLE_BUT_OLD)).toBe(false);
  });

  it('reads a local brain as active only for a capable, version-floor reader', () => {
    const resolved = resolveStoredBrain(localBrain(), LOCAL_READER);
    expect(resolved.state).toBe('active');
    expect(resolved.brain?.type).toBe('local');
  });

  it('never activates an envelope automatically, even for a capable reader', () => {
    const envelope = quarantineBrain(localBrain(), 'rollback');
    const resolved = resolveStoredBrain(envelope, LOCAL_READER);
    expect(resolved.state).toBe('quarantined');
    expect(resolved.envelope).toBe(envelope);
    expect(resolved.recoverable).toBe(true);
    expect(resolveStoredBrain(envelope, LEGACY_READER).recoverable).toBe(false);
  });

  it('recovers only through an explicit call that re-validates the payload', () => {
    const brain = localBrain();
    const envelope = quarantineBrain(brain, 'rollback');
    expect(recoverQuarantined(envelope, LOCAL_READER)).toEqual(validateBrainContractV2(envelope.payload));
    expect(() => recoverQuarantined(envelope, LEGACY_READER)).toThrow(/does not support/);
    expect(() => recoverQuarantined(envelope, CAPABLE_BUT_OLD)).toThrow(/older than/);
    expect(() => recoverQuarantined({ ...envelope, payload: undefined }, LOCAL_READER)).toThrow(/payload/);
    expect(() => recoverQuarantined({ ...envelope, required_capability: 'team_brain' }, LOCAL_READER)).toThrow(
      /required_capability/,
    );
    expect(() => recoverQuarantined(teamBrain(), LOCAL_READER)).toThrow(/not a quarantine envelope/);
  });

  it('rejects a tampered or non-local payload instead of migrating it', () => {
    const envelope = quarantineBrain(localBrain(), 'rollback');
    expect(() =>
      recoverQuarantined({ ...envelope, payload: { ...localBrain(), name: '' } }, LOCAL_READER),
    ).toThrow();
    expect(() => recoverQuarantined({ ...envelope, payload: teamBrain() }, LOCAL_READER)).toThrow(/only carry a local brain/);
  });

  it('reports invalid documents without throwing', () => {
    expect(resolveStoredBrain({}, LOCAL_READER).state).toBe('invalid');
    expect(resolveStoredBrain(42, LOCAL_READER).state).toBe('invalid');
  });

  it('keeps Phase 1 direct validation of a local brain fail-closed', () => {
    expect(() => validateBrainContract(localBrain())).toThrow();
  });
});

describe('local brain hierarchy (AD-18)', () => {
  it('rejects local → local parenting', () => {
    const parent = localBrain();
    const child = localBrain({
      brain_id: 'brn_local_2' as never,
      governance: {
        parent_brain_id: 'brn_local' as never,
        child_brain_ids: [],
        arbitration: 'escalate',
        policy_inheritance: 'inherit_then_override',
      },
    });
    expect(() => validateBrainHierarchyV2([centralBrain(), teamBrain(), parent, child])).toThrow();
  });

  it('accepts a local brain under a team brain with valid ownership', () => {
    const child = localBrain();
    expect(child.governance.parent_brain_id).toBe('brn_team');
    expect(() => validateBrainHierarchyV2([centralBrain(), teamBrain(), child])).not.toThrow();
  });

  it('grants no implicit governance rights to a local brain', () => {
    const local = localBrain();
    expect(local.decision_rights).not.toContain('mission.approve');
    expect(local.decision_rights).not.toContain('resource.allocate');
    const enforcer = new AuthorityEnforcer({ brains: [centralBrain(), teamBrain(), local] });
    const governance = enforcer.check({
      request_id: 'req_ad18_governance',
      brain: local,
      area: 'mission_governance',
      action: 'decide',
      target: { domains: ['core'] },
      now: NOW,
    });
    const formation = enforcer.check({
      request_id: 'req_ad18_formation',
      brain: local,
      area: 'department_formation',
      action: 'decide',
      target: { domains: ['core'] },
      now: NOW,
    });
    expect(governance.outcome).not.toBe('allowed');
    expect(governance.reasons.map((reason) => reason.code)).toEqual(['brain_type_not_owner']);
    expect(formation.outcome).not.toBe('allowed');
    expect(formation.reasons.map((reason) => reason.code)).toEqual(['brain_type_not_owner']);
  });
});
