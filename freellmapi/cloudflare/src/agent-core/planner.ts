/**
 * Task Planner (Phase 2, Stage C) — model-driven understanding and planning.
 * One planner call classifies the request (conversational vs execution),
 * picks specialists from the Agent Registry's real capabilities and produces
 * a structured ExecutionPlan that is validated before use. Invalid planner
 * output never reaches execution.
 */

import {
  validatePlan,
  type AgentId,
  type ExecutionPlan,
  type PlannedTask,
} from './contracts';
import {
  requirementCoverage,
  type MissionBrief,
  type RequirementCoverage,
  type Specification,
} from './mission-contracts';
import {
  PlanRejectedError,
  invalidPlanReport,
  structuralReport,
  validatePlanAgainstSpecification,
  type PlanAgentCatalog,
  type PlanValidationReport,
} from './plan-validation';
import type { AgentRegistry } from './agent-registry';
import { listTools, toolAllowedOnRun } from '../tools/registry';

export interface PlannerModelCaller {
  complete(opts: {
    system: string;
    user: string;
    requestedModel: string | null;
  }): Promise<{ content: string; usage: { prompt_tokens: number; completion_tokens: number }; model_id: string; platform: string; cli_session_id?: string | null }>;
}

export class PlanError extends Error {}

const PLANNER_SYSTEM = `You are the Task Planner of a professional agent team. Analyze the user request and decide how it must be handled.

Respond with ONE JSON object and nothing else:
{
  "objective": string,                       // the user's actual goal, restated precisely
  "mode": "direct_response" | "single_tool" | "single_agent" | "team_workflow",
  "direct_response": string | null,          // required for direct_response: the answer itself
  "synthesis_agent": string,                 // agent_id that synthesizes the final result
  "tasks": [                                 // required for the other modes
    {
      "task_id": "t1",
      "agent_id": string,                    // must be an id from the Available Specialists list
      "objective": string,
      "expected_output": string,
      "depends_on": string[],                // task_ids that must finish first; [] if independent
      "acceptance_criteria": string[],       // how completion will be judged
      "required_tools": string[]             // runtime tool ids the task genuinely needs to produce
                                             // real, executed evidence; [] if none. If the task needs a
                                             // capability that is NOT in the Available tools list, still
                                             // name it — the run is then blocked honestly instead of simulated.
      "policy": {                            // optional; retries/approval only. Never add a time budget:
                                             // how long real work takes cannot be estimated up front.
        "max_retries": number                // optional; defaults to the run budget's value
      },
      "requirement_ids": string[],           // only when a Mission specification is provided: the REQ-* ids
                                             // this task satisfies (never ids the specification does not define)
      "acceptance_criterion_refs": string[]  // only with a specification: the REQ-*.AC-* criteria it verifies
    }
  ]
}

Rules:
- Conversational questions, greetings and explanations are direct_response. Do not force them through agents.
- Requests that need exactly one capability use single_agent with one task.
- Use team_workflow only when multiple distinct expertises or dependency chains are genuinely required.
- Scope the plan to what the user literally asked for. A UI artefact ("build a login form", "make a landing page") is single_agent frontend work: do NOT add backend, database, testing or deployment tasks unless the request explicitly asks for server-side work, authentication infrastructure, or an end-to-end product.
- Choose agent_id by expertise fit, not by name similarity. Never invent agent ids.
- Read the "Available specialists" list BEFORE assigning any task. A task's "required_tools" MUST be a subset of its agent's tools= list: give the task to the specialist whose tools include every tool it needs. Expertise breaks ties between specialists that are both authorised; it is never a reason to hand a task a tool its specialist does not list.
- Never widen a specialist's permissions and never assume an unlisted tool. If the work needs a tool that no enabled specialist is authorised for, keep it in required_tools so the gap is declared and the plan is sent back for repair — do not silently drop the requirement and do not assign it to an unauthorised specialist.
- Every acceptance criterion of the specification must be claimed by exactly one task in "acceptance_criterion_refs", and the task claiming REQ-x.AC-y must also claim REQ-x in "requirement_ids". A task may never claim a criterion or requirement the specification does not define.
- Respect the specification's prerequisite order: when REQ-b depends on REQ-a, the task implementing REQ-b must depend on the task implementing REQ-a, and a delivery/acceptance task must run after the documentation and implementation tasks it presupposes.
- Independent tasks must NOT depend on each other so they can run in parallel.
- Never estimate how long a task will take: do not emit policy.timeout_ms (or any other duration). Execution time follows the real work the task finds; the engine never stops a task, a retry or a run because a clock ran out.
- Be honest about required_tools: a task that needs file writing, code execution or shell access must list it even though no such tool exists, so the missing capability is detected before execution instead of the model being asked to pretend success.
- File work uses the real workspace file tools: list_files, read_file, write_file, edit_file, create_directory, move_file, delete_file. A task that produces or modifies project files must list exactly the file tools it needs in required_tools (at minimum write_file + read_file to create and verify an artefact); delete_file only when the request explicitly asks for deletion.
- Prefer the smallest plan that fully satisfies the request.`;

