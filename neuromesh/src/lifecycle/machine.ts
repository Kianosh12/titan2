import { ValidationError } from '../errors.js';
import type { AgentLifecycleState } from '../contracts/agent.js';
import type { MissionState } from '../contracts/mission.js';

/**
 * Two lifecycles share one engine: missions and agents. Transition tables are
 * explicit data, so an illegal transition is a validation error, never a
 * silent state assignment. Mission states come from the mission contract, so
 * the vocabulary exists exactly once.
 */
export type MissionLifecycleState = MissionState;
export type LifecycleState = MissionLifecycleState;

export const MISSION_TRANSITIONS: Readonly<Record<MissionState, readonly MissionState[]>> = {
  created: ['initializing', 'cancelled'],
  initializing: ['ready', 'failed', 'cancelled'],
  ready: ['running', 'cancelled'],
  running: ['waiting', 'paused', 'completed', 'failed', 'cancelled'],
  waiting: ['running', 'failed', 'cancelled'],
  paused: ['running', 'cancelled'],
  completed: [],
  failed: ['initializing', 'cancelled'],
  cancelled: [],
};

export const AGENT_TRANSITIONS: Readonly<Record<AgentLifecycleState, readonly AgentLifecycleState[]>> = {
  defined: ['registered', 'retired'],
  registered: ['ready', 'retired'],
  ready: ['assigned', 'suspended', 'retired'],
  assigned: ['running', 'suspended', 'retired'],
  running: ['waiting', 'suspended', 'retired'],
  waiting: ['running', 'suspended', 'retired'],
  suspended: ['ready', 'retired'],
  retired: [],
};

export interface TransitionRecord<S extends string> {
  from: S;
  to: S;
  at: string;
  reason: string;
}

export interface Clock {
  now(): string;
}

export const systemClock: Clock = { now: () => new Date().toISOString() };

export class LifecycleMachine<S extends string> {
  readonly transitions: Readonly<Record<S, readonly S[]>>;
  readonly #clock: Clock;
  readonly #maxAttempts: number;
  #state: S;
  #attempts = 0;
  readonly history: TransitionRecord<S>[] = [];

  constructor(options: {
    initial: S;
    transitions: Readonly<Record<S, readonly S[]>>;
    clock?: Clock;
    max_attempts?: number;
  }) {
    this.#state = options.initial;
    this.transitions = options.transitions;
    this.#clock = options.clock ?? systemClock;
    this.#maxAttempts = options.max_attempts ?? 2;
  }

  get state(): S {
    return this.#state;
  }

  get attempts(): number {
    return this.#attempts;
  }

  get maxAttempts(): number {
    return this.#maxAttempts;
  }

  can(to: S): boolean {
    if (this.#state === 'failed' && to === 'initializing') {
      return this.#attempts < this.#maxAttempts;
    }
    return this.transitions[this.#state].includes(to);
  }

  transition(to: S, reason: string): S {
    if (!this.can(to)) {
      const retryNote =
        this.#state === 'failed' && to === 'initializing'
          ? ` (attempt budget ${this.#attempts}/${this.#maxAttempts} exhausted)`
          : '';
      throw new ValidationError('Lifecycle', [
        {
          path: '$.state',
          message: `illegal transition ${this.#state} -> ${to}${retryNote}; allowed: ${this.transitions[this.#state].join(', ') || 'none (terminal)'}`,
        },
      ]);
    }
    const from = this.#state;
    this.#state = to;
    if (to === 'initializing') this.#attempts += 1;
    this.history.push({ from, to, at: this.#clock.now(), reason });
    return this.#state;
  }

  isTerminal(): boolean {
    return this.transitions[this.#state].length === 0;
  }
}

/**
 * Interface only. Phase 2 supplies a scheduler; Phase 1 guarantees that a
 * controller has a fixed, auditable vocabulary to implement.
 */
export interface MissionController {
  initialize(): MissionLifecycleState;
  activate(): MissionLifecycleState;
  wait(reason: string): MissionLifecycleState;
  pause(reason: string): MissionLifecycleState;
  resume(reason: string): MissionLifecycleState;
  cancel(reason: string): MissionLifecycleState;
  complete(): MissionLifecycleState;
  fail(reason: string): MissionLifecycleState;
  persist(): void;
  recover(): MissionLifecycleState;
}
