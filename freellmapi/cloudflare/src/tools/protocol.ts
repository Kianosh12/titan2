/**
 * Tool Calling Protocol — the standard internal format every provider adapter
 * maps to and every tool/agent speaks (spec §E). One call = one record with
 * call id, tool id, agent id, structured input, execution context, permission
 * verdict, status, output and error.
 */

export type ToolPermission = 'open' | 'approval';

export type ToolCallStatus =
  | 'pending'
  | 'approved'
  | 'permission_denied'
  /** Refused by the execution policy (not by a human): the mission continues. */
  | 'blocked'
  | 'running'
  | 'ok'
  | 'error'
  | 'timeout';

/** A tool call requested by a model (or an agent), in the internal format. */
export interface ToolCallRequest {
  call_id: string;
  tool_id: string;
  /** Agent that owns the call; 'planner' when the router model called directly. */
  agent_id: string;
  arguments: Record<string, unknown>;
}

/** The four real execution engines a mission can call. The Tag belongs on the
 *  registry tool (not in a second table), so discovery and evidence read the
 *  same declaration the runtime executes. */
export type ToolEngineId = 'terminal' | 'browser' | 'api-tuning' | 'test-runner';

/** Engine correlation attached by the runtime to every engine-owned call. */
export interface EngineCallEvidence {
  engine: ToolEngineId;
  capability: string;
  mission_id: string | null;
  trace_id: string;
  agent_id: string;
  /** Set when the call failed; null when it ran. */
  error_class: string | null;
}

/** Full protocol record of one executed (or rejected) call. */
export interface ToolCallRecord extends ToolCallRequest {
  permission: ToolPermission;
  permission_granted: boolean;
  status: ToolCallStatus;
  output: unknown;
  error: string | null;
  /** Policy code on a `blocked` record (POLICY_*), so the agent can act on it. */
  error_code?: string | null;
  /** What the agent should do instead; set whenever a call is blocked. */
  remedy?: string | null;
  /** Present for engine-owned tools: mission/agent/trace correlation. */
  engine?: EngineCallEvidence | null;
  started_at: string;
  duration_ms: number;
}

/** JSON-schema-ish parameter declaration consumed by the provider adapters. */
export interface ToolParameterSchema {
  type: 'string' | 'number' | 'boolean' | 'object' | 'array';
  description: string;
  required?: boolean;
  enum?: string[];
  properties?: Record<string, ToolParameterSchema>;
}

export interface ToolDefinition {
  id: string;
  description: string;
  parameters: Record<string, ToolParameterSchema>;
  permission: ToolPermission;
  /** Exact agent ids allowed to own calls of this tool; empty = every agent. */
  allowed_agents: string[];
  /** Available only to a verified, signed Nora execution; hidden everywhere else. */
  nora_only?: boolean;
  /** Set on the nine execution-engine tools; absent for every other tool. */
  engine?: ToolEngineId;
}

export type ToolEventType =
  | 'run_started'
  | 'model_response'
  | 'tool_call'
  | 'tool_result'
  | 'agent_started'
  | 'agent_completed'
  | 'fallback_parse_error'
  | 'budget_exceeded'
  | 'run_completed'
  | 'run_failed';

export interface OrchestratorEvent {
  seq: number;
  run_id: string;
  type: ToolEventType;
  at: string;
  agent_id: string | null;
  model_id: string | null;
  platform: string | null;
  data: Record<string, unknown>;
}

export interface OrchestratorBudget {
  max_tool_calls: number;
  max_model_calls: number;
  /** @deprecated Accepted for API compatibility and ignored: quota only. */
  max_duration_ms?: number;
  max_tokens: number;
}

/**
 * Tool-call ceiling for one Mission run. The pool is shared by every specialist
 * attempt on that mission (retries, reassignment and resume draw from the same
 * count). It bounds tool calls only: model turns are a separate ceiling
 * (`max_model_calls`) and must never be read as this budget.
 */
export const MISSION_TOOL_CALL_BUDGET = 1000;

export const DEFAULT_BUDGET: OrchestratorBudget = {
  max_tool_calls: MISSION_TOOL_CALL_BUDGET,
  // One model turn per tool batch plus the closing turn. Derived from the tool
  // budget so the turn ceiling can never silently truncate it below its value.
  max_model_calls: MISSION_TOOL_CALL_BUDGET + 2,
  max_duration_ms: 60_000,
  max_tokens: 100_000,
};

/** One wording for an exhausted tool budget: how many ran, out of what. */
export function toolBudgetExhaustedMessage(used: number, limit: number): string {
  return `tool budget exhausted: ${used}/${limit} tool calls used`;
}

export interface ToolUsage {
  prompt_tokens: number;
  completion_tokens: number;
}

export function totalTokens(usage: ToolUsage): number {
  return usage.prompt_tokens + usage.completion_tokens;
}
