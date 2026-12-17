/**
 * Shared fixtures for the Stage 3 operational-validation tests: the same setup
 * the accepted adaptive test uses (real registry, prompts, MissionStore on a
 * fresh in-memory D1, scripted specialist turns), factored out so the harness,
 * integration and concurrency tests stay in sync with it.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { AgentRegistry } from '../../src/agent-core/agent-registry';
import { PromptRegistry } from '../../src/agent-core/prompt-registry';
import { defaultProfiles } from '../../src/agent-core/personas';
import type { SpecialistCaller, SpecialistCallResult } from '../../src/agent-core/team-orchestrator';
import type { ExecutionPlan, PlannedTask } from '../../src/agent-core/contracts';
import { createMemoryDb } from './d1-memory';

const migrations = [
  '0001_missions.sql',
  '0002_mission_recovery.sql',
  '0003_mission_tool_budget.sql',
  '0008_neuromesh.sql',
  '0016_mission_cli_sessions.sql',
].map((name) => readFileSync(fileURLToPath(new URL(`../../d1/migrations/${name}`, import.meta.url).href), 'utf8'));

/** A fresh in-memory D1 with the mission migrations applied. */
export function freshDb(): D1Database {
  return createMemoryDb(migrations);
}

export function registries(): { registry: AgentRegistry; prompts: PromptRegistry } {
  const registry = new AgentRegistry();
  const prompts = new PromptRegistry();
  for (const profile of defaultProfiles()) {
    registry.register(profile);
    prompts.register(profile);
  }
  return { registry, prompts };
}

export function planFor(
  tasks: {
    task_id: string;
    agent_id: PlannedTask['agent_id'];
    depends_on?: string[];
    required_tools?: string[];
    /** Concrete task text a live model can answer (defaults to `task <id>`). */
    objective?: string;
    expected_output?: string;
    acceptance_criteria?: string[];
  }[],
  planOverrides: { objective?: string } = {},
): ExecutionPlan {
  return {
    objective: planOverrides.objective ?? 'exercise adaptive execution',
    mode: 'team_workflow',
    direct_response: null,
    synthesis_agent: 'project_manager',
    tasks: tasks.map((task) => ({
      task_id: task.task_id,
      agent_id: task.agent_id,
      objective: task.objective ?? `task ${task.task_id}`,
      expected_output: task.expected_output ?? 'result',
      depends_on: task.depends_on ?? [],
      acceptance_criteria: task.acceptance_criteria ?? ['task done'],
      ...(task.required_tools ? { required_tools: task.required_tools } : {}),
    })) as ExecutionPlan['tasks'],
  };
}

/** Scripted inner caller: succeeds every delegated turn with one real tool round. */
export function scriptedInnerCaller(): { caller: SpecialistCaller; delegatedCount: () => number } {
  let delegated = 0;
  const caller: SpecialistCaller = {
    call: async (opts) => {
      delegated += 1;
      // Reviewer/planner turns (no tools) must answer with the review verdict
      // the real reviewer contract parses; task turns do one real tool round.
      if (opts.tools.length === 0) {
        return {
          content: JSON.stringify({ verdict: 'approved', reasons: ['deliverable matches the criteria'], corrections: [] }),
          usage: { prompt_tokens: 5, completion_tokens: 5 },
          model_id: 'test-model',
          platform: 'test',
          tool_events: [],
        };
      }
      return {
        content: `inner turn for ${opts.profile.id} (delegated ${delegated})`,
        usage: { prompt_tokens: 5, completion_tokens: 5 },
        model_id: 'test-model',
        platform: 'test',
        tool_events: [{ type: 'tool_call', data: { call_id: 'c1', tool: 'now', arguments: {} } }, { type: 'tool_result', data: { call_id: 'c1', status: 'success', output: 'ok' } }] as never,
      };
    },
  };
  return { caller, delegatedCount: () => delegated };
}

export function scriptedResult(content: string): SpecialistCallResult {
  return {
    content,
    usage: { prompt_tokens: 5, completion_tokens: 5 },
    model_id: 'test-model',
    platform: 'test',
    tool_events: [],
  };
}
