/**
 * The cognitive cycle state machine.
 *
 * Stages are explicit nodes; every transition is validated against the table.
 * The state is plain data so it can be checkpointed and resumed elsewhere.
 */
import type { CognitiveEngineId, CognitiveError, CognitiveStage, EvaluationOutput, Plan } from './contracts.js';
import { COGNITIVE_STAGES, cognitiveError } from './contracts.js';
import { CognitiveRuntimeError } from './errors.js';

/** Replanning only runs when evaluation fails; every other stage is mandatory. */
export const CONDITIONAL_COGNITIVE_STAGES = ['replanning'] as const;
export const REQUIRED_COMPLETION_STAGES: readonly CognitiveStage[] = COGNITIVE_STAGES.filter(
  (stage) => !(CONDITIONAL_COGNITIVE_STAGES as readonly string[]).includes(stage),
);

export const CYCLE_TERMINAL_NODES = ['completed', 'failed', 'cancelled'] as const;
export type CycleTerminalNode = (typeof CYCLE_TERMINAL_NODES)[number];
export type CycleNode = CognitiveStage | CycleTerminalNode;
export type CycleStatus = 'running' | 'paused' | CycleTerminalNode;

export const STAGE_TRANSITIONS: Readonly<Record<CognitiveStage, readonly CycleNode[]>> = {
  context: ['intent_outcome'],
  intent_outcome: ['constraints_unknowns'],
  constraints_unknowns: ['hypotheses'],
  hypotheses: ['planning'],
  planning: ['evidence_critique'],
  // Critique can reject a plan; the runtime then revises it before deciding again.
  evidence_critique: ['planning', 'decision'],
  // A decision may reject every option and send the cycle back to planning.
  decision: ['execution', 'planning'],
  execution: ['evaluation'],
  // Failed evaluation triggers replanning; passing evaluation completes the cycle.
  evaluation: ['replanning', 'completed'],
  replanning: ['evidence_critique'],
};

export interface StageTransitionRecord {
  from: CycleNode;
  to: CycleNode;
  reason: string;
  order: number;
  at: string;
}

export interface StageRunSummary {
  stage: CognitiveStage;
  engines: CognitiveEngineId[];
  status: 'succeeded' | 'failed' | 'skipped';
  attempts: number;
  order: number;
  error: CognitiveError | null;
}

export interface CycleTransitionRequest {
  reason: string;
  at: string;
}

export interface CycleState {
  cycle_id: string;
  mission_id: string;
  brain_id: string;
  brain_type: string;
  stage: CycleNode;
  status: CycleStatus;
  order: number;
  revisions: number;
  plan_history: Plan[];
  evaluation_history: EvaluationOutput[];
  stage_runs: StageRunSummary[];
  transitions: StageTransitionRecord[];
}

export const CYCLE_ID_PATTERN = /^cyc_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function isTerminalNode(node: CycleNode): node is CycleTerminalNode {
  return (CYCLE_TERMINAL_NODES as readonly string[]).includes(node);
}

export interface TransitionCheck {
  ok: boolean;
  from: CycleNode;
  to: CycleNode;
  reason: string;
}

export function validateStageTransition(from: CycleNode, to: CycleNode): TransitionCheck {
  if (isTerminalNode(from)) {
    return { ok: false, from, to, reason: `cycle is already terminal (${from})` };
  }
  if (to === 'failed' || to === 'cancelled') {
    return { ok: true, from, to, reason: 'terminal failure/cancellation is reachable from every live stage' };
  }
  const allowed = STAGE_TRANSITIONS[from];
  if (!allowed.includes(to)) {
    return { ok: false, from, to, reason: `"${from}" may not transition to "${to}" (allowed: ${allowed.join(', ')})` };
  }
  return { ok: true, from, to, reason: 'allowed' };
}

export function createCycleState(input: {
  cycle_id: string;
  mission_id: string;
  brain_id: string;
  brain_type: string;
}): CycleState {
  if (!CYCLE_ID_PATTERN.test(input.cycle_id)) {
    throw new CognitiveRuntimeError(cognitiveError('invalid_input', `invalid cycle id "${input.cycle_id}"`));
  }
  return {
    cycle_id: input.cycle_id,
    mission_id: input.mission_id,
    brain_id: input.brain_id,
    brain_type: input.brain_type,
    stage: 'context',
    status: 'running',
    order: 0,
    revisions: 0,
    plan_history: [],
    evaluation_history: [],
    stage_runs: [],
    transitions: [],
  };
}

export function applyCycleTransition(state: CycleState, to: CycleNode, request: CycleTransitionRequest): CycleState {
  const check = validateStageTransition(state.stage, to);
  if (!check.ok) {
    throw new CognitiveRuntimeError(cognitiveError('transition_invalid', check.reason, false, { from: state.stage, to }));
  }
  const order = state.order + 1;
  const transition: StageTransitionRecord = { from: state.stage, to, reason: request.reason, order, at: request.at };
  return {
    ...state,
    stage: to,
    status: isTerminalNode(to) ? to : 'running',
    order,
    transitions: [...state.transitions, transition],
  };
}

export function assertStageSequence(nodes: readonly CycleNode[]): void {
  if (nodes.length === 0) {
    throw new CognitiveRuntimeError(cognitiveError('transition_invalid', 'a cycle must have at least one stage'));
  }
  for (let index = 1; index < nodes.length; index += 1) {
    const from = nodes[index - 1]!;
    const to = nodes[index]!;
    const check = validateStageTransition(from, to);
    if (!check.ok) {
      throw new CognitiveRuntimeError(
        cognitiveError('transition_invalid', `invalid stage sequence at index ${index}: ${check.reason}`),
      );
    }
  }
}

export function assertStagesCovered(
  nodes: readonly CycleNode[],
  required: readonly CognitiveStage[] = REQUIRED_COMPLETION_STAGES,
): void {
  const missing = required.filter((stage) => !nodes.includes(stage));
  if (missing.length > 0) {
    throw new CognitiveRuntimeError(cognitiveError('trace_incomplete', `cycle skipped required stages: ${missing.join(', ')}`));
  }
}
