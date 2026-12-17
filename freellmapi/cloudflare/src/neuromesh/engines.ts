/**
 * Execution Engine Integration Layer — one contract over the four real engines
 * that already exist in the Tool Registry (terminal, browser, API Tuning, test
 * runner).
 *
 * Nothing here re-implements an engine: each capability names a registry tool
 * that forwards to the host runner. The layer adds what a mission needs —
 * discovery, execution context (mission / trace / agent), per-engine timeout,
 * error classification and one evidence record per invocation — so an agent
 * can find an engine, use it and carry its output into its next decision.
 */
import { TOOL_REGISTRY } from '../tools/registry';
import type { ApiTuningToolRunner } from '../tools/registry';
import { executeToolCall } from '../tools/runtime';
import { ENGINE_ERROR_CLASSES, classifyEngineFailure, readTimedOut, type EngineErrorClass } from '../tools/engine-evidence';
import type { ToolCallRecord, ToolCallStatus, ToolDefinition, ToolEngineId } from '../tools/protocol';
import type { WorkspaceRuntime } from '../tools/workspace';
import { classOfTool, type ToolPolicyClass } from '../tools/policy';

export type EngineId = ToolEngineId;

export type { EngineErrorClass };
export type EngineCapabilityErrorClass = EngineErrorClass | 'unknown_capability';

export interface EngineCapabilityDescriptor {
  engine: EngineId;
  engine_description: string;
  capability: string;
  description: string;
  input_schema: ToolDefinition['parameters'];
  output_schema: { type: 'object'; fields: string[] };
  timeout_ms: number;
  cancellable: boolean;
  error_classes: EngineErrorClass[];
  policy_class: ToolPolicyClass;
  permission: ToolDefinition['permission'];
  /** False when the registry has no tool with this id (wiring gap, not a pass). */
  registered: boolean;
}

const ERROR_CLASSES: EngineErrorClass[] = ENGINE_ERROR_CLASSES;

/** Engine-level metadata (what the engine is for, its report fields, its
 *  default deadline). Which tools belong to it is NOT repeated here: that is
 *  the registry tag, the same one the runtime executes. */
const ENGINE_META: Record<EngineId, { description: string; output: string[]; timeoutMs: number }> = {
  terminal: {
    description: 'Runs commands in the mission workspace (shell-less argv) and reads host identity/processes.',
    output: ['stdout', 'stderr', 'exit_code'],
    timeoutMs: 120_000,
  },
  browser: {
    description: 'Drives the host Playwright browser: navigate, screenshot, evaluate in the page.',
    output: ['url', 'title', 'text', 'image_base64', 'result'],
    timeoutMs: 60_000,
  },
  'api-tuning': {
    description: 'Runs one real model/provider request through the API Tuning engine and reports usage and latency.',
    output: ['content', 'model', 'usage', 'latency_ms'],
    timeoutMs: 120_000,
  },
  'test-runner': {
    description: 'Runs one real verification kind (tests, typecheck, lint, build, custom argv) in the workspace.',
    output: ['kind', 'ok', 'exit_code', 'stdout', 'stderr', 'duration_ms'],
    timeoutMs: 600_000,
  },
};

/** The engine a tool id belongs to, or null for a non-engine tool. */
export function engineForTool(toolId: string): EngineId | null {
  return TOOL_REGISTRY[toolId]?.engine ?? null;
}

/** Capability discovery, read from the Tool Registry: an engine lists exactly
 *  the tools it will execute. A descriptor with `registered: false` can only
 *  appear if a tag points at a missing tool — a wiring gap, never a pass. */
export function listEngineCapabilities(engine?: EngineId): EngineCapabilityDescriptor[] {
  const out: EngineCapabilityDescriptor[] = [];
  for (const [id, meta] of Object.entries(ENGINE_META) as [EngineId, (typeof ENGINE_META)[EngineId]][]) {
    if (engine && id !== engine) continue;
    for (const tool of Object.values(TOOL_REGISTRY)) {
      if (tool.engine !== id) continue;
      out.push({
        engine: id,
        engine_description: meta.description,
        capability: tool.id,
        description: tool.description,
        input_schema: tool.parameters,
        output_schema: { type: 'object', fields: meta.output },
        timeout_ms: tool.timeoutMs ?? meta.timeoutMs,
        cancellable: true,
        error_classes: ERROR_CLASSES,
        policy_class: classOfTool(tool.id),
        permission: tool.permission,
        registered: true,
      });
    }
  }
  return out;
}