export interface PlanDecision {
  plan: ExecutionPlan;
  usage: { prompt_tokens: number; completion_tokens: number };
  model_id: string | null;
  platform: string | null;
  /** Present only when planning used a Phase C specification. */
  requirement_coverage?: RequirementCoverage;
  /**
   * Present only when planning used a Phase C specification: the Phase D
   * acceptance report. `plan_validation.valid === false` means the plan must
   * not be executed (the orchestrator enforces this before any task starts).
   */
  plan_validation?: PlanValidationReport;
  /** How many bounded repair rounds the plan needed before passing the validator. */
  repairs?: number;
  /**
   * True when the model produced no parseable plan and the generic single-agent
   * fallback was used. The mission records this as a degraded plan, so a
   * fallback is never presented as if the model had planned it.
   */
  fallback?: boolean;
  /**
   * Validated lessons that were in the planner prompt for this decision, each
   * with its origin (memory, mission, evidence). Empty when learning was off.
   */
  decision_refs?: LearningDecisionRef[];
}

/** One origin record for a plan decision: which lesson, from which mission, and how it was used. */
export interface LearningDecisionRef {
  memory_id: string;
  mission_id: string | null;
  domain: string;
  kind: string;
  value: string;
  confidence: number;
  evidence_ids: string[];
  /** `informed_plan` = the lesson was in this decision's planner prompt. */
  effect: 'informed_plan';
}

/** What the learning bridge hands the planner: the domain's validated lessons and its prompt block. */
export interface PlanLearningContext {
  domain: string;
  lessons: {
    memory_id: string;
    mission_id: string | null;
    domain: string;
    kind: string;
    value: string;
    confidence: number;
    evidence_ids: string[];
    task_kinds?: string[];
  }[];
  prompt: string;
}

/**
 * A Specification-backed plan that fails the Phase D gate is sent back to the
 * planner this many times, each round listing only the reported defects.
 */
export const PLAN_REPAIR_LIMIT = 2;

/**
 * Repair request for a rejected plan: the defects only, the previous plan for
 * context, and an explicit ban on widening a specialist's permissions.
 */
export function repairPlannerMessage(plan: ExecutionPlan | null, report: PlanValidationReport): string {
  const lines = ['Your plan was rejected by the plan validator. Return the corrected COMPLETE plan as ONE JSON object with the same shape.'];
  lines.push(
    'Fix ONLY the defects listed below; keep every task, dependency and claim that was not reported. Do not widen any specialist\'s permissions, do not give a task a tool its specialist does not list, and do not drop a requirement or acceptance criterion to make the plan pass.',
    '',
    `Defects (${report.reasons.length}):`,
    ...report.reasons.map((reason) => `- ${reason}`),
  );
  if (plan) lines.push('', 'Rejected plan:', JSON.stringify(plan));
  else lines.push('', 'The previous response was not a valid plan object at all.');
  lines.push(
    '',
    'Required shape: {"objective": "<non-empty string>", "mode": "direct_response" | "single_tool" | "single_agent" | "team_workflow", "tasks": [{"task_id", "agent_id", "objective", "expected_output", "depends_on": [], "acceptance_criteria": []}], "synthesis_agent": "<a real specialist id>"}.',
    'The mode value must be exactly one of those four strings, and agent_id must be copied from the "Available specialists" list.',
  );
  return lines.join('\n');
}

