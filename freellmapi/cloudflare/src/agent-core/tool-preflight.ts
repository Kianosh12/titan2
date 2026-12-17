/**
 * Tool preflight — decided BEFORE a task starts, from the real Tool Registry
 * and, when a task names them, the real Resource Manager state. A task whose
 * required tools do not exist (or exist only behind an ungranted approval, or
 * need a resource that is not actually ready) is blocked immediately: retry
 * cycles and agent reassignment cannot create a missing capability, they can
 * only pressure the model into faking it.
 */

import { TOOL_REGISTRY, toolAllowedOnRun } from '../tools/registry';
import { getRegisteredResource, type ResourceDescriptor } from '../resources/manager';

export interface ToolReadiness {
  ready: boolean;
  /** Required tool ids absent from the Tool Registry entirely. */
  missing: string[];
  /** Registered tools with permission 'approval' that are not allowed on this run. */
  requiresApproval: string[];
  /** Present only when the task names resources and the check found a problem. */
  resources?: ResourceReadiness;
}

/** What the Resource Manager really says about the ids a task depends on. */
export interface ResourceReadiness {
  /** False when no Resource Manager lookup could run — treated as not ready. */
  checked: boolean;
  ready: boolean;
  /** Ids not registered at all. */
  missing: string[];
  /** Registered, but their category has no wired engine yet (prepared only). */
  preparedOnly: string[];
  /** Registered and executable, but never verified ready (or state unknown). */
  unready: { id: string; state: string | null; reason: string }[];
}

export function checkToolReadiness(
  requiredTools: readonly string[] | undefined,
  opts: { allowSensitive: boolean; approvedTools?: readonly string[] },
): ToolReadiness {
  const missing: string[] = [];
  const requiresApproval: string[] = [];
  // The gate itself lives in the registry (`toolAllowedOnRun`), so this check
  // and the tool runtime can never disagree about a grant.
  for (const id of requiredTools ?? []) {
    const tool = TOOL_REGISTRY[id];
    if (!tool) {
      missing.push(id);
    } else if (!toolAllowedOnRun(tool, opts)) {
      requiresApproval.push(id);
    }
  }
  return { ready: missing.length === 0 && requiresApproval.length === 0, missing, requiresApproval };
}

/** States that mean "exercised and working". 'registered' means never probed. */
const READY_RESOURCE_STATES: ReadonlySet<ResourceDescriptor['state']> = new Set(['connected', 'healthy']);

/**
 * Real readiness of the resources a task depends on. Fail-closed in every
 * ambiguous case: no D1 binding, an unreadable row, an unprobed state, or a
 * prepared-only category all count as not ready — never as ready.
 */
export async function checkResourceReadiness(
  resourceIds: readonly string[] | undefined,
  deps: { db?: D1Database },
): Promise<ResourceReadiness> {
  const ids = (resourceIds ?? []).map((id) => id.trim()).filter(Boolean);
  if (ids.length === 0) {
    return { checked: true, ready: true, missing: [], preparedOnly: [], unready: [] };
  }
  if (!deps.db) {
    return {
      checked: false,
      ready: false,
      missing: [],
      preparedOnly: [],
      unready: ids.map((id) => ({ id, state: null, reason: 'Resource Manager unavailable (no D1 binding on this run)' })),
    };
  }
  const missing: string[] = [];
  const preparedOnly: string[] = [];
  const unready: ResourceReadiness['unready'] = [];
  for (const id of ids) {
    let resource: ResourceDescriptor | null;
    try {
      resource = await getRegisteredResource({ db: deps.db }, id);
    } catch (err) {
      unready.push({ id, state: null, reason: `state unknown: ${err instanceof Error ? err.message : String(err)}` });
      continue;
    }
    if (!resource) {
      missing.push(id);
    } else if (resource.prepared_only || !resource.executable) {
      preparedOnly.push(id);
    } else if (!READY_RESOURCE_STATES.has(resource.state)) {
      unready.push({ id, state: resource.state, reason: `state '${resource.state}' is not verified ready` });
    }
  }
  return {
    checked: true,
    ready: missing.length === 0 && preparedOnly.length === 0 && unready.length === 0,
    missing,
    preparedOnly,
    unready,
  };
}

/** Combines tool readiness with resource readiness; a resource problem never becomes "ready". */
export function withResourceReadiness(readiness: ToolReadiness, resources: ResourceReadiness): ToolReadiness {
  if (resources.ready) return readiness;
  return { ...readiness, ready: false, resources };
}

export function describeToolReadiness(r: ToolReadiness): string {
  const parts: string[] = [];
  if (r.missing.length) parts.push(`tools not available in the Tool Registry: ${r.missing.join(', ')}`);
  if (r.requiresApproval.length) {
    parts.push(`tools requiring user approval (not granted on this run): ${r.requiresApproval.join(', ')}`);
  }
  const res = r.resources;
  if (res) {
    if (res.missing.length) parts.push(`resources not registered: ${res.missing.join(', ')}`);
    if (res.preparedOnly.length) {
      parts.push(`resources registered but prepared-only (no wired engine yet): ${res.preparedOnly.join(', ')}`);
    }
    if (res.unready.length) {
      parts.push(`resources not verified ready: ${res.unready.map((u) => `${u.id} (${u.reason})`).join(', ')}`);
    }
  }
  return parts.join('; ');
}