/** Engines whose registry has no capability at all (must be empty). */
export function engineRegistryGaps(): { engine: EngineId; reason: string }[] {
  return (Object.keys(ENGINE_META) as EngineId[])
    .filter((engine) => !Object.values(TOOL_REGISTRY).some((tool) => tool.engine === engine))
    .map((engine) => ({ engine, reason: 'no registry tool carries this engine tag' }));
}

export interface EngineCallContext {
  mission_id: string | null;
  trace_id: string;
  agent_id: string;
  run_id?: string;
  workspace?: WorkspaceRuntime;
  /** Workspace-relative directory the command starts in (the mission's own
   *  directory). Absent = the workspace root. */
  workspace_prefix?: string;
  /** In-scope host allowlist the worker's Resource Manager already granted; the
   *  browser engine re-checks every hop against it (fails closed when empty). */
  allowed_hosts?: string[];
  /** The live API Tuning engine (D1 + provider probes). Absent here means the
   *  `api_tuning` capability reports `not_configured` — it is never faked. */
  api_tuning?: ApiTuningToolRunner;
  signal?: AbortSignal;
}

export interface EngineEvidence {
  engine: EngineId;
  capability: string;
  mission_id: string | null;
  trace_id: string;
  agent_id: string;
  started_at: string;
  duration_ms: number;
  status: ToolCallStatus;
  error_class: EngineCapabilityErrorClass | null;
  error_code: string | null;
  output_digest: string | null;
}

export interface EngineResult {
  ok: boolean;
  status: ToolCallStatus;
  output: unknown;
  error: string | null;
  error_class: EngineCapabilityErrorClass | null;
  evidence: EngineEvidence;
}

function classify(record: ToolCallRecord): EngineCapabilityErrorClass | null {
  const failure = classifyEngineFailure(record);
  if (failure) return failure;
  // A tool can report a deadline inside a successful record (the host killed
  // the process on time); that is still a timeout for the mission.
  return readTimedOut(record.output) ? 'timeout' : null;
}

async function digest(value: unknown): Promise<string | null> {
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(value) ?? 'null');
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

/**
 * Execute one engine capability inside a mission. The tool id and its engine
 * must agree; an unknown pairing is refused instead of guessed.
 */
export async function invokeEngine(
  invocation: { engine: EngineId; capability: string; arguments: Record<string, unknown> },
  context: EngineCallContext,
): Promise<EngineResult> {
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const owner = engineForTool(invocation.capability);
  const evidenceBase = {
    engine: invocation.engine,
    capability: invocation.capability,
    mission_id: context.mission_id,
    trace_id: context.trace_id,
    agent_id: context.agent_id,
    started_at: startedAt,
  };

  if (owner !== invocation.engine) {
    const message = owner
      ? `capability '${invocation.capability}' belongs to engine '${owner}', not '${invocation.engine}'`
      : `capability '${invocation.capability}' is not an engine capability`;
    return {
      ok: false,
      status: 'blocked',
      output: null,
      error: message,
      error_class: 'unknown_capability',
      evidence: { ...evidenceBase, duration_ms: 0, status: 'blocked', error_class: 'unknown_capability', error_code: 'ENGINE_CAPABILITY_MISMATCH', output_digest: null },
    };
  }

  const { record } = await executeToolCall(
    { call_id: `eng_${crypto.randomUUID()}`, tool_id: invocation.capability, agent_id: context.agent_id, arguments: invocation.arguments },
    {
      runId: context.run_id ?? `mission:${context.mission_id ?? 'unbound'}`,
      agentId: context.agent_id,
      allowSensitive: true,
      policy: 'autonomous',
      missionId: context.mission_id ?? undefined,
      traceId: context.trace_id,
      workspace: context.workspace,
      workspacePrefix: context.workspace_prefix,
      allowedResourceHosts: context.allowed_hosts,
      apiTuning: context.api_tuning,
      signal: context.signal,
    },
  );

  const errorClass = classify(record);
  return {
    ok: record.status === 'ok',
    status: record.status,
    output: record.output,
    error: record.error,
    error_class: errorClass,
    evidence: {
      ...evidenceBase,
      duration_ms: Date.now() - started,
      status: record.status,
      error_class: errorClass,
      error_code: record.error_code ?? null,
      output_digest: await digest(record.output),
    },
  };
}
