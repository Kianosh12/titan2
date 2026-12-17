/**
 * Team Orchestrator (Phase 2, stages D–F) — coordinates specialists as a team:
 * plans with the Task Planner, executes the task graph with dependency-aware
 * parallel/sequential execution, exchanges structured findings through shared
 * memory, reviews deliverables independently (QA + bounded correction cycles)
 * and aggregates a final verified synthesis. Budgets, cancellation and
 * failure handling are enforced here, never bypassed by prompts.
 *
 * HTTP-free: the worker wraps this in the SSE endpoint; tests inject fakes.
 */

import type { OrchestratorEvent } from '../tools/protocol';
import type { ConnectExecutionContext } from '../connect/tool-runtime';
import { toolBudgetExhaustedMessage } from '../tools/protocol';
import { runOrchestration, type RunOptions } from '../orchestrator';
import { listTools } from '../tools/registry';
import type { ToolDefinition } from '../tools/protocol';
import { AgentRegistry, type CapabilityDescriptor } from './agent-registry';
import { AdaptiveExecutionRun, type AdaptiveExecutionOptions } from './adaptive-execution';
import {
  DEFAULT_BUDGET,
  retryBackoffMs,
  topoOrder,
  type AgentId,
  type ConnectionRequestRef,
  type ExecutionEvidence,
  type ExecutionPlan,
  type PlannedTask,
  type ReviewOutcome,
  type ReviewVerdict,
  type RunBudget,
  type SpecialistFinding,
  type TaskResult,
  type TaskPolicyReport,
} from './contracts';
import { EventBus, type AgentEvent } from './events';
import type { MissionBrief, RequirementCoverage, Specification } from './mission-contracts';
import { requirementCoverage } from './mission-contracts';
import { unexecutableDemand } from './criteria-capability';
import type { MissionEngine } from './mission-engine';
import { MissionPreparationError } from './mission-engine';
import type { MissionPreparation } from './mission-engine';
import {
  MISSION_TERMINAL_STATUSES,
  MissionSupervisor,
  toLegacyMissionStatus,
  type MissionAgentSource,
  type MissionRunState,
  type MissionSettlement,
  type SupervisedTaskStatus,
} from './mission-supervisor';
import type { MissionResumeData, MissionStore } from './mission-store';
import { AGENT_PRO_TURN_TOKEN_BUDGET } from './turn-budget';
import {
  applyCapacity,
  budgetLedger,
  budgetStopOf,
  classifyStop,
  isTransportFailure,
  providerQuotaExhausted,
  resolveRunBudget,
  BudgetAccounting,
  type BudgetClamp,
  type BudgetLedger,
  type BudgetStop,
  type BudgetUsage,
  type StopClass,
} from './budget';
import { MissionAttemptConflictError } from './mission-store';
import type { PlanLearningContext, PlannerModelCaller } from './planner';
import { TaskPlanner } from './planner';
import {
  PlanRejectedError,
  validatePlanAgainstSpecification,
  type PlanAgentCatalog,
  type PlanValidationReport,
} from './plan-validation';
import { assemblePrompt, assembleUserMessage } from './prompt-engine';
import type { PromptRegistry } from './prompt-registry';
import type { SpecialistProfile } from './personas';
import { SharedMemory, type SharedContextView } from './shared-memory';
import { checkResourceReadiness, checkToolReadiness, describeToolReadiness, withResourceReadiness } from './tool-preflight';
import { teamIdForSpecialist } from '../neuromesh/catalog';

export type TeamRunStatus = 'completed' | 'failed' | 'budget_exceeded' | 'segment_exhausted' | 'cancelled' | 'blocked';

/**
 * Honest evidence level from the call's own tool events. A successful
 * write_file/edit_file alone is "executed"; only a complete read_file
 * read-back upgrades it to "executed_and_verified". A read-back is complete
 * only when it targets the same path that was written, covers every page
 * from line 1 with no gaps, and its final page ends with `truncated:false`.
 * A read of an unrelated file, or a partial first-page read, never verifies.
 * No tool_call event means no tool ran: the deliverable is model reasoning
 * alone, whatever else the event stream holds.
 */
