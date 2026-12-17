/**
 * FreepiSpecialistCaller — routes a specialist's turn through the FreePi CLI
 * bridge instead of an HTTP model, then joins the real Tool Runtime loop.
 *
 * Protocol (documented honestly: the CLI has no native tool-calling API, so
 * the contract is prompt-level JSON):
 *   {"tool":"<tool_id>","arguments":{...},"call_id":"<id>"}
 *   {"final":"<answer>"}
 * The CLI reply is parsed strictly: prose, invalid JSON and non-whitelisted
 * tools are rejected — except that a repeated call_id is re-correlated under a
 * fresh id instead of failing the attempt, and a prose "final" that skipped a
 * required tool gets one corrective turn. A valid JSON object in another shape
 * (e.g. a bare {"verdict":...}) is never executed — it is returned verbatim as
 * the final answer content. Tool execution goes only through executeToolCall
 * (permission gate, scoping, timeout) — never parsed-and-run locally here.
 *
 * Failure kinds are distinct: a tool result with status "error" is fed back to
 * the model (not thrown); the turn cap raises empty_response; a tool call after
 * the budget's closing turn returns a factual summary of what ran, so the
 * orchestrator's required-tool gate — not a budget error — decides completion.
 */
import type { OrchestratorEvent, ToolCallRequest, ToolDefinition } from '../tools/protocol';
import { MISSION_TOOL_CALL_BUDGET, toolBudgetExhaustedMessage } from '../tools/protocol';
import { runThroughGateway } from '../tools/gateway';
import { runFreepiViaBridge, FreepiBridgeError } from '../providers/freepi-bridge';
import { recoverNativeToolCalls, nativeCallTranscriptLines } from './native-tools';
import type { SpecialistCallResult, SpecialistCaller, SpecialistFailureKind } from './team-orchestrator';
import { SpecialistCallError } from './team-orchestrator';
import { AGENT_PRO_TURN_TOKEN_BUDGET, exceedsTurnBudget, turnOutputTokens, turnTokenUsage } from './turn-budget';
import type { SpecialistProfile } from './personas';
import type { PlannerModelCaller } from './planner';
import { freepiCliModelId } from '../chat';
import type { MeshNodeModel } from '../neuromesh/mesh-collaboration';

/**
 * Runaway-loop breaker for a model that never stops asking. This is NOT the
 * tool budget: the budget is `opts.maxToolCalls` (the caller's share of the
 * Mission pool) and a healthy call spends one turn per tool call plus one
 * closing turn. The breaker is derived to sit above any supported budget, so
 * it can never pre-empt it — it only stops a turn loop that makes no progress.
 */
const MAX_TURNS = MISSION_TOOL_CALL_BUDGET + 16;
/** Last turn after the tool budget is spent: summarize, never call again. */
const CLOSING_TURN = 'Tool budget for this task is spent. Do not call any more tools. Reply with {"final":"..."} summarizing what you actually executed and its results.';
/** Per-request transport bound for one bridge forward. This is a request
 *  lifetime (a fetch must not hang forever), never a task budget: a turn that
 *  hits it is a recoverable provider error and the retry path re-issues it. */
const PER_TURN_TIMEOUT_MS = 240_000;

/** Per-request bridge transport bound. Bounded and configurable so a fetch
 *  cannot hang forever; it is a request lifetime, never a task budget, and a
 *  turn that hits it is a recoverable provider error (the retry re-issues it).
 *  The session is serialized, so this bound also covers waiting behind a turn
 *  the CLI is still finishing: 240s default leaves room for one long turn.
 *  Set FREEPI_PER_TURN_TIMEOUT_MS (5s–300s; default 240s). */
export function perTurnTimeoutMs(env: Record<string, unknown> | undefined | null): number {
  const raw = Number(env?.['FREEPI_PER_TURN_TIMEOUT_MS']);
  if (!Number.isFinite(raw) || raw <= 0) return PER_TURN_TIMEOUT_MS;
  return Math.min(Math.max(raw, 5_000), 300_000);
}

