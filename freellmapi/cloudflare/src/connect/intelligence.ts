/**
 * Storm Connect — connector intelligence and multi-connector orchestration
 * (Phase 3B).
 *
 * Three jobs, all driven by the live registry and recorded evidence:
 *   - `catalog`: what can this owner actually do right now, ranked, with the
 *     reason and the health of the connection behind it;
 *   - `plan`: turn a list of desired outcomes into concrete actions across
 *     several connectors, refusing steps no connection can serve;
 *   - `run`: execute that plan in order, passing values from one step to the
 *     next, and stopping exactly where reality stopped.
 *
 * Selection is by capability and evidence — never by tool name similarity or
 * a guess about which provider "probably" has the action.
 */

import { ConnectError, type ConnectorCapability } from './contracts';
import type { PublicConnection } from './connection-manager';
import type { CapabilityVerificationStatus } from './contracts';
import type { ActionRequest, ActionResult, UniversalActionExecutor } from './executor';
import type { ExecutionLedger } from './executor';
import { effectiveVerification, type VerificationLog } from './verification';

export interface CapabilityOffer {
  connection_id: string;
  connector_id: string;
  connection_status: string;
  capability_id: string;
  description: string;
  access: ConnectorCapability['access'];
  risk_level: string;
  verification_status: CapabilityVerificationStatus;
  stale: boolean;
  last_verified_at: string | null;
  score: number;
}

const RANK: CapabilityVerificationStatus[] = ['discovered', 'documented', 'configured', 'tested', 'verified'];

function rank(status: CapabilityVerificationStatus | undefined): number {
  return status ? RANK.indexOf(status) : -1;
}

function stems(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9\u0600-\u06FF]+/)
      .filter((word) => word.length > 2)
      .map((word) => (word.endsWith('s') ? word.slice(0, -1) : word)),
  );
}

export interface IntelligenceDeps {
  manager: {
    list(ownerId: string): Promise<PublicConnection[]>;
    health(ownerId: string, connectionId: string): Promise<{ operational_state: string }>;
    capabilityStates(ownerId: string, connectionId: string): Promise<{
      capabilities: Array<{ capability_id: string; verification_status: CapabilityVerificationStatus; verified_at?: string | null }>;
    }>;
  };
  executor: UniversalActionExecutor;
  verification: VerificationLog;
  ledger: ExecutionLedger;
  /** Capabilities learned from discovery; without it the catalog only knows declared ones. */
  discovered?: {
    list(ownerId: string, connectionId: string): Promise<
      Array<{
        capability_id: string;
        description: string;
        access: ConnectorCapability['access'];
        risk_level?: string;
        verification_status?: CapabilityVerificationStatus;
        availability?: 'available' | 'unavailable' | 'unknown';
      }>
    >;
  };
  now?: () => number;
}

export class ConnectorIntelligence {
  private readonly now: () => number;

  constructor(private readonly deps: IntelligenceDeps) {
    this.now = deps.now ?? (() => Date.now());
  }

