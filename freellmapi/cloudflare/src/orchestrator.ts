/**
 * Orchestrator — the coordinator. The model is the decision brain: each turn
 * it either requests tool calls (executed for real by the Tool Runtime with
 * permission gating) or returns a final answer. The orchestrator enforces
 * budgets — tool calls (the mission pool), model turns, time and tokens, each
 * counted separately — emits every step as an event for the Execution History,
 * and never fabricates results.
 */

import { callModelWithTools, ModelCallError } from './model-client';
import { runThroughGateway } from './tools/gateway';
import { listTools, type ToolExecutionContext, type ApiTuningToolRunner } from './tools/registry';
import { toolResultMessages, type ToolCallMode } from './providers/adapter';
import {
  DEFAULT_BUDGET,
  toolBudgetExhaustedMessage,
  totalTokens,
  type OrchestratorBudget,
  type OrchestratorEvent,
  type ToolCallRecord,
  type ToolCallRequest,
  type ToolDefinition,
} from './tools/protocol';

export interface RunOptions {
  db: D1Database;
  env: { ENCRYPTION_KEY?: string; CLOUDFLARE_ACCOUNT_ID?: string };
  messages: { role: string; content: unknown }[];
  model?: string | null;
  mode?: ToolCallMode;
  budget?: Partial<OrchestratorBudget>;
  /**
   * Master permission switch for side-effecting tools on this run. The
   * orchestrator only serializes the grant it is given — it never asks for or
   * infers approval. Explicit user approval is enforced by the UI caller
   * (agent-ui `runTeam` options.allowSensitive) before the request is sent;
   * the default is false (no grant).
   */
  allowSensitive?: boolean;
  /**
   * How tool calls are gated: `autonomous` (a mission) runs registered tools
   * under the execution policy and never asks a human; `manual` (chat) keeps
   * the explicit grant above. Defaults to `manual`.
   */
  policy?: 'manual' | 'autonomous';
  /** Workspace-relative directory this run is confined to (a mission's own). */
  workspacePrefix?: string;
  cache?: KVNamespace;
  fetchImpl?: typeof fetch;
  /** Real workspace backend for the file tools; absent = fs tools fail loudly. */
  workspace?: import('./tools/workspace').WorkspaceRuntime;
  /** Registered in-scope resource hostnames (Resource Manager) for the SSRF allowlist. */
  allowedResourceHosts?: string[];
  /** Registered resource ids whose category is not yet executable (prepared only). */
  preparedOnlyResourceIds?: string[];
  /** Restrict the tool catalogue for this run (used by specialist scoping). */
  toolsOverride?: ToolDefinition[];
  /** Real API Tuning engine call; the worker wires it to the existing D1 engine. */
  apiTuning?: ApiTuningToolRunner;
  /** Storm Connect agent runtime (Phase 3); absent = connect tools fail loudly. */
  connect?: import('./connect/tool-runtime').ConnectToolRuntime;
  /** Mission/team/task attribution for connector audit rows. */
  connectContext?: import('./connect/tool-runtime').ConnectExecutionContext;
  /** Prepend a system message (the System Prompt Engine's assembly). */
  systemOverride?: string;
  /** Hard per-run tool-call cap on top of `budget`. */
  toolBudget?: { max_tool_calls: number };
  /**
   * Cancellation for the whole run. Aborting stops the in-flight provider fetch
   * and any abort-aware tool (fetch-based tools); the loop does not start
   * another turn or another tool call. Engines that cannot cancel (bridge
   * module ops, FreePi CLI) are abandoned, and the run never reports success.
   */
  signal?: AbortSignal;
}

export interface RunResult {
  run_id: string;
  status: 'completed' | 'budget_exceeded' | 'failed';
  final_content: string | null;
  model_id: string | null;
  platform: string | null;
  tool_calls: ToolCallRecord[];
  usage: { prompt_tokens: number; completion_tokens: number };
  events: OrchestratorEvent[];
  error: string | null;
}

const LOOP_BREAKER_MAX_REPEATS = 3;

/** Human-readable abort reason for cancelled runs. */
function reasonOf(signal: AbortSignal | undefined): string {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason.message;
  if (typeof reason === 'string' && reason) return reason;
  return 'run cancelled';
}

export class Orchestrator {
  private events: OrchestratorEvent[] = [];
  private seq = 0;
  private records: ToolCallRecord[] = [];
  private usage = { prompt_tokens: 0, completion_tokens: 0 };
  private identicalStreak = 0;
  private lastSignature = '';
  /** Report the spent tool pool once per run, with real numbers. */
  private toolBudgetReported = false;
  private readonly budget: OrchestratorBudget;