function freepiProtocolInstruction(tools: ToolDefinition[], requiredTools: string[] = []): string {
  const catalog = tools
    .map((t) => `  - id: ${t.id}\n    description: ${t.description}\n    args: ${Object.keys(t.parameters ?? {}).join(', ') || 'none'}`)
    .join('\n');
  const mandatory = requiredTools.filter((id) => tools.some((t) => t.id === id));
  const readBack = tools.some((t) => t.id === 'read_file') && mandatory.some((id) => id === 'write_file' || id === 'edit_file');
  const readBackRule = readBack
    ? `\nVERIFICATION: after a successful write_file/edit_file, execute read_file on the written path to confirm the artifact on disk before replying {"final":...}. A write without a read-back is reported as executed, not verified.`
    : '';
  const mandatoryRule = mandatory.length
    ? `\nMANDATORY: this task requires you to actually execute ${mandatory.map((t) => `"${t}"`).join(', ')} via tool calls first. Do NOT reply with {"final":...} until those tools have run and you have seen their TOOL RESULT. Planning in prose is not a deliverable.`
    : '';
  return `You can use tools by replying with EXACTLY ONE JSON object and nothing else.

To use a tool:
{"tool":"<tool_id>","arguments":{...},"call_id":"<unique id you choose>"}

To give the final answer:
{"final":"<your answer>"}

Available tools:
${catalog || '  (none — you must reply with {"final":...})'}

Rules:
- Output the JSON object raw. No markdown, no code fences, no prose before or after.
- Only tools from the list above are allowed; any other tool id is rejected.
- This list is the complete catalog. There is no hidden tool index: never write a "tool_search result" or any tool result you did not receive as a TOOL RESULT. If you need to look something up, call the tool_search tool (when listed) and report only the TOOL RESULT it returns.
- After you receive a TOOL RESULT, continue the task or reply with {"final":...}.${mandatoryRule}${readBackRule}`;
}

interface FreepiTurn {
  kind: 'tool_call';
  tool: string;
  callId: string;
  args: Record<string, unknown>;
}

function parseFreepiReply(raw: string): { final: string } | FreepiTurn {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) {
    // Plain prose (no JSON object at all) cannot name a tool, so nothing can
    // be executed from it — treat it as the final answer verbatim.
    return { final: raw };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    // The reply mixed prose with brace fragments; it cannot name a tool, so
    // nothing can be executed from it — return it verbatim as the final.
    return { final: raw };
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new SpecialistCallError('malformed_output', 'free-pi CLI protocol reply is not an object');
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.final === 'string' && obj.final.trim().length > 0) return { final: obj.final };
  if (typeof obj.tool === 'string' && obj.tool.length > 0) {
    // A missing or malformed call_id is the model's protocol slip, not a
    // security boundary: synthesize a unique one so the tool still executes
    // and correlates, instead of failing the whole task as schema_error.
    const rawId = typeof obj.call_id === 'string' ? obj.call_id : '';
    const callId = /^[a-z0-9_-]{1,64}$/i.test(rawId)
      ? rawId
      : `${obj.tool}-${crypto.randomUUID().slice(0, 8)}`;
    if (typeof obj.arguments !== 'object' || obj.arguments === null || Array.isArray(obj.arguments)) {
      throw new SpecialistCallError('schema_error', `tool_call '${obj.tool}' has no valid arguments object`);
    }
    return { kind: 'tool_call', tool: obj.tool, callId, args: obj.arguments as Record<string, unknown> };
  }
  // A valid JSON object in another shape (e.g. a bare {"verdict":...}) is
  // treated as the final answer, verbatim — it names no tool, so nothing can
  // be executed from it.
  return { final: raw.slice(start, end + 1) };
}

/** Context across one specialist call's turns: first measured prompt, the last
 *  one, and the peak. Null fields stay null — an unmeasured channel never
 *  reports a fabricated zero. */
function contextReport(start: number | null, last: number | null, peak: number | null) {
  return { start_tokens: start, last_tokens: last, peak_tokens: peak };
}

