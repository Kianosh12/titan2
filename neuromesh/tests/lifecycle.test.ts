import { describe, expect, it } from 'vitest';
import { AGENT_TRANSITIONS, LifecycleMachine, MISSION_TRANSITIONS, systemClock } from '../src/lifecycle/machine.js';
import type { AgentLifecycleState } from '../src/contracts/agent.js';
import type { MissionState } from '../src/contracts/mission.js';
import { ValidationError } from '../src/errors.js';

const clock = { now: () => '2026-12-05T00:00:00.000Z' };

function missionMachine(max_attempts = 2) {
  return new LifecycleMachine<MissionState>({
    initial: 'created',
    transitions: MISSION_TRANSITIONS,
    clock,
    max_attempts,
  });
}

describe('lifecycle', () => {
  it('mission reaches completed through legal transitions', () => {
    const machine = missionMachine();
    machine.transition('initializing', 'boot');
    machine.transition('ready', 'dependencies loaded');
    machine.transition('running', 'mission accepted');
    machine.transition('waiting', 'waiting for approval');
    machine.transition('running', 'approval received');
    machine.transition('completed', 'evidence verified');
    expect(machine.state).toBe('completed');
    expect(machine.isTerminal()).toBe(true);
    expect(machine.history).toEqual([
      { from: 'created', to: 'initializing', at: clock.now(), reason: 'boot' },
      { from: 'initializing', to: 'ready', at: clock.now(), reason: 'dependencies loaded' },
      { from: 'ready', to: 'running', at: clock.now(), reason: 'mission accepted' },
      { from: 'running', to: 'waiting', at: clock.now(), reason: 'waiting for approval' },
      { from: 'waiting', to: 'running', at: clock.now(), reason: 'approval received' },
      { from: 'running', to: 'completed', at: clock.now(), reason: 'evidence verified' },
    ]);
  });

  it('illegal transition is rejected', () => {
    const machine = missionMachine();
    expect(() => machine.transition('completed', 'skip everything')).toThrow(ValidationError);
    expect(machine.state).toBe('created');
    machine.transition('initializing', 'boot');
    expect(machine.can('running')).toBe(false);
    expect(machine.can('ready')).toBe(true);
  });

  it('failed mission retries at most max_attempts', () => {
    const machine = missionMachine(2);
    machine.transition('initializing', 'boot');
    machine.transition('failed', 'provider down');
    machine.transition('initializing', 'retry 1');
    machine.transition('failed', 'provider down again');
    expect(machine.attempts).toBe(2);
    expect(machine.can('initializing')).toBe(false);
    expect(() => machine.transition('initializing', 'retry 2')).toThrow(/attempt budget 2\/2 exhausted/);
    machine.transition('cancelled', 'operator stopped');
    expect(machine.isTerminal()).toBe(true);
  });

  it('agent lifecycle enforces its own table', () => {
    const machine = new LifecycleMachine<AgentLifecycleState>({
      initial: 'defined',
      transitions: AGENT_TRANSITIONS,
      clock,
    });
    machine.transition('registered', 'catalog load');
    machine.transition('ready', 'validated');
    machine.transition('assigned', 'mission assigned');
    machine.transition('running', 'started');
    machine.transition('waiting', 'blocked on tool');
    machine.transition('running', 'tool returned');
    machine.transition('suspended', 'operator pause');
    machine.transition('ready', 'resumed');
    machine.transition('retired', 'catalog unload');
    expect(machine.isTerminal()).toBe(true);
    expect(() => machine.transition('ready', 'resurrect')).toThrow(ValidationError);
  });

  it('system clock returns an ISO timestamp', () => {
    expect(Number.isNaN(Date.parse(systemClock.now()))).toBe(false);
  });
});
