/**
 * Regression for mission-2db64513 (Personal Expense Tracker): the planner
 * assigned qa_engineer/documentation_engineer tools they are not authorised
 * for, orphaned an acceptance criterion, claimed a criterion without its
 * parent requirement, and ran the delivery requirement before its docs
 * prerequisite. The Phase D validator caught all of it and no task ran, but
 * the planner had no way to repair the plan — the mission simply died.
 *
 * These tests replay that specification and that plan: the plan must be
 * rejected, the planner must repair only the defects, and an unfixable plan
 * must still never reach the first task.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AgentRegistry } from '../src/agent-core/agent-registry';
import { PromptRegistry } from '../src/agent-core/prompt-registry';
import { defaultProfiles } from '../src/agent-core/personas';
import { PlanRejectedError, validatePlanAgainstSpecification } from '../src/agent-core/plan-validation';
import { PLAN_REPAIR_LIMIT, TaskPlanner, repairPlannerMessage } from '../src/agent-core/planner';
import { TeamOrchestrator, type SpecialistCaller } from '../src/agent-core/team-orchestrator';
import type { AgentId, ExecutionPlan, PlannedTask, TaskResult } from '../src/agent-core/contracts';
import type { MissionEngine } from '../src/agent-core/mission-engine';
import type { MissionBrief, Specification } from '../src/agent-core/mission-contracts';

const SPECIFICATION: Specification = JSON.parse(
  readFileSync(fileURLToPath(new URL('./fixtures/expense-tracker-specification.json', import.meta.url).href), 'utf8'),
) as Specification;

const BRIEF: MissionBrief = {
  mission_id: SPECIFICATION.mission_id,
  version: 1,
  created_at: '2026-11-28T00:00:00.000Z',
  goal: 'Personal Expense Tracker',
  expected_outcomes: ['A runnable expense tracker with docs'],
  constraints: [],
  non_goals: [],
  assumptions: [],
  open_questions: [],
  success_signals: [],
};

/** The FILE_TOOLS a real implementer holds — docs and QA do not. */
const FILE_TOOLS = ['list_files', 'read_file', 'write_file', 'edit_file'];

function criteriaOf(...requirementIds: string[]): string[] {
  return SPECIFICATION.requirements
    .filter((r) => requirementIds.includes(r.id))
    .flatMap((r) => r.acceptance_criteria.map((crit) => crit.id));
}

const ACCOUNTING = ['REQ-data-model', 'REQ-transaction-form', 'REQ-crud-operations', 'REQ-income-expense-separation'];

/**
 * The plan the failed mission actually produced, rebuilt from its validator
 * report: frontend_engineer claims nearly everything (including the delivery
 * requirement) with no prerequisite, QA and docs get file tools they lack.
 */
function failingPlan(): ExecutionPlan {
  const claimedByT1 = SPECIFICATION.requirements.map((r) => r.id).filter(
    (id) => !['REQ-project-docs', 'REQ-transaction-form', 'REQ-data-model'].includes(id),
  );
  const t1Criteria = criteriaOf(...claimedByT1).concat(criteriaOf('REQ-transaction-form', 'REQ-data-model').filter(
    (id) => id !== 'REQ-transaction-form.AC-2' && id !== 'REQ-data-model.AC-2',
  ));
  return {
    objective: 'Personal Expense Tracker',
    mode: 'team_workflow',
    direct_response: null,
    synthesis_agent: 'project_manager' as AgentId,
    tasks: [
      {
        task_id: 't1',
        agent_id: 'frontend_engineer' as AgentId,
        objective: 'Build the whole expense tracker and deliver it',
        expected_output: 'A runnable app',
        depends_on: [],
        acceptance_criteria: ['app runs'],
        required_tools: FILE_TOOLS,
        requirement_ids: [...claimedByT1, 'REQ-transaction-form', 'REQ-data-model'] as never,
        acceptance_criterion_refs: t1Criteria as never,
      },
      {
        task_id: 't2',
        agent_id: 'qa_engineer' as AgentId,
        objective: 'Read the code and verify the transaction form',
        expected_output: 'Test evidence',
        depends_on: ['t1'],
        acceptance_criteria: ['form verified'],
        required_tools: ['list_files', 'read_file'],
        requirement_ids: ['REQ-final-executable-delivery'] as never,
        acceptance_criterion_refs: ['REQ-transaction-form.AC-2'] as never,
      },
      {
        task_id: 't3',
        agent_id: 'documentation_engineer' as AgentId,
        objective: 'Write README run instructions',
        expected_output: 'README',
        depends_on: ['t1', 't2'],
        acceptance_criteria: ['README explains how to run'],
        required_tools: [...FILE_TOOLS, 'create_directory', 'move_file', 'delete_file'],
        requirement_ids: ['REQ-project-docs'] as never,
        acceptance_criterion_refs: criteriaOf('REQ-project-docs') as never,
      },
    ],
  };
}