/** One specialist execution turn through the FreePi CLI + the real tool runtime. */
export class FreepiSpecialistCaller implements SpecialistCaller {
  constructor(
    private readonly env: { FREEPI_BRIDGE_HUB?: DurableObjectNamespace; FREEPI_BRIDGE_TOKEN?: string },
    private readonly ctx: { allowSensitive: boolean; approvedTools?: readonly string[]; /** `autonomous` (mission) executes tools under the execution policy, never a human grant. */ policy?: 'manual' | 'autonomous'; /** Workspace-relative directory the mission owns. */ workspacePrefix?: string; cache?: KVNamespace; fetchImpl?: typeof fetch; workspace?: import('../tools/workspace').WorkspaceRuntime; allowedResourceHosts?: string[]; preparedOnlyResourceIds?: string[]; connect?: import('../connect/tool-runtime').ConnectToolRuntime; connectContext?: import('../connect/tool-runtime').ConnectExecutionContext; /** Real D1/provider access for the API Tuning engine; absent stays a loud refusal. */ apiTuning?: import('../tools/registry').ApiTuningToolRunner; /** Mission/trace correlation stamped on engine evidence. */ missionId?: string; traceId?: string; /** CLI model id the mission was started with; null keeps the session model. */ cliModel?: string | null },
  ) {}

