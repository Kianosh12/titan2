/**
 * Cycle trace contract.
 *
 * A trace records what happened, never how the engine "thought". Raw reasoning
 * fields are omitted and secret-looking keys are redacted before anything is
 * stored or returned.
 */
import type { CognitiveEngineId, CognitiveError, CognitiveStage } from './contracts.js';
import { COGNITIVE_STAGES, cognitiveError } from './contracts.js';
import { findRawReasoningFields } from '../contracts/decision.js';
import { CognitiveRuntimeError } from './errors.js';
import type { CycleStatus } from './cycle.js';
import { CYCLE_TERMINAL_NODES, REQUIRED_COMPLETION_STAGES } from './cycle.js';

export const TRACE_VERSION = '1.0.0' as const;

const SENSITIVE_KEY = /(token|secret|password|passwd|api[_-]?key|authorization|cookie|credential|private[_-]?key|session[_-]?id)/i;
const REASONING_KEY = /(reasoning|thoughts?|chain[_-]?of[_-]?thought|scratchpad|internal_monologue)/i;
const MAX_STRING = 96;
const MAX_ARRAY = 3;
const MAX_DEPTH = 3;

export interface CycleTraceEntry {
  mission_id: string;
  brain_id: string;
  brain_type: string;
  cycle_id: string;
  stage_id: CognitiveStage;
  engine_id: CognitiveEngineId;
  engine_version: string;
  attempt: number;
  status: 'ok' | 'failed' | 'skipped';
  input_summary: string;
  output_summary: string;
  evidence_refs: string[];
  decision_refs: string[];
  retry_count: number;
  failure: CognitiveError | null;
  order: number;
  at: string;
}

export interface CycleTrace {
  trace_version: string;
  cycle_id: string;
  mission_id: string;
  brain_id: string;
  brain_type: string;
  entries: CycleTraceEntry[];
  stages_executed: CognitiveStage[];
  final_status: CycleStatus;
  complete: boolean;
}

function sanitize(value: unknown, depth: number): unknown {
  if (depth > MAX_DEPTH) return '[depth-limit]';
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ARRAY).map((entry) => sanitize(entry, depth + 1));
    if (value.length > MAX_ARRAY) items.push(`[+${value.length - MAX_ARRAY} more]`);
    return items;
  }
  if (typeof value === 'object') {
    const output: Record<string, unknown> = {};
    let redacted = 0;
    let omitted = 0;
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY.test(key)) {
        redacted += 1;
        continue;
      }
      if (REASONING_KEY.test(key) || findRawReasoningFields({ [key]: child }).length > 0) {
        omitted += 1;
        continue;
      }
      output[key] = sanitize(child, depth + 1);
    }
    if (redacted > 0) output.redacted_field_count = redacted;
    if (omitted > 0) output.omitted_reasoning_field_count = omitted;
    return output;
  }
  return '[unserializable]';
}

/** Safe, bounded, redacted summary for a trace entry. Never the full payload. */
export function summarizeForTrace(value: unknown, maxChars = 240): string {
  let json: string;
  try {
    json = JSON.stringify(sanitize(value, 0)) ?? 'null';
  } catch {
    json = '"[unserializable]"';
  }
  return json.length > maxChars ? `${json.slice(0, Math.max(0, maxChars - 1))}…` : json;
}

/** Throws when a trace payload still carries raw reasoning or secret-looking keys. */
export function assertTraceSafe(value: unknown): void {
  const reasoning = findRawReasoningFields(value);
  if (reasoning.length > 0) {
    throw new CognitiveRuntimeError(
      cognitiveError('invalid_output', `trace payload contains raw reasoning fields: ${reasoning.join(', ')}`),
    );
  }
  const walk = (node: unknown, depth: number): void => {
    if (depth > 6 || node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach((entry) => walk(entry, depth + 1));
      return;
    }
    for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      if (SENSITIVE_KEY.test(key)) {
        throw new CognitiveRuntimeError(cognitiveError('invalid_output', `trace payload exposes sensitive key "${key}"`));
      }
      if (REASONING_KEY.test(key)) {
        throw new CognitiveRuntimeError(cognitiveError('invalid_output', `trace payload exposes raw reasoning key "${key}"`));
      }
      walk(child, depth + 1);
    }
  };
  walk(value, 0);
}

export function buildTraceEntry(entry: Omit<CycleTraceEntry, 'input_summary' | 'output_summary'> & {
  input: unknown;
  output: unknown;
}): CycleTraceEntry {
  const built: CycleTraceEntry = {
    mission_id: entry.mission_id,
    brain_id: entry.brain_id,
    brain_type: entry.brain_type,
    cycle_id: entry.cycle_id,
    stage_id: entry.stage_id,
    engine_id: entry.engine_id,
    engine_version: entry.engine_version,
    attempt: entry.attempt,
    status: entry.status,
    input_summary: summarizeForTrace(entry.input),
    output_summary: summarizeForTrace(entry.output),
    evidence_refs: [...entry.evidence_refs],
    decision_refs: [...entry.decision_refs],
    retry_count: entry.retry_count,
    failure: entry.failure,
    order: entry.order,
    at: entry.at,
  };
  assertTraceSafe(built);
  return built;
}