/** The same work, assigned only to specialists authorised for what they do, in prerequisite order. */
function repairedPlan(): ExecutionPlan {
  const requirements = SPECIFICATION.requirements;
  const byDesign = requirements
    .filter((r) => ['REQ-design-baseline', 'REQ-preserve-existing-projects', 'REQ-no-vcs-publish'].includes(r.id))
    .map((r) => r.id);
  const build = requirements
    .map((r) => r.id)
    .filter((id) => !byDesign.includes(id) && !['REQ-project-docs', 'REQ-test-evidence-report', 'REQ-gaps-disclosure', 'REQ-final-executable-delivery'].includes(id));
  const evidence = ['REQ-test-evidence-report', 'REQ-gaps-disclosure'];
  const docs = ['REQ-project-docs'];
  return {
    objective: 'Personal Expense Tracker',
    mode: 'team_workflow',
    direct_response: null,
    synthesis_agent: 'project_manager' as AgentId,
    tasks: [
      {
        task_id: 't-design',
        agent_id: 'backend_engineer' as AgentId,
        objective: 'Write the design baseline and criteria',
        expected_output: 'DESIGN.md',
        depends_on: [],
        acceptance_criteria: ['design recorded'],
        required_tools: ['read_file', 'write_file'],
        requirement_ids: byDesign as never,
        acceptance_criterion_refs: criteriaOf(...byDesign) as never,
      },
      {
        task_id: 't-build',
        agent_id: 'frontend_engineer' as AgentId,
        objective: 'Implement the application',
        expected_output: 'runnable app',
        depends_on: ['t-design'],
        acceptance_criteria: ['app runs'],
        required_tools: FILE_TOOLS,
        requirement_ids: build as never,
        acceptance_criterion_refs: criteriaOf(...build) as never,
      },
      {
        task_id: 't-docs',
        agent_id: 'frontend_engineer' as AgentId,
        objective: 'Write the project README from the implementation',
        expected_output: 'README.md',
        depends_on: ['t-build'],
        acceptance_criteria: ['README has run instructions'],
        required_tools: ['read_file', 'write_file'],
        requirement_ids: docs as never,
        acceptance_criterion_refs: criteriaOf(...docs) as never,
      },
      {
        task_id: 't-evidence',
        agent_id: 'qa_engineer' as AgentId,
        objective: 'Run the suite and record real evidence',
        expected_output: 'test report',
        depends_on: ['t-build', 't-docs'],
        acceptance_criteria: ['suite executed'],
        required_tools: ['kv_get', 'web_fetch'],
        requirement_ids: evidence as never,
        acceptance_criterion_refs: criteriaOf(...evidence) as never,
      },
      {
        task_id: 't-deliver',
        agent_id: 'backend_engineer' as AgentId,
        objective: 'Final executable delivery',
        expected_output: 'delivered app',
        depends_on: ['t-evidence', 't-docs'],
        acceptance_criteria: ['app runs end to end'],
        required_tools: ['read_file', 'write_file'],
        requirement_ids: ['REQ-final-executable-delivery'] as never,
        acceptance_criterion_refs: criteriaOf('REQ-final-executable-delivery') as never,
      },
    ],
  };
}

function setup(): { registry: AgentRegistry; prompts: PromptRegistry } {
  const registry = new AgentRegistry();
  const prompts = new PromptRegistry();
  for (const p of defaultProfiles()) {
    registry.register(p);
    prompts.register(p);
  }
  return { registry, prompts };
}

function validate(plan: ExecutionPlan, registry = setup().registry) {
  return validatePlanAgainstSpecification(plan, SPECIFICATION, {
    agents: { has: (id) => registry.has(id as AgentId), get: (id) => registry.get(id as AgentId), list: () => registry.describe() },
  });
}

function plannerReturning(replies: unknown[]) {
  const calls: string[] = [];
  return {
    calls,
    complete: async (opts: { user: string }) => {
      calls.push(opts.user);
      const reply = replies[Math.min(calls.length - 1, replies.length - 1)];
      return {
        content: typeof reply === 'string' ? reply : JSON.stringify(reply),
        usage: { prompt_tokens: 5, completion_tokens: 5 },
        model_id: 'planner-test',
        platform: 'test',
      };
    },
  };
}