  async call(opts: {
    profile: SpecialistProfile;
    system: string;
    user: string;
    tools: ToolDefinition[];
    requestedModel: string | null;
    maxToolCalls: number;
    /** Tools this task must actually execute; a prose-only "final" is rejected. */
    requiredTools?: string[];
    /**
     * Task time-limit signal. The in-flight free-pi CLI turn runs inside the
     * bridge and cannot be aborted from here (the hub only cancels queued
     * work), so an abort stops this loop, skips further tool calls and never
     * returns a success; the CLI turn finishes on its own bridge deadline.
     */
    signal?: AbortSignal;
    /**
     * Per-request transport bound only (`FREEPI_PER_TURN_TIMEOUT_MS`). There is
     * no attempt slice: a task is not stopped by a clock, and a request that
     * expires is a recoverable provider error the retry path re-issues.
     */
    timeoutMs?: number;
    /** Mission/team/task attribution for connector audit rows. */
    connect_context?: import('../connect/tool-runtime').ConnectExecutionContext;
    /**
     * CLI conversation scope: one conversation per mission key, resumed by id.
     * Absent callers (Agent Lite's HTTP path never reaches this class) keep the
     * legacy shared CLI session.
     */
    session?: { key: string; id: string | null };
    /**
     * Hard per-turn token ceiling, measured from the bridge's own usage report.
     * Defaults to the single Agent Pro configuration value.
     */
    turn_token_budget?: number;
    /** Real per-turn progress; absent callers report nothing. */
    onProgress?: (progress: import('./team-orchestrator.js').SpecialistProgress) => void;
  }): Promise<SpecialistCallResult> {
    const allowed = new Set(opts.tools.map((t) => t.id));
    const maxTurns = Math.max(1, opts.maxToolCalls) + 1;
    const executed = new Set<string>();
    const executedTools = new Set<string>();
    const toolEvents: OrchestratorEvent[] = [];
    const transcript: string[] = [
      `SYSTEM:\n${opts.system}\n\nTASK:\n${opts.user}\n\n${freepiProtocolInstruction(opts.tools, opts.requiredTools ?? [])}`,
    ];
    let usage = { prompt_tokens: 0, completion_tokens: 0 };
    let platform: string | null = null;
    /** The model the bridge reported actually running; null until a turn says. */
    let actualModel: string | null = null;
    let correction: string | null = null;
    let closingAsked = false;
    // Context accounting (Stage 6.1). Measured from the bridge's own turn
    // report; nothing is guessed when the bridge cannot measure.
    let contextStart: number | null = null;
    let contextLast: number | null = null;
    let contextPeak: number | null = null;
    let lastFinal: string | null = null;
    let lastFinalToolCount = 0;
    let repeatWithoutProgress = 0;
    // Mission-scoped CLI conversation: the id the bridge reports is the one a
    // later resume reconnects to (persisted by the orchestrator).
    let cliSessionId: string | null = opts.session?.id ?? null;
    let peakTurnTokens: number | null = null;
    const turnTokenBudget = opts.turn_token_budget ?? AGENT_PRO_TURN_TOKEN_BUDGET;
    const turnCap = Math.min(maxTurns + 1, MAX_TURNS);
    // Neither the attempt nor the run has a time ceiling here. What bounds a
    // turn is the real work it does (tool calls), and what bounds one request
    // is the transport timeout below.
    const turnTimeoutMs = perTurnTimeoutMs(this.env);

    for (let turn = 0; turn < turnCap; turn++) {
      if (opts.signal?.aborted) {
        throw new SpecialistCallError('task_timeout', 'run cancelled before the next free-pi CLI turn');
      }
      // Each turn is a real bridge round trip; reporting it keeps a long tool
      // loop visible instead of silent until the whole call returns.
      opts.onProgress?.({ turn: turn + 1, phase: 'model_turn' });
      const base: string = transcript[0] ?? '';
      const prompt = turn === 0
        ? base
        : `${base}\n\nPREVIOUS TOOL RESULTS:\n${transcript.slice(1).join('\n')}\n\n${correction ?? 'Continue: use another tool or reply with {"final":"..."}.'}`;
      let raw: string;
      let bridgeRes: Awaited<ReturnType<typeof runFreepiViaBridge>> | null = null;
      try {
        const res = await runFreepiViaBridge(this.env, prompt, turnTimeoutMs, {
          task_id: opts.connect_context?.task_id,
          model: this.ctx.cliModel ?? null,
          session: opts.session ? { key: opts.session.key, id: cliSessionId } : undefined,
        });
        // The bridge turn cannot be aborted mid-flight; once it returns after an
        // abort the reply must not become content or evidence of success.
        if (opts.signal?.aborted) {
          throw new SpecialistCallError('task_timeout', 'run cancelled during the free-pi CLI turn (the CLI turn itself cannot be cancelled)');
        }
        bridgeRes = res;
        raw = res.text;
        if (res.cli_session_id) cliSessionId = res.cli_session_id;
        if (res.model) actualModel = res.model;
        usage.prompt_tokens += res.usage?.input ?? 0;
        usage.completion_tokens += res.usage?.output ?? 0;
        platform = res.channel ?? null;
        // Per-turn token ceiling (the single Agent Pro configured budget),
        // enforced here because this is where a turn really executes. It bounds
        // what the turn generated: the prompt is the conversation's measured
        // context (a real turn carries ~20k), never this budget. Only a
        // measured turn can exceed it; an unmeasured one is reported as such.
        const turnTokens = turnTokenUsage(res.usage);
        const turnOutput = turnOutputTokens(res.usage);
        if (turnTokens !== null) {
          peakTurnTokens = peakTurnTokens === null ? turnTokens : Math.max(peakTurnTokens, turnTokens);
          if (exceedsTurnBudget(turnOutput, turnTokenBudget)) {
            const err = new SpecialistCallError(
              'cost_budget_exceeded',
              `per-turn token budget exhausted: turn ${turn + 1} generated ${turnOutput} tokens, over the ${turnTokenBudget}-token per-turn budget`,
            );
            err.tool_events = toolEvents.slice();
            throw err;
          }
        }
        // Context the CLI session actually held for this turn: the measured
        // prompt size when the bridge reports one, else the channel's input
        // tokens. A bridge that measures nothing leaves this null.
        const measured = typeof res.turn?.context_tokens === 'number' && res.turn.context_tokens > 0
          ? res.turn.context_tokens
          : (res.usage?.input ?? 0) > 0 ? (res.usage?.input as number) : null;
        if (measured !== null) {
          if (contextStart === null) contextStart = measured;
          contextLast = measured;
          contextPeak = contextPeak === null ? measured : Math.max(contextPeak, measured);
        }
      } catch (err) {
        if (err instanceof FreepiBridgeError) {
          // A request that timed out, a dropped connection or a bridge restart
          // says nothing about the task's progress: it is a recoverable
          // transport failure, so it stays retryable and is named precisely in
          // the log instead of being disguised as a mission failure.
          const kind: SpecialistFailureKind = err.code === 'empty_response' ? 'empty_response' : 'provider_error';
          throw new SpecialistCallError(kind, `free-pi CLI channel failure (${err.code}): ${err.message}`);
        }
        throw err;
      }

      // Shared protocol boundary: the CLI harness may have intercepted tool
      // intents as NATIVE tool calls. Recover them onto the registry (real
      // executions, real evidence) before parsing the JSON-protocol reply.
      if (bridgeRes && bridgeRes.tool_calls.length > 0) {
        const { outcomes, events, denied } = await recoverNativeToolCalls({
          calls: bridgeRes.tool_calls,
          allowed,
          agentId: opts.profile.id,
          allowSensitive: this.ctx.allowSensitive,
          approvedTools: this.ctx.approvedTools,
          policy: this.ctx.policy,
          workspacePrefix: this.ctx.workspacePrefix,
          cache: this.ctx.cache,
          fetchImpl: this.ctx.fetchImpl,
          workspace: this.ctx.workspace,
          allowedResourceHosts: this.ctx.allowedResourceHosts,
          preparedOnlyResourceIds: this.ctx.preparedOnlyResourceIds,
          apiTuning: this.ctx.apiTuning,
          connect: this.ctx.connect,
          connectContext: opts.connect_context ?? this.ctx.connectContext,
          missionId: opts.connect_context?.mission_id ?? this.ctx.missionId,
          traceId: opts.connect_context?.execution_id ?? this.ctx.traceId,
          signal: opts.signal,
        });
        if (denied.length > 0) {
          // The CLI already ran the operation in its own pane; the worker will
          // never credit it. Stop here with the evidence attached so the
          // orchestrator parks the task for the user's grant — carrying on
          // would spend more turns on an operation the run may not report.
          const err = new SpecialistCallError(
            'permission_denied',
            `approval required for ${[...new Set(denied)].join(', ')}: the mission has no grant for it`,
          );
          err.tool_events = [...toolEvents, ...events];
          err.approval_required_tools = [...new Set(denied)];
          throw err;
        }
        if (outcomes.length > 0) {
          if ((toolEvents.length + events.length) / 2 > opts.maxToolCalls) {
            if (!closingAsked) {
              closingAsked = true;
              correction = CLOSING_TURN;
              continue;
            }
            const used = Math.floor(toolEvents.length / 2);
            const err = new SpecialistCallError('cost_budget_exceeded', `${toolBudgetExhaustedMessage(used, opts.maxToolCalls)}: the specialist requested another tool after its closing turn`);
            err.tool_events = toolEvents;
            throw err;
          }
          toolEvents.push(...events);
          for (const o of outcomes) if (o.source !== 'ignored') executedTools.add(o.toolId);
          for (const line of nativeCallTranscriptLines(outcomes)) transcript.push(line);
          opts.onProgress?.({ turn: turn + 1, phase: 'tool', tools: outcomes.filter((o) => o.source !== 'ignored').map((o) => o.toolId), ...(contextLast !== null ? { context_tokens: contextLast } : {}) });
          continue; // tool work happened this turn — give the model the results before any final
        }
      }

      const reply = parseFreepiReply(raw);
      if ('final' in reply) {
        // A prose "final" that never executed a required tool is intent, not
        // work: push one corrective turn inside this same call instead of
        // returning it as the deliverable. Bounded by the turn loop.
        // Only tools that do observable work gate a final answer; pure compute
        // tools (now, sha256) never need an execution to make progress.
        const WORK_TOOLS = new Set(['write_file', 'edit_file', 'terminal_exec', 'test_run', 'browser_navigate', 'browser_click', 'browser_type', 'browser_screenshot']);
        const missing = (opts.requiredTools ?? []).filter((t) => WORK_TOOLS.has(t) && allowed.has(t) && !executedTools.has(t));
        // Bounded no-progress guard: a model that repeats the SAME prose with no
        // tool execution in between is not continuing the task, so the retry
        // count is capped instead of letting identical narration consume every
        // remaining turn (measured: turns 9-11 of a live mission repeated a plan
        // with zero tool calls). One repeat is tolerated (a correction can
        // legitimately restate), the second ends the call with the exact reason.
        const normalized = reply.final.replace(/\s+/g, ' ').trim();
        const repeated = lastFinal !== null && lastFinal === normalized && toolEvents.length === lastFinalToolCount;
        repeatWithoutProgress = repeated ? repeatWithoutProgress + 1 : 0;
        lastFinal = normalized;
        lastFinalToolCount = toolEvents.length;
        if (repeatWithoutProgress >= 2) {
          throw new SpecialistCallError(
            'empty_response',
            `free-pi CLI repeated the same non-deliverable reply ${repeatWithoutProgress + 1} times with no tool execution; stopping the turn loop instead of retrying the same narration`,
          );
        }
        if (missing.length > 0 && turn + 1 < turnCap) {
          correction = `CORRECTION: your reply was narration of intent, not a tool call, and the task still requires ${missing.join(', ')}. Reply with exactly one JSON object now — {"tool":"<id>","arguments":{...},"call_id":"<unique id>"} — and do not describe the action.`;
          transcript.push(correction);
          continue;
        }
        opts.onProgress?.({ turn: turn + 1, phase: 'final', ...(contextLast !== null ? { context_tokens: contextLast } : {}) });
        return { content: reply.final, usage, model_id: actualModel ?? 'unknown', platform, tool_events: toolEvents, context: contextReport(contextStart, contextLast, contextPeak), cli_session_id: cliSessionId, peak_turn_tokens: peakTurnTokens };
      }
      // Strict whitelist + duplicate-call guard: the CLI cannot widen its own permissions.
      if (!allowed.has(reply.tool)) {
        throw new SpecialistCallError('schema_error', `free-pi CLI requested unknown or unauthorized tool '${reply.tool}'`);
      }
      // A repeated call_id is bookkeeping noise from the model, not a security
      // event: correlate it under a fresh id instead of burning the whole attempt.
      const callId = executed.has(reply.callId) ? `${reply.callId}-r${executed.size}` : reply.callId;
      executed.add(callId);
      executedTools.add(reply.tool);
      if (toolEvents.length / 2 >= opts.maxToolCalls) {
        // The budget is spent: the next turn must summarize, not call again.
        if (!closingAsked) {
          closingAsked = true;
          correction = CLOSING_TURN;
          continue;
        }
        // The closing turn asked for yet another tool. Executing it would widen
        // the budget, so stop — but never discard work that already ran: return
        // a factual summary of the real tool results and let the orchestrator's
        // required-tool gate decide whether the task is genuinely complete.
        const ran: string[] = [];
        for (let i = 0; i + 1 < toolEvents.length; i += 2) {
          const call = toolEvents[i]!.data as { tool_id?: string };
          const done = toolEvents[i + 1]!.data as { status?: string };
          ran.push(`${call.tool_id}=${done.status}`);
        }
        return {
          content: `${toolBudgetExhaustedMessage(Math.floor(toolEvents.length / 2), opts.maxToolCalls)} before a written summary. Executed: ${ran.join(', ') || 'nothing'}.`,
          usage,
          model_id: actualModel ?? 'unknown',
          platform,
          tool_events: toolEvents,
          context: contextReport(contextStart, contextLast, contextPeak),
        };
      }

      const request: ToolCallRequest = { call_id: callId, tool_id: reply.tool, agent_id: opts.profile.id, arguments: reply.args };
      const record = await runThroughGateway(request, {
        runId: crypto.randomUUID(),
        agentId: opts.profile.id,
        allowSensitive: this.ctx.allowSensitive,
        approvedTools: this.ctx.approvedTools,
        policy: this.ctx.policy,
        workspacePrefix: this.ctx.workspacePrefix,
        cache: this.ctx.cache,
        fetchImpl: this.ctx.fetchImpl,
        workspace: this.ctx.workspace,
        allowedResourceHosts: this.ctx.allowedResourceHosts,
        preparedOnlyResourceIds: this.ctx.preparedOnlyResourceIds,
        connect: this.ctx.connect,
        connectContext: opts.connect_context ?? this.ctx.connectContext,
        apiTuning: this.ctx.apiTuning,
        missionId: opts.connect_context?.mission_id ?? this.ctx.missionId,
        traceId: opts.connect_context?.execution_id ?? this.ctx.traceId,
        signal: opts.signal,
      });
      toolEvents.push(
        { type: 'tool_call', data: { call_id: request.call_id, tool_id: request.tool_id, arguments: request.arguments } } as unknown as OrchestratorEvent,
        { type: 'tool_result', data: { call_id: record.record.call_id, status: record.record.status, output: record.record.output, error: record.record.error } } as unknown as OrchestratorEvent,
      );
      transcript.push(`TOOL RESULT (${reply.tool}/${reply.callId}): status=${record.record.status}\n${JSON.stringify(record.record.output ?? record.record.error)}`);
      opts.onProgress?.({ turn: turn + 1, phase: 'tool', tools: [request.tool_id] });
    }
    const timeout = new SpecialistCallError('empty_response', `no final answer within ${turnCap} turns (turn cap reached, not the tool budget: ${Math.floor(toolEvents.length / 2)}/${opts.maxToolCalls} tool calls used; the model kept calling tools or replying without a final)`);
    timeout.tool_events = toolEvents;
    throw timeout;
  }
}