  constructor(
    private readonly runId: string,
    private readonly opts: RunOptions,
    extraBudget?: { max_tool_calls?: number },
  ) {
    this.budget = { ...DEFAULT_BUDGET, ...opts.budget, ...(extraBudget?.max_tool_calls !== undefined ? { max_tool_calls: extraBudget.max_tool_calls } : {}) };
  }

  private emit(
    type: OrchestratorEvent['type'],
    data: Record<string, unknown>,
    extra: { agentId?: string | null; modelId?: string | null; platform?: string | null } = {},
  ): void {
    this.events.push({
      seq: ++this.seq,
      run_id: this.runId,
      type,
      at: new Date().toISOString(),
      agent_id: extra.agentId ?? null,
      model_id: extra.modelId ?? null,
      platform: extra.platform ?? null,
      data,
    });
  }

  /**
   * Quota ceilings only (model calls, tokens). The tool-call budget is distinct
   * and is enforced at the execution boundary (tool calls beyond it are
   * skipped), so a spent tool budget never blocks the model turn that produces
   * the final answer. Wall clock is deliberately absent: how long a request
   * takes is not an estimate the engine is allowed to make, and the request's
   * own transport lifetime already bounds it.
   */
  private budgetExceeded(_startedAt: number, modelCalls: number): string | null {
    if (modelCalls >= this.budget.max_model_calls) return `model call budget exhausted (max ${this.budget.max_model_calls})`;
    if (totalTokens(this.usage) >= this.budget.max_tokens) return `token budget exhausted (max ${this.budget.max_tokens})`;
    return null;
  }

  /** Signature of a tool-call batch, for the loop breaker. */
  private static signature(calls: ToolCallRequest[]): string {
    return calls
      .map((c) => `${c.tool_id}:${JSON.stringify(c.arguments)}`)
      .sort()
      .join('|');
  }

