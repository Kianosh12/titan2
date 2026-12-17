/**
 * Engine evidence — the shared mapper between a tool call record and the
 * execution-engine contract.
 *
 * The registry tags a tool with its engine (`ToolDefinition.engine`); the
 * runtime calls this module to attach `record.engine` (mission/agent/trace
 * correlation plus a failure class) on every path — Native Tool Calling, the
 * Team Orchestrator gateway and Agent Lite alike. Discovery in
 * `neuromesh/engines.ts` reads the same tag, so the engine list an agent sees
 * is the list the runtime executes; there is no second table to drift.
 */

import type { EngineCallEvidence, ToolCallRecord, ToolDefinition, ToolEngineId } from './protocol';

export type EngineErrorClass =
  | 'validation'
  | 'policy_blocked'
  | 'permission'
  | 'timeout'
  | 'cancelled'
  | 'not_configured'
  | 'engine_error';

export const ENGINE_ERROR_CLASSES: EngineErrorClass[] = [
  'validation',
  'policy_blocked',
  'permission',
  'timeout',
  'cancelled',
  'not_configured',
  'engine_error',
];

/** Map a finished record to the engine's error vocabulary (null when it ran). */
export function classifyEngineFailure(record: ToolCallRecord): EngineErrorClass | null {
  switch (record.status) {
    case 'ok':
      return null;
    case 'blocked':
      return 'policy_blocked';
    case 'permission_denied':
      return 'permission';
    case 'timeout':
      return 'timeout';
    case 'pending':
    case 'approved':
    case 'running':
      return null;
    case 'error': {
      const message = record.error ?? '';
      // A deadline and a cancellation both surface as runtime errors; classify
      // them by their own shape so a mission can tell "too slow" from "broke".
      if (/timed out after \d+ms/i.test(message)) return 'timeout';
      if (/^cancelled:/i.test(message) || record.error_code === 'CANCELLED') return 'cancelled';
      // Destination policy refusals reach the record as their reason text: the
      // gateway prefixes `blocked_destination:`, the bridge throws the bare
      // reason behind an engine prefix ("browser engine: ..."), and every
      // reason in destination-policy starts with "blocked ". They are policy
      // decisions, never an engine crash.
      const bare = message.replace(/^[a-z][a-z_ -]*engine: /i, '');
      if (/^blocked_destination:/.test(bare) || /^blocked /.test(bare)) return 'policy_blocked';
      if (/^resource_not_authorized:/.test(bare)) return 'permission';
      if (/not available in this environment|not configured|no .* configured/i.test(message)) return 'not_configured';
      if (/invalid|must be|required|forbidden|unsupported|unknown (tool|test_run|module|op|engine|capability)/i.test(message)) return 'validation';
      return 'engine_error';
    }
    default:
      return 'engine_error';
  }
}

/** Correlation block for a call on an engine-owned tool, or null for other tools. */
export function engineEvidenceFor(
  tool: ToolDefinition,
  record: ToolCallRecord,
  ctx: { missionId?: string; traceId?: string; agentId: string },
): EngineCallEvidence | null {
  if (!tool.engine) return null;
  const timedOut = readTimedOut(record.output);
  const failure = classifyEngineFailure(record);
  return {
    engine: tool.engine,
    capability: tool.id,
    mission_id: ctx.missionId ?? null,
    trace_id: ctx.traceId ?? '',
    agent_id: ctx.agentId,
    error_class: timedOut && !failure ? 'timeout' : failure,
  };
}

/** `timed_out: true` in a tool's own report (the bridge kills on deadline). */
export function readTimedOut(output: unknown): boolean {
  return Boolean(output && typeof output === 'object' && (output as Record<string, unknown>).timed_out === true);
}

export const ENGINE_IDS: ToolEngineId[] = ['terminal', 'browser', 'api-tuning', 'test-runner'];