/**
 * CLI-backed planner/reviewer model for FreePi runs: the planner's strict JSON
 * prompt goes over the same bridge; its reply is passed through unmodified so
 * the planner's own extractJson is the single validation point.
 */
export function freepiPlannerModel(
  env: { FREEPI_BRIDGE_HUB?: DurableObjectNamespace; FREEPI_BRIDGE_TOKEN?: string },
  cliModel: string | null = null,
  /**
   * Mission CLI conversation (Agent Pro). The planner is a mission's first
   * turn, so it opens the mission's own fresh conversation instead of polluting
   * the legacy shared one; a later turn (and a resume) reconnects by the key.
   */
  session: { key: string; id?: string | null } | null = null,
): PlannerModelCaller {
  return {
    complete: async ({ system, user }) => {
      const res = await runFreepiViaBridge(env, `${system}\n\n${user}`, 240_000, {
        model: cliModel,
        ...(session ? { session } : {}),
      });
      return {
        content: res.text,
        usage: { prompt_tokens: res.usage?.input ?? 0, completion_tokens: res.usage?.output ?? 0 },
        model_id: res.model ?? 'unknown',
        platform: res.channel ?? 'freepi-cli',
        cli_session_id: res.cli_session_id ?? null,
      };
    },
  };
}

/**
 * FreePi invoker for a collaboration node (Stage 2).
 *
 * A mesh node asks for its own route; `freepiSelection` decides whether that
 * route is a FreePi CLI model. The bridge reports the model it actually ran and
 * its latency, so a node's `model_invocation_completed` event carries measured
 * facts rather than the requested route repeated back.
 */
