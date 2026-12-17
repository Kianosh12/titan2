/**
 * Universal Access Gateway (Phase 1C) — a thin shared layer over the existing
 * Tool Runtime. Both decision paths (FreePi Native Tool Calling and the Team
 * Orchestrator) call runThroughGateway() instead of executeToolCall() directly;
 * the gateway adds resource-awareness without changing any execution rule:
 *
 *  1. Every http(s) destination in the call arguments is checked against the
 *     shared SSRF destination policy plus the registered in-scope resource
 *     allowlist (Resource Manager). Blocked calls never reach the runtime.
 *  2. Registered-but-prepared-only resources (SSH, Docker, Termux, …) fail
 *     with `resource_not_authorized` instead of pretending to execute.
 *  3. Everything else is delegated unchanged to executeToolCall() — argument
 *     validation, agent scoping, approval gate, timeout and the real handler
 *     all stay in the runtime; the gateway never re-implements them.
 *
 * Fail-closed: when the allowlist cannot be read, destinations stay blocked.
 */

import { executeToolCall, type ToolRuntimeResult } from './runtime';
import { TOOL_REGISTRY } from './registry';
import { engineEvidenceFor } from './engine-evidence';
import type { ToolCallRequest, ToolCallRecord } from './protocol';
import type { ToolExecutionContext } from './registry';
import { destinationTextualReason, DestinationError } from './destination-policy.mjs';

export interface GatewayContext extends ToolExecutionContext {
  /** Hostnames of registered in-scope http/web resources (Resource Manager). */
  allowedResourceHosts?: string[];
  /** IDs of registered resources whose category is not yet executable. */
  preparedOnlyResourceIds?: string[];
}

const URL_ARG_KEYS = ['url', 'endpoint', 'base_url', 'baseUrl', 'href'];

function extractUrlArgs(args: Record<string, unknown>): string[] {
  const urls: string[] = [];
  for (const key of URL_ARG_KEYS) {
    const value = args[key];
    if (typeof value === 'string' && /^https?:\/\//i.test(value)) urls.push(value);
  }
  return urls;
}

export interface GatewayResult extends ToolRuntimeResult {
  /** Set when the gateway itself blocked the call before the runtime ran. */
  gatewayCode?: 'blocked_destination' | 'resource_not_authorized';
}

export async function runThroughGateway(
  request: ToolCallRequest,
  ctx: GatewayContext,
): Promise<GatewayResult> {
  const args = request.arguments ?? {};

  // 1. SSRF gate on every URL-shaped argument, using the registered allowlist.
  for (const url of extractUrlArgs(args)) {
    const reason = destinationTextualReason(url, ctx.allowedResourceHosts ?? []);
    if (reason) {
      const record: ToolCallRecord = {
        ...request,
        permission: 'open',
        permission_granted: false,
        status: 'error',
        output: null,
        error: `blocked_destination: ${reason}`,
        started_at: new Date().toISOString(),
        duration_ms: 0,
      };
      // A gateway refusal is engine evidence too: the docstring contract says
      // every path stamps it, and a denied browser call must still say which
      // engine refused it and on which mission.
      const tool = TOOL_REGISTRY[request.tool_id];
      if (tool) record.engine = engineEvidenceFor(tool, record, ctx);
      return { record, gatewayCode: 'blocked_destination' };
    }
  }

  // 2. Prepared-only resources: explicit, honest refusal — never a fake result.
  const resourceId = typeof args.resource_id === 'string' ? args.resource_id : null;
  if (resourceId && ctx.preparedOnlyResourceIds?.includes(resourceId)) {
    const record: ToolCallRecord = {
      ...request,
      permission: 'open',
      permission_granted: false,
      status: 'error',
      output: null,
      error: `resource_not_authorized: resource '${resourceId}' is registered but its category has no executable engine yet (prepared only)`,
      started_at: new Date().toISOString(),
      duration_ms: 0,
    };
    // Same contract as the destination refusal above: prepared-only resources
    // are a permission decision and carry engine evidence.
    const tool = TOOL_REGISTRY[request.tool_id];
    if (tool) record.engine = engineEvidenceFor(tool, record, ctx);
    return { record, gatewayCode: 'resource_not_authorized' };
  }

  // 3. Delegate to the real runtime, unchanged.
  return executeToolCall(request, ctx);
}

// DestinationError is re-exported so callers can classify bridge-side failures.
export { DestinationError };
