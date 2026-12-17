/**
 * Model invocation lifecycle (M2.5 §9).
 *
 * The five facts — selected, available, invoked, responded, validated — are
 * tracked separately and advanced only in order. A trace can therefore never
 * report "validated" for a model that was merely selected, and a model that is
 * unavailable cannot be invoked. This module defines the adapter boundary only;
 * it ships no provider client. Deterministic adapters live in the test suite.
 */

import { ValidationError } from '../errors.js';

export const MODEL_INVOCATION_EVENTS = [
  'availability_reported',
  'selected',
  'invoked',
  'responded',
  'validated',
  'validation_failed',
  'failed',
] as const;
export type ModelInvocationEventKind = (typeof MODEL_INVOCATION_EVENTS)[number];

export interface ModelInvocationEvent {
  kind: ModelInvocationEventKind;
  at: string;
  detail: string;
}

export interface ModelInvocationSnapshot {
  mission_id: string;
  step_id: string;
  model_id: string;
  model_version: string;
  selected: boolean;
  available: boolean;
  invoked: boolean;
  responded: boolean;
  validated: boolean;
  validation_failed: boolean;
  failed: boolean;
  /** Highest confirmed lifecycle fact, never inferred from a later absence. */
  status:
    | 'unknown'
    | 'available'
    | 'selected'
    | 'selected_unavailable'
    | 'invoked'
    | 'responded'
    | 'validation_failed'
    | 'validated'
    | 'failed';
  events: ModelInvocationEvent[];
}

export class ModelInvocationTrace {
  readonly #snapshot: ModelInvocationSnapshot;

