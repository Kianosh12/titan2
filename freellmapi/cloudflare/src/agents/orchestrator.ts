/**
 * Agent layer — an agent is a task executor with its own role prompt and
 * tool permissions (model = decision brain, agent = executor, tool =
 * operation, orchestrator = coordinator; roles are never conflated).
 *
 * The planner model decomposes a request into agent tasks, each task runs as
 * its own orchestrator sub-run scoped to the agent's allowed tools, and every
 * step is emitted as an event for the Execution History.
 */

import { runOrchestration, type RunOptions, type RunResult } from '../orchestrator';
import { listTools } from '../tools/registry';
import type { OrchestratorEvent } from '../tools/protocol';

export interface AgentDefinition {
  id: string;
  name: string;
  rolePrompt: string;
  /** Tools this agent may call; '' = every open tool. */
  allowedTools: string[];
}

export const AGENTS: Record<string, AgentDefinition> = {
  backend: {
    id: 'backend',
    name: 'مهندس بک‌اند',
    rolePrompt: 'You are a backend engineer. Solve the task strictly from your own tool results. Be concise and factual.',
    allowedTools: ['now', 'sha256', 'web_fetch', 'kv_get'],
  },
  frontend: {
    id: 'frontend',
    name: 'مهندس فرانت‌اند',
    rolePrompt: 'You are a frontend engineer. Solve the task strictly from your own tool results. Be concise and factual.',
    allowedTools: ['now', 'sha256', 'web_fetch'],
  },
  qa: {
    id: 'qa',
    name: 'تست و کیفیت',
    rolePrompt: 'You are a QA engineer. Verify the task strictly from your own tool results and report pass/fail with evidence.',
    allowedTools: ['now', 'sha256', 'web_fetch', 'kv_get'],
  },
  researcher: {
    id: 'researcher',
    name: 'مهندس تحقیق',
    rolePrompt: 'You are a research engineer. Gather facts strictly from your own tool results and cite the URLs you used.',
    allowedTools: ['now', 'web_fetch'],
  },
};

export interface PlanTask {
  agent_id: string;
  instruction: string;
}

export interface AgentPlan {
  tasks: PlanTask[];
}

const PLAN_INSTRUCTIONS = `You are the planning brain of an agent orchestrator. Decompose the user request into tasks for these specialist agents:
${Object.values(AGENTS).map((a) => `- ${a.id}: ${a.name}`).join('\n')}
Respond with ONLY a JSON object (no prose, no code fences):
{"tasks":[{"agent_id":"<agent id>","instruction":"<exact instruction for that agent>"}]}
Use one task when one specialist suffices; use several (with the user's original goal restated inside each instruction) when the request spans specialties. Never invent agents.`;

