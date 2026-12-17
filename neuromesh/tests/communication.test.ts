import { describe, expect, it } from 'vitest';
import { validateBrainMessage } from '../src/contracts/brain-message.js';
import { centralBrain, brainMessage, directory, localBrain } from './m2-fixtures.js';
import { teamBrain } from './fixtures.js';

const team = teamBrain();
const local = localBrain();
const otherRoot = centralBrain({ brain_id: 'brn_root2' as never });
const brains = directory(centralBrain(), team, local, otherRoot);

describe('brain communication contract', () => {
  it('accepts a valid local_status message to the parent', () => {
    expect(validateBrainMessage(brainMessage(), { brains }).message_type).toBe('local_status');
  });

  it('rejects an unknown sender', () => {
    expect(() =>
      validateBrainMessage(brainMessage({ sender_brain_id: 'brn_ghost' as never }), { brains }),
    ).toThrow(/unknown sender brain/);
  });

  it('rejects an unknown recipient', () => {
    expect(() =>
      validateBrainMessage(brainMessage({ recipient_brain_id: 'brn_ghost' as never }), { brains }),
    ).toThrow(/unknown recipient brain/);
  });

  it('rejects an invalid correlation id', () => {
    expect(() => validateBrainMessage(brainMessage({ correlation_id: 'x' }), { brains })).toThrow(/correlation_id/);
  });

  it('rejects an incompatible schema version', () => {
    expect(() => validateBrainMessage(brainMessage({ schema_version: '2.0.0' }), { brains })).toThrow(/compatible/);
  });

  it('rejects a message to a brain outside the sender branch', () => {
    expect(() =>
      validateBrainMessage(brainMessage({ recipient_brain_id: 'brn_root2' as never }), { brains }),
    ).toThrow(/outside the sender branch/);
  });

  it('rejects an escalation sent downward', () => {
    expect(() =>
      validateBrainMessage(
        brainMessage({ sender_brain_id: 'brn_team' as never, recipient_brain_id: 'brn_local' as never, message_type: 'escalation' }),
        { brains, required_rights: {} },
      ),
    ).toThrow(/must go to an ancestor brain/);
  });

  it('accepts a mission assignment from the parent to its child when the right is held', () => {
    const message = validateBrainMessage(
      brainMessage({ sender_brain_id: 'brn_team' as never, recipient_brain_id: 'brn_local' as never, message_type: 'mission_assignment' }),
      { brains, required_rights: { mission_assignment: ['mission.plan'] } },
    );
    expect(message.message_type).toBe('mission_assignment');
  });

  it('rejects a mission assignment from a sender without the required right', () => {
    const powerless = teamBrain({ decision_rights: [] as never });
    expect(() =>
      validateBrainMessage(
        brainMessage({ sender_brain_id: 'brn_team' as never, recipient_brain_id: 'brn_local' as never, message_type: 'mission_assignment' }),
        { brains: directory(centralBrain(), powerless, local), required_rights: { mission_assignment: ['mission.plan'] } },
      ),
    ).toThrow(/lacks the right/);
  });

  it('rejects a brain addressing itself', () => {
    expect(() =>
      validateBrainMessage(brainMessage({ sender_brain_id: 'brn_team' as never, recipient_brain_id: 'brn_team' as never }), {
        brains,
      }),
    ).toThrow(/cannot address itself/);
  });
});
