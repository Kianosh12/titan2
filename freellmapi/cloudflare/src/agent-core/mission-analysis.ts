/**
 * Mission Analysis (Phase C) — turns the raw user request into a structured
 * Mission Brief before any planning happens.
 *
 * The analyst keeps the user's actual goal, separates assumptions from
 * confirmed facts, records environment/tool/resource limits, and lists the open
 * questions that would change design or execution. The Brief is independent of
 * the task graph; it is validated with the Phase B `validateBrief` contract.
 */

import { validateBrief, type MissionBrief } from './mission-contracts';
import {
  generateMissionJson,
  goalSharesRequestWording,
  stringList,
  type MissionGeneration,
  type ParseOutcome,
} from './mission-model';
import type { PlannerModelCaller } from './planner';

const BRIEF_SYSTEM = `You are the Mission Analyst of a Spec-Driven Supervisor. You receive a user request and produce its Mission Brief — before planning, before any task graph.

Respond with ONE JSON object and nothing else:
{
  "goal": string,                    // the user's ACTUAL goal, restated faithfully — never a new objective
  "expected_outcomes": string[],     // observable results the user expects, in the user's terms
  "constraints": string[],           // environment, tool, resource, access or policy limits stated or clearly implied
  "non_goals": string[],             // explicitly out of scope, or clearly not asked for
  "assumptions": string[],           // unverified but reasonable assumptions, each revisable by the user
  "open_questions": string[],        // only questions whose answer changes design or execution; [] when none
  "success_signals": string[]        // how the user will judge the mission succeeded
}

Rules:
- Preserve the user's real objective. Do not invent scope, features or a different goal.
- Keep assumptions separate from confirmed facts: a fact comes from the request; anything else is an assumption.
- Include constraints about environment, available tools, resources and access permissions when stated.
- Only ask questions that genuinely block or change design/execution. Prefer a clearly stated, revisable assumption over a question.
- Do not plan tasks, agents or tools. The Brief never contains a task graph.
- A short conversational request still produces a Brief with its literal goal and empty lists where nothing applies.
- A request that only asks for information, an explanation or an answer (a question, a greeting, a calculation) is conversational: leave expected_outcomes, constraints, non_goals and success_signals empty, and record a preferred answer format as an assumption, not a constraint. Only a request that must produce or change something outside the reply has expected outcomes and constraints.`;

export interface BriefContext {
  mission_id: string;
  version?: number;
  /** Runtime capability summary derived from the registry; names do not prove readiness. */
  capabilities?: string;
}

export interface BriefResult {
  brief: MissionBrief;
  warnings: string[];
  generation: MissionGeneration;
}

export function briefUserMessage(request: string, ctx: BriefContext): string {
  const caps = ctx.capabilities?.trim();
  return [
    `Mission id: ${ctx.mission_id}`,
    caps ? `Runtime capability context (registry names — readiness is NOT established by a name):\n${caps}` : null,
    `User request:\n${request}`,
  ]
    .filter((line): line is string => line !== null)
    .join('\n\n');
}

function parseBrief(raw: unknown, ctx: BriefContext, now: Date): ParseOutcome<MissionBrief> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, reason: 'brief response must be a single JSON object' };
  }
  const b = raw as Record<string, unknown>;
  if (typeof b.goal !== 'string' || b.goal.trim().length === 0) {
    return { ok: false, reason: 'brief.goal must be a non-empty string restating the user goal' };
  }
  const brief: MissionBrief = {
    mission_id: ctx.mission_id,
    version: ctx.version ?? 1,
    goal: b.goal.trim(),
    constraints: stringList(b.constraints),
    non_goals: stringList(b.non_goals),
    success_signals: stringList(b.success_signals),
    created_at: now.toISOString(),
    expected_outcomes: stringList(b.expected_outcomes),
    assumptions: stringList(b.assumptions),
    open_questions: stringList(b.open_questions),
  };
  const validation = validateBrief(brief);
  if (!validation.ok) return { ok: false, reason: validation.error };
  return { ok: true, value: validation.brief };
}

/** Mission Analyst: one model call (bounded retries) → validated Brief. */
export class BriefGenerator {
  private readonly now: () => Date;

  constructor(
    private readonly model: PlannerModelCaller,
    private readonly opts: { requestedModel?: string | null; maxAttempts?: number; now?: () => Date } = {},
  ) {
    this.now = opts.now ?? (() => new Date());
  }

  async generate(request: string, ctx: BriefContext): Promise<BriefResult> {
    if (request.trim().length === 0) throw new Error('mission analysis requires a non-empty request');
    const result = await generateMissionJson({
      stage: 'brief',
      model: this.model,
      system: BRIEF_SYSTEM,
      user: briefUserMessage(request, ctx),
      requestedModel: this.opts.requestedModel ?? null,
      maxAttempts: this.opts.maxAttempts ?? 2,
      parse: (raw) => parseBrief(raw, ctx, this.now()),
      corrective: () =>
        'Return ONLY one JSON object with keys goal, expected_outcomes, constraints, non_goals, assumptions, open_questions, success_signals; every list holds concrete strings.',
    });
    const warnings = goalSharesRequestWording(result.value.goal, request)
      ? []
      : ['brief goal shares no wording with the request — confirm the goal was not replaced'];
    if (result.value.open_questions && result.value.open_questions.length > 0) {
      warnings.push(`brief lists ${result.value.open_questions.length} open question(s) the planner input cannot resolve`);
    }
    return { brief: result.value, warnings, generation: { usage: result.usage, model_id: result.model_id, platform: result.platform, attempts: result.attempts } };
  }
}
