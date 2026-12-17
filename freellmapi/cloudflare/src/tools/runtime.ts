/**
 * Tool Runtime — executes one protocol record against the registry: argument
 * validation, agent scoping, permission gate, timeout, then the real handler.
 * The runtime never decides anything; it only executes (model = decision
 * brain, tool = operation).
 */

import { TOOL_REGISTRY, toolAllowedOnRun, validateArgs, type ToolExecutionContext } from './registry';
import { describePolicyDenial, evaluateToolPolicy } from './policy';
import { engineEvidenceFor } from './engine-evidence';
import type { ToolCallRecord, ToolCallRequest } from './protocol';

export interface ToolRuntimeResult {
  record: ToolCallRecord;
}

/** Tools whose `cwd` names a directory inside the bridge workspace. */
const WORKSPACE_CWD_TOOLS = new Set(['terminal_exec', 'test_run', 'dev_server_start', 'dev_server_status']);

/**
 * A mission's execution tools start in — and never leave — its own workspace.
 * The requested directory may be absolute-in-workspace (`<prefix>/sub`) or
 * relative to the mission root; anything that climbs above the prefix is
 * refused instead of silently running in another mission's directory.
 */
function scopeMissionCwd(prefix: string, raw: string): { cwd: string } | { error: string } {
  const base = prefix.split('/').filter((s) => s && s !== '.');
  const rel = raw.split('/').filter((s) => s && s !== '.');
  const alreadyScoped = rel.length >= base.length && base.every((s, i) => rel[i] === s);
  const segments = alreadyScoped ? [...rel] : [...base, ...rel];
  const out: string[] = [];
  for (const segment of segments) {
    if (segment === '..') {
      if (out.length <= base.length) return { error: `cwd '${raw}' is outside the mission workspace '${prefix}'` };
      out.pop();
      continue;
    }
    out.push(segment);
  }
  return { cwd: out.join('/') || prefix };
}

export async function executeToolCall(
  request: ToolCallRequest,
  ctx: ToolExecutionContext,
): Promise<ToolRuntimeResult> {
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const record: ToolCallRecord = {
    ...request,
    permission: 'open',
    permission_granted: false,
    status: 'pending',
    output: null,
    error: null,
    started_at: startedAt,
    duration_ms: 0,
  };

  const tool = TOOL_REGISTRY[request.tool_id];
  /** Every exit path records duration and engine correlation — a blocked or
   *  invalid engine call is evidence too, not a silent non-event. */
  const finish = (): ToolRuntimeResult => {
    record.duration_ms = Date.now() - started;
    if (tool) record.engine = engineEvidenceFor(tool, record, ctx);
    return { record };
  };
  if (!tool) {
    record.status = 'error';
    record.error = `Unknown tool '${request.tool_id}'`;
    return finish();
  }
  record.permission = tool.permission;

  // A mission's commands start inside the mission's own workspace unless the
  // agent names a directory, and never reach outside it: the requested cwd is
  // re-rooted at the mission prefix and a path that climbs above it is refused.
  const args = { ...(request.arguments ?? {}) };
  if (ctx.workspacePrefix && WORKSPACE_CWD_TOOLS.has(request.tool_id)) {
    const prefix = ctx.workspacePrefix.replace(/^\/+|\/+$/g, '');
    if (prefix) {
      const raw = typeof args.cwd === 'string' ? args.cwd.trim() : '';
      const scoped = scopeMissionCwd(prefix, raw);
      if ('error' in scoped) {
        record.status = 'error';
        record.error = scoped.error;
        return finish();
      }
      args.cwd = scoped.cwd;
    }
  }

  const argError = validateArgs(tool, args);
  if (argError) {
    record.status = 'error';
    record.error = argError;
    return finish();
  }

  if (tool.allowed_agents.length > 0 && !tool.allowed_agents.includes(ctx.agentId)) {
    record.status = 'permission_denied';
    record.error = `Agent '${ctx.agentId}' is not allowed to call tool '${request.tool_id}'`;
    return finish();
  }

  // Nora-only capabilities require the verified request context that only the
  // Worker's signed Nora path constructs; a header or body claim cannot supply it.
  if (tool.nora_only === true && ctx.noraPrincipal === undefined) {
    record.status = 'permission_denied';
    record.error = `Tool '${request.tool_id}' is available only to an authenticated Nora execution`;
    return finish();
  }

  // The execution policy is the only gate on the autonomous mission path:
  // normal tools run, and a destructive/secret/remote call is refused with a
  // code the agent can act on. It never asks a human and never parks.
  const policy = evaluateToolPolicy(request.tool_id, args);
  if (policy.decision === 'deny') {
    record.status = 'blocked';
    record.error = describePolicyDenial(policy);
    record.error_code = policy.code;
    record.remedy = policy.remedy;
    return finish();
  }

  const autonomous = ctx.policy === 'autonomous';
  if (!autonomous && !toolAllowedOnRun(tool, ctx)) {
    record.status = 'permission_denied';
    record.error =
      tool.permission === 'approval' && !ctx.allowSensitive
        ? 'Sensitive operation requires explicit user approval; the run blocked this call'
        : `Tool '${request.tool_id}' is not in the tools the user approved for this run`;
    return finish();
  }
  record.permission_granted = true;
  record.status = 'running';
  // Real cancellation for abort-aware handlers (fetch-based tools stop their
  // request). A handler that ignores the signal keeps running in the background
  // — its late output is dropped and never recorded as a success.
  const signal = ctx.signal;
  let onAbort: (() => void) | undefined;
  try {
    const attempts: Promise<unknown>[] = [
      tool.handler(args, ctx),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`Tool '${request.tool_id}' timed out after ${tool.timeoutMs}ms`)), tool.timeoutMs),
      ),
    ];
    if (signal) {
      attempts.push(
        new Promise<never>((_, reject) => {
          onAbort = () => reject(new Error(`cancelled: tool '${request.tool_id}' aborted by the run`));
          if (signal.aborted) onAbort();
          else signal.addEventListener('abort', onAbort, { once: true });
        }),
      );
    }
    const output = await Promise.race(attempts);
    record.status = 'ok';
    record.output = output;
  } catch (err) {
    record.status = 'error';
    record.error = err instanceof Error ? err.message : String(err);
  } finally {
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
  return finish();
}