export function assembleTrace(input: {
  cycle_id: string;
  mission_id: string;
  brain_id: string;
  brain_type: string;
  entries: CycleTraceEntry[];
  final_status: CycleStatus;
}): CycleTrace {
  const stages: CognitiveStage[] = [];
  for (const entry of input.entries) {
    if (!stages.includes(entry.stage_id)) stages.push(entry.stage_id);
  }
  const trace: CycleTrace = {
    trace_version: TRACE_VERSION,
    cycle_id: input.cycle_id,
    mission_id: input.mission_id,
    brain_id: input.brain_id,
    brain_type: input.brain_type,
    entries: [...input.entries],
    stages_executed: stages,
    final_status: input.final_status,
    complete: true,
  };
  return trace;
}

export interface TraceValidationOptions {
  /** Stages that must appear at least once. Defaults to every stage. */
  required_stages?: readonly CognitiveStage[];
  /** When true (default) a decision stage entry must reference a decision. */
  require_decision_refs?: boolean;
}

export function validateCycleTrace(trace: unknown, options: TraceValidationOptions = {}): CycleTrace {
  const issues: { path: string; message: string }[] = [];
  const record = (typeof trace === 'object' && trace !== null ? trace : {}) as Partial<CycleTrace>;
  const push = (path: string, message: string): void => {
    issues.push({ path, message });
  };
  if (record.trace_version !== TRACE_VERSION) push('$.trace_version', `must be ${TRACE_VERSION}`);
  if (typeof record.cycle_id !== 'string') push('$.cycle_id', 'must be a string');
  if (typeof record.mission_id !== 'string') push('$.mission_id', 'must be a string');
  if (typeof record.brain_id !== 'string') push('$.brain_id', 'must be a string');
  if (typeof record.brain_type !== 'string') push('$.brain_type', 'must be a string');
  if (!Array.isArray(record.entries)) {
    push('$.entries', 'must be an array');
  } else {
    let previousOrder = -1;
    record.entries.forEach((entry, index) => {
      const path = `$.entries[${index}]`;
      if (typeof entry !== 'object' || entry === null) {
        push(path, 'must be an object');
        return;
      }
      if (entry.cycle_id !== record.cycle_id) push(`${path}.cycle_id`, 'must match the trace cycle id');
      if (entry.mission_id !== record.mission_id) push(`${path}.mission_id`, 'must match the trace mission id');
      if (!(COGNITIVE_STAGES as readonly string[]).includes(entry.stage_id)) push(`${path}.stage_id`, 'unknown stage');
      if (typeof entry.engine_version !== 'string') push(`${path}.engine_version`, 'must be a string');
      if (!['ok', 'failed', 'skipped'].includes(entry.status)) push(`${path}.status`, 'invalid status');
      if (entry.order <= previousOrder) push(`${path}.order`, 'entry order must increase');
      previousOrder = entry.order;
      if (entry.status === 'failed' && !entry.failure) push(`${path}.failure`, 'a failed entry needs failure information');
      if (entry.failure && entry.status !== 'failed') push(`${path}.failure`, 'only failed entries carry failure information');
      if (options.require_decision_refs !== false && entry.stage_id === 'decision' && entry.status === 'ok' && entry.decision_refs.length === 0 && entry.engine_id === 'decision') {
        push(`${path}.decision_refs`, 'a decision entry must reference its decision');
      }
      try {
        assertTraceSafe(entry);
      } catch (error) {
        push(path, (error as Error).message);
      }
    });
  }
  const required = options.required_stages ?? REQUIRED_COMPLETION_STAGES;
  const executed = Array.isArray(record.stages_executed) ? record.stages_executed : [];
  for (const stage of required) {
    if (!executed.includes(stage)) push('$.stages_executed', `missing required stage "${stage}"`);
  }
  const finalStatus = record.final_status;
  if (!['running', 'paused', 'completed', 'failed', 'cancelled'].includes(String(finalStatus))) {
    push('$.final_status', 'invalid final status');
  }
  if (finalStatus === 'completed' && executed.length > 0 && !executed.includes('evaluation')) {
    push('$.stages_executed', 'a completed cycle must include evaluation');
  }
  if (issues.length > 0) {
    throw new CognitiveRuntimeError(
      cognitiveError('trace_incomplete', issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')),
    );
  }
  return record as CycleTrace;
}

export function traceCoversTerminalStatus(trace: CycleTrace): boolean {
  return trace.final_status === 'running' || trace.final_status === 'paused' || (CYCLE_TERMINAL_NODES as readonly string[]).includes(trace.final_status);
}