  /**
   * Every capability the owner can use now. `query` filters by words in the
   * capability id or description; an empty query returns the whole catalog.
   */
  async catalog(ownerId: string, query = ''): Promise<CapabilityOffer[]> {
    const words = stems(query);
    const connections = await this.deps.manager.list(ownerId);
    const offers: CapabilityOffer[] = [];
    for (const connection of connections) {
      if (connection.status === 'disabled') continue;
      const states = await this.deps.manager
        .capabilityStates(ownerId, connection.id)
        .catch(() => ({ capabilities: [] as Array<{ capability_id: string; verification_status: CapabilityVerificationStatus; verified_at?: string | null }> }));
      const byId = new Map(states.capabilities.map((state) => [state.capability_id, state]));
      const learned = this.deps.discovered
        ? await this.deps.discovered.list(ownerId, connection.id).catch(() => [])
        : [];
      const declaredIds = new Set(connection.capabilities.map((cap) => cap.id));
      const discoveredOffers = learned
        .filter((row) => !declaredIds.has(row.capability_id) && row.availability !== 'unavailable')
        .map((row) => ({
          id: row.capability_id,
          description: row.description,
          access: row.access,
          risk_level: row.risk_level,
          verification_status: row.verification_status ?? ('documented' as CapabilityVerificationStatus),
        }));
      for (const capability of [...connection.capabilities, ...discoveredOffers]) {
        const state = byId.get(capability.id);
        const recorded = state?.verification_status ?? capability.verification_status ?? 'documented';
        const verifiedAt = state?.verified_at ?? null;
        const effective = effectiveVerification(
          verifiedAt ? { verification_status: recorded, verified_at: verifiedAt } : null,
          { now: this.now() },
        );
        const status = verifiedAt ? effective.status : recorded === 'verified' ? 'configured' : recorded;
        if (status === 'unavailable') continue;
        if (words.size > 0) {
          const haystack = stems(`${capability.id} ${capability.description}`);
          let overlap = 0;
          for (const word of words) if (haystack.has(word)) overlap += 1;
          if (overlap === 0) continue;
        }
        const connectedBonus = connection.status === 'connected' ? 100 : connection.status === 'expired' ? 10 : 0;
        offers.push({
          connection_id: connection.id,
          connector_id: connection.connector_id,
          connection_status: connection.status,
          capability_id: capability.id,
          description: capability.description,
          access: capability.access,
          risk_level: capability.risk_level ?? 'low',
          verification_status: status,
          stale: verifiedAt ? effective.stale : false,
          last_verified_at: verifiedAt,
          score: connectedBonus + Math.max(0, rank(status)) * 10,
        });
      }
    }
    return offers.sort((a, b) => b.score - a.score || a.capability_id.localeCompare(b.capability_id));
  }

  /** Executes through the shared universal executor. */
  execute(request: ActionRequest): Promise<ActionResult> {
    return this.deps.executor.execute(request);
  }

  /** Describes why a specific capability cannot run right now, without executing. */
  async diagnose(ownerId: string, capabilityId: string): Promise<{ available: boolean; reason: string; offers: CapabilityOffer[] }> {
    const offers = (await this.catalog(ownerId)).filter((offer) => offer.capability_id === capabilityId);
    const primary = offers[0];
    if (primary === undefined) {
      return { available: false, reason: `no connection declares '${capabilityId}'`, offers };
    }
    const connected = offers.filter((offer) => offer.connection_status === 'connected');
    if (connected.length === 0) {
      const expired = offers.some((offer) => offer.connection_status === 'expired');
      return {
        available: false,
        reason: expired
          ? 'the credential expired; the connection needs re-authorization'
          : `connection is '${primary.connection_status}', not connected`,
        offers,
      };
    }
    return { available: true, reason: `${connected.length} connected service(s) can run it`, offers };
  }
}

export interface PlanStep {
  id: string;
  capability: string;
  connection_id?: string;
  /** Values may reference earlier steps: `{{s1.data.items}}`. */
  args?: Record<string, unknown>;
  approval?: boolean;
  /** Skip instead of failing the mission when this step cannot run. */
  optional?: boolean;
}

export interface PlannedStep extends PlanStep {
  resolved_connection_id: string | null;
  resolvable: boolean;
  reason: string;
}

export interface MissionPlan {
  steps: PlannedStep[];
  runnable: boolean;
  problems: string[];
}

export interface StepResult {
  id: string;
  ok: boolean;
  skipped: boolean;
  result?: ActionResult;
  error?: { code: string; message: string };
}

export interface PlanRunResult {
  ok: boolean;
  steps: StepResult[];
  /** The step that stopped the run, when it did. */
  stopped_at: string | null;
  duration_ms: number;
}

function getPath(data: unknown, path: string): unknown {
  let current: unknown = data;
  const parts = path.split('.');
  // Accept both `{{s1.data.x}}` and `{{s1.x}}`.
  if (parts[0] === 'data' && (typeof current !== 'object' || current === null || !('data' in (current as object)))) parts.shift();
  for (const part of parts) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      const index = Number(part);
      current = Number.isInteger(index) ? current[index] : undefined;
      continue;
    }
    if (typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function interpolate(value: unknown, results: Map<string, StepResult>): unknown {
  if (typeof value === 'string') {
    const exact = /^\{\{\s*([A-Za-z0-9_-]+)\.(.+?)\s*\}\}$/.exec(value);
    if (exact) {
      const stepId = exact[1];
      const path = exact[2];
      if (stepId !== undefined && path !== undefined) {
        const step = results.get(stepId);
        return step?.result?.data === undefined ? undefined : getPath(step.result.data, path);
      }
    }
    return value.replace(/\{\{\s*([A-Za-z0-9_-]+)\.(.+?)\s*\}\}/g, (_, id: string, path: string) => {
      const found = results.get(id)?.result?.data;
      const resolved = found === undefined ? undefined : getPath(found, path);
      return resolved === undefined || resolved === null ? '' : String(resolved);
    });
  }
  if (Array.isArray(value)) return value.map((entry) => interpolate(entry, results));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) out[key] = interpolate(entry, results);
    return out;
  }
  return value;
}