describe('planner regression — mission-2db64513 plan defects', () => {
  it('rejects the plan the mission produced, naming every observed defect', () => {
    const report = validate(failingPlan());
    expect(report.valid).toBe(false);
    expect(report.reasons).toEqual([
      "Task 't2' references criterion 'REQ-transaction-form.AC-2' but does not claim its requirement 'REQ-transaction-form'",
      "Acceptance criterion 'REQ-data-model.AC-2' is not claimed by any task",
      "Task 't1' implements requirement 'REQ-final-executable-delivery' before its prerequisite 'REQ-project-docs' (implemented by 't3'); add the dependency",
      "Task 't2' implements requirement 'REQ-final-executable-delivery' before its prerequisite 'REQ-project-docs' (implemented by 't3'); add the dependency",
    ]);
    // Workspace tools are universal after the shared-workspace amendment.
    expect(report.incompatible_specialists).toEqual([]);
    expect(report.uncovered_criteria).toEqual(['REQ-data-model.AC-2']);
  });

  it('accepts the same work once only authorised specialists hold the file tools and docs precede delivery', () => {
    const report = validate(repairedPlan());
    expect(report.reasons).toEqual([]);
    expect(report.valid).toBe(true);
    expect(report.uncovered_requirements).toEqual([]);
    expect(report.uncovered_criteria).toEqual([]);
    expect(report.unavailable_capabilities).toEqual([]);
  });

  it('rejects a plan that needs a tool no enabled specialist is authorised for, without widening anyone', () => {
    const registry = setup().registry;
    const before = registry.list().map((p) => ({ id: p.id, tools: [...p.allowed_tools] }));
    const plan = repairedPlan();
    // `now` is a real Tool Registry tool that no enabled specialist authorises.
    (plan.tasks[3] as PlannedTask).required_tools = ['now'];
    const report = validate(plan, registry);
    expect(report.valid).toBe(false);
    expect(report.unavailable_capabilities).toEqual([{ task_id: 't-evidence', tool_id: 'now' }]);
    expect(report.issues.some((i) => i.code === 'no_authorised_specialist')).toBe(true);
    expect(registry.list().map((p) => ({ id: p.id, tools: [...p.allowed_tools] }))).toEqual(before);
  });

  it('repairs only the reported defects and revalidates before returning a plan', async () => {
    const { registry } = setup();
    const model = plannerReturning([failingPlan(), repairedPlan()]);
    const planner = new TaskPlanner(registry, model as never);
    const decision = await planner.plan('Personal Expense Tracker', null, {
      specification: SPECIFICATION,
      brief: BRIEF,
      allowFallback: false,
    });

    expect(model.calls).toHaveLength(2);
    expect(decision.repairs).toBe(1);
    expect(decision.plan_validation?.valid).toBe(true);
    expect(decision.plan.tasks.map((t) => t.agent_id)).toEqual([
      'backend_engineer',
      'frontend_engineer',
      'frontend_engineer',
      'qa_engineer',
      'backend_engineer',
    ]);

    const repair = model.calls[1];
    expect(repair).toContain('Fix ONLY the defects listed below');
    expect(repair).toContain("Task 't2' references criterion 'REQ-transaction-form.AC-2'");
    expect(repair).toContain("Acceptance criterion 'REQ-data-model.AC-2' is not claimed");
    expect(repair).toContain('Do not widen any specialist');
  });

  it('stops after the bounded repair rounds and hands the still-invalid plan back with its report', async () => {
    const { registry } = setup();
    const model = plannerReturning([failingPlan()]);
    const planner = new TaskPlanner(registry, model as never);
    const decision = await planner.plan('Personal Expense Tracker', null, {
      specification: SPECIFICATION,
      brief: BRIEF,
      allowFallback: false,
    });
    expect(model.calls).toHaveLength(1 + PLAN_REPAIR_LIMIT);
    expect(decision.repairs).toBe(PLAN_REPAIR_LIMIT);
    expect(decision.plan_validation?.valid).toBe(false);
    expect(decision.plan_validation?.reasons).toHaveLength(4);
  });

  it('treats an unparseable repair attempt as a defect and stays bounded', async () => {
    const { registry } = setup();
    const model = plannerReturning(['not json', 'still not json', failingPlan()]);
    const planner = new TaskPlanner(registry, model as never);
    const decision = await planner.plan('Personal Expense Tracker', null, {
      specification: SPECIFICATION,
      brief: BRIEF,
      allowFallback: false,
    });
    expect(model.calls).toHaveLength(1 + PLAN_REPAIR_LIMIT);
    expect(model.calls[1]).toContain('The previous response was not a valid plan object at all.');
    expect(decision.plan_validation?.valid).toBe(false);
  });
});

