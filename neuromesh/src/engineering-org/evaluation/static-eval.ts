/**
 * Phase D, static layer.
 *
 * The mission asks whether every sub-agent has an independent task, a
 * complementary capability, no unnecessary overlap with its core agent, and a
 * usable output. Those are contract properties here: sub-agents have no prompt
 * and no invocation surface of their own, so they cannot be behaviourally
 * executed in this repository. This module therefore records static evidence
 * only — and `recordStaticEvaluation` marks it as such so it never becomes a
 * behavioural VERIFIED.
 */
import { buildOrganization } from '../compose.js';
import { TOOLS } from '../tools.js';
import type { StaticCheckResult } from './types.js';

const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'must', 'not', 'are', 'its', 'each', 'any', 'all', 'one', 'own', 'per']);

function words(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[a-z][a-z-]{3,}/g) ?? []).filter((word) => !STOP.has(word)));
}

function overlap(left: string, right: string): number {
  const a = words(left);
  const b = words(right);
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared / Math.min(a.size, b.size);
}

export interface StaticSubAgentReport {
  readonly results: readonly StaticCheckResult[];
  readonly check_names: readonly string[];
}

export function evaluateSubAgentsStatically(): StaticSubAgentReport {
  const org = buildOrganization();
  const toolIds = new Set(TOOLS.map((tool) => tool.key));
  const agentById = new Map(org.agents.map((agent) => [agent.agent_id as string, agent]));
  const parentOf = new Map<string, string>();
  for (const subagent of org.subagents) parentOf.set(subagent.subagent_id as string, String(subagent.parent.id));

  const siblings = new Map<string, string[]>();
  for (const subagent of org.subagents) {
    const parent = String(subagent.parent.id);
    siblings.set(parent, [...(siblings.get(parent) ?? []), String(subagent.subagent_id)]);
  }
  const byId = new Map(org.subagents.map((subagent) => [String(subagent.subagent_id), subagent]));

  const results: StaticCheckResult[] = org.subagents.map((subagent) => {
    const id = String(subagent.subagent_id);
    const parentId = String(subagent.parent.id);
    const parent = agentById.get(parentId);
    const parentMission = parent ? `${parent.name} ${parent.mission ?? ''}` : '';
    const siblingIds = (siblings.get(parentId) ?? []).filter((entry) => entry !== id);
    const worstSibling = siblingIds
      .map((sibling) => {
        const other = byId.get(sibling);
        return { id: sibling, score: other ? overlap(subagent.purpose, other.purpose) : 0 };
      })
      .sort((left, right) => right.score - left.score)[0];

    const checks = [
      {
        check: 'parent_registered',
        pass: parent !== undefined || subagent.parent.kind === 'team',
        detail: `parent ${parentId} (${subagent.parent.kind}) ${parent ? 'resolves to a core agent' : 'is not an agent'}`,
      },
      {
        check: 'purpose_is_own_task',
        pass: subagent.purpose.trim().length >= 30 && words(subagent.purpose).size >= 5,
        detail: `purpose ${subagent.purpose.trim().length} chars, ${words(subagent.purpose).size} distinct words`,
      },
      {
        check: 'not_a_rewrite_of_parent',
        pass: parentMission.length === 0 || overlap(subagent.purpose, parentMission) < 0.7,
        detail: `purpose/parent-mission overlap ${parentMission.length === 0 ? 'n/a' : overlap(subagent.purpose, parentMission).toFixed(2)} (must be < 0.70)`,
      },
      {
        check: 'distinct_from_siblings',
        pass: !worstSibling || worstSibling.score < 0.75,
        detail: worstSibling ? `highest sibling overlap ${worstSibling.score.toFixed(2)} with ${worstSibling.id} (must be < 0.75)` : 'no siblings',
      },
      {
        check: 'scope_declared',
        pass: subagent.scope.length >= 2,
        detail: `${subagent.scope.length} scope entries`,
      },
      {
        check: 'output_consumable_by_parent',
        pass: subagent.output_schema.schema_id.length > 0,
        detail: `output schema ${subagent.output_schema.schema_id} v${subagent.output_schema.version}`,
      },
      {
        check: 'delegation_bounded',
        pass: subagent.delegation.max_depth <= 3 && subagent.delegation.max_children <= 10 && subagent.delegation.timeout_ms > 0,
        detail: `max_depth=${subagent.delegation.max_depth}, max_children=${subagent.delegation.max_children}, timeout=${subagent.delegation.timeout_ms}ms`,
      },
      {
        check: 'evidence_required',
        pass: subagent.result_handling.evidence_required === 'executed' || subagent.result_handling.evidence_required === 'verified',
        detail: `evidence_required=${subagent.result_handling.evidence_required}`,
      },
      {
        check: 'tools_registered',
        pass: subagent.allowed_tool_ids.every((toolId) => toolIds.has(toolId)),
        detail: `${subagent.allowed_tool_ids.length} tool ids, all known=${subagent.allowed_tool_ids.every((toolId) => toolIds.has(toolId))}`,
      },
    ];

    return {
      subagent_id: id,
      parent_id: parentId,
      specialty_id: parent ? parent.specialty : '',
      checks,
      passed: checks.every((check) => check.pass),
    };
  });

  return {
    results,
    check_names: [
      'parent_registered',
      'purpose_is_own_task',
      'not_a_rewrite_of_parent',
      'distinct_from_siblings',
      'scope_declared',
      'output_consumable_by_parent',
      'delegation_bounded',
      'evidence_required',
      'tools_registered',
    ],
  };
}