export class MultiConnectorOrchestrator {
  constructor(private readonly intelligence: ConnectorIntelligence) {}

  /**
   * Resolves every step to a real connection before anything runs, so a plan
   * that cannot complete is reported up front instead of half-applied.
   */
  async plan(ownerId: string, steps: readonly PlanStep[]): Promise<MissionPlan> {
    const catalog = await this.intelligence.catalog(ownerId);
    const planned: PlannedStep[] = [];
    const problems: string[] = [];
    for (const step of steps) {
      const offers = catalog.filter(
        (offer) =>
          offer.capability_id === step.capability &&
          offer.connection_status === 'connected' &&
          (!step.connection_id || offer.connection_id === step.connection_id),
      );
      const chosen = offers[0];
      if (chosen === undefined) {
        planned.push({
          ...step,
          resolved_connection_id: null,
          resolvable: false,
          reason: step.connection_id
            ? `connection '${step.connection_id}' cannot run '${step.capability}'`
            : `no connected service can run '${step.capability}'`,
        });
        if (!step.optional) problems.push(`step '${step.id}': no connected service can run '${step.capability}'`);
        continue;
      }
      planned.push({
        ...step,
        resolved_connection_id: chosen.connection_id,
        resolvable: true,
        reason: `chosen by ${chosen.verification_status} evidence on '${chosen.connection_id}'`,
      });
    }
    return { steps: planned, runnable: problems.length === 0, problems };
  }

  /**
   * Runs a plan in order. A failed required step stops the run and later steps
   * are not attempted — nothing is guessed past a failure.
   */
  async run(ownerId: string, agentId: string, steps: readonly PlanStep[], options: {
    planId?: string;
    signal?: AbortSignal;
  } = {}): Promise<PlanRunResult> {
    const started = Date.now();
    const plan = await this.plan(ownerId, steps);
    const results = new Map<string, StepResult>();
    const ordered: StepResult[] = [];
    for (const step of plan.steps) {
      if (options.signal?.aborted) {
        const aborted: StepResult = { id: step.id, ok: false, skipped: true, error: { code: 'aborted', message: 'mission canceled' } };
        results.set(step.id, aborted);
        ordered.push(aborted);
        return { ok: false, steps: ordered, stopped_at: step.id, duration_ms: Date.now() - started };
      }
      if (!step.resolvable || !step.resolved_connection_id) {
        const skipped: StepResult = {
          id: step.id,
          ok: false,
          skipped: step.optional === true,
          error: { code: 'unknown_capability', message: step.reason },
        };
        results.set(step.id, skipped);
        ordered.push(skipped);
        if (step.optional) continue;
        return { ok: false, steps: ordered, stopped_at: step.id, duration_ms: Date.now() - started };
      }
      const args = (interpolate(step.args ?? {}, results) ?? {}) as Record<string, unknown>;
      const result = await this.intelligence.execute({
        ownerId,
        agentId,
        capability: step.capability,
        connectionId: step.resolved_connection_id,
        args,
        approval: step.approval,
        idempotencyKey: options.planId ? `${options.planId}:${step.id}` : undefined,
        signal: options.signal,
      });
      const entry: StepResult = {
        id: step.id,
        ok: result.ok,
        skipped: false,
        result,
        error: result.error ? { code: result.error.code, message: result.error.message } : undefined,
      };
      results.set(step.id, entry);
      ordered.push(entry);
      if (!result.ok && !step.optional) {
        return { ok: false, steps: ordered, stopped_at: step.id, duration_ms: Date.now() - started };
      }
    }
    return { ok: ordered.every((step) => step.ok || step.skipped), steps: ordered, stopped_at: null, duration_ms: Date.now() - started };
  }
}