/**
 * Planner input block for a Phase C specification: requirement ids, priorities,
 * brief goal links and criteria, so the produced tasks can claim them.
 */
export function specificationPlannerMessage(brief: MissionBrief | null, specification: Specification): string {
  const lines: string[] = [];
  if (brief) {
    lines.push('Mission brief:', `Goal: ${brief.goal}`);
    if ((brief.expected_outcomes ?? []).length) lines.push(`Expected outcomes:\n${brief.expected_outcomes!.map((o, i) => `- outcome:${i + 1} ${o}`).join('\n')}`);
    if (brief.constraints.length) lines.push(`Constraints:\n${brief.constraints.map((c) => `- ${c}`).join('\n')}`);
    if (brief.non_goals.length) lines.push(`Non-goals:\n${brief.non_goals.map((n) => `- ${n}`).join('\n')}`);
    if ((brief.assumptions ?? []).length) lines.push(`Assumptions (revisable):\n${brief.assumptions!.map((a) => `- ${a}`).join('\n')}`);
  }
  lines.push(
    'Mission specification (validated) — every task must name the requirements it satisfies in "requirement_ids" and the criteria it verifies in "acceptance_criterion_refs":',
  );
  for (const r of specification.requirements) {
    lines.push(`- ${r.id}${r.priority ? ` [${r.priority}]` : ''}${r.goal_ref ? ` (${r.goal_ref})` : ''}: ${r.statement}`);
    if ((r.depends_on ?? []).length) lines.push(`    depends_on: ${r.depends_on!.join(', ')}`);
    if ((r.constraints ?? []).length) lines.push(`    constraints: ${r.constraints!.join('; ')}`);
    for (const c of r.acceptance_criteria) lines.push(`    criterion ${c.id} (${c.verification}): ${c.text}`);
  }
  return lines.join('\n');
}

/**
 * The mission's capability policy, as the run receives it. This is the same
 * pair the tool runtime reads (`ToolExecutionContext.allowSensitive` /
 * `approvedTools`); the planner only ever reads it, so a plan can be formed
 * inside what the mission may actually do.
 */
export interface PlannerCapabilityPolicy {
  allow_sensitive: boolean;
  approved_tools: readonly string[];
}

export function plannerUserMessage(
  request: string,
  registry: AgentRegistry,
  externalServices?: string,
  capabilities?: PlannerCapabilityPolicy | null,
): string {
  const agents = registry
    .describe()
    .filter((a) => a.enabled)
    .map(
      (a) =>
        `- ${a.agent_id} (${a.name}, ${a.role}): expertise=${a.expertise.join('; ')}; capabilities=${a.capabilities.join('; ')}; tools=${a.allowed_tools.join(',')}`,
    )
    .join('\n');
  const all = listTools();
  const grant = capabilities
    ? { allowSensitive: capabilities.allow_sensitive, approvedTools: capabilities.approved_tools }
    : null;
  const toolBlock =
    grant === null
      ? `Available tools in the runtime (agents can call these by id): ${all.map((t) => t.id).join(', ')}`
      : (() => {
          const permitted = all.filter((t) => toolAllowedOnRun(t, grant)).map((t) => t.id);
          const gated = all.filter((t) => !toolAllowedOnRun(t, grant)).map((t) => t.id);
          const gatedLine =
            gated.length === 0
              ? ''
              : `\n\nTools that need the user's approval first (this mission has no grant for them): ${gated.join(', ')}. ` +
                'A plan that needs one of these pauses the mission for the user\'s decision before the task runs, so name it in "required_tools" only when the work genuinely needs it, and prefer a permitted tool that can do the same job. ' +
                'Never assume an ungranted tool will run, and never replace the real work with a guess because of the gate.';
          return `Tools this mission may call now (agents can call these by id): ${permitted.join(', ') || '(none)'}${gatedLine}`;
        })();
  const services = externalServices?.trim()
    ? `\n\nExternal services connected in this workspace (reachable by any agent with the connect_execute tool; call connect_discover for exact capability ids, argument schemas and current permission):\n${externalServices.trim()}`
    : '';
  return `${toolBlock}${services}\n\nAvailable Specialists:\n${agents}\n\nUser request:\n${request}`;
}