/** The rejected plan must never reach the first specialist, even through the orchestrator. */
describe('planner regression — invalid plan stops before the first task', () => {
  function specEngine(): MissionEngine {
    return {
      prepare: async () => ({
        mission_id: SPECIFICATION.mission_id,
        brief: BRIEF,
        specification: SPECIFICATION,
        warnings: [],
        usage: { prompt_tokens: 0, completion_tokens: 0 },
        generations: { brief: { attempts: 1, raw: '' } as never, specification: { attempts: 1, raw: '' } as never },
      }),
    } as unknown as MissionEngine;
  }

  function specialistCaller(): SpecialistCaller & { calls: string[] } {
    const calls: string[] = [];
    return {
      calls,
      call: async (opts) => {
        calls.push(opts.profile.id);
        return { content: 'deliverable', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
      },
    };
  }

  it('fails the run with plan_validation_failed and no specialist call', async () => {
    const { registry, prompts } = setup();
    const caller = specialistCaller();
    const orchestrator = new TeamOrchestrator(registry, prompts, {
      db: {} as never,
      env: {} as never,
      request: 'Personal Expense Tracker',
      requestedModel: null,
      specialistCaller: caller,
      plannerModel: plannerReturning([failingPlan()]),
      missionEngine: specEngine(),
      allowSensitive: true,
    } as never);
    const result: { status: string; task_results: TaskResult[]; events: { type: string }[] } = await orchestrator.run();
    expect(result.status).toBe('failed');
    expect(result.task_results).toHaveLength(0);
    expect(result.events.some((e) => e.type === 'plan_validation_failed')).toBe(true);
    expect(result.events.some((e) => e.type === 'agent_started')).toBe(false);
    expect(caller.calls).toHaveLength(0);
  });
});

describe('repairPlannerMessage', () => {
  it('lists the defects and the rejected plan for a targeted repair', () => {
    const report = validate(failingPlan());
    const message = repairPlannerMessage(failingPlan(), report);
    for (const reason of report.reasons) expect(message).toContain(reason);
    expect(message).toContain(JSON.stringify(failingPlan()));
  });
});

describe('planner regression — legacy planning path (no Specification)', () => {
  function legacyPlan(): ExecutionPlan {
    return {
      objective: 'Use the shell tool to run `echo ready` and report its output',
      mode: 'single_agent',
      direct_response: null,
      synthesis_agent: 'backend_engineer' as AgentId,
      tasks: [
        {
          task_id: 't1',
          agent_id: 'backend_engineer' as AgentId,
          objective: 'Run `echo ready` and report the output',
          expected_output: 'The command output',
          depends_on: [],
          acceptance_criteria: ['The command output is reported'],
        },
      ],
    };
  }

  it('sends a structurally invalid plan back for repair instead of ending the mission', async () => {
    const { registry } = setup();
    // The live mission's planner turn: a plan object with no "objective".
    const { objective: _omitted, ...missingObjective } = legacyPlan();
    const model = plannerReturning([missingObjective, legacyPlan()]);
    const planner = new TaskPlanner(registry, model as never);

    const decision = await planner.plan('Use the shell tool to run `echo ready`', null);

    expect(model.calls).toHaveLength(2);
    expect(model.calls[1]).toContain('Plan objective missing');
    expect(model.calls[1]).toContain('"objective"');
    expect(decision.plan.tasks.map((t) => t.task_id)).toEqual(['t1']);
  });

  it('still rejects a plan that stays invalid after the bounded repair rounds', async () => {
    const { registry } = setup();
    const { objective: _omitted, ...missingObjective } = legacyPlan();
    const model = plannerReturning([missingObjective]);
    const planner = new TaskPlanner(registry, model as never);

    await expect(planner.plan('Use the shell tool to run `echo ready`', null)).rejects.toThrow(
      /Plan is structurally invalid: Plan objective missing/,
    );
    expect(model.calls).toHaveLength(1 + PLAN_REPAIR_LIMIT);
  });
});