export function classifyExecutionEvidence(toolEvents: OrchestratorEvent[]): ExecutionEvidence {
  if (toolEvents.length === 0) return 'static_inspection_only';
  const normPath = (p: string): string => p.trim().replace(/^\.?\//, '');
  let toolCalls = 0;
  const calls = new Map<string, { tool: string; path: string }>();
  const written = new Set<string>();
  const reads = new Map<string, { start: number; end: number; truncated: boolean }[]>();
  for (const ev of toolEvents) {
    const d = ev.data as Record<string, unknown>;
    if (ev.type === 'tool_call') {
      toolCalls += 1;
      if (typeof d.call_id === 'string') {
        const args = (d.arguments ?? {}) as Record<string, unknown>;
        calls.set(d.call_id, { tool: String(d.tool_id ?? d.tool ?? ''), path: normPath(String(args.path ?? '')) });
      }
    } else if (ev.type === 'tool_result' && d.status === 'ok' && typeof d.call_id === 'string') {
      const c = calls.get(d.call_id);
      if (!c) continue;
      if (c.tool === 'write_file' || c.tool === 'edit_file') {
        if (c.path) written.add(c.path);
      } else if (c.tool === 'read_file') {
        const out = (d.output ?? {}) as Record<string, unknown>;
        const p = normPath(typeof out.path === 'string' && out.path ? out.path : c.path);
        const start = typeof out.start_line === 'number' ? out.start_line : 1;
        const end = typeof out.end_line === 'number' ? out.end_line : start;
        const page = reads.get(p) ?? [];
        page.push({ start, end, truncated: out.truncated === true });
        reads.set(p, page);
      }
    }
  }
  if (toolCalls === 0) return 'static_inspection_only';
  if (written.size === 0) return 'executed';
  const fullyRead = (p: string): boolean => {
    const pages = (reads.get(p) ?? []).slice().sort((a, b) => a.start - b.start);
    if (pages.length === 0 || pages[0]!.start > 1) return false;
    let coveredTo = 0;
    let reachedEnd = false;
    for (const r of pages) {
      if (r.start > coveredTo + 1) return false; // skipped page: incomplete read
      coveredTo = Math.max(coveredTo, r.end);
      reachedEnd = r.truncated === false;
    }
    return reachedEnd;
  };
  const allVerified = [...written].every(fullyRead);
  return allVerified ? 'executed_and_verified' : 'executed';
}

/**
 * Resolves as soon as the run is cancelled, and never on its own. The
 * scheduler races it against the in-flight specialist turns so an explicit
 * stop reaches the loop immediately instead of after the current turn ends
 * (in-flight turns themselves are not abortable at the bridge — Phase 9).
 */
function cancelWatcher(cancelled: () => boolean): { promise: Promise<void>; clear: () => void } {
  let timer: ReturnType<typeof setInterval> | null = null;
  const promise = new Promise<void>((resolve) => {
    if (cancelled()) {
      resolve();
      return;
    }
    timer = setInterval(() => {
      if (!cancelled()) return;
      if (timer) clearInterval(timer);
      timer = null;
      resolve();
    }, 200);
    (timer as unknown as { unref?: () => void }).unref?.();
  });
  return {
    promise,
    clear: () => {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

export interface CancellationSignal {
  cancelled: boolean;
  /**
   * Optional in-flight abort channel. An explicit user stop aborts it so an
   * abort-aware specialist call stops immediately; a task is never stopped by
   * a clock, only by this signal or by the mission supervisor's cancel flag.
   */
  signal?: AbortSignal;
}

export interface SpecialistCallResult {
  content: string;
  usage: { prompt_tokens: number; completion_tokens: number };
  model_id: string | null;
  platform: string | null;
  tool_events: OrchestratorEvent[];
  /** Measured CLI-session context across the call's turns (Stage 6.1). Absent
   *  when the channel cannot measure a prompt size — never a fabricated zero. */
  context?: { start_tokens: number | null; last_tokens: number | null; peak_tokens: number | null };
  /** CLI conversation this call ran in (mission-scoped sessions). The
   *  orchestrator persists it so a resume reconnects to the same conversation. */
  cli_session_id?: string | null;
  /** Highest measured per-turn token count in this call, when the channel
   *  reported provider usage; absent means unmeasured. */
  peak_turn_tokens?: number | null;
}

/**
 * One real step inside a specialist call. A caller that runs several model
 * turns reports each one here so the mission log shows activity while the
 * attempt is still open; nothing is synthesized when a caller reports nothing.
 */
export interface SpecialistProgress {
  /** 1-based model turn within this attempt. */
  turn: number;
  phase: 'model_turn' | 'tool' | 'final';
  /** Tools actually executed in this step, when the phase is `tool`. */
  tools?: string[];
  /** Turn duration for phases that completed, in ms. */
  duration_ms?: number;
  /** Prompt size the CLI session held for this turn (tokens), when the bridge
   *  measured it. Absent means unmeasured — never zero-as-measured. */
  context_tokens?: number | null;
}

export interface SpecialistCaller {
  /**
   * One specialist execution turn: assembled system prompt + user message,
   * restricted to the specialist's authorized tools. Implementations must
   * execute real tool calls; simulated success is forbidden.
   */
  call(opts: {
    profile: SpecialistProfile;
    system: string;
    user: string;
    tools: ToolDefinition[];
    requestedModel: string | null;
    maxToolCalls: number;
    /** Tools the task must actually run; a prose-only final answer is rejected. */
    requiredTools?: string[];
    /**
     * Aborted only when the user cancels the run. A caller that supports
     * cancellation must stop its in-flight model/tool work on abort; a caller
     * that cannot must still return promptly, never as a success.
     */
    signal?: AbortSignal;
    /** Mission/team/task attribution for connector audit rows. */
    connect_context?: ConnectExecutionContext;
    /**
     * CLI conversation scope for this call (Agent Pro): one conversation per
     * mission key, resumed by id. Absent on the legacy HTTP/Agent Lite path,
     * which keeps the shared session and ignores it.
     */
    session?: { key: string; id: string | null };
    /** Hard ceiling for the tokens one model turn may consume (measured). */
    turn_token_budget?: number;
    /**
     * Real per-turn progress. Long tool loops otherwise stay invisible until
     * the whole call returns, which reads as a stalled mission.
     */
    onProgress?: (progress: SpecialistProgress) => void;
  }): Promise<SpecialistCallResult>;
}

/**
 * Why a specialist call failed. Empty model output, a provider error and an
 * unparseable structured answer are distinct failures: each is retried within
 * its budget and reported with its own reason, never rewritten into success.
 */
export type SpecialistFailureKind = 'empty_response' | 'provider_error' | 'malformed_output' | 'schema_error' | 'no_tool_execution' | 'task_timeout' | 'cost_budget_exceeded' | 'permission_denied' | 'validation_error';

export class SpecialistCallError extends Error {
  /**
   * Tool events already executed before the failure. A timeout or budget
   * exhaustion must not erase real file writes that happened on the way —
   * the orchestrator re-emits these so the Workspace keeps the outputs.
   */
  tool_events: OrchestratorEvent[] = [];
  /**
   * Registry tools the run's sensitive-tool grant refused. Set only when the
   * denial came from the approval gate: the orchestrator then parks the task
   * (`not_executed_approval_required`) so the user can grant and resume,
   * instead of recording a terminal failure the grant could never fix.
   */
  approval_required_tools: string[] = [];
  constructor(readonly kind: SpecialistFailureKind, message: string) {
    super(message);
  }
}

/**
 * Turns the `connect_request` tool results of one task into the request refs
 * the chat card renders. Only real results (`connection_required === true`)
 * count: a request the runtime answered with `already_connected` never shows a
 * card and never blocks the task. Deduped by request id so a re-emitted event
 * cannot produce two cards for the same request.
 */
export function connectionRequestsFromToolEvents(events: OrchestratorEvent[]): ConnectionRequestRef[] {
  const byId = new Map<string, ConnectionRequestRef>();
  for (const event of events) {
    if (event.type !== 'tool_result') continue;
    const output = event.data?.output;
    if (!output || typeof output !== 'object') continue;
    const record = output as Record<string, unknown>;
    if (record.connection_required !== true) continue;
    const request = record.request;
    if (!request || typeof request !== 'object') continue;
    const view = request as Record<string, unknown>;
    if (typeof view.id !== 'string' || !view.id) continue;
    byId.set(view.id, {
      id: view.id,
      connector_id: String(view.connector_id ?? ''),
      connector_label: String(view.connector_label ?? view.connector_id ?? ''),
      agent_id: String(view.agent_id ?? ''),
      reason: String(view.reason ?? ''),
      permissions: Array.isArray(view.permissions) ? view.permissions.map(String) : [],
      ...(typeof view.request_id === 'string' ? { request_id: view.request_id } : {}),
      ...(typeof view.service === 'string' ? { service: view.service } : {}),
      ...(typeof view.provider === 'string' ? { provider: view.provider } : {}),
      ...(Array.isArray(view.required_capabilities)
        ? { required_capabilities: view.required_capabilities.map(String) }
        : {}),
      ...(view.authorization && typeof view.authorization === 'object'
        ? { authorization: view.authorization as ConnectionRequestRef['authorization'] }
        : {}),
      ...(typeof view.mission_id === 'string' ? { mission_id: view.mission_id } : {}),
      ...(typeof view.run_id === 'string' ? { run_id: view.run_id } : {}),
      ...(typeof view.created_at === 'string' ? { created_at: view.created_at } : {}),
    });
  }
  return [...byId.values()];
}

export function classifySpecialistFailure(err: unknown): SpecialistFailureKind {
  if (err instanceof SpecialistCallError) return err.kind;
  const message = err instanceof Error ? err.message : String(err);
  // Permanent refusals are classified before the generic provider patterns:
  // re-running them with the same inputs cannot succeed.
  if (/permission denied|not authorized|insufficient permission|not permitted|approval required|outside the workspace|refusing to overwrite/i.test(message)) {
    return 'permission_denied';
  }
  if (/invalid (argument|request)|validation (failed|error)|must not be empty|is required|malformed argument/i.test(message)) {
    return 'validation_error';
  }
  if (/deadline passed|deadline reached|timed out|timeout/i.test(message)) return 'task_timeout';
  if (/no enabled model|no candidate model|provider|http \d{3}|status: \d{3}|fetch failed|not reachable/i.test(message)) return 'provider_error';
  if (/json|schema|parse|fallback/i.test(message)) return 'malformed_output';
  return 'empty_response';
}

/**
 * A final message built from what actually executed. When the model did real
 * tool work but produced no prose, the run still needs a meaningful report —
 * the tool results themselves, not an empty_response failure.
 */
export function synthesizeFromToolEvents(toolEvents: OrchestratorEvent[]): string {
  const results = toolEvents.filter((e) => e.type === 'tool_result');
  const lines = results.map((e) => {
    const d = e.data as { tool_id?: string; call_id?: string; status?: string; error?: string | null };
    const label = d.tool_id ?? d.call_id ?? 'tool';
    return d.status === 'ok' || d.status === undefined
      ? `- ${label}: completed successfully`
      : `- ${label}: failed (${d.error ?? 'unknown error'})`;
  });
  const okCount = lines.filter((l) => l.includes('completed successfully')).length;
  return `Completed ${okCount} of ${lines.length} tool executions:\n${lines.join('\n')}`;
}

/**
 * Meaningful run_final summary for a failed/blocked run: the partial results
 * that DID complete plus the actual failure reason, never a bare null.
 */
export function partialSummary(
  results: { status: string; content: string | null; error: string | null }[],
  reason: string | null,
): string | null {
  const parts: string[] = [];
  for (const r of results) {
    if (r.status === 'completed' && r.content) parts.push(`✓ ${r.content.slice(0, 400)}`);
    else if (r.status === 'failed') parts.push(`✗ failed: ${r.error ?? 'unknown error'}`);
  }
  if (reason) parts.push(`Run ended without approval: ${reason}`);
  return parts.length ? parts.join('\n') : null;
}

/** Bounded retry beyond `budget.max_retries_per_task`: one reassignment to a compatible specialist. */
const SPECIALIST_REASSIGN_LIMIT = 1;

/**
 * Failures a second attempt can plausibly fix. Time is not a failure: a turn
 * that hit its per-request transport timeout, a dropped bridge connection or a
 * provider outage are all recoverable, because the task's progress and its
 * outputs live outside the failed request. `cost_budget_exceeded` is handled
 * before this set (a resource stop), and permanent errors are classified as
 * terminal elsewhere.
 */
export function isRetryableFailure(kind: SpecialistFailureKind | null): boolean {
  return RETRYABLE_FAILURE_KINDS.has(kind);
}

const RETRYABLE_FAILURE_KINDS: ReadonlySet<SpecialistFailureKind | null> = new Set([
  'empty_response',
  'provider_error',
  'malformed_output',
  'schema_error',
  'no_tool_execution',
  'task_timeout',
]);

/** Production caller: the existing tool-loop orchestrator, tool-scoped. */
export class ToolLoopSpecialistCaller implements SpecialistCaller {
  constructor(private readonly base: Omit<RunOptions, 'messages' | 'model'>) {}

  async call(opts: Parameters<SpecialistCaller['call']>[0]): Promise<SpecialistCallResult> {
    const run = await runOrchestration(crypto.randomUUID(), {
      ...this.base,
      messages: [
        { role: 'system', content: opts.system },
        { role: 'user', content: opts.user },
      ],
      toolsOverride: opts.tools,
      // One model turn per tool batch plus the closing turn: derived from this
      // call's tool allowance so the turn ceiling can never truncate it.
      budget: { max_model_calls: opts.maxToolCalls + 2 },
      toolBudget: { max_tool_calls: opts.maxToolCalls },
      model: opts.requestedModel,
      signal: opts.signal,
      connectContext: opts.connect_context ?? this.base.connectContext,
    });
    // A timed-out attempt is never a success, even if the aborted tool loop
    // managed to settle a result before the race rejected.
    if (opts.signal?.aborted) {
      throw new SpecialistCallError('task_timeout', run.error ?? 'specialist call cancelled after its time limit');
    }
    // Surface the real failure kind: a provider/model error must not be
    // disguised as empty content, or retry & reassignment misclassify it.
    if (run.status === 'budget_exceeded') {
      throw new SpecialistCallError('provider_error', `model budget exhausted: ${run.error ?? 'unknown'}`);
    }
    if (run.status === 'failed') {
      throw new SpecialistCallError('provider_error', run.error ?? 'specialist model call failed');
    }
    return {
      content: run.final_content ?? '',
      usage: run.usage,
      model_id: run.model_id,
      platform: run.platform,
      tool_events: run.events.filter((e) => e.type === 'tool_call' || e.type === 'tool_result'),
    };
  }
}

/**
 * What the execution channel can really run at once for this run. The bridge
 * hub fills it from the bridge's own hello (`max_concurrent`,
 * `session_scoped`, `session_max_live`); a missing or nonsensical value means
 * one turn, never more.
 */
export interface RunCapacity {
  /** Turns this run may execute at once; unknown values mean 1. */
  max_concurrent?: number | null;
  /** What the bridge advertised; reported, never trusted on its own. */
  advertised_max_concurrent?: number | null;
  /** How the usable number was obtained (e.g. `bridge-hello`). */
  source?: string;
}

/**
 * The concurrency a run may use: its configured plan budget clamped to the
 * channel's verified usable capacity. A run without a capacity option (the
 * HTTP / Agent Lite path) keeps its configured concurrency unchanged.
 */
export function effectiveConcurrencyOf(configured: number, capacity: RunCapacity | null | undefined): number {
  const budget = Number.isFinite(configured) && configured >= 1 ? Math.floor(configured) : 1;
  if (capacity === null || capacity === undefined) return budget;
  const usable =
    typeof capacity.max_concurrent === 'number' && Number.isFinite(capacity.max_concurrent) && capacity.max_concurrent >= 1
      ? Math.floor(capacity.max_concurrent)
      : 1;
  return Math.max(1, Math.min(budget, usable));
}

export interface TeamRunOptions {
  db: RunOptions['db'];
  env: RunOptions['env'];
  request: string;
  requestedModel: string | null;
  /**
   * Per-specialist route override. The NeuroMesh mission host uses it to send
   * each team's work to the model that team is configured with; returning
   * null keeps the run-level `requestedModel`.
   */
  modelForProfile?: (profile: SpecialistProfile) => string | null;
  allowSensitive?: boolean;
  /**
   * The exact approval-gated tools the user granted for this run. When set, a
   * sensitive tool outside this list is treated as unapproved — a resume alone
   * never widens the grant.
   */
  approvedTools?: readonly string[];
  /**
   * `autonomous` (a NeuroMesh mission) executes registered tools under the
   * central execution policy: no human grant, no approval park. Defaults to
   * `manual`, which preserves the explicit-grant behaviour of chat surfaces.
   */
  executionPolicy?: 'manual' | 'autonomous';
  /** Workspace-relative directory this run is confined to (a mission's own). */
  workspacePrefix?: string;
  cache?: KVNamespace;
  fetchImpl?: typeof fetch;
  /** Real workspace backend for the file tools; absent = fs tools fail loudly. */
  workspace?: import('../tools/workspace').WorkspaceRuntime;
  /** Real API Tuning engine call; absent = the api_tuning tool fails loudly. */
  apiTuning?: import('../tools/registry').ApiTuningToolRunner;
  /** Storm Connect agent runtime (Phase 3); absent = connect tools fail loudly. */
  connect?: import('../connect/tool-runtime').ConnectToolRuntime;
  /** One-line-per-service digest of connected services for the planner. */
  externalServices?: string;
  /**
   * Validated lessons for this mission's domain (Worker learning bridge).
   * Absent = the planner runs exactly as it did before learning existed.
   */
  learning?: PlanLearningContext | null;
  /**
   * Advisory planning context from the mission's central brain. Passed to the
   * planner after the request and lessons; it never replaces the task plan.
   */
  planningGuidance?: string;
  /** Hosts of the project's registered resources (Resource Manager), passed
   *  through to the gateway/browser allowlist. Absent = only public hosts. */
  allowedResourceHosts?: string[];
  budget?: Partial<RunBudget>;
  /**
   * Spend a resumed mission already made, restored from its persisted ledger so
   * a resume continues the same pool instead of minting a fresh one.
   */
  budgetConsumed?: Partial<BudgetUsage> | null;
  /**
   * Optional per-segment wall clock. When set, the graph stops launching at the
   * next clean task boundary past it and reports `segment_exhausted`, so a
   * multi-hour mission runs as resumable segments instead of one long request.
   * Absent = no segment boundary (Agent Lite keeps its single-request path).
   */
  segmentBudgetMs?: number;
  onEvent?: (ev: AgentEvent) => void;
  cancellation?: CancellationSignal;
  /** Resume a run blocked on approval: replay its saved plan, keep completed task results, execute only the rest. */
  resumeRunId?: string | null;
  /** Completed TaskResults pre-seeded from the blocked run being resumed. */
  resumeResults?: TaskResult[];
  /**
   * Phase 8: connection requests of the run being resumed, already resolved to
   * `connected` by the Connection Manager. Resolved by the caller from the
   * store (the orchestrator never invents a connection status); each entry
   * produces one `connection_established` event.
   */
  resumedConnections?: { request_id: string; connector_id: string; capability: string | null }[];
  /**
   * Connection requests the user refused for this run. The agent hears the
   * refusal in its prompt and a `connection_denied` event goes on the bus; no
   * grant is issued, so nothing new becomes reachable.
   */
  deniedConnections?: import('../connect/requests').DenialNote[];
  /**
   * Phase F: durable mission store. Absent = no persistence, and every Phase F
   * table stays untouched (legacy runs are unchanged).
   */
  missionStore?: MissionStore;
  /**
   * CLI session scope of this mission (Agent Pro): `{ key, id? }`. The key is
   * mission-scoped (fresh conversation per mission, shared across its turns);
   * the id, when given, reconnects a resume to the same conversation. Absent =
   * the legacy shared CLI session, unchanged.
   */
  missionCliSession?: { key: string; id?: string | null } | null;
  /**
   * Give the mission's CLI conversation back to the bridge when the mission
   * reaches a terminal state, so its pane and registry entry do not outlive it.
   * The host wires this to the bridge hub; absent (HTTP runs, unit tests) the
   * D1 row is still released and the pane is left to the bridge's cap/TTL.
   */
  releaseMissionCliSession?: (key: string) => Promise<unknown>;
  /**
   * Phase F: resume a stored mission after a restart. Completed tasks are
   * replayed from D1, tasks the dead process left `running` are reported as
   * unknown and never re-executed.
   */
  resumeMissionId?: string | null;
  /**
   * Public mission id a host (e.g. Agent Pro) already persisted for this run.
   * A first run adopts it instead of coining `mission-${runId}`, so the id the
   * caller returns and the row MissionStore writes are the same one.
   */
  missionId?: string | null;
  /**
   * Whether a resume needs the durable budget ledger (migration 0017).
   * Defaults to on: a stored Agent Pro spend cannot be restored without it, so
   * a resume that cannot read the ledger is refused. Only a caller that
   * confirmed the stored mission is Agent Lite (`light`) may turn it off.
   */
  requireBudgetLedger?: boolean;
  /** Injection points for tests; production uses the real model + tool loop. */
  plannerModel?: PlannerModelCaller;
  specialistCaller?: SpecialistCaller;
  /**
   * Give the execution bridge back after a failed attempt, before any retry.
   * The FreePi bridge serializes turns, so a retry that starts while the dead
   * attempt still holds the CLI would wait behind it in the queue.
   * Absent = no bridge in this run (HTTP specialists).
   */
  releaseBridge?: (taskId: string) => Promise<{ released: boolean; inflight?: number } | void>;
  /**
   * Execution capacity of the channel this run really uses. Present only when
   * the run executes on the FreePi CLI bridge: every turn of one run shares a
   * single CLI conversation, and the bridge serializes prompts on a session,
   * so a mission executes one task at a time whatever the plan asks for.
   * Absent = no bridge constraint (HTTP / Agent Lite path keeps its budget).
   */
  capacity?: RunCapacity;
  /** Retry backoff override, in ms per failed attempt; default 2 s then 8 s. */
  retryBackoffMs?: readonly number[];
  /**
   * Phase C: when provided, the run analyses the request into a validated
   * Brief + Specification first and plans from it. Absent = legacy planning.
   */
  missionEngine?: MissionEngine;
  /**
   * Stage 3: adaptive execution. When set, the run keeps a versioned execution
   * graph, rejects results for a superseded task version, may apply bounded,
   * evidence-linked revisions after measured failures, and can route a
   * specialist through the adaptive model router. Absent = the Stage 1/2 graph
   * executes exactly as before.
   */
  adaptive?: AdaptiveExecutionOptions;
  /**
   * Phase E: opt in to mission supervision. The supervisor is created at run
   * start (mission_started precedes planning), receives the validated plan, and
   * gates `completed` on evidence-based verification. `onStart` hands the live
   * supervisor to the caller for pause/resume/cancel.
   */
  supervisor?: {
    agents?: MissionAgentSource;
    now?: () => number;
    onStart?: (supervisor: MissionSupervisor) => void;
  };
}

/** Phase C trace attached to a run: the documents the planner received. */
export interface MissionRunInfo {  mission_id: string;
  /** The validated Brief, or the Brief produced before a specification failure. */
  brief: MissionBrief | null;
  specification: Specification | null;
  warnings: string[];
  /** Filled after planning: requirement ids the plan left uncovered. */
  coverage: RequirementCoverage | null;
  /** Set when Phase C stopped before planning; the run then used legacy planning. */
  error: string | null;
}

/**
 * Planner/Mission model caller over this run's existing HTTP orchestration
 * path (Shared Gateway → provider routing). The Mission Engine uses exactly
 * the same caller as the planner: no second routing path.
 */
export function httpPlannerModelCaller(
  opts: Pick<TeamRunOptions, 'db' | 'env' | 'allowSensitive' | 'cache' | 'fetchImpl'>,
): PlannerModelCaller {
  return {
    complete: async ({ system, user, requestedModel }) => {
      const run = await runOrchestration(crypto.randomUUID(), {
        db: opts.db,
        env: opts.env,
        messages: [{ role: 'user', content: user }],
        systemOverride: system,
        model: requestedModel,
        allowSensitive: opts.allowSensitive,
        cache: opts.cache,
        fetchImpl: opts.fetchImpl,
        toolsOverride: [],
        toolBudget: { max_tool_calls: 0 },
      });
      if (run.status !== 'completed' || !run.final_content) {
        throw new Error(run.error ?? 'planner model returned no content');
      }
      return { content: run.final_content, usage: run.usage, model_id: run.model_id ?? '', platform: run.platform ?? '' };
    },
  };
}

export interface TeamRunResult {
  run_id: string;
  status: TeamRunStatus;
  plan: ExecutionPlan;
  task_results: TaskResult[];
  review: ReviewOutcome | null;
  correction_cycles: number;
  summary: string | null;
  usage: { prompt_tokens: number; completion_tokens: number };
  events: AgentEvent[];
  error: string | null;
  context_snapshot: SharedContextView;
  /** Set when the run is blocked ONLY by ungranted sensitive-tool approval: grant + resume the same run id. */
  approval_required?: { tools: string[]; resume_run_id: string } | null;
  /**
   * Set when the run is blocked ONLY on connectors the user has not connected
   * yet: the chat renders one card per request and resumes the same run id
   * once they are connected (or reports the denial back to the agent).
   */
  connection_required?: {
    requests: ConnectionRequestRef[];
    resume_run_id: string;
    run_id?: string;
    mission_id?: string | null;
    status?: 'pending';
  } | null;
  /** Phase C: Mission Brief/Specification used for planning, or why it was skipped. */
  mission?: MissionRunInfo | null;
  /**
   * Phase D: the specification-backed acceptance report. Present when a
   * Specification was used; `valid: false` means the plan was refused and no
   * task was executed.
   */
  plan_validation?: PlanValidationReport | null;
  /** Phase E: mission lifecycle state, progress, recovery and verification. */
  mission_state?: MissionRunState | null;
  /** Tool calls spent from this mission's pool, including across a resume. */
  tool_calls_used?: number;
  /**
   * Agent Pro budget: configured versus effective limits, everything consumed,
   * what is left, and — when an internal limit is what ended the run — the
   * exact limit. Absent only on a run that never started.
   */
  budget?: BudgetLedger;
  /** Why the run stopped, when it stopped for an external reason. */
  stop_class?: StopClass | null;
  /**
   * Agent Pro: the CLI conversation this mission's turns ran in, and the
   * per-turn token budget each turn was held to. Both read-only for the caller.
   */
  cli_session_id?: string | null;
  turn_token_budget?: number;
}

const REVIEW_SYSTEM_EXTRA = `You are acting as the independent quality reviewer. Judge the deliverables ONLY against the acceptance criteria and the evidence provided. Respond with ONE JSON object:
{"verdict":"approved|needs_correction|incomplete|failed|requires_user_input","reasons":["..."],"corrections":[{"task_id":"...","feedback":"..."}]}
Do not approve without evidence. Do not invent evidence.
Distinguish these situations honestly — a task labelled with its evidence level shows what actually happened:
- executed_and_verified: real tool executions back the deliverable AND a read_file read-back confirmed the artifact; judge it normally.
- executed: real tool executions happened (e.g. a successful write_file) but no read-back confirmed the artifact; judge the deliverable, but treat on-disk state as unconfirmed — request read-back via corrections only if acceptance criteria require it.
- static_inspection_only: reasoning only, nothing was executed; even if plausible, it is unverified — never approve it as executed work.
- not_executed_missing_tools: the task never ran because a required tool is unavailable; the verdict for such a run is requires_user_input, never needs_correction (corrections cannot create a missing tool).
- execution_failed: the task ran and failed; judge the failure against the criteria.
- A specialised capability missing from the primary connector is not by itself a failure: the evidence may show a permitted alternative (another connected service that declares the capability, or a documented API call run through the existing HTTP/OpenAPI connector). Accept it only with a real successful call and its result — a generic http.request capability that was never executed, or whose response shows an auth/permission/scope error, is never evidence of success.
- When the run reports blocked because a capability was missing, check the evidence records the capability search and the real error from each alternative that was tried; if that search is absent, ask for it through corrections instead of treating the blocker as proven (the not_executed_missing_tools rule above still applies when the tool genuinely does not exist).
- Each task's evidence belongs to that task. A quote is contradicted only by the recorded result of the same call in the same task; another task calling the same tool with different arguments and getting a different result is not a contradiction. Without a call id you cannot prove a mismatch, so do not claim one.
- A criterion that requires a capability no available tool has is unsupported, not a correction: the browser tool opens http(s) URLs only, so a criterion demanding a file:// URL (or another unavailable scheme) cannot be executed by any repair. Report it in reasons with the explicit words "unsupported capability" and the concrete alternative (serve the artifact with dev_server_start, open the returned URL); do not put it in corrections and do not let it alone force needs_correction. Never count such a criterion as passed.`;

/** Every requested correction asks for a capability the tool contract refuses,
 *  so no repair cycle can satisfy it: spending one would only burn the budget. */
export function correctionsUnexecutable(review: ReviewOutcome | null): boolean {
  if (!review) return false;
  const corrections = Array.isArray(review.corrections) ? review.corrections : [];
  if (corrections.length === 0) return false;
  return corrections.every((correction) => unexecutableDemand(correction.feedback) !== null);
}

/** The verdict words models actually write, mapped onto the four we act on. */
const REVIEW_VERDICT_SYNONYMS: Record<string, ReviewVerdict | undefined> = {
  approved: 'approved',
  approve: 'approved',
  pass: 'approved',
  passed: 'approved',
  ok: 'approved',
  needs_correction: 'needs_correction',
  'needs-correction': 'needs_correction',
  rejected: 'needs_correction',
  reject: 'needs_correction',
  incomplete: 'incomplete',
  failed: 'failed',
  fail: 'failed',
  failure: 'failed',
  requires_user_input: 'requires_user_input',
  'requires-user-input': 'requires_user_input',
};

export class TeamOrchestrator {
  /** Effective ceilings; a durable extension widens them on resume, never narrows them. */
  private budget: RunBudget;
  /** The configured intent before the runtime capacity clamp; reported, never enforced. */
  private configuredBudget: RunBudget;
  /** Fields a verified runtime capacity reduced, with the reason. */
  private readonly budgetClamps: BudgetClamp[];
  /** Mission-scope accounting: attempts, confirmed invocations, tokens, retries. */
  private readonly accounting: BudgetAccounting;
  /**
   * Set when a segment boundary stopped new launches. The graph keeps the
   * results it got; the run reports `segment_exhausted` and parks the mission
   * for its next recoverable segment.
   */
  private segmentStopped = false;
  /** Wall clock of this execution segment (never the mission's own lifetime). */
  private segmentStartedAt = 0;

  /** Channel capacity for this run; null = no bridge constraint. */
  private readonly capacity: RunCapacity | null;
  private readonly caller: SpecialistCaller;
  private readonly planner: TaskPlanner;
  private mission: MissionRunInfo | null = null;
  /** Run id of the graph being executed; carried into the connect context. */
  private currentRunId: string | null = null;
  /** Stage 3 adaptive state for the graph being executed (null for legacy runs). */
  private adaptiveRun: AdaptiveExecutionRun | null = null;

  constructor(
    private readonly registry: AgentRegistry,
    private readonly prompts: PromptRegistry,
    private readonly opts: TeamRunOptions,
  ) {
    // An explicit request wins over the profile, larger or smaller; a malformed
    // value never silently becomes a smaller hidden default. The capacity clamp
    // is applied here so `configured` and `effective` are both reportable.
    const resolved = resolveRunBudget(opts.budget ?? null, DEFAULT_BUDGET);
    const clamped = applyCapacity(resolved.budget, opts.capacity ?? null);
    // The configured intent stays reportable after the clamp: `configured` is
    // what the plan asked for, `effective` is what the channel can really run.
    this.configuredBudget = resolved.budget;
    this.budget = clamped.budget;
    this.budgetClamps = [...resolved.clamps, ...clamped.clamps];
    this.accounting = new BudgetAccounting(opts.budgetConsumed ?? null);
    this.capacity = opts.capacity ?? null;

    this.caller = opts.specialistCaller ?? new ToolLoopSpecialistCaller({
      db: opts.db,
      env: opts.env,
      allowSensitive: opts.allowSensitive,
      policy: opts.executionPolicy,
      workspacePrefix: opts.workspacePrefix,
      cache: opts.cache,
      fetchImpl: opts.fetchImpl,
      workspace: opts.workspace,
      apiTuning: opts.apiTuning,
      allowedResourceHosts: opts.allowedResourceHosts,
      connect: opts.connect,
    });
    this.planner = new TaskPlanner(registry, this.recordingPlannerModel(opts.plannerModel ?? this.plannerModelCaller()));
  }

  /**
   * The planner is a mission's first turn: it opens the mission's conversation
   * before any specialist turn exists to report that conversation back. Capture
   * the id on the way through so a resume reconnects to it even after a bridge
   * restart, when only the stored id is left.
   */
  private recordingPlannerModel(inner: PlannerModelCaller): PlannerModelCaller {
    return {
      complete: async (call) => {
        const res = await inner.complete(call);
        this.noteCliSession(res.cli_session_id ?? null);
        return res;
      },
    };
  }

  private noteCliSession(id: string | null): void {
    if (!this.missionSession || !id || this.missionSession.id === id) return;
    this.missionSession = { ...this.missionSession, id };
    const rec = this.recorder;
    if (!rec) return;
    rec.writes.push(rec.store.saveCliSessionId(rec.mission_id, id).catch(() => undefined));
  }

  /** Configured plan budget clamped to the channel's verified capacity. */
  private effectiveConcurrency(): number {
    return effectiveConcurrencyOf(this.budget.max_concurrency, this.capacity);
  }

  /** Whether this execution segment has used its wall-clock budget. */
  private segmentBoundaryReached(): boolean {
    const segment = this.opts.segmentBudgetMs;
    if (typeof segment !== 'number' || segment <= 0 || this.segmentStartedAt <= 0) return false;
    return Date.now() - this.segmentStartedAt >= segment;
  }

  private plannerModelCaller(): PlannerModelCaller {
    return httpPlannerModelCaller(this.opts);
  }

  // ---- Phase F persistence (best effort: the run result is authoritative) ---

  private persist(op: Promise<unknown>): void {
    const rec = this.recorder;
    if (!rec) return;
    rec.writes.push(op.catch(() => undefined));
  }

  /** Store a task result — the restart replay reads exactly these rows back. */
  private persistTaskResult(result: TaskResult): void {
    const rec = this.recorder;
    if (!rec) return;
    this.persist(rec.store.saveTaskResult(rec.mission_id, rec.plan_version, result));
    // A task boundary is also a budget checkpoint, so the next segment resumes
    // with both the task result and the spend that produced it.
    this.persistBudget();
  }

  /**
   * Checkpoint the budget ledger. Called after every attempt and every task
   * result, so a Worker that dies mid-segment, a duplicate event or a resume
   * still reads the real spend instead of zero. Writes are monotonic in SQL.
   */
  private persistBudget(): void {
    const rec = this.recorder;
    if (!rec) return;
    this.persist(rec.store.saveBudgetLedger(rec.mission_id, this.accounting.usage, this.budgetConfigured()));
  }

  /** Ceilings an extension changed, i.e. what differs from the shared profile. */
  private budgetConfigured(): Partial<RunBudget> {
    const patch: Partial<RunBudget> = {};
    for (const field of Object.keys(this.budget) as (keyof RunBudget)[]) {
      const effective = this.budget[field];
      const baseline = DEFAULT_BUDGET[field];
      if (typeof effective === 'number' && effective !== baseline) patch[field] = effective;
    }
    return patch;
  }

  private requestedModelFor(profile: SpecialistProfile): string | null {
    const override = this.opts.modelForProfile?.(profile);
    return override && override.length > 0 ? override : this.opts.requestedModel;
  }

  /**
   * Stage 3: the model this task's turn asks for. Without adaptive execution
   * this is exactly `requestedModelFor`; with it, the adaptive router may move
   * a repeated failure onto a measured healthy route (never to an invented id).
   */
  private modelForTask(profile: SpecialistProfile, taskId: string): string | null {
    const requested = this.requestedModelFor(profile);
    return this.adaptiveRun ? this.adaptiveRun.routeFor(profile, taskId, requested) : requested;
  }

  private persistMissionState(supervisor: MissionSupervisor): void {
    const rec = this.recorder;
    if (!rec) return;
    const snap = supervisor.snapshot();
    this.persist(
      rec.store.saveRuntimeState(rec.mission_id, {
        lifecycle_status: snap.status,
        legacy_status: toLegacyMissionStatus(snap.status),
        history: snap.history,
        progress: snap.tasks,
        recovery: snap.recovery,
        verification: snap.verification,
        degraded: snap.degraded,
        degraded_reason: snap.degraded_reason,
      }),
    );
  }

  /**
   * Append the event to the durable log (deduped by `event_id`) and mirror the
   * task lifecycle onto its row. Task content is stored by `persistTaskResult`.
   */
  private recordEvent(ev: AgentEvent): void {
    const rec = this.recorder;
    if (!rec) return;
    this.persist(rec.store.appendEvent(rec.mission_id, ev, rec.plan_version));
    const taskId = ev.task_id;
    if (!taskId) return;
    const status: SupervisedTaskStatus | null =
      ev.type === 'agent_started' || ev.type === 'task_reassigned'
        ? 'running'
        : ev.type === 'agent_completed'
          ? 'completed'
          : ev.type === 'task_failed'
            ? 'failed'
            : ev.type === 'task_blocked'
              ? 'blocked'
              : null;
    if (!status) return;
    this.persist(
      rec.store.saveTaskState({
        mission_id: rec.mission_id,
        plan_version: rec.plan_version,
        task_id: taskId,
        status,
        agent_id: ev.agent_id ?? null,
        started_at: status === 'running' ? new Date().toISOString() : undefined,
        error: status === 'failed' ? (typeof ev.data.error === 'string' ? ev.data.error : null) : undefined,
      }),
    );
  }

  private startAttempt(taskId: string, agentId: string, attemptNo: number): void {
    const rec = this.recorder;
    if (!rec) return;
    const key = `${taskId}#${attemptNo}`;
    this.queueAttempt(taskId, async () => {
      const durable = await rec.store.nextAttemptNo(rec.mission_id, rec.plan_version, taskId);
      this.attemptNumbers.set(key, durable);
      try {
        await rec.store.beginAttempt({
          mission_id: rec.mission_id,
          plan_version: rec.plan_version,
          task_id: taskId,
          attempt_no: durable,
          agent_id: agentId,
        });
      } catch (err) {
        if (!(err instanceof MissionAttemptConflictError)) throw err;
        // The number belongs to another agent's row: this attempt has no row of
        // its own, so its end must not finish a row it does not own.
        this.attemptNumbers.delete(key);
        this.attemptConflicts.push(err.message);
      }
    });
  }

  private endAttempt(
    taskId: string,
    attemptNo: number,
    status: 'completed' | 'failed' | 'not_started',
    failureKind: string | null,
    error: string | null,
    durationMs: number,
  ): void {
    const rec = this.recorder;
    if (!rec) return;
    const key = `${taskId}#${attemptNo}`;
    this.queueAttempt(taskId, async () => {
      const durable = this.attemptNumbers.get(key);
      if (durable === undefined) return; // the start never landed
      this.attemptNumbers.delete(key);
      await rec.store.finishAttempt({
        mission_id: rec.mission_id,
        plan_version: rec.plan_version,
        task_id: taskId,
        attempt_no: durable,
        status,
        failure_kind: failureKind,
        error,
        duration_ms: durationMs,
      });
      // The attempt is the smallest unit of spend: checkpoint right after it so
      // a dead segment loses at most the turn it was inside.
      this.persistBudget();
    });
  }

  /**
   * Serialize one task's durable attempt writes. A new attempt number is read
   * from the task's stored history, so the read must happen after the previous
   * attempt has landed; `persist` keeps them in the run's write flush too.
   */
  private queueAttempt(taskId: string, op: () => Promise<void>): void {
    const rec = this.recorder;
    if (!rec) return;
    const previous = this.attemptChains.get(taskId) ?? Promise.resolve();
    const next = previous.then(op).catch((error) => {
      console.error('attempt write failed', error);
    });
    this.attemptChains.set(taskId, next);
    this.persist(next);
  }

  /**
   * Flush queued writes and store the settled mission: lifecycle, history,
   * progress, verification, recovery and the degraded/legacy-fallback record,
   * then one evidence row per criterion (deduped by the evidence index).
   */
  private async finalizeMission(): Promise<void> {
    const rec = this.recorder;
    if (!rec) return;
    try {
      // Durable writes queued during the run are flushed even when the run has
      // no supervisor: an attempt's start/finish is execution history, and a
      // caller that reads the rows after `run()` must never see a write still
      // in flight. (Without this, a run without a supervisor binding returned
      // with its last attempt still `running`.)
      await Promise.allSettled(rec.writes);
      const supervisor = this.lastSupervisor;
      if (!supervisor) return;
      const snap = supervisor.snapshot();
      const terminal = MISSION_TERMINAL_STATUSES.includes(snap.status);
      const lastReason = snap.history.at(-1)?.reason ?? null;
      const pausedEntry = snap.history.at(-1);
      // An attempt that could not be stored under its own identity means the
      // task's execution history is incomplete: the mission is degraded and
      // says so, rather than losing the row silently.
      const conflicts = this.attemptConflicts.length > 0;
      const degradedReason = conflicts
        ? [...(snap.degraded_reason ? [snap.degraded_reason] : []), ...this.attemptConflicts].join('; ')
        : snap.degraded_reason;
      await rec.store.saveRuntimeState(rec.mission_id, {
        lifecycle_status: snap.status,
        legacy_status: toLegacyMissionStatus(snap.status),
        history: snap.history,
        progress: snap.tasks,
        recovery: snap.recovery,
        verification: snap.verification,
        degraded: snap.degraded || conflicts,
        degraded_reason: degradedReason,
        pause_reason: snap.status === 'paused' ? lastReason : null,
        paused_at: snap.status === 'paused' && pausedEntry?.to === 'paused' ? pausedEntry.at : null,
        failure_reason: snap.status === 'failed' ? lastReason : null,
        finished_at: terminal ? new Date().toISOString() : null,
      });
      // A terminal mission releases its CLI conversation: no session state
      // leaks into a later mission. Paused/waiting missions keep theirs so the
      // resume reconnects to the same conversation. Awaited here because the
      // write queue above has already been flushed.
      if (terminal && this.missionSession) {
        const sessionKey = this.missionSession.key;
        await rec.store.releaseCliSession(rec.mission_id).catch(() => undefined);
        this.missionSession = null;
        try {
          await this.opts.releaseMissionCliSession?.(sessionKey);
        } catch {
          // Best effort: a pane left behind is reaped by the bridge's cap/TTL.
        }
      }
      const verification = snap.verification;
      if (!verification) return;
      const evidenceByTask = new Map(verification.evidence.map((e) => [e.task_id, e]));
      for (const criterion of verification.criteria) {
        const evidence = criterion.task_id ? evidenceByTask.get(criterion.task_id) : undefined;
        await rec.store.recordEvidence(rec.mission_id, {
          plan_version: rec.plan_version,
          criterion_id: String(criterion.criterion_id),
          task_id: criterion.task_id ?? 'unassigned',
          kind:
            evidence && (evidence.execution_status === 'executed' || evidence.execution_status === 'executed_and_verified')
              ? 'tool_execution'
              : 'review',
          tool_id: evidence?.tools_used?.[0] ?? null,
          artifact_path: evidence?.artifacts?.[0] ?? null,
          detail: `${criterion.verified ? 'verified' : 'unverified'}: ${criterion.reason}`,
        });
      }
    } catch {
      // D1 unavailability must not turn a finished run into a crash.
    }
  }

  private usage = { prompt_tokens: 0, completion_tokens: 0 };
  /**
   * Confirmed model invocations: attempts that really reached a model and came
   * back. A transport failure spends the transport pool instead, so a bridge
   * outage cannot exhaust the model-call budget by itself.
   */
  private get modelCalls(): number {
    return this.accounting.usage.confirmed_invocations;
  }
  private countInvocation(usage?: { prompt_tokens?: number; completion_tokens?: number } | null, contentChars = 0): void {
    this.accounting.confirmed(usage, contentChars);
  }
  /**
   * Durable attempt number of each run-local attempt (`task#attempt`), and the
   * per-task chain that keeps those writes ordered. A re-queued task keeps
   * counting from its stored history, so an attempt after a revision never
   * reuses the number of an earlier failure.
   */
  private readonly attemptNumbers = new Map<string, number>();
  private readonly attemptChains = new Map<string, Promise<void>>();
  /** Attempt identities that could not be stored distinctly; surfaced as degraded. */
  private readonly attemptConflicts: string[] = [];
  /**
   * Mission tool-call counter. The pool belongs to the mission run, not to an
   * attempt: retries, reassignment and resume all spend from this one count,
   * and a resume restores it from durable state instead of starting at zero.
   */
  private toolCallsUsed = 0;
  /** Phase D report for this run, when planning used a Specification. */
  private planValidation: PlanValidationReport | null = null;
  /** Phase F persistence queue; null when no mission store is wired. */
  private recorder: {
    store: MissionStore;
    mission_id: string;
    plan_version: number;
    writes: Promise<unknown>[];
  } | null = null;
  /**
   * CLI conversation scope of the current mission (Agent Pro): `{key, id}`.
   * The key is mission-scoped and stable across the mission's turns; the id is
   * the bridge-reported conversation, re-stored as the caller reports it so a
   * resume reconnects to the same conversation. Null on the legacy path.
   */
  private missionSession: { key: string; id: string | null } | null = null;
  /** Phase F: tasks whose outcome a restart left unknown (never re-executed). */
  private unknownTaskIds: string[] = [];
  private lastSupervisor: MissionSupervisor | null = null;

  async run(): Promise<TeamRunResult> {
    try {
      return await this.runInternal();
    } finally {
      // Phase F: durable writes queued during the run are flushed and the final
      // mission state is stored before the result leaves this object.
      await this.finalizeMission();
    }
  }

  private async runInternal(): Promise<TeamRunResult> {
    let startedAt = Date.now();
    const events: AgentEvent[] = [];
    // Phase E: the supervisor shares this run's bus and event sink. It is
    // created before planning so mission_started precedes planning_started.
    let supervisor: MissionSupervisor | null = null;
    const emit = (ev: AgentEvent): void => {
      events.push(ev);
      this.opts.onEvent?.(ev);
      supervisor?.observe(ev);
      this.recordEvent(ev);
    };
    const cancelled = (): boolean => this.opts.cancellation?.cancelled === true || supervisor?.isCancelled() === true;
    const settleMission = (
      runStatus: TeamRunStatus,
      results: TaskResult[],
      review: ReviewOutcome | null,
      reason: string | null,
      approvalRequired = false,
      connectionRequestIds: string[] | null = null,
    ): MissionSettlement | null =>
      supervisor
        ? supervisor.settle({
            run_status: runStatus,
            results,
            review,
            reason,
            approval_required: approvalRequired,
            connection_required: connectionRequestIds ? { request_ids: connectionRequestIds } : null,
            ...(runStatus === 'budget_exceeded'
              ? {
                  budget: (() => {
                    const stop = budgetStopOf(this.accounting.usage, this.budget);
                    return stop ? { limit: stop.limit, configured: stop.configured, consumed: stop.consumed, detail: stop.detail } : null;
                  })(),
                }
              : {}),
          })
        : null;

    // Resume path: a run blocked ONLY on ungranted approval saved its plan and
    // completed task results. With the grant given, we replay the SAME run —
    // no re-planning, completed work is kept, only the remaining tasks run.
    let resumeSnapshot: { plan: ExecutionPlan; results: TaskResult[]; memoryObjective: string } | null = null;
    if (this.opts.resumeRunId && this.opts.cache) {
      try {
        // Approval blocks and connector blocks share this replay seam; each has
        // its own snapshot key so a resume never borrows another run's plan.
        const raw = (await this.opts.cache.get(`apr:${this.opts.resumeRunId}`))
          ?? (await this.opts.cache.get(`crq:${this.opts.resumeRunId}`));
        if (raw) {
          const saved = JSON.parse(raw) as { request: string; plan: ExecutionPlan; results: TaskResult[]; tool_calls_used?: number; started_at?: number };
          resumeSnapshot = { plan: saved.plan, results: saved.results ?? [], memoryObjective: saved.plan.objective };
          // The snapshot carries the run's real start, so the resumed run keeps
          // its elapsed accounting (a record, never an end criterion).
          if (typeof saved.started_at === 'number' && Number.isFinite(saved.started_at)) {
            startedAt = saved.started_at;
          }
          // The approval snapshot carries the mission's spent tool calls, so
          // replayed work is charged once and the pool is not refilled.
          this.toolCallsUsed = saved.tool_calls_used ?? 0;
        }
      } catch {
        resumeSnapshot = null;
      }
      if (!resumeSnapshot) {
        const bus = new EventBus(this.opts.resumeRunId);
        emit(bus.next('run_failed', { error: 'resume token expired or unknown — re-run the original request' }));
        return this.finish(this.opts.resumeRunId, { objective: this.opts.request, mode: 'direct_response', direct_response: null, tasks: [], synthesis_agent: 'backend_engineer' }, [], null, 0, 'failed', 'resume token expired or unknown', events, new SharedMemory(this.opts.request, 'resumed run'));
      }
    }

    // Phase F resume: a stored mission replayed from D1 after a restart. It
    // feeds the SAME seam as the KV approval resume — plan plus completed
    // results go into executeGraph, so completed tasks are never re-executed.
    let resumedMission: MissionResumeData | null = null;
    if (this.opts.resumeMissionId && this.opts.missionStore) {
      const hostId = this.opts.resumeMissionId;
      const missionStore = this.opts.missionStore;
      // The run id is the identity both sides share. Resolve it BEFORE asking
      // about the host id: older rows were stored as `mission-<runId>` while
      // the host resumes by its own id (a first run now adopts the host id —
      // see `missionId` in TeamRunOptions — but stored rows keep their original
      // id), and `prepareResume` mutates the row it inspects (running tasks
      // become `unknown`). A host id that is itself a resumable mission holding
      // another run is a caller error — the correct mission is the one the run
      // names, and the host mission must be left exactly as it was.
      const storedId = this.opts.resumeRunId
        ? await missionStore.findMissionIdByRun(this.opts.resumeRunId).catch(() => null)
        : null;
      const conflict = Boolean(storedId && storedId !== hostId && (await missionStore.hasResumableMission(hostId)));
      if (conflict) {
        const reason = `mission_identity_conflict: run '${this.opts.resumeRunId}' belongs to stored mission '${storedId}', not '${hostId}'`;
        const failedBus = new EventBus(crypto.randomUUID());
        emit(failedBus.next('run_failed', { error: reason }));
        return this.finish(hostId, { objective: this.opts.request, mode: 'direct_response', direct_response: null, tasks: [], synthesis_agent: 'backend_engineer' }, [], null, 0, 'failed', reason, events, new SharedMemory(this.opts.request, 'resumed mission'));
      }
      resumedMission = await missionStore.prepareResume(storedId && storedId !== hostId ? storedId : hostId);
      if (!resumedMission) {
        const failedBus = new EventBus(crypto.randomUUID());
        emit(failedBus.next('run_failed', { error: `mission '${this.opts.resumeMissionId}' is not stored` }));
        return this.finish(this.opts.resumeMissionId, { objective: this.opts.request, mode: 'direct_response', direct_response: null, tasks: [], synthesis_agent: 'backend_engineer' }, [], null, 0, 'failed', 'mission not found in the mission store', events, new SharedMemory(this.opts.request, 'resumed mission'));
      }
      if (this.opts.requireBudgetLedger !== false && resumedMission.budget_ledger !== 'available') {
        // The stored spend cannot be restored, so a resume would run against an
        // unknown (not zero) pool. Refuse before any task, model call or write:
        // the stored plan and results stay exactly as they were. Only a caller
        // that confirmed the mission is Agent Lite skips this check, and it
        // passes `requireBudgetLedger: false` explicitly — an absent option is
        // the requirement, never an opt-out.
        const failedBus = new EventBus(crypto.randomUUID());
        emit(
          failedBus.next('run_failed', {
            error: 'budget_ledger_unavailable',
            ledger_state: resumedMission.budget_ledger,
          }),
        );
        return this.finish(
          this.opts.resumeMissionId,
          { objective: this.opts.request, mode: 'direct_response', direct_response: null, tasks: [], synthesis_agent: 'backend_engineer' },
          [],
          null,
          0,
          'failed',
          `budget ledger unavailable (${resumedMission.budget_ledger}); the mission was not resumed`,
          events,
          new SharedMemory(this.opts.request, 'resumed mission'),
        );
      }
      if (!resumeSnapshot) {
        resumeSnapshot = { plan: resumedMission.plan, results: resumedMission.results, memoryObjective: resumedMission.objective };
        // The elapsed time is recorded from the mission's real start; a restart
        // continues that accounting. It is never a deadline.
        startedAt = Date.now() - resumedMission.elapsed_ms;
        this.unknownTaskIds = resumedMission.unknown_task_ids;
        // Continue inside the same tool-call pool: the durable counter is
        // restored here, never reset to zero by the resume itself.
        this.toolCallsUsed = resumedMission.tool_calls_used;
        // ... and inside the same budget pool: ceilings a previous extension
        // raised are re-applied, and the spend it recorded is adopted. Both are
        // monotonic, so a resume can only continue — never restart — the pool.
        if (resumedMission.budget_configured) this.budget = { ...this.budget, ...resumedMission.budget_configured };
        this.accounting.adopt(resumedMission.budget_consumed);
      }
    }

    // A resumed run keeps the run id of the blocked (or stored) run it
    // continues, so events, results and mission rows all correlate. The id is
    // honoured whenever the caller supplies one — a resume without a persisted
    // snapshot (stateless resume_results) is still the same run, not a new one.
    const resumedRunId = this.opts.resumeRunId ?? resumedMission?.run_id ?? null;
    const runId = resumedRunId ?? crypto.randomUUID();
    const missionId = resumedMission?.mission_id ?? this.opts.resumeMissionId ?? this.opts.missionId ?? `mission-${runId}`;
    this.currentRunId = runId;
    this.unknownTaskIds = resumedMission?.unknown_task_ids ?? [];
    this.lastSupervisor = null;
    const store = this.opts.missionStore ?? null;
    this.recorder = store
      ? { store, mission_id: missionId, plan_version: resumedMission?.plan_version ?? 0, writes: [] }
      : null;
    // Mission-scoped CLI session (Agent Pro). A resume carries the mission's
    // stored conversation id so the bridge reconnects instead of starting a
    // fresh one; a new mission starts a fresh conversation keyed to it.
    if (this.opts.missionCliSession) {
      const storedId = resumedMission && store ? await store.getCliSessionId(missionId).catch(() => null) : null;
      this.missionSession = {
        key: this.opts.missionCliSession.key,
        id: storedId ?? this.opts.missionCliSession.id ?? null,
      };
      if (store && this.missionSession.id) {
        await store.saveCliSessionId(missionId, this.missionSession.id).catch(() => undefined);
      }
    } else {
      this.missionSession = null;
    }
    if (store && !resumedMission) {
      await store
        .startMission({
          mission_id: missionId,
          run_id: runId,
          objective: this.opts.request,
          lifecycle_status: 'created',
          legacy_status: 'draft',
        })
        .catch(() => undefined);
    }
    const bus = new EventBus(runId);

    emit(bus.next('run_started', { request: this.opts.request, budget: this.budget }));

    // Refusals the user made while this run was blocked. They go on the run bus
    // (mission history + chat) and into the affected task's prompt below.
    for (const denial of this.opts.deniedConnections ?? []) {
      emit(
        bus.next(
          'connection_denied',
          {
            request_id: denial.request_id,
            connector_id: denial.connector_id,
            connector_label: denial.connector_label,
            agent_id: denial.agent_id,
            permissions: denial.permissions,
            reason: denial.reason,
          },
          { task_id: denial.task_id, agent_id: denial.agent_id },
        ),
      );
    }

    // The grant is recorded as its own audit event, so the log proves which
    // sensitive tools a run was allowed to use. A resume never re-emits it.
    if (this.opts.allowSensitive === true) {
      emit(bus.next('approval_granted', {
        tools: this.opts.approvedTools && this.opts.approvedTools.length > 0 ? [...this.opts.approvedTools] : 'all approval-gated tools',
        scope: this.opts.approvedTools && this.opts.approvedTools.length > 0 ? 'named' : 'sensitive-enabled',
        resumed: !!this.opts.resumeMissionId || !!this.opts.resumeRunId,
      }));
    }

    // Runtime progress carries the artifacts each task produced (there is no
    // separate column for them), so a resumed mission re-attaches the same
    // workspace paths to the same tasks.
    const resumedArtifacts = new Map(
      (resumedMission?.runtime.progress ?? []).map((p) => [p.task_id, p.artifacts ?? []]),
    );

    if (this.opts.supervisor) {
      const binding = this.opts.supervisor;
      supervisor = resumedMission
        ? MissionSupervisor.restore(
            {
              mission_id: missionId,
              objective: this.opts.request,
              plan: resumedMission.plan,
              specification: resumedMission.specification,
              plan_validation: resumedMission.plan_validation,
              budget: this.budget,
              agents: binding.agents,
              now: binding.now,
            },
            {
              mission_id: missionId,
              objective: resumedMission.objective,
              plan: resumedMission.plan,
              specification: resumedMission.specification,
              plan_validation: resumedMission.plan_validation,
              status: resumedMission.runtime.lifecycle_status,
              history: resumedMission.runtime.history,
              tasks: resumedMission.tasks.map((t) => ({
                task_id: t.task_id,
                agent_id: t.agent_id ?? 'unknown',
                assigned_agent: t.assigned_agent,
                status: t.status,
                attempts: t.attempts,
                tools_used: t.tools_used,
                artifacts: resumedArtifacts.get(t.task_id) ?? [],
                content_chars: t.content_chars,
                execution_status: (t.execution_status as ExecutionEvidence | null) ?? null,
                error: t.error,
              })),
              reassignments: [],
              recovery: resumedMission.runtime.recovery,
              verification: resumedMission.runtime.verification,
              paused: resumedMission.runtime.lifecycle_status === 'paused',
              paused_from: resumedMission.runtime.lifecycle_status === 'paused' ? 'running' : null,
              degraded: resumedMission.runtime.degraded,
              degraded_reason: resumedMission.runtime.degraded_reason,
              cancelled: false,
              cancel_reason: null,
            },
          )
        : new MissionSupervisor({
            mission_id: missionId,
            objective: this.opts.request,
            plan: { objective: this.opts.request, mode: 'direct_response', direct_response: null, tasks: [], synthesis_agent: 'project_manager' },
            budget: this.budget,
            agents: binding.agents,
            now: binding.now,
          });
      const live = supervisor;
      this.lastSupervisor = live;
      live.attach({
        bus,
        emit: (ev) => {
          events.push(ev);
          this.opts.onEvent?.(ev);
          this.recordEvent(ev);
        },
        cancel: () => {
          if (this.opts.cancellation) this.opts.cancellation.cancelled = true;
        },
      });
      if (resumedMission) {
        // An explicit mission resume is consent to continue a paused mission.
        if (live.isPaused) live.resume('mission recovered after restart');
        this.persistMissionState(live);
      } else {
        live.beginMission();
      }
      binding.onStart?.(live);
    }

    // 1. Mission analysis (Phase C): a validated Brief + Specification is
    //    produced before planning when an engine is wired in. A resume replays
    //    the saved plan, so it never re-analyses. Failure is traceable and the
    //    run keeps the legacy planning path.
    let prepared: MissionPreparation | null = null;
    if (this.opts.missionEngine && !resumeSnapshot) {
      try {
        prepared = await this.opts.missionEngine.prepare(this.opts.request, { mission_id: supervisor?.mission_id });
        this.usage.prompt_tokens += prepared.usage.prompt_tokens;
        this.usage.completion_tokens += prepared.usage.completion_tokens;
        // Brief and specification generations are real invocations. The usage
        // is one aggregate, so it is added once and the remaining attempts are
        // counted without adding the same tokens again.
        const generationAttempts = prepared.generations.brief.attempts + prepared.generations.specification.attempts;
        if (generationAttempts > 0) {
          this.countInvocation({ prompt_tokens: prepared.usage.prompt_tokens, completion_tokens: prepared.usage.completion_tokens });
          this.accounting.invocations(generationAttempts - 1);
        }
        emit(bus.next('brief_created', {
          mission_id: prepared.mission_id,
          goal: prepared.brief.goal,
          expected_outcomes: prepared.brief.expected_outcomes ?? [],
          constraints: prepared.brief.constraints,
          non_goals: prepared.brief.non_goals,
          assumptions: prepared.brief.assumptions ?? [],
          open_questions: prepared.brief.open_questions ?? [],
        }));
        emit(bus.next('brief_validated', { mission_id: prepared.mission_id, valid: true, warnings: prepared.warnings }));
        emit(bus.next('spec_created', {
          mission_id: prepared.mission_id,
          requirements: prepared.specification.requirements.map((r) => ({
            id: r.id,
            priority: r.priority ?? null,
            goal_ref: r.goal_ref ?? null,
            criteria: r.acceptance_criteria.map((c) => ({ id: c.id, verification: c.verification })),
          })),
        }));
        emit(bus.next('spec_validated', {
          mission_id: prepared.mission_id,
          valid: true,
          requirements: prepared.specification.requirements.length,
          warnings: prepared.warnings,
        }));
        this.mission = {
          mission_id: prepared.mission_id,
          brief: prepared.brief,
          specification: prepared.specification,
          warnings: prepared.warnings,
          coverage: null,
          error: null,
        };
      } catch (err) {
        const reasons = err instanceof MissionPreparationError ? err.reasons : [err instanceof Error ? err.message : String(err)];
        const brief = err instanceof MissionPreparationError ? err.brief : null;
        emit(bus.next('spec_validation_failed', {
          mission_id: brief?.mission_id ?? null,
          stage: err instanceof MissionPreparationError ? err.stage : 'brief',
          reasons,
        }));
        this.mission = {
          mission_id: brief?.mission_id ?? `mission-${runId}`,
          brief,
          specification: null,
          warnings: [],
          coverage: null,
          error: reasons.join('; '),
        };
        prepared = null;
      }
    }

    // Phase F: the Brief and Specification are revisioned documents; saving the
    // same payload twice is a no-op, so a replay never duplicates history.
    if (this.recorder && prepared) {
      const rec = this.recorder;
      this.persist(rec.store.saveDocument(rec.mission_id, 'brief', prepared.brief));
      this.persist(rec.store.saveDocument(rec.mission_id, 'specification', prepared.specification));
    }

    // 2. Plan — the existing planner, with the specification when one was validated.
    if (supervisor) {
      if (resumeSnapshot) {
        // Phase F: a restart does not re-prepare or re-validate anything; the
        // stored plan was accepted by the process that died. Recovery only
        // walks the lifecycle back to `running` (see enterRecovery).
        supervisor.enterRecovery('mission resumed after restart');
      } else {
        const degraded = prepared === null;
        supervisor.recordPreparation({
          ok: !degraded,
          error: degraded ? this.mission?.error ?? 'mission preparation skipped; legacy planning path' : null,
        });
      }
      this.persistMissionState(supervisor);
    }
    let decision: Awaited<ReturnType<TaskPlanner['plan']>>;
    if (resumeSnapshot) {
      // A resumed run replays the stored plan. Emitting `planning_started` and
      // a second `planning_completed` here made one resume look like a new
      // planning round in the mission log; the resumed plan gets its own event.
      decision = { plan: resumeSnapshot.plan, usage: { prompt_tokens: 0, completion_tokens: 0 }, model_id: null, platform: null as string | null, requirement_coverage: undefined };
    } else {
      emit(bus.next('planning_started', { request: this.opts.request }));
      try {
        decision = await this.planner.plan(this.opts.request, this.opts.requestedModel, {
          // A Specification never degrades to the single-agent fallback plan.
          allowFallback: prepared === null,
          brief: prepared?.brief ?? null,
          specification: prepared?.specification ?? null,
          externalServices: this.opts.externalServices,
          learning: this.opts.learning ?? null,
          guidance: this.opts.planningGuidance ?? '',
          // The planner sees what this mission may actually call, so plans are
          // formed inside the grant instead of discovering the gate at run time.
          capabilities: {
            allow_sensitive: this.opts.allowSensitive === true,
            approved_tools: this.opts.approvedTools ?? [],
          },
        });
      } catch (err) {
        if (err instanceof PlanRejectedError) {
          return this.rejectPlan(bus, emit, err.report, events, runId, supervisor);
        }
        throw err;
      }
    }
    if (this.mission && decision.requirement_coverage) this.mission.coverage = decision.requirement_coverage;
    this.usage.prompt_tokens += decision.usage.prompt_tokens;
    this.usage.completion_tokens += decision.usage.completion_tokens;
    if (decision.model_id) this.countInvocation({ prompt_tokens: decision.usage.prompt_tokens, completion_tokens: decision.usage.completion_tokens });
    const plan = decision.plan;
    const planTasks = plan.tasks.map((t) => ({ task_id: t.task_id, agent_id: t.agent_id, objective: t.objective, depends_on: t.depends_on }));
    if (resumeSnapshot) {
      emit(bus.next('planning_resumed', {
        plan,
        tasks: planTasks,
        planner_model: 'resumed (plan kept from blocked run)',
      }));
    } else {
      emit(bus.next('planning_completed', {
        objective: plan.objective,
        mode: plan.mode,
        tasks: planTasks,
        planner_model: decision.model_id,
        // A plan the model never produced is recorded as degraded, so a
        // fallback can never be read back as a normal model plan.
        fallback: decision.fallback === true ? true : undefined,
        requirement_coverage: decision.requirement_coverage,
        decision_refs: decision.decision_refs ?? [],
      }));
    }

    // 2b. Phase D acceptance gate. A Specification-backed plan must pass the
    // full validation before a single task starts. The plan object is the only
    // input, so re-validating here holds even if a planner were wired without
    // its own check. A resumed plan was validated before the run was blocked.
    let planValidation: PlanValidationReport | null = decision.plan_validation ?? null;
    if (prepared?.specification && !resumeSnapshot) {
      planValidation = validatePlanAgainstSpecification(plan, prepared.specification, { agents: this.agentCatalog() });
      if (this.mission) this.mission.coverage = requirementCoverage(plan, prepared.specification);
      if (!planValidation.valid) return this.rejectPlan(bus, emit, planValidation, events, runId, supervisor);
      emit(bus.next('plan_validated', {
        mission_id: this.mission?.mission_id ?? null,
        tasks: plan.tasks.length,
        requirements: prepared.specification.requirements.length,
        order: planValidation.order,
        parallel_ready: planValidation.parallel_ready,
      }));
    }
    this.planValidation = planValidation;

    // Phase E: the supervisor receives the plan only after the Phase D gate and
    // will not start execution of a plan Phase D did not accept. A resumed plan
    // was accepted before the restart, so its gate is not replayed.
    if (supervisor && !resumeSnapshot) {
      supervisor.setPlan({
        plan,
        specification: prepared?.specification ?? null,
        plan_validation: planValidation,
        brief: prepared?.brief ?? null,
      });
      supervisor.acceptPlan(planValidation);
    }

    // Phase F: the accepted plan is a revisioned document (with its Phase D
    // report), and every plan task starts as a persisted row. A resumed plan is
    // already stored under its version — re-saving it would move the version
    // and orphan the completed results keyed to it.
    if (this.recorder && supervisor && !resumeSnapshot) {
      const rec = this.recorder;
      // Persistence is best effort (the run result is authoritative): if the
      // store cannot hold the plan, durability is switched off for this run
      // instead of failing work that already executed.
      const version = await rec.store
        .saveDocument(rec.mission_id, 'plan', { plan, validation: planValidation, decision_refs: decision.decision_refs ?? [] }, 'accepted plan')
        .catch(() => null);
      if (version === null) {
        this.recorder = null;
      } else {
        rec.plan_version = version;
        for (const t of supervisor.state().progress.tasks) {
          this.persist(rec.store.saveTaskState({
            mission_id: rec.mission_id,
            plan_version: version,
            task_id: t.task_id,
            status: t.status,
            agent_id: t.agent_id,
          }));
        }
        this.persistMissionState(supervisor);
      }
    }

    if (plan.mode === 'direct_response') {
      // Phase E: a direct answer still settles the mission through the same
      // verification gate; an unproven Specification-backed answer must not be
      // reported as completed (the run-level status follows the settlement).
      const settlement = settleMission('completed', [], null, null);
      const summary = plan.direct_response;
      const base = {
        run_id: runId,
        plan,
        task_results: [],
        review: null,
        correction_cycles: 0,
        summary,
        usage: this.usage,
        events,
        context_snapshot: SharedMemory.fromTaskResults(plan.objective, plan.mode, []).snapshot(),
        mission: this.mission,
        plan_validation: this.planValidation,
        mission_state: supervisor?.state() ?? null,
      };
      if (settlement && settlement.outcome !== 'completed') {
        const refusal = `mission verification refused completion: ${settlement.reasons.join('; ') || 'unproven completion'}`;
        emit(bus.next('run_failed', { reason: refusal }));
        return { ...base, status: 'failed', error: refusal };
      }
      emit(bus.next('run_final', { status: 'completed', summary, task_results: [] }));
      return { ...base, status: 'completed', error: null };
    }

    const memory = new SharedMemory(plan.objective, `${plan.tasks.length} task(s) across ${new Set(plan.tasks.map((t) => t.agent_id)).size} specialist(s)`);
    for (const t of plan.tasks) memory.setTaskStatus(t.task_id, 'planned', t.agent_id);

    // 2. Execute the task graph. A resumed mission is already `running`
    // (enterRecovery walked the lifecycle); it must not re-enter beginRun.
    if (!resumeSnapshot) supervisor?.beginRun();
    // Phase 8: the resume itself goes on the same bus before any task restarts,
    // so a client that reconnects can tell "resumed" from "started fresh".
    if (resumeSnapshot || this.opts.resumeRunId) {
      for (const c of this.opts.resumedConnections ?? []) {
        emit(bus.next('connection_established', {
          request_id: c.request_id,
          connector_id: c.connector_id,
          capability: c.capability,
        }));
      }
      emit(bus.next('mission_resumed', {
        mission_id: this.opts.resumeMissionId ?? null,
        run_id: runId,
        resumed_task_ids: (resumeSnapshot?.results ?? this.opts.resumeResults ?? [])
          .filter((r) => r.status === 'completed')
          .map((r) => r.task_id),
        pending_task_ids: plan.tasks.map((t) => t.task_id),
      }));
    }
    this.segmentStartedAt = Date.now();
    const results = await this.executeGraph(bus, emit, plan, memory, cancelled, startedAt, resumeSnapshot?.results ?? this.opts.resumeResults, supervisor);
    if (cancelled()) {
      settleMission('cancelled', results, null, 'Execution cancelled by user');
      emit(bus.next('run_final', { status: 'cancelled', summary: null, task_results: results }));
      return this.finish(runId, plan, results, null, 0, 'cancelled', 'Execution cancelled by user', events, memory, null, supervisor);
    }
    if (this.segmentStopped) {
      // Continuation, not failure: the mission parks with its finished tasks and
      // its budget ledger, and the next segment replays both. No review and no
      // verification run here — the mission is not finished, it is paused.
      const completed = results.filter((r) => r.status === 'completed').length;
      const reason = `Execution segment ended after ${Date.now() - this.segmentStartedAt}ms with ${completed} completed task(s); resume to continue`;
      settleMission('segment_exhausted', results, null, reason);
      emit(bus.next('run_final', { status: 'segment_exhausted', summary: null, task_results: results }));
      return this.finish(runId, plan, results, null, 0, 'segment_exhausted', reason, events, memory, null, supervisor);
    }

    // 3. Review & bounded correction
    // Phase E: classify graph failures and record the bounded recovery decision
    // (retry within policy, reassign from the registry, or stop) before review.
    supervisor?.remediate(results);
    let review: ReviewOutcome | null = null;
    let cycles = 0;
    const failedBefore = results.some((r) => r.status === 'failed' || r.status === 'cancelled' || r.status === 'blocked');
    if (!failedBefore && this.hasMeaningfulDeliverable(plan)) {
      review = await this.reviewRun(bus, emit, plan, memory, results);
      // A correction that asks for a capability no tool has cannot be executed by
      // any cycle: skip it instead of spending the repair budget on it, and leave
      // the verdict untouched so the mission is reported honestly unverified.
      let unexecutable = correctionsUnexecutable(review);
      if (unexecutable) {
        emit(bus.next('correction_skipped_unsupported_capability', { verdict: review?.verdict ?? null, corrections: review?.corrections ?? [] }));
      }
      while (
        review &&
        (review.verdict === 'needs_correction' || review.verdict === 'incomplete') &&
        cycles < this.budget.max_correction_cycles &&
        !unexecutable &&
        !cancelled()
      ) {
        cycles += 1;
        emit(bus.next('correction_requested', { cycle: cycles, corrections: review.corrections }));
        const corrections = await this.applyCorrections(bus, emit, plan, memory, results, review);
        if (corrections) review = await this.reviewRun(bus, emit, plan, memory, results);
        else break;
        unexecutable = correctionsUnexecutable(review);
      }
    }

    // 4. Honest propagation. Two different non-success shapes are kept apart:
    // a task that never ran for lack of tools blocks the run (a capability gap
    // reported as status `blocked` with HTTP 200, never a server error), while
    // real execution failures or a rejecting review fail the run.
    const blockedResults = results.filter((r) => r.status === 'blocked' && (r.execution_status === 'not_executed_missing_tools' || r.execution_status === 'not_executed_approval_required' || r.execution_status === 'not_executed_connection_required'));
    const approvalResults = results.filter((r) => r.execution_status === 'not_executed_approval_required');
    const connectionResults = results.filter((r) => r.execution_status === 'not_executed_connection_required');
    const anyFailed = results.some((r) => r.status === 'failed');
    // The reviewer still demanding corrections after the correction budget is
    // spent must not surface as "completed" with an unverified deliverable.
    const reviewFailed = review && (
      review.verdict === 'failed'
      || review.verdict === 'incomplete'
      || review.verdict === 'requires_user_input'
      || (review.verdict === 'needs_correction' && cycles >= this.budget.max_correction_cycles)
    );
    if (blockedResults.length > 0) {
      const reason = `Run blocked: ${blockedResults.map((r) => `${r.task_id} (${r.error ?? 'unavailable tools'})`).join('; ')}`;
      // An approval-only block (all tools exist, some just behind an ungranted
      // sensitive approval) is resumable: persist plan + completed results and
      // surface approval_required — NOT task_failed — so the UI can ask the
      // user and resume the SAME run id after the grant. Tool names come from
      // each blocked task's error line, so no state crosses scopes.
      const approvalTools = approvalResults
        .flatMap((r) => r.approval_tools ?? ((r.error ?? '').split('(not granted on this run): ')[1] ?? '').split(','))
        .map((s) => s.trim()).filter(Boolean);
      const approvalOnly = approvalResults.length > 0 && approvalResults.length === blockedResults.length;
      // A connector block is resumable the same way: the plan and every
      // finished result are persisted, the pending requests ride along, and the
      // SAME run id resumes once the user connects or denies.
      const connectionOnly = connectionResults.length > 0 && connectionResults.length === blockedResults.length;
      const connectionRequests = connectionResults.flatMap((r) => r.connection_requests ?? []);
      if (approvalOnly && this.opts.cache) {
        try {
          await this.opts.cache.put(`apr:${runId}`, JSON.stringify({ request: this.opts.request, plan, results, tool_calls_used: this.toolCallsUsed, started_at: startedAt }), { expirationTtl: 3600 });
        } catch { /* persistence is best-effort; run still reports blocked */ }
      }
      if (connectionOnly && this.opts.cache) {
        try {
          await this.opts.cache.put(`crq:${runId}`, JSON.stringify({ request: this.opts.request, plan, results, tool_calls_used: this.toolCallsUsed, started_at: startedAt }), { expirationTtl: 3600 });
        } catch { /* persistence is best-effort; run still reports blocked */ }
      }
      const summary = partialSummary(results, reason);
      settleMission(
        'blocked',
        results,
        review,
        reason,
        approvalOnly || connectionOnly,
        connectionOnly ? connectionRequests.map((r) => r.id) : null,
      );
      const connectionPayload = connectionOnly
        ? { requests: connectionRequests, resume_run_id: runId, run_id: runId, mission_id: supervisor?.mission_id ?? null, status: 'pending' as const }
        : null;
      emit(bus.next('run_final', {
        status: approvalOnly ? 'approval_required' : connectionOnly ? 'connection_required' : 'blocked',
        summary,
        task_results: results,
        review,
        ...(approvalOnly ? { approval_required: { tools: approvalTools, resume_run_id: runId } } : {}),
        ...(connectionPayload ? { connection_required: connectionPayload } : {}),
      }));
      return {
        ...this.finish(runId, plan, results, review, cycles, 'blocked', reason, events, memory, summary, supervisor),
        ...(approvalOnly ? { approval_required: { tools: approvalTools, resume_run_id: runId } } : {}),
        ...(connectionPayload ? { connection_required: connectionPayload } : {}),
      };
    }
    if (anyFailed || reviewFailed) {
      const budgetStop = budgetStopOf(this.accounting.usage, this.budget);
      const budgetStopped = budgetStop !== null && results.some((r) => r.budget_exhausted === true);
      if (budgetStopped) {
        // A budget stop is not a failure of the work: completed tasks, their
        // artifacts and the accounting are kept, and the mission parks in a
        // resumable state so an extension can continue it.
        const reason = `Mission budget exhausted (${budgetStop!.limit}): ${budgetStop!.detail}`;
        const summary = partialSummary(results, reason);
        settleMission('budget_exceeded', results, review, reason);
        emit(bus.next('run_budget_exhausted', {
          limit: budgetStop!.limit,
          configured: budgetStop!.configured,
          consumed: budgetStop!.consumed,
          remaining: budgetStop!.remaining,
          detail: budgetStop!.detail,
          resumable: true,
        }));
        emit(bus.next('run_final', { status: 'budget_exceeded', summary, task_results: results, review }));
        return this.finish(runId, plan, results, review, cycles, 'budget_exceeded', reason, events, memory, summary, supervisor);
      }
      const reason = anyFailed
        ? `Task failure: ${results.filter((r) => r.status === 'failed').map((r) => `${r.task_id} (${r.error ?? 'unknown'})`).join('; ')}`
        : review!.verdict === 'needs_correction'
          ? `Correction budget exhausted (${this.budget.max_correction_cycles} cycle(s)); reviewer still requests corrections: ${review!.reasons.join('; ')}`
          : `Quality review rejected the deliverable: ${review!.verdict} — ${review!.reasons.join('; ')}`;
      settleMission('failed', results, review, reason);
      emit(bus.next('run_failed', { reason }));
      const summary = partialSummary(results, reason);
      emit(bus.next('run_final', { status: 'failed', summary, task_results: results, review }));
      return this.finish(runId, plan, results, review, cycles, 'failed', reason, events, memory, summary, supervisor);
    }

    // 5. Synthesis by the planner-designated agent
    emit(bus.next('review_completed', { verdict: review?.verdict ?? 'approved', reasons: review?.reasons ?? [] }));
    let synthesis: string | null;
    try {
      synthesis = await this.synthesize(bus, emit, plan, memory, results, review);
    } catch (err) {
      // A failed synthesis model call must not discard verified deliverables:
      // fall back to the best specialist output and report honestly.
      synthesis = null;
      const best = results.find((r) => r.status === 'completed' && r.content)?.content ?? null;
      const reason = err instanceof Error ? err.message : String(err);
      const settlement = settleMission('completed', results, review, null);
      if (settlement && settlement.outcome !== 'completed') {
        const refusal = `mission verification refused completion: ${settlement.reasons.join('; ') || 'unproven completion'}`;
        emit(bus.next('run_failed', { reason: refusal }));
        return this.finish(runId, plan, results, review, cycles, 'failed', refusal, events, memory, best, supervisor);
      }
      emit(bus.next('run_final', { status: 'completed', summary: best, task_results: results, review, synthesis_error: reason }));
      return this.finish(runId, plan, results, review, cycles, 'completed', null, events, memory, best, supervisor);
    }
    // Phase E: `completed` is only reported when the supervisor's verification
    // proves every must requirement and criterion; otherwise the run fails.
    const settlement = settleMission('completed', results, review, null);
    if (settlement && settlement.outcome !== 'completed') {
      const refusal = `mission verification refused completion: ${settlement.reasons.join('; ') || 'unproven completion'}`;
      emit(bus.next('run_failed', { reason: refusal }));
      return this.finish(runId, plan, results, review, cycles, 'failed', refusal, events, memory, synthesis, supervisor);
    }
    emit(bus.next('run_final', { status: 'completed', summary: synthesis, task_results: results, review }));
    return this.finish(runId, plan, results, review, cycles, 'completed', null, events, memory, synthesis, supervisor);
  }

  /** The real Agent Registry, adapted to the validator's lookup contract. */
  private agentCatalog(): PlanAgentCatalog {
    return {
      has: (agentId) => this.registry.has(agentId as AgentId),
      get: (agentId) => this.registry.get(agentId as AgentId),
    };
  }

  /**
   * Refuse a Specification-backed plan before execution: no specialist is
   * called, the structured report is emitted and returned on the run result.
   */
  private rejectPlan(
    bus: EventBus,
    emit: (ev: AgentEvent) => void,
    report: PlanValidationReport,
    events: AgentEvent[],
    runId: string,
    supervisor: MissionSupervisor | null = null,
  ): TeamRunResult {
    const error = `plan rejected before execution: ${report.reasons.join('; ') || 'invalid plan'}`;
    if (this.mission) this.mission.error = error;
    supervisor?.settle({ run_status: 'failed', results: [], reason: error });
    emit(bus.next('plan_validation_failed', {
      mission_id: this.mission?.mission_id ?? null,
      valid: report.valid,
      reasons: report.reasons,
      issues: report.issues,
      structural_errors: report.structural_errors,
      uncovered_requirements: report.uncovered_requirements,
      uncovered_criteria: report.uncovered_criteria,
      missing_tools: report.missing_tools,
      incompatible_specialists: report.incompatible_specialists,
      unavailable_capabilities: report.unavailable_capabilities,
      invalid_dependencies: report.invalid_dependencies,
      cycles: report.cycles,
      invalid_policies: report.invalid_policies,
    }));
    emit(bus.next('run_final', { status: 'failed', summary: null, task_results: [] }));
    const empty: ExecutionPlan = { objective: this.opts.request, mode: 'direct_response', direct_response: null, tasks: [], synthesis_agent: 'project_manager' };
    const result = this.finish(runId, empty, [], null, 0, 'failed', error, events, new SharedMemory(this.opts.request, 'plan rejected before execution'), null, supervisor);
    result.plan_validation = report;
    return result;
  }

  private finish(
    runId: string,
    plan: ExecutionPlan,
    results: TaskResult[],
    review: ReviewOutcome | null,
    cycles: number,
    status: TeamRunStatus,
    error: string | null,
    events: AgentEvent[],
    memory: SharedMemory,
    summary: string | null = null,
    supervisor: MissionSupervisor | null = null,
  ): TeamRunResult {
    return {
      run_id: runId,
      status,
      plan,
      task_results: results,
      review,
      correction_cycles: cycles,
      summary,
      usage: this.usage,
      events,
      error,
      context_snapshot: memory.snapshot(),
      mission: this.mission,
      plan_validation: this.planValidation,
      mission_state: supervisor?.state() ?? null,
      tool_calls_used: this.toolCallsUsed,
      // One ledger on every return path: configured vs effective limits, what
      // was consumed, what is left, and the exact limit when one was reached.
      budget: budgetLedger(this.budget, this.accounting.usage, this.budgetClamps),
      stop_class: classifyStop({
        budgetStop: budgetStopOf(this.accounting.usage, this.budget),
        kind: null,
        message: error,
      }),
      cli_session_id: this.missionSession?.id ?? null,
      turn_token_budget: this.missionSession ? AGENT_PRO_TURN_TOKEN_BUDGET : undefined,
    };
  }

  private hasMeaningfulDeliverable(plan: ExecutionPlan): boolean {
    return plan.tasks.length > 0;
  }

  // ---- Task graph execution (Stage D) ----

  private async executeGraph(
    bus: EventBus,
    emit: (ev: AgentEvent) => void,
    plan: ExecutionPlan,
    memory: SharedMemory,
    cancelled: () => boolean,
    startedAt: number,
    resumeResults?: TaskResult[],
    supervisor: MissionSupervisor | null = null,
  ): Promise<TaskResult[]> {
    const ordered = topoOrder(plan.tasks);
    const results = new Map<string, TaskResult>();
    const attempts = new Map<string, number>();
    const pending = new Set(ordered.map((t) => t.task_id));
    const inFlight = new Map<string, Promise<void>>();
    // task_id -> tools that were blocked ONLY behind an ungranted approval.
    const approvalBlocked = new Map<string, string[]>();
    // Stage 3: the versioned graph is built from the accepted plan. A legacy run
    // (no opts.adaptive) keeps no graph and executes exactly as before.
    const adaptive =
      this.opts.adaptive && plan.tasks.length > 0
        ? new AdaptiveExecutionRun(plan, this.registry, this.opts.adaptive)
        : null;
    this.adaptiveRun = adaptive;
    // Results a revision replaced: kept for reporting, never counted as the task's outcome.
    const supersededResults: TaskResult[] = [];

    // Resume: pre-seed the results of tasks already completed in the blocked
    // run (snapshot saved with the run, or explicit resume_results), so only
    // the remaining tasks execute (same plan, no redo).
    for (const prev of resumeResults ?? []) {
      if (prev.status === 'completed' && plan.tasks.some((t) => t.task_id === prev.task_id)) {
        results.set(prev.task_id, prev);
        // Phase 8: a resumed result must also land in shared memory, otherwise
        // every downstream task sees an empty upstream context and the run
        // silently loses the work it resumed for. This is the same write the
        // first (pre-resume) attempt made when the task completed.
        memory.addFinding({
          task_id: prev.task_id,
          agent_id: prev.agent_id,
          summary: (prev.content ?? '').slice(0, 600),
          kind: 'verified',
          evidence: null,
        });
        memory.setTaskStatus(prev.task_id, 'completed', prev.agent_id);
      }
    }

    // Phase F: a task the dead process left `running` has an unknown outcome.
    // Its work may or may not have happened, so it is never re-executed
    // automatically: the resumed run records it as blocked with the reason.
    for (const unknownId of this.unknownTaskIds) {
      const planned = plan.tasks.find((t) => t.task_id === unknownId);
      if (!planned) continue;
      results.set(unknownId, {
        task_id: unknownId,
        agent_id: planned.agent_id,
        content: null,
        status: 'blocked',
        error: 'unknown state after restart: the task was running when the previous process died and is not re-executed automatically',
        attempts: 0,
        duration_ms: 0,
      });
      pending.delete(unknownId);
      // The persisted row keeps status `unknown` — the blocked result is this
      // run's representation, not new evidence about what the dead run did.
      // Its real outcome is reported as ambiguous: neither success nor failure
      // is guessed, and the run asks for a human/decision before redoing it.
      emit(
        bus.next(
          'task_execution_ambiguous',
          {
            mission_id: supervisor?.mission_id ?? null,
            agent_id: planned.agent_id,
            reason: 'running when the previous process died; outcome unknown',
            re_executed: false,
          },
          { task_id: unknownId, agent_id: planned.agent_id },
        ),
      );
    }
    if (this.unknownTaskIds.some((id) => plan.tasks.some((t) => t.task_id === id))) {
      emit(
        bus.next('recovery_required', {
          mission_id: supervisor?.mission_id ?? null,
          task_ids: this.unknownTaskIds,
          detail: 'tasks with an unknown outcome after restart are not re-executed automatically',
        }),
      );
    }

    // Truthful capacity: the plan's budget clamped to what the channel can
    // really run. The advertised bridge number is reported, not trusted.
    const effectiveConcurrency = this.effectiveConcurrency();
    emit(
      bus.next('parallel_execution_started', {
        tasks: ordered.map((t) => t.task_id),
        max_concurrency: effectiveConcurrency,
        configured_max_concurrency: this.configuredBudget.max_concurrency,
        effective_concurrency: effectiveConcurrency,
        capacity_source: this.capacity === null ? 'unconstrained' : (this.capacity.source ?? 'unreported'),
        capacity_advertised: this.capacity?.advertised_max_concurrent ?? null,
      }),
    );

    const isBlocked = (t: PlannedTask): 'ready' | 'waiting' | 'blocked' => {
      if (t.depends_on.some((d) => ['failed', 'cancelled', 'blocked'].includes(results.get(d)?.status ?? ''))) return 'blocked';
      if (t.depends_on.every((d) => results.get(d)?.status === 'completed')) return 'ready';
      return 'waiting';
    };

    // Only an explicit cancel, an exhausted quota or an empty graph ends the
    // run. There is no wall clock in this condition: a task that still has real
    // work to do keeps running and its progress survives a dropped connection.
    // Stage 3: a settled task may still become a revision, so a pass is also
    // entered when the last settle left a failure to consider.
    let revisionPass = false;
    while (!cancelled() && (pending.size > 0 || inFlight.size > 0 || revisionPass)) {
      revisionPass = false;
      // Phase E gate: a paused mission launches no new task. In-flight specialist
      // work is not abortable mid-turn (bridge limit) and is reported as such.
      if (supervisor && !(await supervisor.gate())) break;
      // Segment boundary: a long mission runs as recoverable segments, not one
      // uninterrupted request. Checked only at a clean boundary (nothing in
      // flight), and only when the run was given a segment budget, so the graph
      // stops launching instead of being cut off mid-task. Everything finished
      // is persisted by the attempt/task checkpoints above and replayed on the
      // next segment.
      if (inFlight.size === 0 && pending.size > 0 && this.segmentBoundaryReached()) {
        this.segmentStopped = true;
        emit(bus.next('run_segment_boundary', {
          segment_budget_ms: this.opts.segmentBudgetMs ?? null,
          completed_tasks: [...results.values()].filter((r) => r.status === 'completed').length,
          pending_tasks: pending.size,
        }));
        break;
      }
      // Launch every ready task up to the concurrency limit.
      for (const t of ordered) {
        // Capacity admission comes before anything else a launch would spend:
        // a task that gets no slot keeps its pending state, so it starts no
        // attempt, burns no model call and records no retry.
        if (!pending.has(t.task_id) || inFlight.has(t.task_id) || inFlight.size >= effectiveConcurrency) continue;
        if (results.has(t.task_id)) { pending.delete(t.task_id); continue; } // resumed: already completed
        if (isBlocked(t) !== 'ready') continue;
        pending.delete(t.task_id);
        emit(
          bus.next(
            'task_assigned',
            { task_id: t.task_id, agent_id: t.agent_id, objective: t.objective, agent_name: this.registry.get(t.agent_id).name },
            { task_id: t.task_id, agent_id: t.agent_id },
          ),
        );
        const launchStartedAt = new Date().toISOString();
        const launchedVersion = adaptive ? adaptive.taskVersion(t.task_id) : 0;
        inFlight.set(
          t.task_id,
          this.executeTask(bus, emit, t, memory, startedAt)
            .then((r) => {
              // Stage 3: a result is only this task's answer for the version it
              // was launched for; a revision that bumped the node in the
              // meantime makes it stale, and stale results are never accepted.
              if (adaptive && adaptive.settle(r, launchedVersion) === 'stale') {
                emit(
                  bus.next(
                    'stale_result_rejected',
                    {
                      task_id: r.task_id,
                      expected_task_version: adaptive.taskVersion(r.task_id),
                      received_task_version: launchedVersion,
                      status: r.status,
                    },
                    { task_id: r.task_id, agent_id: r.agent_id },
                  ),
                );
                pending.add(r.task_id);
                return;
              }
              r.started_at = launchStartedAt;
              r.completed_at = new Date().toISOString();
              if (adaptive) {
                r.graph_version = adaptive.graph().graph_version;
                r.task_version = launchedVersion;
                adaptive.observeModel(r.task_id, r.status, r.duration_ms);
              }
              results.set(r.task_id, r);
              attempts.set(r.task_id, r.attempts);
              if (adaptive && r.status !== 'completed') revisionPass = true;
              this.persistTaskResult(r);
            })
            .catch((err) => {
              const failedResult: TaskResult = {
                task_id: t.task_id,
                agent_id: t.agent_id,
                content: null,
                status: 'failed',
                error: err instanceof Error ? err.message : String(err),
                attempts: attempts.get(t.task_id) ?? 0,
                duration_ms: 0,
                started_at: launchStartedAt,
                completed_at: new Date().toISOString(),
              };
              if (adaptive) {
                if (adaptive.settle(failedResult, launchedVersion) === 'stale') {
                  emit(
                    bus.next(
                      'stale_result_rejected',
                      {
                        task_id: failedResult.task_id,
                        expected_task_version: adaptive.taskVersion(failedResult.task_id),
                        received_task_version: launchedVersion,
                        status: failedResult.status,
                      },
                      { task_id: failedResult.task_id, agent_id: failedResult.agent_id },
                    ),
                  );
                  pending.add(failedResult.task_id);
                  return;
                }
                failedResult.graph_version = adaptive.graph().graph_version;
                failedResult.task_version = launchedVersion;
                adaptive.observeModel(failedResult.task_id, failedResult.status, 0);
              }
              results.set(t.task_id, failedResult);
              if (adaptive) revisionPass = true;
              this.persistTaskResult(failedResult);
              memory.setTaskStatus(t.task_id, 'failed', t.agent_id);
            })
            .finally(() => inFlight.delete(t.task_id)),
        );
      }

      // Mark tasks whose dependencies failed as cancelled without running
      // them: they never executed, so they are skipped, not failed.
      for (const t of ordered) {
        if (!pending.has(t.task_id)) continue;
        if (isBlocked(t) === 'blocked') {
          const badDep = t.depends_on.find((d) => ['failed', 'cancelled', 'blocked'].includes(results.get(d)?.status ?? ''))!;
          const depStatus = results.get(badDep)?.status ?? 'unknown';
          pending.delete(t.task_id);
          results.set(t.task_id, {
            task_id: t.task_id,
            agent_id: t.agent_id,
            content: null,
            status: 'cancelled',
            error: `Dependency ${badDep} did not complete (status: ${depStatus})`,
            attempts: 0,
            duration_ms: 0,
          });
          memory.setTaskStatus(t.task_id, 'cancelled', t.agent_id);
          emit(bus.next('task_cancelled', { task_id: t.task_id, agent_id: t.agent_id, reason: `dependency ${badDep} ${depStatus === 'blocked' ? 'was blocked (missing tools)' : 'failed'}` }, { task_id: t.task_id, agent_id: t.agent_id }));
        }
      }

      // Stage 3: one adaptive revision pass per scheduling cycle. A measured
      // failure becomes a declared, evidence-linked change through the Agent
      // Registry; the replaced results are kept aside and every affected task is
      // re-queued at its new version, so the run continues on the new graph.
      let revisionApplied = false;
      if (adaptive) {
        const revision = adaptive.revise(results);
        if (revision.applied && revision.record) {
          revisionApplied = true;
          const proposal = adaptive.lastProposal();
          if (proposal) {
            emit(
              bus.next('graph_revision_proposed', {
                mission_id: this.opts.adaptive?.mission_id ?? null,
                graph_version: revision.record.parent_version,
                trigger: proposal.trigger,
                reason: proposal.reason,
                evidence_ids: proposal.evidence_ids,
                changes: proposal.changes.map((change) => ({ kind: change.kind, node_id: change.node.node_id })),
              }),
            );
          }
          emit(
            bus.next('graph_revision_applied', {
              mission_id: this.opts.adaptive?.mission_id ?? null,
              graph_version: revision.record.graph_version,
              parent_version: revision.record.parent_version,
              trigger: revision.record.trigger,
              reason: revision.record.reason,
              evidence_ids: revision.record.evidence_ids,
              reassigned: revision.record.reassigned,
              modified: revision.record.modified,
              preserved_completed: revision.record.preserved_completed,
            }),
          );
          for (const taskId of revision.requeue) {
            const previous = results.get(taskId);
            if (previous) {
              supersededResults.push(previous);
              results.delete(taskId);
            }
            attempts.delete(taskId);
            if (!inFlight.has(taskId)) pending.add(taskId);
          }
          for (const addedTask of revision.added) ordered.push(addedTask);
          if (this.opts.adaptive?.persist_revision) {
            await this.opts.adaptive.persist_revision(revision.record, adaptive.graph(), plan);
          }
        } else if (revision.rejection_code) {
          emit(
            bus.next('graph_revision_refused', {
              mission_id: this.opts.adaptive?.mission_id ?? null,
              graph_version: adaptive.graph().graph_version,
              code: revision.rejection_code,
              reason: revision.reason,
            }),
          );
        }
      }

      if (inFlight.size === 0) {
        // A revision re-queued work but nothing is running: launch it in the
        // next pass instead of waiting on an empty flight set.
        if (revisionApplied) continue;
        // Nothing running, nothing launched and no revision re-queued work.
        break;
      }
      // Wait for the first task to settle, not for all of them: a freed slot is
      // reused immediately, so a task whose dependency just finished starts
      // while its slower siblings are still running (no launch barrier).
      // A cancel is watched alongside the turns: a stop must reach the loop
      // while a long specialist turn is still running, not only when it ends.
      const stop = cancelWatcher(cancelled);
      try {
        await Promise.race([...inFlight.values(), stop.promise]);
      } finally {
        stop.clear();
      }
    }

    // Cancellation or unresolved dependencies: leftovers never started, so they
    // are cancelled (skipped), not failed.
    for (const id of pending) {
      const t = plan.tasks.find((x) => x.task_id === id)!;
      const status: TaskResult['status'] = 'cancelled';
      results.set(id, { task_id: id, agent_id: t.agent_id, content: null, status, error: cancelled() ? 'cancelled before start' : 'not started: dependencies unresolved or run ended', attempts: 0, duration_ms: 0 });
      memory.setTaskStatus(id, status, t.agent_id);
      emit(bus.next('task_cancelled', { task_id: id, agent_id: t.agent_id, reason: cancelled() ? 'run cancelled' : 'unresolvable dependencies' }));
    }
    return [...results.values()];
  }

  /** What is left of the mission tool-call pool for the next attempt. */
  private toolCallsRemaining(): number {
    return Math.max(0, this.budget.max_tool_calls - this.toolCallsUsed);
  }

  /**
   * Spend this attempt's real tool executions from the mission pool and store
   * the running total. Counting is additive only: a resume loads the stored
   * value, so work already done can never be charged twice or forgotten.
   */
  private countToolCalls(events: OrchestratorEvent[] | undefined): void {
    const calls = (events ?? []).filter((e) => e.type === 'tool_call').length;
    if (calls === 0) return;
    this.toolCallsUsed += calls;
    // The ledger mirrors the mission pool, so `remaining` reports one number.
    this.accounting.toolCalls(calls);
    const rec = this.recorder;
    if (!rec) return;
    this.persist(rec.store.recordToolCalls(rec.mission_id, this.toolCallsUsed));
  }

  private backoffFor(failedAttempt: number): number {
    const override = this.opts.retryBackoffMs;
    if (override && override.length > 0) {
      return override[Math.min(override.length - 1, Math.max(0, failedAttempt - 1))] ?? 0;
    }
    return retryBackoffMs(failedAttempt);
  }

  private sleep(ms: number): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Prompt text for a specialist whose connector the user refused. Matching is
   * by the task the request came from, else by the agent that asked, so a
   * resumed plan cannot quietly reroute that work to someone unaware of it.
   */
  private denialBlock(taskId: string, agentId: string): string | null {
    const notes = (this.opts.deniedConnections ?? []).filter((n) =>
      n.task_id ? n.task_id === taskId : n.agent_id === agentId,
    );
    if (notes.length === 0) return null;
    const lines = notes.map(
      (n) =>
        `- ${n.connector_label} (${n.connector_id}) — request ${n.request_id} for ${n.permissions.join(', ') || 'the requested capabilities'}; the agent asked because: ${n.reason}`,
    );
    return [
      'CONNECTION DENIED BY THE USER:',
      ...lines,
      'The user refused this connection for this mission. Do not call connect_request again for that connector, and do not assume any credential or access exists.',
      'Continue using only tools you already have a grant for, or state plainly and specifically what cannot be done without that connection. Do not invent access or report work that needed it as done.',
    ].join('\n');
  }

  private async executeTask(
    bus: EventBus,
    emit: (ev: AgentEvent) => void,
    task: PlannedTask,
    memory: SharedMemory,
    startedAt: number,
  ): Promise<TaskResult> {
    const directAgentId = task.agent_id;
    const triedAgents = new Set<string>([directAgentId]);
    let currentAgentId: AgentId = directAgentId;
    let agentSwitched = false;
    let attempts = 0;
    // Whether this attempt's turn has already been counted as a confirmed
    // invocation, so a later failure cannot count it a second time.
    let confirmedThisAttempt = false;
    let lastError: string | null = null;
    let lastKind: SpecialistFailureKind | null = null;
    const startedThis = Date.now();
    // Phase D: the task's own ExecutionPolicy narrows the run budget, never the
    // reverse — the stricter of the two always wins.
    const policy = task.policy ?? null;
    const taskRetries = policy?.max_retries === undefined
      ? this.budget.max_retries_per_task
      : Math.min(policy.max_retries, this.budget.max_retries_per_task);
    // 1 + N attempts on the assigned specialist, then at most one reassignment.
    const maxAttempts = 1 + taskRetries + SPECIALIST_REASSIGN_LIMIT;
    let taskTokens = 0;
    const policyReport: TaskPolicyReport = {
      timeout_ms: policy?.timeout_ms ?? null,
      max_attempts: maxAttempts,
      cost_budget_tokens: policy?.cost_budget_tokens ?? null,
      cost_measured: false,
      requires_approval: policy?.requires_approval === true,
      timed_out: false,
    };
    const withPolicy = (result: TaskResult): TaskResult => ({ ...result, policy: policyReport });
    // A policy that demands approval cannot grant anything: without the real
    // sensitive-tool grant the task is blocked, exactly like an ungranted tool.
    const policyApprovalBlocked = policyReport.requires_approval && this.opts.allowSensitive !== true;

    // Tool preflight (before any model call): a required tool that does not
    // exist in the Tool Registry, or exists only behind an ungranted approval,
    // blocks the task outright. Retries and reassignment cannot create a
    // missing capability, so no correction cycle is entered for this task.
    const readiness = withResourceReadiness(
      checkToolReadiness(task.required_tools, { allowSensitive: this.opts.allowSensitive === true, approvedTools: this.opts.approvedTools }),
      await checkResourceReadiness(task.resource_ids, { db: this.opts.db }),
    );
    // A planner may assign a task whose required tools the assigned specialist
    // is not authorized for. Reassign to the closest enabled specialist that
    // actually holds every required tool, instead of burning retries the
    // runtime can never satisfy (this was the intermittent file-tool failure).
    if (readiness.ready && (task.required_tools?.length ?? 0) > 0) {
      const assigned = this.registry.get(directAgentId);
      const missingForAgent = task.required_tools!.filter((t) => !assigned.allowed_tools.includes(t));
      if (missingForAgent.length > 0) {
        const holder = this.registry
          .list()
          .find((p) => p.enabled && task.required_tools!.every((t) => p.allowed_tools.includes(t)));
        if (holder && holder.id !== directAgentId) {
          triedAgents.add(holder.id);
          currentAgentId = holder.id as AgentId;
          agentSwitched = true;
          emit(bus.next('task_reassigned', { task_id: task.task_id, from_agent: directAgentId, to_agent: holder.id, reason: `assigned specialist lacks required tools: ${missingForAgent.join(', ')}` }, { task_id: task.task_id, agent_id: holder.id }));
        }
      }
    }
    if (!readiness.ready || policyApprovalBlocked) {
      // Approval-only block (every tool exists, some just behind an ungranted
      // sensitive approval) is a different state from a missing capability:
      // it is resumable, so it gets its own error marker the run level uses.
      const approvalOnly = policyApprovalBlocked || (!readiness.resources && readiness.missing.length === 0 && readiness.requiresApproval.length > 0);
      const error = policyApprovalBlocked && readiness.ready
        ? 'task policy requires approval (requires_approval) before execution'
        : `task requires unavailable tools: ${describeToolReadiness(readiness)}`;
      memory.setTaskStatus(task.task_id, 'blocked', task.agent_id);
      emit(
        bus.next('task_blocked', {
          task_id: task.task_id,
          agent_id: task.agent_id,
          status: 'blocked',
          missing_tools: readiness.missing,
          requires_approval: policyApprovalBlocked && readiness.ready ? ['requires_approval (task policy)'] : readiness.requiresApproval,
          ...(readiness.resources ? { resource_readiness: readiness.resources } : {}),
          error,
        }, { task_id: task.task_id, agent_id: task.agent_id }),
      );
      return withPolicy({
        task_id: task.task_id,
        agent_id: task.agent_id,
        content: null,
        status: 'blocked',
        error,
        attempts: 0,
        duration_ms: Date.now() - startedThis,
        execution_status: approvalOnly ? 'not_executed_approval_required' : 'not_executed_missing_tools',
      });
    }

    while (attempts < maxAttempts) {
      // No attempt is budgeted in time. How long a task takes is a function of
      // the real work it finds, so the orchestrator never estimates it, never
      // reserves a slice for review/synthesis and never refuses to start a turn
      // because a clock is nearly spent. Only quota limits (tool calls, model
      // calls) and an explicit user cancel can stop an attempt.
      attempts += 1;
      confirmedThisAttempt = false;
      const attemptStartedAt = Date.now();
      const profile = this.registry.get(currentAgentId);
      const view = memory.view({ agent_id: currentAgentId, task_id: task.task_id, include_findings: true });
      const sharedContext = memory.renderView(view);
      const authorized = listTools().filter((t) => profile.allowed_tools.includes(t.id));
      const { system } = assemblePrompt({
        profile,
        task,
        plan: null,
        sharedContext,
        authorizedTools: authorized.map((t) => t.id),
        customPrompt: null,
      });
      const baseUser = assembleUserMessage(task, sharedContext);
      // A resumed run whose connector the user refused: that agent must hear
      // the refusal and stay inside what it already has.
      const denialBlock = this.denialBlock(task.task_id, currentAgentId);
      const withDenials = denialBlock ? `${baseUser}\n\n${denialBlock}` : baseUser;
      // A retry after a prose-only completion must push the specialist into the
      // tool loop, not repeat the exact prompt that produced planning prose.
      const user = lastKind === 'no_tool_execution'
        ? `${withDenials}\n\nCORRECTION: your previous reply described the work in prose without calling any tool. You must execute this task's required tools (${(task.required_tools ?? []).join(', ') || 'its tools'}) via tool calls before producing the final report; a plan without tool executions is not a deliverable.`
        : withDenials;

      memory.setTaskStatus(task.task_id, 'running', currentAgentId);
      emit(bus.next('agent_started', { task_id: task.task_id, agent_id: currentAgentId, agent_name: profile.name, attempt: attempts }, { task_id: task.task_id, agent_id: currentAgentId }));
      this.startAttempt(task.task_id, currentAgentId, attempts);

      const budgetStop = budgetStopOf(this.accounting.usage, this.budget);
      if (budgetStop) {
        this.endAttempt(task.task_id, attempts, 'not_started', null, budgetStop.detail, 0);
        return withPolicy(this.taskOutcome(bus, emit, task, profile, null, 'budget_exceeded', attempts, startedThis, memory, budgetStop.detail));
      }
      // Mission tool-call pool: no attempt starts once it is spent. The real
      // numbers go into the failure, never a vague "budget exceeded".
      const remainingToolCalls = this.toolCallsRemaining();
      if (remainingToolCalls <= 0) {
        const spent = toolBudgetExhaustedMessage(this.toolCallsUsed, this.budget.max_tool_calls);
        this.endAttempt(task.task_id, attempts, 'not_started', 'cost_budget_exceeded', spent, 0);
        return withPolicy(this.taskOutcome(bus, emit, task, profile, null, 'budget_exceeded', attempts, startedThis, memory, spent));
      }
      try {
        // Every attempt that leaves the engine is accounted. It is *not* a
        // confirmed invocation: only a turn that really reaches a model and
        // answers counts there, so a bridge outage cannot burn that pool.
        this.accounting.attempt();
        // No orchestrator-side timeout wraps this call. Each transport request
        // keeps its own per-request bound (a fetch cannot hang forever), and a
        // request that expires is a recoverable provider error: the retry path
        // below re-issues the turn instead of failing the mission on a clock.
        const taskRequestedModel = this.modelForTask(profile, task.task_id);
        const routeDecision = this.adaptiveRun?.lastDecision() ?? null;
        if (routeDecision) {
          emit(
            bus.next(
              'model_route_selected',
              {
                task_id: task.task_id,
                agent_id: currentAgentId,
                role: profile.role,
                requested_model_id: routeDecision.requested_model_id,
                model_id: routeDecision.model_id,
                provider: routeDecision.provider,
                switched: routeDecision.switched,
                reason: routeDecision.reason,
              },
              { task_id: task.task_id, agent_id: currentAgentId },
            ),
          );
        }
        const res = await this.caller.call({
          profile,
          system,
          user,
          tools: authorized,
          requestedModel: taskRequestedModel,
          maxToolCalls: Math.min(profile.execution_limits.max_tool_calls, remainingToolCalls),
          requiredTools: task.required_tools ?? [],
          // Only an explicit user stop reaches the call; no clock does.
          signal: this.opts.cancellation?.signal,
          // Turn-level events are emitted as they happen, so the mission log and
          // the stall detector see a long tool loop instead of silence.
          onProgress: (progress) =>
            emit(
              bus.next('agent_turn', { task_id: task.task_id, agent_id: currentAgentId, attempt: attempts, ...progress }, {
                task_id: task.task_id,
                agent_id: currentAgentId,
              }),
            ),
          ...(this.missionSession ? { session: this.missionSession } : {}),
          ...(this.missionSession ? { turn_token_budget: AGENT_PRO_TURN_TOKEN_BUDGET } : {}),
          connect_context: {
            task_id: task.task_id,
            // The canonical team that owns this turn's specialist, so the
            // connect audit and evidence carry mission → team → agent.
            ...(teamIdForSpecialist(currentAgentId) ? { team_id: teamIdForSpecialist(currentAgentId)! } : {}),
            // Stage 4: the run id is the execution/trace id the engine evidence
            // and connect audit are stamped with, so two runs never share one.
            ...(this.currentRunId ? { run_id: this.currentRunId, execution_id: this.currentRunId } : {}),
            ...(this.mission?.mission_id ? { mission_id: this.mission.mission_id } : {}),
          },
        });
        if (this.missionSession && res.cli_session_id && this.recorder) {
          // First turn pins the conversation; later turns re-store the same id.
          this.missionSession = { ...this.missionSession, id: res.cli_session_id };
          this.recorder.writes.push(
            this.recorder.store.saveCliSessionId(this.recorder.mission_id, res.cli_session_id).catch(() => undefined),
          );
        }
        this.usage.prompt_tokens += res.usage.prompt_tokens;
        this.usage.completion_tokens += res.usage.completion_tokens;
        this.countInvocation(res.usage, res.content.length);
        confirmedThisAttempt = true;
        this.countToolCalls(res.tool_events);
        const attemptTokens = res.usage.prompt_tokens + res.usage.completion_tokens;
        taskTokens += attemptTokens;
        // Only real provider usage makes the token limit enforceable; zero
        // usage is reported as unmeasured, never as "enforced".
        if (attemptTokens > 0) policyReport.cost_measured = true;
        if (policyReport.cost_budget_tokens !== null && policyReport.cost_measured && taskTokens > policyReport.cost_budget_tokens) {
          throw new SpecialistCallError(
            'cost_budget_exceeded',
            `task used ${taskTokens} tokens, over its cost_budget_tokens=${policyReport.cost_budget_tokens}`,
          );
        }
        for (const te of res.tool_events) {
          emit(bus.next(te.type, { ...te.data, tool_events: undefined, reemitted: true }, { task_id: task.task_id, agent_id: currentAgentId, model_id: res.model_id, platform: res.platform }));
        }
        // The agent asked the user for a connector mid-mission. That is not a
        // failure and never a retry: the task is parked with its progress kept,
        // the request card goes to the chat, and the run resumes when the user
        // connects (or reports the denial back to the agent).
        const pendingConnections = connectionRequestsFromToolEvents(res.tool_events);
        if (pendingConnections.length > 0) {
          const first = pendingConnections[0]!;
          this.endAttempt(
            task.task_id,
            attempts,
            'failed',
            'connection_required',
            `connector '${first.connector_id}' is not connected; the user was asked (request ${first.id})`,
            0,
          );
          // The mission goes to `waiting_for_connection` while the event is in
          // flight, so an SSE reader that reconnects later still finds the real
          // mission state instead of a stale `running`.
          this.lastSupervisor?.awaitingConnection(pendingConnections);
          emit(
            bus.next(
              'connection_required',
              {
                task_id: task.task_id,
                agent_id: currentAgentId,
                mission_id: this.lastSupervisor?.mission_id ?? null,
                run_id: this.currentRunId,
                resume_run_id: this.currentRunId,
                status: 'pending',
                requests: pendingConnections,
              },
              { task_id: task.task_id, agent_id: currentAgentId },
            ),
          );
          const duration = Math.max(0, Date.now() - startedAt);
          return {
            task_id: task.task_id,
            agent_id: currentAgentId,
            content: `Waiting for the user to connect ${pendingConnections.map((r) => r.connector_label || r.connector_id).join(', ')}.`,
            status: 'blocked',
            error: `connection_required: ${pendingConnections.map((r) => r.id).join(',')}`,
            attempts,
            duration_ms: duration,
            execution_status: 'not_executed_connection_required',
            connection_requests: pendingConnections,
          } as TaskResult;
        }
        if (!res.content.trim()) {
          if (res.tool_events.length === 0) {
            throw new SpecialistCallError('empty_response', 'specialist returned an empty response (no model content)');
          }
          // The model did real tool work but no final prose: synthesize a
          // meaningful report from the actual tool results instead of
          // discarding the completed work as empty_response.
          res.content = synthesizeFromToolEvents(res.tool_events);
        }
        // An execution task whose required tools never ran is not a deliverable:
        // the specialist planned in prose and the call ended as a "final" answer
        // before entering the tool loop. Fail the attempt (with the corrective
        // retry note) instead of reporting completion without execution. Pure
        // compute tools (now, sha256) stay ungated: they produce no work.
        const EXECUTION_TOOLS = new Set([
          'write_file', 'edit_file', 'terminal_exec', 'test_run',
          'browser_navigate', 'browser_click', 'browser_type', 'browser_screenshot',
        ]);
        const executedToolIds = new Set(
          res.tool_events
            .filter((e) => e.type === 'tool_call')
            .map((e) => String((e.data as { tool?: unknown; tool_id?: unknown } | undefined)?.tool ?? (e.data as { tool_id?: unknown } | undefined)?.tool_id ?? '')),
        );
        const missingTools = (task.required_tools ?? [])
          .filter((t) => EXECUTION_TOOLS.has(t))
          .filter((t) => !executedToolIds.has(t));
        if (missingTools.length > 0) {
          throw new SpecialistCallError('no_tool_execution', `specialist finished without executing its required tools (${missingTools.join(', ')}); prose planning is not a deliverable`);
        }
        const finding: SpecialistFinding = {
          task_id: task.task_id,
          agent_id: currentAgentId,
          summary: res.content.slice(0, 600),
          kind: 'verified',
          evidence: res.tool_events.length ? `${res.tool_events.length} tool executions` : null,
        };
        memory.addFinding(finding);
        memory.setTaskStatus(task.task_id, 'completed', currentAgentId);
        emit(bus.next('agent_completed', {
          task_id: task.task_id,
          agent_id: currentAgentId,
          status: 'completed',
          summary: finding.summary,
          // Phase E monitoring data: output size and the real tool ids used.
          chars: res.content.length,
          tools_used: [...new Set(res.tool_events.filter((e) => e.type === 'tool_call').map((e) => (typeof e.data.tool_id === 'string' ? e.data.tool_id : null)).filter((t): t is string => Boolean(t)))],
        }, { task_id: task.task_id, agent_id: currentAgentId, model_id: res.model_id, platform: res.platform }));
        this.endAttempt(task.task_id, attempts, 'completed', null, null, Date.now() - attemptStartedAt);
        return withPolicy({
          task_id: task.task_id,
          agent_id: directAgentId,
          content: res.content,
          status: 'completed',
          error: null,
          attempts,
          duration_ms: Date.now() - startedThis,
          // Honest evidence level, keyed to what actually happened on disk:
          // static_inspection_only = no tool ran; executed = tools ran (e.g. a
          // successful write_file) but no read-back confirmed the artifact;
          // executed_and_verified = write succeeded AND read_file confirmed it.
          execution_status: classifyExecutionEvidence(res.tool_events),
          // Stage 3 attribution: what the run asked for and what the provider
          // really answered with (set only from a real response).
          requested_model: taskRequestedModel,
          resolved_model: res.model_id ?? null,
        });
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        lastKind = classifySpecialistFailure(err);
        // Accounting keeps the three cases apart: a turn that reached a model
        // (already counted as a confirmed invocation), a channel that died
        // before any answer (transport failure), and a model that answered with
        // nothing usable (unknown outcome, spend unmeasured).
        if (!confirmedThisAttempt) {
          if (isTransportFailure(lastKind, lastError)) this.accounting.transportFailure();
          else if (lastKind !== 'permission_denied' && lastKind !== 'cost_budget_exceeded') this.accounting.unknownOutcome();
        }
        this.endAttempt(task.task_id, attempts, 'failed', lastKind, lastError, Date.now() - attemptStartedAt);
        // A cost overrun cannot be retried into compliance: stop the task.
        if (lastKind === 'cost_budget_exceeded') {
          return withPolicy(this.taskOutcome(bus, emit, task, this.registry.get(directAgentId), null, 'failed', attempts, startedThis, memory, `cost_budget_exceeded: ${lastError}`));
        }
        // Real tool executions that happened before the failure (e.g. the
        // FreePi 6-turn timeout) are kept: their outputs already exist on
        // disk and the Workspace must still receive them.
        const failed = err instanceof SpecialistCallError ? err : null;
        this.countToolCalls(failed?.tool_events);
        for (const te of failed?.tool_events ?? []) {
          emit(bus.next(te.type, { ...te.data, tool_events: undefined, reemitted: true, failed_run: true }, { task_id: task.task_id, agent_id: currentAgentId }));
        }
        // A sensitive tool the CLI ran (or tried to run) without a grant is not
        // a failure the retry loop can fix: the same turn would be refused the
        // same way. Park the task exactly like the preflight does, so the run
        // surfaces approval_required and a grant resumes it.
        if (lastKind === 'permission_denied' && (failed?.approval_required_tools.length ?? 0) > 0) {
          const tools = failed!.approval_required_tools;
          const error = `task requires approval for tools: ${tools.join(', ')}`;
          memory.setTaskStatus(task.task_id, 'blocked', currentAgentId);
          emit(
            bus.next('task_blocked', {
              task_id: task.task_id,
              agent_id: currentAgentId,
              status: 'blocked',
              missing_tools: [],
              requires_approval: tools,
              error,
            }, { task_id: task.task_id, agent_id: currentAgentId }),
          );
          return withPolicy({
            task_id: task.task_id,
            agent_id: directAgentId,
            content: null,
            status: 'blocked',
            error,
            attempts,
            duration_ms: Date.now() - startedThis,
            execution_status: 'not_executed_approval_required',
            approval_tools: tools,
          });
        }
        // Give the bridge back: an aborted turn may still hold the CLI, and a
        // queued retry would only wait behind it. The release is checked, not
        // assumed: a bridge that still reports an in-flight turn queues the
        // retry behind it instead of stacking a second turn.
        let bridgeReleased = true;
        try {
          const release = await this.opts.releaseBridge?.(task.task_id);
          if (release && typeof release === 'object' && release.released === false) {
            bridgeReleased = false;
          }
        } catch {
          bridgeReleased = false;
        }
        // A provably terminal failure must not be retried: the same inputs would
        // fail the same way. Retry is a count, never a clock: a recoverable
        // failure gets another attempt whenever the task's policy allows one.
        if (!RETRYABLE_FAILURE_KINDS.has(lastKind)) {
          emit(bus.next('retry_skipped', { task_id: task.task_id, attempt: attempts, reason: `terminal failure kind ${lastKind}`, failure_kind: lastKind }, { task_id: task.task_id, agent_id: currentAgentId }));
          return withPolicy(this.taskOutcome(bus, emit, task, this.registry.get(directAgentId), null, 'failed', attempts, startedThis, memory, `${lastKind}: ${lastError}`));
        }
        // An explicit user stop ends the task: no retry, no reassignment and no
        // backoff wait — the only stop signal besides an unrecoverable error.
        if (this.opts.cancellation?.cancelled) {
          emit(bus.next('retry_skipped', { task_id: task.task_id, attempt: attempts, reason: 'run cancelled by the user' }, { task_id: task.task_id, agent_id: currentAgentId }));
          return withPolicy(this.taskOutcome(bus, emit, task, this.registry.get(directAgentId), null, 'failed', attempts, startedThis, memory, 'cancelled by the user before the retry'));
        }
        const canReassign = attempts >= 1 + taskRetries && !agentSwitched;
        if (attempts >= maxAttempts && !canReassign) break;
        if (canReassign) {
          const alternate = this.registry.reassign(currentAgentId, triedAgents, {
            required_tools: task.required_tools ?? [],
            text: task.objective,
          });
          // No compatible alternate: retries are exhausted, so stop — never
          // silently re-run the same specialist beyond its policy.
          if (!alternate) break;
          triedAgents.add(alternate);
          const from = currentAgentId;
          currentAgentId = alternate;
          agentSwitched = true;
          emit(bus.next('task_reassigned', { task_id: task.task_id, from_agent: from, to_agent: alternate, reason: lastError, failure_kind: lastKind }, { task_id: task.task_id, agent_id: alternate }));
        }
        // A bridge that still holds the previous turn serialises the next one
        // behind it (and drains the orphan first); the retry is re-issued rather
        // than dropped, and the request's transport bound covers the wait.
        if (!bridgeReleased) {
          emit(bus.next('bridge_release_pending', { task_id: task.task_id, attempt: attempts, reason: 'bridge still holds the previous turn; the retry is queued behind it' }, { task_id: task.task_id, agent_id: currentAgentId }));
        }
        // A dead channel (no bridge connected, hub unreachable) is retried
        // immediately: waiting will not bring it back, the retry's count is
        // already bounded, and the user should see the real failure sooner.
        const channelDown = /bridge_offline|no bridge connected|Bridge hub unreachable/i.test(lastError ?? '');
        const backoff = channelDown ? 0 : this.backoffFor(attempts);
        this.accounting.retry();
        emit(bus.next('retry_started', { task_id: task.task_id, agent_id: currentAgentId, attempt: attempts + 1, after_attempt: attempts, delay_ms: backoff, error: lastError, failure_kind: lastKind }, { task_id: task.task_id, agent_id: currentAgentId }));
        await this.sleep(backoff);
      }
    }
    return withPolicy(this.taskOutcome(bus, emit, task, this.registry.get(directAgentId), null, 'failed', attempts, startedThis, memory, `${lastKind ?? 'empty_response'}: ${lastError ?? 'unknown'}`));
  }

  private taskOutcome(
    bus: EventBus,
    emit: (ev: AgentEvent) => void,
    task: PlannedTask,
    profile: SpecialistProfile,
    _content: string | null,
    status: 'failed' | 'budget_exceeded',
    attempts: number,
    startedThis: number,
    memory: SharedMemory,
    error: string | null,
  ): TaskResult {
    const mapped: TaskResult['status'] = 'failed';
    memory.setTaskStatus(task.task_id, mapped, task.agent_id);
    emit(
      bus.next('task_failed', {
        task_id: task.task_id,
        agent_id: task.agent_id,
        status: mapped,
        error,
      }, { task_id: task.task_id, agent_id: task.agent_id }),
    );
    return {
      task_id: task.task_id,
      agent_id: task.agent_id,
      content: null,
      status: mapped,
      error,
      attempts,
      duration_ms: Date.now() - startedThis,
      execution_status: 'execution_failed',
      // The status stays `failed` for every projection that already reads it;
      // this flag is what tells the run the task never got to run because a
      // mission budget limit was reached (not because the work failed).
      ...(status === 'budget_exceeded' ? { budget_exhausted: true } : {}),
    };
  }

  // ---- Review & correction (Stage E) ----

  private async reviewRun(
    bus: EventBus,
    emit: (ev: AgentEvent) => void,
    plan: ExecutionPlan,
    memory: SharedMemory,
    results: TaskResult[],
  ): Promise<ReviewOutcome> {
    emit(bus.next('review_started', { tasks: results.map((r) => r.task_id) }));
    // Deterministic short-circuit: a task that never executed because a required
    // tool is missing/unapproved cannot be judged by the reviewer — there is no
    // deliverable evidence to assess. Skip the model review and return the
    // honest verdict without spending correction cycles on it.
    const blockedResults = results.filter((r) => r.execution_status === 'not_executed_missing_tools');
    if (blockedResults.length) {
      const review: ReviewOutcome = {
        verdict: 'requires_user_input',
        reasons: blockedResults.map(
          (r) => `${r.task_id} was not executed (missing tools): ${r.error ?? 'unavailable tools'}`,
        ),
        corrections: [],
      };
      memory.setReview(review);
      emit(bus.next('review_completed', { verdict: review.verdict, reasons: review.reasons }));
      return review;
    }
    const reviewerProfile: SpecialistProfile = this.registry.has('qa_engineer')
      ? this.registry.get('qa_engineer')
      : this.registry.list()[0]!;
    const evidence = results
      .map((r) => {
        const t = plan.tasks.find((x) => x.task_id === r.task_id);
        const criteria = t?.acceptance_criteria ?? [];
        const finding = memory.findingsFor(r.task_id).map((f) => `[${f.kind}] ${f.summary}`).join(' | ') || 'no finding recorded';
        return `Task ${r.task_id} (${r.agent_id}, status=${r.status}, attempts=${r.attempts}, execution=${r.execution_status ?? 'static_inspection_only'}, tools_evidence=${finding})\nObjective: ${t?.objective ?? ''}\nAcceptance criteria: ${criteria.join('; ') || 'none'}\nDeliverable: ${r.content && r.content.length > 12000 ? r.content.slice(0, 12000) + '…[deliverable truncated for review]' : r.content ?? '(none)'}`;
      })
      .join('\n\n');

    const { system } = assemblePrompt({
      profile: reviewerProfile,
      task: null,
      plan: null,
      sharedContext: evidence,
      authorizedTools: ['llm'],
      customPrompt: null,
    });

    let review: ReviewOutcome | null = null;
    let reviewerInvoked = false;
    let channelFailure: string | null = null;
    try {
      const res = await this.caller.call({
        profile: reviewerProfile,
        system: `${system}\n\n${REVIEW_SYSTEM_EXTRA}`,
        user: `Review the deliverables above against every acceptance criterion. Original objective: ${plan.objective}`,
        tools: [],
        requestedModel: this.requestedModelFor(reviewerProfile),
        maxToolCalls: 0,
        // The reviewer joins the mission's CLI conversation so it sees the same
        // context the specialists had; its turn stays inside the same budget.
        ...(this.missionSession ? { session: this.missionSession, turn_token_budget: AGENT_PRO_TURN_TOKEN_BUDGET } : {}),
      });
      this.usage.prompt_tokens += res.usage.prompt_tokens;
      this.usage.completion_tokens += res.usage.completion_tokens;
      this.countInvocation(res.usage, res.content.length);
      reviewerInvoked = true;

      review = this.parseReview(res.content);
      if (!this.isActionableReview(review)) {
        // One bounded retry demanding JSON-only output; prose-only reviews stay
        // unverified rather than being silently approved.
        const retry = await this.caller.call({
          profile: reviewerProfile,
          system: `${system}\n\n${REVIEW_SYSTEM_EXTRA}`,
          user: `Your previous reply was not the required JSON verdict object. Respond AGAIN with ONLY the JSON object {"verdict":..., "reasons":[...], "corrections":[...]} — no prose, no markdown.`,
          tools: [],
          requestedModel: this.requestedModelFor(reviewerProfile),
          maxToolCalls: 0,
          ...(this.missionSession ? { session: this.missionSession, turn_token_budget: AGENT_PRO_TURN_TOKEN_BUDGET } : {}),
        });
        this.usage.prompt_tokens += retry.usage.prompt_tokens;
        this.usage.completion_tokens += retry.usage.completion_tokens;
        this.countInvocation(retry.usage, retry.content.length);
        review = this.parseReview(retry.content);
      }
    } catch (err) {
      // A reviewer channel/protocol failure stays unverified — it must not
      // crash the whole run (same contract as the HTTP model path).
      if (!(err instanceof SpecialistCallError)) throw err;
      channelFailure = err.message;
    }
    if (!this.isActionableReview(review)) {
      // Distinct incomplete causes, never a silent approval: the channel never
      // produced a judgement at all (failure before/without a valid object),
      // phrased from what actually happened — not "a rejection".
      review = {
        verdict: 'incomplete',
        reasons: [
          channelFailure
            ? `Reviewer was ${reviewerInvoked ? 'dispatched but the channel failed before a valid verdict' : 'never invoked'} (channel/protocol failure): ${channelFailure}`
            : `Reviewer was invoked but did not produce a valid review verdict (empty, malformed, or conversational output); treated as unverified`,
        ],
        corrections: [],
        reviewer_invoked: reviewerInvoked,
        review_received: false,
      };
    } else {
      review = { ...review, reviewer_invoked: true, review_received: true };
    }
    memory.setReview(review);
    emit(bus.next('review_completed', { verdict: review.verdict, reasons: review.reasons, corrections: review.corrections, reviewer_invoked: review.reviewer_invoked ?? false, review_received: review.review_received ?? false }));
    return review;
  }

  private parseReview(content: string): ReviewOutcome | null {
    // The CLI transcript can wrap the verdict object in prose or UI noise, so
    // scan every {...} candidate — but only a valid verdict JSON is accepted;
    // prose-only reviews still return null (unverified).
    for (let start = content.indexOf('{'); start !== -1; start = content.indexOf('{', start + 1)) {
      for (let end = content.lastIndexOf('}'); end > start; end = content.lastIndexOf('}', end - 1)) {
        let raw: Record<string, unknown>;
        try {
          raw = JSON.parse(content.slice(start, end + 1)) as Record<string, unknown>;
        } catch {
          continue;
        }
        const review = this.reviewFromObject(raw);
        if (review) return review;
      }
    }
    return null;
  }

  /**
   * The verdict as the model stated it. Two measured shapes reach this point:
   * the CLI's own envelope (`{"final": {...}}`, or `{"final": "…json…"}`) and a
   * verdict word outside our vocabulary ("pass", "fail"). Both carry a real
   * judgement, so they are read as one instead of being discarded as noise.
   */
  private reviewFromObject(raw: Record<string, unknown>): ReviewOutcome | null {
    if ('final' in raw && typeof raw.verdict !== 'string') {
      const inner = raw.final;
      if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
        return this.reviewFromObject(inner as Record<string, unknown>);
      }
      if (typeof inner === 'string') {
        try {
          const parsed = JSON.parse(inner) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return this.reviewFromObject(parsed as Record<string, unknown>);
          }
        } catch {
          return null;
        }
      }
    }
    if (typeof raw.verdict !== 'string') return null;
    const verdict = REVIEW_VERDICT_SYNONYMS[raw.verdict.trim().toLowerCase()];
    if (!verdict) return null;
    const reasons = Array.isArray(raw.reasons)
      ? raw.reasons.filter((r): r is string => typeof r === 'string')
      : typeof raw.reason === 'string' && raw.reason.trim()
        ? [raw.reason]
        : [];
    const corrections = Array.isArray(raw.corrections)
      ? (raw.corrections as unknown[])
          .filter((c): c is Record<string, unknown> => typeof c === 'object' && c !== null)
          .map((c) => ({ task_id: String(c.task_id ?? ''), feedback: String(c.feedback ?? '') }))
          .filter((c) => c.task_id && c.feedback)
      : [];
    return { verdict, reasons, corrections };
  }

  /**
   * A rejection that names no reason is not a verdict: it cannot be acted on,
   * shown to the user, or repaired, so it is treated like unreadable output
   * (bounded retry, then unverified) instead of failing the mission with a
   * dangling "failed —".
   */
  private isActionableReview(review: ReviewOutcome | null): review is ReviewOutcome {
    if (!review) return false;
    if (review.verdict === 'approved' || review.verdict === 'incomplete' || review.verdict === 'requires_user_input') return true;
    return review.reasons.length > 0 || review.corrections.length > 0;
  }

  /** Re-run only the corrected tasks, with reviewer feedback injected. */
  private async applyCorrections(
    bus: EventBus,
    emit: (ev: AgentEvent) => void,
    plan: ExecutionPlan,
    memory: SharedMemory,
    results: TaskResult[],
    review: ReviewOutcome,
  ): Promise<boolean> {
    const targets = review.corrections
      .map((c) => plan.tasks.find((t) => t.task_id === c.task_id))
      .filter((t): t is PlannedTask => Boolean(t))
      // A blocked task cannot be "corrected": its tools do not exist, so a
      // correction cycle could only end in simulated work.
      .filter((t) => results.find((r) => r.task_id === t.task_id)?.execution_status !== 'not_executed_missing_tools');
    if (!targets.length) return false;
    for (const t of targets) {
      const profile = this.registry.get(t.agent_id);
      const feedback = review.corrections.find((c) => c.task_id === t.task_id)!.feedback;
      const prev = results.find((r) => r.task_id === t.task_id);
      const sharedContext = `CORRECTION REQUEST (cycle): ${feedback}\nPrevious deliverable (rejected):\n${prev?.content?.slice(0, 800) ?? '(none)'}`;
      const authorized = listTools().filter((tool) => profile.allowed_tools.includes(tool.id));
      const { system } = assemblePrompt({
        profile,
        task: t,
        plan: null,
        sharedContext,
        authorizedTools: authorized.map((tool) => tool.id),
        customPrompt: null,
      });
      const user = `${assembleUserMessage(t, null)}\n\nAddress the reviewer's correction precisely: ${feedback}`;
      emit(bus.next('correction_applied', { task_id: t.task_id, agent_id: t.agent_id, feedback }, { task_id: t.task_id, agent_id: t.agent_id }));
      try {
        const res = await this.caller.call({
          profile,
          system,
          user,
          tools: authorized,
          requestedModel: this.requestedModelFor(profile),
          maxToolCalls: profile.execution_limits.max_tool_calls,
          requiredTools: t.required_tools ?? [],
          // A correction-cycle request must carry the same run/mission identity
          // as a first-attempt one, or the stored request row is orphaned and
          // the chat cannot reattach the card to this run after a reload.
          connect_context: {
            task_id: t.task_id,
            ...(teamIdForSpecialist(t.agent_id) ? { team_id: teamIdForSpecialist(t.agent_id)! } : {}),
            ...(this.currentRunId ? { run_id: this.currentRunId, execution_id: this.currentRunId } : {}),
            ...(this.mission?.mission_id ? { mission_id: this.mission.mission_id } : {}),
          },
          // A correction stays inside the mission's own CLI conversation and
          // turn budget, so its context matches the first attempt's.
          ...(this.missionSession ? { session: this.missionSession, turn_token_budget: AGENT_PRO_TURN_TOKEN_BUDGET } : {}),
        });
        if (this.missionSession && res.cli_session_id && this.recorder) {
          this.missionSession = { ...this.missionSession, id: res.cli_session_id };
          this.recorder.writes.push(
            this.recorder.store.saveCliSessionId(this.recorder.mission_id, res.cli_session_id).catch(() => undefined),
          );
        }
        this.usage.prompt_tokens += res.usage.prompt_tokens;
        this.usage.completion_tokens += res.usage.completion_tokens;
        this.countInvocation(res.usage, res.content.length);
        // A correction can be the first place the agent asks for a connector
        // (the reviewer told it to request one). That request must park the
        // run exactly like one made in the first attempt: same card, same
        // waiting state, same resume run id — never a completed task.
        const pendingConnections = connectionRequestsFromToolEvents(res.tool_events);
        if (pendingConnections.length > 0) {
          const corrected = results.find((r) => r.task_id === t.task_id)!;
          corrected.content = `Waiting for the user to connect ${pendingConnections.map((r) => r.connector_label || r.connector_id).join(', ')}.`;
          corrected.status = 'blocked';
          corrected.error = `connection_required: ${pendingConnections.map((r) => r.id).join(',')}`;
          corrected.execution_status = 'not_executed_connection_required';
          corrected.connection_requests = pendingConnections;
          memory.setTaskStatus(t.task_id, 'blocked', t.agent_id);
          this.lastSupervisor?.awaitingConnection(pendingConnections);
          emit(
            bus.next(
              'connection_required',
              {
                task_id: t.task_id,
                agent_id: t.agent_id,
                mission_id: this.lastSupervisor?.mission_id ?? null,
                run_id: this.currentRunId,
                resume_run_id: this.currentRunId,
                status: 'pending',
                requests: pendingConnections,
              },
              { task_id: t.task_id, agent_id: t.agent_id },
            ),
          );
          return false;
        }
        if (!res.content.trim()) throw new Error('correction returned no content');
        const corrected = results.find((r) => r.task_id === t.task_id)!;
        corrected.content = res.content;
        corrected.status = 'completed';
        // Correction tool executions are part of the run's real event stream and
        // the task's evidence level is re-classified from them, never assumed.
        for (const te of res.tool_events) {
          emit(bus.next(te.type, { ...te.data, tool_events: undefined, reemitted: true }, { task_id: t.task_id, agent_id: t.agent_id }));
        }
        corrected.execution_status = res.tool_events.length
          ? (classifyExecutionEvidence(res.tool_events) === 'executed_and_verified' || corrected.execution_status === 'executed_and_verified'
            ? 'executed_and_verified'
            : 'executed')
          : corrected.execution_status;
        memory.addFinding({ task_id: t.task_id, agent_id: t.agent_id, summary: res.content.slice(0, 600), kind: 'verified', evidence: 'corrected deliverable' });
        memory.setTaskStatus(t.task_id, 'completed', t.agent_id);
      } catch (err) {
        results.find((r) => r.task_id === t.task_id)!.status = 'failed';
        results.find((r) => r.task_id === t.task_id)!.error = err instanceof Error ? err.message : String(err);
        memory.setTaskStatus(t.task_id, 'failed', t.agent_id);
        return false;
      }
    }
    return true;
  }

  // ---- Synthesis ----

  private async synthesize(
    bus: EventBus,
    emit: (ev: AgentEvent) => void,
    plan: ExecutionPlan,
    memory: SharedMemory,
    results: TaskResult[],
    review: ReviewOutcome | null,
  ): Promise<string> {
    const synthAgent: AgentId = plan.synthesis_agent;
    const profile = this.registry.has(synthAgent as AgentId) ? this.registry.get(synthAgent as AgentId) : this.registry.get('project_manager');
    const snapshot = memory.snapshot();
    const digest = results
      .map((r) => `${r.agent_id} (${r.task_id}, ${r.status}): ${r.content?.slice(0, 800) ?? r.error ?? '(no content)'}`)
      .join('\n');
    const { system } = assemblePrompt({
      profile,
      task: null,
      plan,
      sharedContext: memory.renderView(memory.view({ agent_id: profile.id as never, include_findings: false })),
      authorizedTools: ['llm'],
      customPrompt: null,
    });
    emit(bus.next('agent_started', { agent_id: profile.id, agent_name: profile.name, phase: 'synthesis' }, { agent_id: profile.id }));
    const res = await this.caller.call({
      profile,
      system,
      user: `Original objective: ${plan.objective}\n\nSpecialist deliverables:\n${digest}\n\nReview verdict: ${review?.verdict ?? 'approved'} (${review?.reasons.join('; ') ?? 'no issues'})\nAssumptions to disclose: ${snapshot.assumptions.join('; ') || 'none'}\n\nWrite the final answer to the user. Cover what was delivered, what could not be delivered, and remaining assumptions. Base every claim on the deliverables above; never invent results.`,
      tools: [],
      requestedModel: this.requestedModelFor(profile),
      maxToolCalls: 0,
      // The final answer is written inside the mission's own conversation too.
      ...(this.missionSession ? { session: this.missionSession, turn_token_budget: AGENT_PRO_TURN_TOKEN_BUDGET } : {}),
    });
    this.usage.prompt_tokens += res.usage.prompt_tokens;
    this.usage.completion_tokens += res.usage.completion_tokens;
    this.countInvocation(res.usage, res.content.length);
    emit(bus.next('agent_completed', { agent_id: profile.id, status: 'completed', phase: 'synthesis' }, { agent_id: profile.id }));
    return res.content;
  }
}

// Re-export for API layer convenience.
export type { CapabilityDescriptor };