export function extractJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) throw new PlanError('Planner response contains no JSON object');
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new PlanError('Planner response is not valid JSON');
  }
}

/** Degradation plan when the planner model is unavailable: one best-fit agent. */
export function fallbackPlan(request: string, registry: AgentRegistry): ExecutionPlan {
  const agent = registry.best({ text: request });
  const task: PlannedTask = {
    task_id: 't1',
    agent_id: agent.id as never,
    objective: request,
    expected_output: 'A direct, evidence-backed answer to the request.',
    depends_on: [],
    acceptance_criteria: ['The request is addressed completely and honestly'],
  };
  return { objective: request, mode: 'single_agent', direct_response: null, tasks: [task], synthesis_agent: task.agent_id };
}

export class TaskPlanner {
  constructor(
    private readonly registry: AgentRegistry,
    private readonly model: PlannerModelCaller,
  ) {}

  /**
   * Plan the request. `allowFallback` controls whether a planner model
   * failure degrades to a single best-fit specialist (used when a run must
   * still proceed); with it false, planner failures propagate.
   *
   * A run planned from a Specification never falls back: the fallback plan is
   * a single generic task that cannot satisfy a Spec, so degrading to it would
   * hand the orchestrator an invalid plan as if it were ready to run.
   */
  async plan(
    request: string,
    requestedModel: string | null,
    opts: {
      allowFallback?: boolean;
      brief?: MissionBrief | null;
      specification?: Specification | null;
      externalServices?: string;
      /** Validated lessons for this mission's domain (Worker learning bridge). */
      learning?: PlanLearningContext | null;
      /**
       * Advisory context from the mission's central brain. Labelled and placed
       * last, so it informs the plan without being read as the request.
       */
      guidance?: string;
      /** What this mission may call now; absent = the legacy unqualified tool list. */
      capabilities?: PlannerCapabilityPolicy | null;
    } = {},
  ): Promise<PlanDecision> {
    const brief = opts.brief ?? null;
    const specification = opts.specification ?? null;
    const learning = opts.learning ?? null;
    const guidance = typeof opts.guidance === 'string' && opts.guidance.trim().length > 0 ? opts.guidance.trim() : '';
    const allowFallback = specification === null && (opts.allowFallback ?? true);
    const baseUser = plannerUserMessage(request, this.registry, opts.externalServices, opts.capabilities ?? null);
    const specBlock =
      specification === null
        ? baseUser
        : `${baseUser}\n\n${specificationPlannerMessage(brief, specification)}\n\nMap every executable requirement to at least one task via "requirement_ids"; claim every acceptance criterion exactly once, and make the delivery/acceptance task depend on the documentation and implementation tasks it presupposes.`;
    // Lessons come last so they cannot be mistaken for the request or the Spec.
    const withLearning = learning === null || learning.prompt.trim() === '' ? specBlock : `${specBlock}\n\n${learning.prompt}`;
    const user = guidance === '' ? withLearning : `${withLearning}\n\n${guidance}`;
    const decision_refs: LearningDecisionRef[] =
      learning === null
        ? []
        : learning.lessons.map((lesson) => ({
            memory_id: lesson.memory_id,
            mission_id: lesson.mission_id,
            domain: lesson.domain,
            kind: lesson.kind,
            value: lesson.value,
            confidence: lesson.confidence,
            evidence_ids: [...lesson.evidence_ids],
            effect: 'informed_plan',
          }));
    let usage = { prompt_tokens: 0, completion_tokens: 0 };
    const decide = (plan: ExecutionPlan, ids: { model_id: string | null; platform: string | null; repairs?: number; fallback?: boolean }): PlanDecision =>
      specification === null
        ? { plan, usage, model_id: ids.model_id, platform: ids.platform, decision_refs, ...(ids.fallback ? { fallback: true } : {}) }
        : {
            plan,
            usage,
            model_id: ids.model_id,
            platform: ids.platform,
            repairs: ids.repairs ?? 0,
            requirement_coverage: requirementCoverage(plan, specification),
            plan_validation: validatePlanAgainstSpecification(plan, specification, { agents: this.agentCatalog() }),
            decision_refs,
            ...(ids.fallback ? { fallback: true } : {}),
          };
    // The fallback leaves the planner under the same structural gate as a
    // model-authored plan: it is validated before it can be committed, and it
    // is marked so the mission records a degraded plan instead of a normal one.
    const fallbackDecision = (): PlanDecision => {
      const built = validatePlan(fallbackPlan(request, this.registry));
      if (!built.ok) throw new PlanError(`Fallback plan is invalid: ${built.error}`);
      return decide(built.plan, { model_id: null, platform: null, fallback: true });
    };
    let attemptUser = user;
    let repairs = 0;
    let model_id: string | null = null;
    let platform: string | null = null;
    for (;;) {
      let content: string;
      try {
        const res = await this.model.complete({ system: PLANNER_SYSTEM, user: attemptUser, requestedModel });
        content = res.content;
        usage = {
          prompt_tokens: usage.prompt_tokens + res.usage.prompt_tokens,
          completion_tokens: usage.completion_tokens + res.usage.completion_tokens,
        };
        model_id = res.model_id;
        platform = res.platform;
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        if (specification !== null) {
          throw new PlanRejectedError(invalidPlanReport(`Planner could not produce a plan: ${reason}`));
        }
        if (!allowFallback) throw new PlanError(`Planner model failed: ${reason}`);
        return fallbackDecision();
      }

      let parsed: unknown;
      try {
        parsed = extractJson(content);
      } catch (err) {
        const message = `Planner response is not a plan: ${err instanceof Error ? err.message : String(err)}`;
        if (specification !== null && repairs < PLAN_REPAIR_LIMIT) {
          repairs += 1;
          attemptUser = repairPlannerMessage(null, invalidPlanReport(message));
          continue;
        }
        if (specification !== null) throw new PlanRejectedError(invalidPlanReport(message));
        if (!allowFallback) throw err;
        return fallbackDecision();
      }

      const result = validatePlan(parsed);
      if (!result.ok) {
        // A structurally invalid plan is sent back for a targeted repair —
        // with or without a Specification — before it is judged. Without this
        // round a single malformed field (a missing "objective") ended the
        // mission on the legacy path with no chance to correct it.
        if (repairs < PLAN_REPAIR_LIMIT) {
          repairs += 1;
          attemptUser = repairPlannerMessage(null, structuralReport(parsed, result.error));
          continue;
        }
        // The model did produce a plan; it is structurally illegal. Replacing it
        // with the generic fallback would accept a plan nobody authored, so this
        // is rejected with the exact defect instead.
        const rejection = structuralReport(parsed, result.error);
        if (specification !== null || !allowFallback) throw new PlanRejectedError(rejection);
        throw new PlanError(`Planner produced an invalid plan: ${rejection.reasons.join('; ')}`);
      }

      const decision = decide(result.plan, { model_id, platform, repairs });
      const report = decision.plan_validation;
      if (!report || report.valid) return decision;
      // Deep rejection: repair only the reported defects and revalidate. The
      // repair budget is bounded; what still fails the gate after it is handed
      // back with its report, and the orchestrator's gate refuses to run it.
      if (repairs >= PLAN_REPAIR_LIMIT) return decision;
      repairs += 1;
      attemptUser = repairPlannerMessage(result.plan, report);
    }
  }

  /** The real Agent Registry, adapted to the validator's lookup contract. */
  private agentCatalog(): PlanAgentCatalog {
    return {
      has: (agentId) => this.registry.has(agentId as AgentId),
      get: (agentId) => this.registry.get(agentId as AgentId),
      list: () => this.registry.describe(),
    };
  }
}