export function freepiMeshNodeModel(
  env: { FREEPI_BRIDGE_HUB?: DurableObjectNamespace; FREEPI_BRIDGE_TOKEN?: string },
  fallbackRoute: string | null = null,
): MeshNodeModel {
  return async (request) => {
    const route = request.model_route ?? fallbackRoute;
    const isFreepi = route !== null && /^freepi(:|\/|$)/i.test(route.trim());
    const requested = isFreepi ? freepiCliModelId(route) : null;
    if (!isFreepi) {
      return {
        status: 'failed',
        text: '',
        requested_model: request.model_route,
        actual_model: null,
        platform: null,
        latency_ms: 0,
        error: `route ${request.model_route ?? '(none)'} is not a FreePi CLI route`,
        usage: null,
      };
    }
    const startedAt = Date.now();
    try {
      const res = await runFreepiViaBridge(env, `${request.system}\n\n${request.prompt}`, 180_000, {
        model: requested,
        ...(request.session ? { session: request.session } : {}),
      });
      return {
        status: 'ok',
        text: res.text,
        requested_model: requested,
        actual_model: res.model,
        platform: res.channel,
        latency_ms: res.latency_ms ?? Date.now() - startedAt,
        error: null,
        usage: res.usage,
      };
    } catch (error) {
      const message = error instanceof FreepiBridgeError ? error.message : (error as Error).message;
      return {
        status: 'failed',
        text: '',
        requested_model: requested,
        actual_model: null,
        platform: null,
        latency_ms: Date.now() - startedAt,
        error: message.slice(0, 300),
        usage: null,
      };
    }
  };
}
