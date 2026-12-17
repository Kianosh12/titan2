/**
 * Native tool-call normalization — the shared protocol boundary between the
 * free-pi CLI harness and the worker's Tool Registry.
 *
 * The CLI harness runs its own tool runtime with native tools (read, write,
 * edit, bash, ...). When a specialist model intends an ORCHESTRATOR tool
 * (write_file, test_run, terminal_exec, ...), the CLI intercepts the intent as
 * a native tool call and its own runtime rejects it with the stable error
 * "Tool <name> not found" — nothing executes, and the specialist often
 * falls back to a prose answer, which the orchestrator then (correctly)
 * fails as no_tool_execution.
 *
 * The bridge now reports those native calls with their real toolResults. This
 * module normalizes them onto the registry: a rejected call to a REGISTERED
 * tool is executed for real by the Tool Runtime (permissions, sensitive-tool
 * approval and execution evidence all apply unchanged); a natively EXECUTED
 * call that maps onto a registered tool is recorded as real execution
 * evidence with its actual arguments and result. `codemode` is a KNOWN
 * CLI-native capability (a JS script whose `tools.*` calls execute CLI-side):
 * its real output is recorded as native evidence, never re-executed. Unknown
 * tool names fail safely — the call is denied as an explicit error result the
 * model can see and correct, and normalization never executes anything it
 * does not know, so permissions are never widened.
 */

import type { NativeToolCall } from '../providers/freepi-bridge';
import type { ToolDefinition, ToolCallRecord } from '../tools/protocol';
import { TOOL_REGISTRY, toolAllowedOnRun } from '../tools/registry';
import { describePolicyDenial, evaluateToolPolicy } from '../tools/policy';
import { executeToolCall } from '../tools/runtime';
import type { OrchestratorEvent } from '../tools/protocol';

/**
 * Native CLI tool name → registry tool id, only where the native operation
 * and the registered tool perform the same workspace operation. Names that
 * have no registry equivalent (grep, find, ...) are absent: their native
 * results are left as CLI-side evidence and never re-executed.
 */
export const NATIVE_TOOL_NAME_MAP: Record<string, string> = {
  read: 'read_file',
  write: 'write_file',
  edit: 'edit_file',
  bash: 'terminal_exec',
  ls: 'list_files',
};

/** The CLI runtime's stable rejection message for a tool it does not have. */
export function isNativeToolNotFound(result: string | null): boolean {
  return result !== null && /^Tool .+ not found/.test(result.trim());
}

export interface NativeCallOutcome {
  toolId: string;
  callId: string;
  record: import('../tools/protocol').ToolCallRecord | null;
  /** 'native' — the CLI really executed the equivalent operation; 'recovered' — the worker executed the registered tool; 'ignored'. */
  source: 'native' | 'recovered' | 'ignored';
  /** Real CLI-side output for `source: 'native'` outcomes, so feedback to the model carries the actual result (not a placeholder). */
  nativeResult?: string | null;
  /** The call was refused by the run's sensitive-tool grant (never credited). */
  denied?: boolean;
}

function mapName(name: string, allowed: Set<string>): string | null {
  if (allowed.has(name)) return name;
  const mapped = NATIVE_TOOL_NAME_MAP[name];
  return mapped && allowed.has(mapped) ? mapped : null;
}

/**
 * Normalize the CLI's native tool calls of one turn into real registry
 * executions and evidence events. Only tools in `allowed` may run; anything
 * else throws (fail safe), matching the JSON-protocol path's strictness.
 */