  constructor(init: { mission_id: string; step_id: string; model_id: string; model_version: string }) {
    this.#snapshot = {
      ...init,
      selected: false,
      available: false,
      invoked: false,
      responded: false,
      validated: false,
      validation_failed: false,
      failed: false,
      status: 'unknown',
      events: [],
    };
  }

  reportAvailability(state: 'available' | 'unavailable', at: string, detail = ''): void {
    if (this.#snapshot.invoked) {
      throw this.#reject('availability', 'availability cannot be reported after the model was invoked');
    }
    this.#snapshot.available = state === 'available';
    this.#push('availability_reported', at, `${state}${detail === '' ? '' : `: ${detail}`}`);
  }

  select(at: string, detail = ''): void {
    if (!this.#snapshot.available) {
      throw this.#reject('selected', 'a model cannot be selected before it is reported available');
    }
    if (this.#snapshot.selected) throw this.#reject('selected', 'model was already selected for this step');
    this.#snapshot.selected = true;
    this.#push('selected', at, detail);
  }

  invoke(at: string, detail = ''): void {
    if (!this.#snapshot.selected) throw this.#reject('invoked', 'invocation requires a selection');
    if (!this.#snapshot.available) throw this.#reject('invoked', 'invocation requires an available model');
    if (this.#snapshot.invoked) throw this.#reject('invoked', 'model was already invoked');
    if (this.#snapshot.failed) throw this.#reject('invoked', 'model state is failed');
    this.#snapshot.invoked = true;
    this.#push('invoked', at, detail);
  }

  respond(at: string, detail = ''): void {
    if (!this.#snapshot.invoked) throw this.#reject('responded', 'a response requires an invocation');
    if (this.#snapshot.responded) throw this.#reject('responded', 'a response was already recorded');
    this.#snapshot.responded = true;
    this.#push('responded', at, detail);
  }

  validate(at: string, passed: boolean, detail = ''): void {
    if (!this.#snapshot.responded) throw this.#reject('validated', 'validation requires a response');
    if (this.#snapshot.validated || this.#snapshot.validation_failed) {
      throw this.#reject('validated', 'the response was already validated');
    }
    if (passed) {
      this.#snapshot.validated = true;
      this.#push('validated', at, detail);
    } else {
      this.#snapshot.validation_failed = true;
      this.#push('validation_failed', at, detail);
    }
  }

  fail(at: string, reason: string): void {
    this.#snapshot.failed = true;
    this.#push('failed', at, reason);
  }

  snapshot(): ModelInvocationSnapshot {
    const latest = this.#latestAvailability();
    return {
      ...this.#snapshot,
      events: this.#snapshot.events.map((event) => ({ ...event })),
      status: this.#status(latest),
    };
  }

  #latestAvailability(): boolean {
    const reports = this.#snapshot.events.filter((event) => event.kind === 'availability_reported');
    const last = reports.at(-1);
    return last === undefined ? false : last.detail.startsWith('available');
  }

  #status(available: boolean): ModelInvocationSnapshot['status'] {
    const snapshot = this.#snapshot;
    if (snapshot.failed) return 'failed';
    if (snapshot.validated) return 'validated';
    if (snapshot.validation_failed) return 'validation_failed';
    if (snapshot.responded) return 'responded';
    if (snapshot.invoked) return 'invoked';
    if (snapshot.selected) return available ? 'selected' : 'selected_unavailable';
    if (snapshot.available) return 'available';
    return 'unknown';
  }

  #push(kind: ModelInvocationEventKind, at: string, detail: string): void {
    if (Number.isNaN(Date.parse(at))) throw this.#reject(kind, `invalid timestamp ${at}`);
    this.#snapshot.events.push({ kind, at, detail });
  }

  #reject(attempt: string, message: string): ValidationError {
    return new ValidationError(`ModelInvocationTrace(${this.#snapshot.model_id})`, [
      { path: `$.${attempt}`, message },
    ]);
  }
}

export interface ModelInvocationRequest {
  mission_id: string;
  step_id: string;
  prompt: string;
  /** Structured payload passed to the adapter; no credentials travel here. */
  payload: Record<string, unknown>;
}

export interface ModelResponseUsage {
  tokens: number;
  cost_usd: number;
  latency_ms: number;
}

export interface ModelResponseEnvelope {
  model_id: string;
  model_version: string;
  output: unknown;
  tool_calls: string[];
  usage: ModelResponseUsage | null;
}

/**
 * Execution boundary. The selection engine never calls a provider directly; it
 * can only hand a request to an adapter that implements this interface.
 */
export interface ModelExecutionAdapter {
  readonly model_id: string;
  readonly model_version: string;
  availability(): 'available' | 'degraded' | 'unavailable';
  invoke(request: ModelInvocationRequest): Promise<ModelResponseEnvelope>;
  validate?(request: ModelInvocationRequest, response: ModelResponseEnvelope): { passed: boolean; detail: string };
}

export type InvocationOutcome =
  | { status: 'validated'; response: ModelResponseEnvelope; trace: ModelInvocationSnapshot }
  | { status: 'responded'; response: ModelResponseEnvelope; reason: string; trace: ModelInvocationSnapshot }
  | { status: 'unavailable'; reason: string; trace: ModelInvocationSnapshot }
  | { status: 'failed'; reason: string; trace: ModelInvocationSnapshot };

/**
 * Drives one traced invocation. Availability, invocation, response and
 * validation are each recorded as they happen; a thrown adapter error is
 * recorded as `failed` and never upgrades the trace.
 */
export async function invokeModel(
  adapter: ModelExecutionAdapter,
  trace: ModelInvocationTrace,
  request: ModelInvocationRequest,
  options: { now: () => string },
): Promise<InvocationOutcome> {
  const state = adapter.availability();
  trace.reportAvailability(state === 'available' ? 'available' : 'unavailable', options.now(), state);
  if (state !== 'available') {
    return { status: 'unavailable', reason: `adapter reports ${state}`, trace: trace.snapshot() };
  }
  trace.select(options.now(), `selected for ${request.step_id}`);
  trace.invoke(options.now(), `invoking ${adapter.model_id}@${adapter.model_version}`);
  let response: ModelResponseEnvelope;
  try {
    response = await adapter.invoke(request);
  } catch (error) {
    trace.fail(options.now(), (error as Error).message);
    return { status: 'failed', reason: (error as Error).message, trace: trace.snapshot() };
  }
  trace.respond(options.now(), `output type ${typeof response.output}`);
  if (adapter.validate === undefined) {
    return {
      status: 'responded',
      response,
      reason: 'adapter declares no validator; response is unverified and not validated',
      trace: trace.snapshot(),
    };
  }
  const validation = adapter.validate(request, response);
  trace.validate(options.now(), validation.passed, validation.detail);
  if (!validation.passed) {
    return { status: 'responded', response, reason: validation.detail, trace: trace.snapshot() };
  }
  return { status: 'validated', response, trace: trace.snapshot() };
}