export function parsePlan(text: string): { ok: true; plan: AgentPlan } | { ok: false; error: string } {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return { ok: false, error: 'Planner response contains no JSON object' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch (err) {
    return { ok: false, error: `Planner response is not valid JSON: ${err instanceof Error ? err.message : String(err)}` };
  }
  const obj = parsed as Record<string, unknown>;
  if (!Array.isArray(obj.tasks) || obj.tasks.length === 0) return { ok: false, error: 'Planner response must contain a non-empty tasks array' };
  const tasks: PlanTask[] = [];
  for (const [i, raw] of obj.tasks.entries()) {
    if (typeof raw !== 'object' || raw === null) return { ok: false, error: `tasks[${i}] must be an object` };
    const t = raw as Record<string, unknown>;
    if (typeof t.agent_id !== 'string' || !AGENTS[t.agent_id]) return { ok: false, error: `tasks[${i}].agent_id '${String(t.agent_id)}' is not a known agent` };
    if (typeof t.instruction !== 'string' || t.instruction.trim().length === 0) return { ok: false, error: `tasks[${i}].instruction must be a non-empty string` };
    tasks.push({ agent_id: t.agent_id, instruction: t.instruction });
  }
  if (tasks.length > 5) return { ok: false, error: 'Plan exceeds 5 tasks' };
  return { ok: true, plan: { tasks } };
}

export interface MultiAgentRunOptions extends Omit<RunOptions, 'messages'> {
  maxAgentTasks?: number;
  onEvent?: (ev: OrchestratorEvent) => void;
}

export interface MultiAgentRunResult {
  run_id: string;
  status: 'completed' | 'failed' | 'budget_exceeded';
  plan: AgentPlan | null;
  task_results: { agent_id: string; agent_name: string; run: RunResult }[];
  summary: string | null;
  usage: { prompt_tokens: number; completion_tokens: number };
  events: OrchestratorEvent[];
  error: string | null;
}

export async function runMultiAgent(userRequest: string, opts: MultiAgentRunOptions): Promise<MultiAgentRunResult> {
  const runId = crypto.randomUUID();
  const events: OrchestratorEvent[] = [];
  const usage = { prompt_tokens: 0, completion_tokens: 0 };
  const baseOpts: RunOptions = { ...opts, messages: [] };

  const planRun = await runOrchestration(runId, {
    ...baseOpts,
    messages: [{ role: 'user', content: `${PLAN_INSTRUCTIONS}\n\nUser request: ${userRequest}` }],
    model: opts.model ?? null,
  });
  usage.prompt_tokens += planRun.usage.prompt_tokens;
  usage.completion_tokens += planRun.usage.completion_tokens;
  events.push(...planRun.events);
  for (const ev of planRun.events) opts.onEvent?.(ev);

  if (planRun.status !== 'completed' || !planRun.final_content) {
    return { run_id: runId, status: 'failed', plan: null, task_results: [], summary: null, usage, events, error: planRun.error ?? 'Planner returned no content' };
  }
  const parsed = parsePlan(planRun.final_content);
  if (!parsed.ok) {
    return { run_id: runId, status: 'failed', plan: null, task_results: [], summary: null, usage, events, error: `Planner plan invalid: ${parsed.error}` };
  }
  const plan = parsed.plan;
  const maxTasks = opts.maxAgentTasks ?? 5;

  const taskResults: MultiAgentRunResult['task_results'] = [];
  for (const task of plan.tasks.slice(0, maxTasks)) {
    const agent = AGENTS[task.agent_id];
    if (!agent) {
      events.push({ seq: events.length + 1, run_id: runId, type: 'run_failed', at: new Date().toISOString(), agent_id: null, model_id: null, platform: null, data: { error: `Unknown agent '${task.agent_id}'` } });
      return { run_id: runId, status: 'failed', plan, task_results: taskResults, summary: null, usage, events, error: `Unknown agent '${task.agent_id}'` };
    }
    const agentTools = listTools(agent.id).filter((t) => agent.allowedTools.length === 0 || agent.allowedTools.includes(t.id));
    events.push({
      seq: events.length + 1,
      run_id: runId,
      type: 'agent_started',
      at: new Date().toISOString(),
      agent_id: agent.id,
      model_id: null,
      platform: null,
      data: { instruction: task.instruction, tools: agentTools.map((t) => t.id) },
    });

    const agentRun = await runOrchestration(`${runId}:${agent.id}`, {
      ...baseOpts,
      messages: [
        { role: 'system', content: agent.rolePrompt },
        { role: 'user', content: task.instruction },
      ],
    });
    usage.prompt_tokens += agentRun.usage.prompt_tokens;
    usage.completion_tokens += agentRun.usage.completion_tokens;
    // Re-scope agent events under this multi-agent run id.
    for (const ev of agentRun.events) events.push({ ...ev, seq: events.length + 1, run_id: runId });
    for (const ev of agentRun.events) opts.onEvent?.({ ...ev, run_id: runId });
    taskResults.push({ agent_id: agent.id, agent_name: agent.name, run: agentRun });
    events.push({
      seq: events.length + 1,
      run_id: runId,
      type: 'agent_completed',
      at: new Date().toISOString(),
      agent_id: agent.id,
      model_id: agentRun.model_id,
      platform: agentRun.platform,
      data: { status: agentRun.status, tool_calls: agentRun.tool_calls.length },
    });
  }

  const digest = taskResults
    .map((t) => `Agent ${t.agent_name} (${t.agent_id}) reported: ${t.run.final_content ?? t.run.error ?? '(no content)'}`)
    .join('\n');
  const synthRun = await runOrchestration(`${runId}:synth`, {
    ...baseOpts,
    messages: [
      { role: 'user', content: `Original user request: ${userRequest}\n\nSpecialist agents reported:\n${digest}\n\nWrite the final answer to the user, strictly based on these reports. If a report failed, say which part could not be completed.` },
    ],
  });
  usage.prompt_tokens += synthRun.usage.prompt_tokens;
  usage.completion_tokens += synthRun.usage.completion_tokens;
  for (const ev of synthRun.events) events.push({ ...ev, seq: events.length + 1, run_id: runId });
  for (const ev of synthRun.events) opts.onEvent?.({ ...ev, run_id: runId });

  return {
    run_id: runId,
    status: synthRun.status === 'completed' ? 'completed' : 'failed',
    plan,
    task_results: taskResults,
    summary: synthRun.final_content,
    usage,
    events,
    error: synthRun.error,
  };
}