export async function recoverNativeToolCalls(opts: {
  calls: NativeToolCall[];
  allowed: Set<string>;
  agentId: string;
  allowSensitive: boolean;
  approvedTools?: readonly string[];
  /** `autonomous` (mission) runs tools under policy; `manual` keeps the grant. */
  policy?: 'manual' | 'autonomous';
  /** Workspace-relative directory the mission owns; native terminal calls start here. */
  workspacePrefix?: string;
  cache?: KVNamespace;
  fetchImpl?: typeof fetch;
  workspace?: import('../tools/workspace').WorkspaceRuntime;
  /** Real D1/provider access for the API Tuning engine; absent stays a loud refusal. */
  apiTuning?: import('../tools/registry').ApiTuningToolRunner;
  /** Storm Connect runtime and the attribution its audit rows carry. */
  connect?: import('../connect/tool-runtime').ConnectToolRuntime;
  connectContext?: import('../connect/tool-runtime').ConnectExecutionContext;
  /** Registered-resource hosts the SSRF policy exempts for this run. */
  allowedResourceHosts?: string[];
  preparedOnlyResourceIds?: string[];
  missionId?: string;
  traceId?: string;
  /** Task time-limit signal, forwarded so abort-aware tools stop their I/O. */
  signal?: AbortSignal;
}): Promise<{ outcomes: NativeCallOutcome[]; events: OrchestratorEvent[]; denied: string[] }> {
  const outcomes: NativeCallOutcome[] = [];
  const events: OrchestratorEvent[] = [];
  /** Registry tools the mission's grant refused — the caller parks the run. */
  const deniedTools: string[] = [];
  for (const call of opts.calls) {
    const callId = `native-${call.id || `${call.name}-${outcomes.length}`}`;

    // `codemode` is a KNOWN CLI-native capability: the CLI executes a JS
    // script whose `tools.*` calls run inside the CLI harness. Its result
    // text is real execution evidence. It is recorded as native evidence
    // under its own name — never re-executed, never presented as a registry
    // tool — so one codemode turn cannot corrupt an otherwise valid task.
    if (call.name === 'codemode' && call.executed && !isNativeToolNotFound(call.result)) {
      const ok = call.is_error !== true;
      outcomes.push({ toolId: 'codemode', callId, record: null, source: 'native', nativeResult: call.result });
      events.push(
        { type: 'tool_call', data: { call_id: callId, tool_id: 'codemode', arguments: call.arguments } } as unknown as OrchestratorEvent,
        {
          type: 'tool_result',
          data: { call_id: callId, status: ok ? 'ok' : 'error', output: ok ? call.result : null, error: ok ? null : call.result },
        } as unknown as OrchestratorEvent,
      );
      continue;
    }

    const toolId = mapName(call.name, opts.allowed);
    if (toolId === null) {
      // Unknown or unauthorized native tool: nothing is executed (fail safe),
      // but the failure is an explicit error result fed back to the model —
      // one unknown call must not kill an otherwise valid task.
      const detail = `unknown or unauthorized tool '${call.name}' — not executed`;
      outcomes.push({ toolId: call.name, callId, record: null, source: 'ignored', nativeResult: detail });
      events.push(
        { type: 'tool_call', data: { call_id: callId, tool_id: call.name, arguments: call.arguments } } as unknown as OrchestratorEvent,
        { type: 'tool_result', data: { call_id: callId, status: 'error', output: null, error: detail } } as unknown as OrchestratorEvent,
      );
      continue;
    }

    // The CLI harness executes native file tools in ITS OWN working directory,
    // not the shared workspace root, so its "ok" result is not trustworthy
    // evidence about workspace state (a write can land outside the workspace
    // entirely). File tools are re-executed through the registry so the
    // operation really lands in the shared workspace; only idempotent /
    // non-file operations keep their native result as evidence.
    const reExecute = ['read_file', 'write_file', 'edit_file'].includes(toolId);

    // The CLI runs its own tool runtime, so an approval-gated operation (bash →
    // terminal_exec) really executed in the pane before the worker ever sees
    // it. Crediting that "ok" as authorized evidence is a fail-open: a mission
    // created with no sensitive grant must not treat an ungranted command as
    // work done. The same predicate the runtime and the preflight use decides
    // it, and a denial is reported to the caller so the run parks instead of
    // completing.
    const definition = TOOL_REGISTRY[toolId];
    const autonomousRun = opts.policy === 'autonomous';
    const nativeExecuted = call.executed && !isNativeToolNotFound(call.result) && !reExecute;
    const policy = evaluateToolPolicy(toolId, call.arguments ?? {});
    const policyBlocked = policy.decision === 'deny' && (nativeExecuted || reExecute);

    if (policyBlocked) {
      // A policy refusal is a terminal answer for this call, not a park: the
      // agent gets the code and the remedy and decides what to do next.
      const detail = describePolicyDenial(policy);
      outcomes.push({ toolId, callId, record: null, source: 'ignored', nativeResult: detail });
      events.push(
        { type: 'tool_call', data: { call_id: callId, tool_id: toolId, arguments: call.arguments } } as unknown as OrchestratorEvent,
        {
          type: 'tool_result',
          data: {
            call_id: callId,
            status: 'blocked',
            output: null,
            error: detail,
            error_code: policy.code,
            remedy: policy.remedy,
          },
        } as unknown as OrchestratorEvent,
      );
      continue;
    }

    const deniedByGrant =
      nativeExecuted
      && !autonomousRun
      && definition !== undefined
      && !toolAllowedOnRun(definition, { allowSensitive: opts.allowSensitive, approvedTools: opts.approvedTools });

    if (deniedByGrant) {
      const detail = `permission_denied: '${toolId}' needs the user's approval and is not granted on this run — the call was not credited as execution`;
      deniedTools.push(toolId);
      outcomes.push({ toolId, callId, record: null, source: 'ignored', nativeResult: detail, denied: true });
      events.push(
        { type: 'tool_call', data: { call_id: callId, tool_id: toolId, arguments: call.arguments } } as unknown as OrchestratorEvent,
        { type: 'tool_result', data: { call_id: callId, status: 'permission_denied', output: null, error: detail } } as unknown as OrchestratorEvent,
      );
      continue;
    }

    if (call.executed && !isNativeToolNotFound(call.result) && !reExecute) {
      // The CLI harness really ran this operation in the workspace: record
      // the REAL native result as execution evidence under the registry id.
      const ok = call.is_error !== true;
      outcomes.push({ toolId, callId, record: null, source: 'native', nativeResult: call.result });
      events.push(
        { type: 'tool_call', data: { call_id: callId, tool_id: toolId, arguments: call.arguments } } as unknown as OrchestratorEvent,
        {
          type: 'tool_result',
          data: { call_id: callId, status: ok ? 'ok' : 'error', output: ok ? call.result : null, error: ok ? null : call.result },
        } as unknown as OrchestratorEvent,
      );
      continue;
    }

    // Either the CLI rejected the call ("Tool <name> not found") or it
    // natively ran a file tool outside the shared workspace: run the
    // registered tool for real through the normal runtime path — permissions,
    // sensitive-tool approval and evidence included.
    const record = await executeToolCall(
      { call_id: callId, tool_id: toolId, agent_id: opts.agentId, arguments: call.arguments },
      {
        runId: crypto.randomUUID(),
        agentId: opts.agentId,
        allowSensitive: opts.allowSensitive,
        approvedTools: opts.approvedTools,
        policy: opts.policy,
        workspacePrefix: opts.workspacePrefix,
        cache: opts.cache,
        fetchImpl: opts.fetchImpl,
        workspace: opts.workspace,
        allowedResourceHosts: opts.allowedResourceHosts,
        preparedOnlyResourceIds: opts.preparedOnlyResourceIds,
        apiTuning: opts.apiTuning,
        connect: opts.connect,
        connectContext: opts.connectContext,
        missionId: opts.missionId,
        traceId: opts.traceId,
        signal: opts.signal,
      },
    );
    // A re-executed call the runtime refused for lack of a grant is a denial
    // too: the record exists, but it proves nothing ran, and the caller must
    // still park instead of accepting the turn.
    const refused = record.record.status === 'permission_denied';
    if (refused) deniedTools.push(toolId);
    outcomes.push({ toolId, callId, record: record.record, source: 'recovered', ...(refused ? { denied: true } : {}) });
    events.push(
      { type: 'tool_call', data: { call_id: callId, tool_id: toolId, arguments: call.arguments } } as unknown as OrchestratorEvent,
      {
        type: 'tool_result',
        data: { call_id: callId, status: record.record.status, output: record.record.output, error: record.record.error },
      } as unknown as OrchestratorEvent,
    );
  }
  return { outcomes, events, denied: deniedTools };
}

/** One-line transcript note per normalized native call, fed back to the CLI. */
export function nativeCallTranscriptLines(outcomes: NativeCallOutcome[]): string[] {
  return outcomes.map((o) => {
    const r = o.record;
    const payload = r ? (r.output ?? r.error) : (o.nativeResult ?? 'n/a');
    const status = r ? r.status : o.source === 'native' ? 'ok (executed natively by CLI)' : 'error (not executed)';
    return `TOOL RESULT (${o.toolId}/${o.callId}, ${o.source}): status=${status}\n${JSON.stringify(payload)}`;
  });
}

export function toolDefinitionIds(tools: ToolDefinition[]): Set<string> {
  return new Set(tools.map((t) => t.id));
}