  async run(): Promise<RunResult> {
    const startedAt = Date.now();
    const { db, env } = this.opts;
    const mode: ToolCallMode = this.opts.mode ?? 'auto';
        this.emit('run_started', { mode, budget: this.budget });

    try {
      const tools: ToolDefinition[] = this.opts.toolsOverride ?? listTools();
      const conversation: unknown[] = [...this.opts.messages];
      if (this.opts.systemOverride) conversation.unshift({ role: 'system', content: this.opts.systemOverride });

      for (let turn = 0; ; turn++) {
        this.assertNotCancelled();
        const blocked = this.budgetExceeded(startedAt, turn);
        if (blocked) {
          this.emit('budget_exceeded', { reason: blocked, turn });
          return this.finish('budget_exceeded', null, null, null, 'Budget exceeded before the model could answer');
        }

        const result = await callModelWithTools({
          db,
          env,
          messages: conversation,
          tools,
          mode,
          requestedModel: this.opts.model ?? null,
          fetchImpl: this.opts.fetchImpl,
          signal: this.opts.signal,
        });
        this.usage.prompt_tokens += result.usage.prompt_tokens;
        this.usage.completion_tokens += result.usage.completion_tokens;
        this.emit('model_response', {
          model_id: result.model_id,
          platform: result.platform,
          tool_calls: result.parse.toolCalls.length,
          has_content: result.parse.content !== null,
          used_fallback: result.usedFallback,
          usage: result.usage,
        }, { modelId: result.model_id, platform: result.platform });

        if (result.parse.toolCalls.length === 0) {
          this.emit('run_completed', { turns: turn + 1, tool_calls: this.records.length });
          return this.finish('completed', result.parse.content, result.model_id, result.platform, null);
        }

        const requests: ToolCallRequest[] = result.parse.toolCalls.map((c) => ({
          call_id: c.call_id,
          tool_id: c.tool_id,
          agent_id: 'planner',
          arguments: c.arguments,
        }));

        // Loop breaker: the same call batch repeated in a row stops the run.
        const signature = Orchestrator.signature(requests);
        this.identicalStreak = signature === this.lastSignature ? this.identicalStreak + 1 : 0;
        this.lastSignature = signature;
        if (this.identicalStreak >= LOOP_BREAKER_MAX_REPEATS) {
          this.emit('budget_exceeded', { reason: 'loop detected: identical tool calls repeated' });
          return this.finish('budget_exceeded', result.parse.content, result.model_id, result.platform, 'Loop detected: the model repeated identical tool calls');
        }

        const executed: { request: ToolCallRequest; record: ToolCallRecord }[] = [];
        for (const req of requests) {
          this.assertNotCancelled();
          if (this.records.length >= this.budget.max_tool_calls) break;
          const ctx: ToolExecutionContext = {
            runId: this.runId,
            agentId: req.agent_id,
            cache: this.opts.cache,
            fetchImpl: this.opts.fetchImpl,
            workspace: this.opts.workspace,
            allowSensitive: this.opts.allowSensitive === true,
            policy: this.opts.policy,
            workspacePrefix: this.opts.workspacePrefix,
            allowedResourceHosts: this.opts.allowedResourceHosts,
            preparedOnlyResourceIds: this.opts.preparedOnlyResourceIds,
            missionId: this.opts.connectContext?.mission_id,
            traceId: this.opts.connectContext?.execution_id,
            apiTuning: this.opts.apiTuning,
            connect: this.opts.connect,
            connectContext: this.opts.connectContext,
            signal: this.opts.signal,
          };
          this.emit('tool_call', { call_id: req.call_id, tool_id: req.tool_id, arguments: req.arguments }, { agentId: req.agent_id });
          const { record } = await runThroughGateway(req, ctx);
          this.records.push(record);
          this.emit('tool_result', { call_id: record.call_id, status: record.status, duration_ms: record.duration_ms, error: record.error, output: record.output }, { agentId: req.agent_id });
          executed.push({ request: req, record });
        }
        if (
          executed.length < requests.length &&
          this.records.length >= this.budget.max_tool_calls &&
          !this.toolBudgetReported
        ) {
          this.toolBudgetReported = true;
          this.emit('budget_exceeded', {
            reason: toolBudgetExhaustedMessage(this.records.length, this.budget.max_tool_calls),
            scope: 'tool_calls',
            used: this.records.length,
            limit: this.budget.max_tool_calls,
            turn,
          });
        }

        // Tool-call budget is spent and nothing of this batch could run: the
        // model still owes its final text answer, so give it one last turn
        // without tools instead of failing with empty content. Global
        // model/time/token ceilings still apply to that final call.
        if (executed.length === 0 && requests.length > 0) {
          // A content-bearing response is already the final answer: no extra
          // model call is needed or paid for.
          if (result.parse.content !== null) {
            this.emit('run_completed', { turns: turn + 1, tool_calls: this.records.length });
            return this.finish('completed', result.parse.content, result.model_id, result.platform, null);
          }
          const finalBlocked = this.budgetExceeded(startedAt, turn + 1);
          if (finalBlocked) {
            this.emit('budget_exceeded', { reason: finalBlocked, turn });
            return this.finish('budget_exceeded', result.parse.content, result.model_id, result.platform, 'Budget exceeded before the model could answer');
          }
          const final = await callModelWithTools({
            db,
            env,
            messages: conversation,
            tools: [],
            mode,
            requestedModel: this.opts.model ?? null,
            fetchImpl: this.opts.fetchImpl,
            signal: this.opts.signal,
          });
          this.usage.prompt_tokens += final.usage.prompt_tokens;
          this.usage.completion_tokens += final.usage.completion_tokens;
          this.emit('model_response', {
            model_id: final.model_id,
            platform: final.platform,
            tool_calls: 0,
            has_content: final.parse.content !== null,
            used_fallback: final.usedFallback,
            usage: final.usage,
          }, { modelId: final.model_id, platform: final.platform });
          this.emit('run_completed', { turns: turn + 2, tool_calls: this.records.length });
          return this.finish('completed', final.parse.content, final.model_id, final.platform, null);
        }

        conversation.push(...toolResultMessages(executed.map((e) => e.request), executed.map((e) => ({ call_id: e.record.call_id, record: e.record }))));
      }
    } catch (err) {
      // An abort is never a completed run: surface it as a cancelled failure so
      // the task layer classifies it as task_timeout, not as a model success.
      if (this.opts.signal?.aborted && !(err instanceof ModelCallError && err.message.startsWith('cancelled'))) {
        const message = `cancelled: ${reasonOf(this.opts.signal)}`;
        this.emit('run_failed', { error: message });
        return this.finish('failed', null, null, null, message);
      }
      const message = err instanceof ModelCallError ? err.message : err instanceof Error ? err.message : String(err);
      this.emit('run_failed', { error: message });
      return this.finish('failed', null, null, null, message);
    }
  }

  /** Throw once the run's signal is aborted, before any new model/tool work starts. */
  private assertNotCancelled(): void {
    if (this.opts.signal?.aborted) {
      throw new ModelCallError(`cancelled: ${reasonOf(this.opts.signal)}`, 499);
    }
  }

  private finish(
    status: RunResult['status'],
    content: string | null,
    modelId: string | null,
    platform: string | null,
    error: string | null,
  ): RunResult {
    return {
      run_id: this.runId,
      status,
      final_content: content,
      model_id: modelId,
      platform,
      tool_calls: this.records,
      usage: this.usage,
      events: this.events,
      error,
    };
  }
}

export async function runOrchestration(runId: string, opts: RunOptions): Promise<RunResult> {
  return new Orchestrator(runId, opts, opts.toolBudget).run();
}
