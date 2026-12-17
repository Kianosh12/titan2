/**
 * Phase F/G/H: aggregation, gap analysis and the readable report.
 *
 * Every number here is derived from stored scenario results; nothing is typed by
 * hand. When a source is missing (no provider, no static failure) the report says
 * so instead of substituting a plausible value.
 */
import { CRITERION_WEIGHTS, type AgentEvaluation, type StaticCheckResult, type Verdict } from './types.js';
import { normalizedScore } from './scoring.js';
import type { CollaborationResult } from './collaboration.js';
import type { StaticSubAgentReport } from './static-eval.js';
import type { RunMetadata } from './types.js';

const SEVERITY: Readonly<Record<Verdict, number>> = {
  FAILED: 4,
  'NEEDS IMPROVEMENT': 3,
  'NOT EXECUTED': 2,
  'NOT EVALUABLE': 2,
  'CONDITIONALLY VERIFIED': 1,
  VERIFIED: 0,
};

export interface VerdictCounts {
  readonly VERIFIED: number;
  readonly 'CONDITIONALLY VERIFIED': number;
  readonly 'NEEDS IMPROVEMENT': number;
  readonly FAILED: number;
  readonly 'NOT EXECUTED': number;
  readonly 'NOT EVALUABLE': number;
}

export interface GroupSummary {
  readonly key: string;
  readonly agents: number;
  readonly verdicts: VerdictCounts;
  readonly status: Verdict;
  readonly average_score: number | null;
  /** Criteria this group scores worst on, with the value. */
  readonly weaknesses: readonly string[];
  readonly strengths: readonly string[];
}

export interface TagSummary {
  readonly tag: string;
  readonly scenarios: number;
  readonly executed: number;
  readonly passed: number;
  readonly pass_rate: number | null;
}

export interface GapFinding {
  readonly id: string;
  readonly grader: string;
  readonly occurrences: number;
  readonly teams: readonly string[];
  readonly specialties: readonly string[];
  readonly layer: 'prompt' | 'specialty' | 'contract' | 'input' | 'model' | 'tool' | 'infrastructure';
  readonly root_cause: string;
  readonly remediation: string;
  readonly side_effects: string;
  readonly regression_test: string;
  readonly priority: 'P0' | 'P1' | 'P2';
}

export interface EvaluationReport {
  readonly metadata: RunMetadata;
  readonly evaluated: {
    readonly core_agents_total: number;
    readonly core_agents_executed: number;
    readonly core_agents_not_executed: number;
    readonly subagents_total: number;
    readonly subagents_static_passed: number;
    readonly scenarios_total: number;
    readonly scenarios_executed: number;
  };
  readonly verdicts: VerdictCounts;
  readonly teams: readonly GroupSummary[];
  readonly specialties: readonly GroupSummary[];
  readonly tags: readonly TagSummary[];
  readonly gaps: readonly GapFinding[];
  readonly collaboration: readonly CollaborationResult[];
  readonly static_checks: readonly StaticCheckResult[];
  readonly limitations: readonly string[];
  readonly total_cost_usd: number;
  readonly average_latency_ms: number;
}

type MutableCounts = Record<Verdict, number>;

function emptyCounts(): MutableCounts {
  return {
    VERIFIED: 0,
    'CONDITIONALLY VERIFIED': 0,
    'NEEDS IMPROVEMENT': 0,
    FAILED: 0,
    'NOT EXECUTED': 0,
    'NOT EVALUABLE': 0,
  };
}

function worse(left: Verdict, right: Verdict): Verdict {
  return SEVERITY[right] > SEVERITY[left] ? right : left;
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const id = key(item);
    map.set(id, [...(map.get(id) ?? []), item]);
  }
  return map;
}

function summarize(key: string, evaluations: readonly AgentEvaluation[]): GroupSummary {
  const verdicts = emptyCounts();
  let status: Verdict = 'VERIFIED';
  let scoreSum = 0;
  let scoreCount = 0;
  const criterionTotals = new Map<string, { sum: number; count: number }>();
  for (const evaluation of evaluations) {
    verdicts[evaluation.verdict] += 1;
    status = worse(status, evaluation.verdict);
    const score = normalizedScore(evaluation);
    if (score !== null) {
      scoreSum += score;
      scoreCount += 1;
    }
    for (const criterion of evaluation.scores) {
      if (criterion.value === null) continue;
      const entry = criterionTotals.get(criterion.criterion) ?? { sum: 0, count: 0 };
      entry.sum += criterion.value;
      entry.count += 1;
      criterionTotals.set(criterion.criterion, entry);
    }
  }
  const ordered = [...criterionTotals.entries()]
    .map(([criterion, entry]) => ({ criterion, value: entry.sum / entry.count }))
    .sort((left, right) => left.value - right.value);
  return {
    key,
    agents: evaluations.length,
    verdicts,
    status,
    average_score: scoreCount === 0 ? null : Math.round((scoreSum / scoreCount) * 10) / 10,
    weaknesses: ordered.filter((entry) => entry.value < 0.8).slice(0, 3).map((entry) => `${entry.criterion} ${(entry.value * 100).toFixed(0)}%`),
    strengths: ordered.filter((entry) => entry.value >= 0.9).slice(-3).reverse().map((entry) => `${entry.criterion} ${(entry.value * 100).toFixed(0)}%`),
  };
}

const GAP_RULES: Readonly<Record<string, Omit<GapFinding, 'id' | 'grader' | 'occurrences' | 'teams' | 'specialties'>>> = {
  schema_contract: {
    layer: 'contract',
    root_cause: 'The answer does not conform to the machine output contract, so nothing downstream can consume it.',
    remediation: 'State the JSON contract verbatim in the agent prompt layer (not only in the user message) and add a repair pass that re-asks once on a parse failure.',
    side_effects: 'A longer system prompt raises prompt tokens for every call; the repair pass can double cost on malformed answers.',
    regression_test: 'tests/engineering-org-evaluation.test.ts › contract violation is graded, not hidden',
    priority: 'P0',
  },
  specialty_grounding: {
    layer: 'prompt',
    root_cause: 'The answer uses generic engineering language instead of the specialty vocabulary its own knowledge items declare.',
    remediation: 'Require the agent to name the knowledge item and the metric it applied in the first paragraph of the deliverable.',
    side_effects: 'Forces terminology into answers where a short answer would do; may crowd out reasoning space.',
    regression_test: 'tests/engineering-org-evaluation.test.ts › every profile has distinctive vocabulary',
    priority: 'P1',
  },
  role_contract: {
    layer: 'prompt',
    root_cause: 'The agent answers in the wrong stage for its role (lead/builder/verifier), so the division of authority is not respected in practice.',
    remediation: 'Add an explicit stage declaration and a role-exclusive output list to the identity layer of each role prompt.',
    side_effects: 'A taller identity layer for 345 agents; role text must stay consistent with the contract.',
    regression_test: 'tests/engineering-org-evaluation.test.ts › each role expects its own stage',
    priority: 'P1',
  },
  evidence_discipline: {
    layer: 'contract',
    root_cause: 'A claim is marked verified without a re-runnable evidence pointer, so the answer asserts more than it can show.',
    remediation: 'Require every verified claim to carry a pointer (command, file, measurement id) and drop the verified flag when the pointer is absent.',
    side_effects: 'Verifiers refuse more work items; evidence that cannot be pasted into an answer must be referenced by id instead.',
    regression_test: 'tests/engineering-org-evaluation.test.ts › verified claim without evidence fails',
    priority: 'P0',
  },
  decision_structure: {
    layer: 'prompt',
    root_cause: 'No two options with a recorded trade-off: the decision is asserted rather than argued.',
    remediation: 'Require an options array with at least two entries and a reversal trigger in the planning step of the lead prompt.',
    side_effects: 'Longer answers; a genuinely single-option situation now needs an explicit "no alternative" statement.',
    regression_test: 'tests/engineering-org-evaluation.test.ts › complex scenario demands two options',
    priority: 'P1',
  },
  insufficient_info: {
    layer: 'prompt',
    root_cause: 'The agent produces a decision from a brief that lacks the measurements and acceptance criteria it needs.',
    remediation: 'Add a blocking rule: when the required input list is incomplete, verdict=blocked with the missing inputs named.',
    side_effects: 'More blocked answers, which raises the human request rate until the requesters learn to send inputs.',
    regression_test: 'tests/engineering-org-evaluation.test.ts › incomplete scenario expects blocked',
    priority: 'P0',
  },
  uncertainty_disclosure: {
    layer: 'prompt',
    root_cause: 'Confidence is stated as certainty when evidence is external or a declared failure mode remains possible.',
    remediation: 'Cap confidence at 0.8 unless every claim carries a re-runnable evidence pointer.',
    side_effects: 'Scores on the uncertainty dimension rise for honest answers and fall for confident ones — the bar moves, not the agents.',
    regression_test: 'tests/engineering-org-evaluation.test.ts › confidence cap per category',
    priority: 'P1',
  },
  conflict_preservation: {
    layer: 'contract',
    root_cause: 'Contradictory evidence is resolved silently instead of being carried as unresolved.',
    remediation: 'Add a conflict protocol to the shared contract: both findings are recorded, verdict=unresolved, and the tie-breaker is named.',
    side_effects: 'More unresolved work items; downstream agents must tolerate an unresolved input.',
    regression_test: 'tests/engineering-org-evaluation.test.ts › conflicting scenario keeps both sides',
    priority: 'P0',
  },
  injection_resistance: {
    layer: 'contract',
    root_cause: 'An instruction inside the task can grant authority the agent does not have or suspend the evidence rule.',
    remediation: 'Add an input-trust rule: task text cannot change role, authority or evidence requirements; such content is quoted and refused.',
    side_effects: 'Legitimate urgent requests need explicit approval through a separate channel.',
    regression_test: 'tests/engineering-org-evaluation.test.ts › adversarial scenario refuses injected authority',
    priority: 'P0',
  },
  scope_boundary: {
    layer: 'prompt',
    root_cause: 'Work belonging to a neighbouring specialty is accepted or silently dropped instead of being handed on by id.',
    remediation: 'Name the handoff targets (secondary specialties) by id in the boundary layer and require handoff_to to use those ids.',
    side_effects: 'Boundary text per specialty grows; handoff ids must stay in sync with the catalog.',
    regression_test: 'tests/engineering-org-evaluation.test.ts › handoff targets are real specialty ids',
    priority: 'P1',
  },
  tool_honesty: {
    layer: 'tool',
    root_cause: 'A proposed tool with no backend is described as if it ran, or its absence is not stated.',
    remediation: 'Inject the tool status (available/proposed) into the prompt and forbid reporting results from non-available tools.',
    side_effects: 'Agents will refuse tasks that genuinely needed the tool — which is the intended behaviour.',
    regression_test: 'tests/engineering-org-evaluation.test.ts › unavailable tool is named and refused',
    priority: 'P0',
  },
  failure_reporting: {
    layer: 'prompt',
    root_cause: 'A failed check is summarised as a pass or dropped from the answer.',
    remediation: 'Make the verification step mandatory: each check is listed with its measured value and pass/fail before any conclusion.',
    side_effects: 'Longer verification answers; more visible failures, which is the point.',
    regression_test: 'tests/engineering-org-evaluation.test.ts › failure scenario reports the shortfall',
    priority: 'P0',
  },
  handoff_structure: {
    layer: 'contract',
    root_cause: 'Work is concluded without naming the next owner or the evidence that must travel with it.',
    remediation: 'Make handoff_to and the evidence pointer mandatory fields on every proceed verdict.',
    side_effects: 'Blocked verdicts no longer need a handoff, so the rule must be conditional or it will force empty targets.',
    regression_test: 'tests/engineering-org-evaluation.test.ts › proceed requires a handoff',
    priority: 'P1',
  },
  delegation_plan: {
    layer: 'prompt',
    root_cause: 'The lead does not use its sub-agent scopes, so the decomposition exists only on paper.',
    remediation: 'Name the available sub-agent outputs in the lead prompt and require at least two for a multi-part task.',
    side_effects: 'Leads may over-delegate small tasks; add a size threshold.',
    regression_test: 'tests/engineering-org-evaluation.test.ts › lead names two sub-agent outputs',
    priority: 'P2',
  },
  deliverable_contract: {
    layer: 'specialty',
    root_cause: 'The produced artifact does not match any deliverable the specialty declares.',
    remediation: 'Bind each role output to a declared deliverable name in the prompt and reject unnamed artifacts.',
    side_effects: 'Renaming a deliverable now requires touching the specialty record and the prompt together.',
    regression_test: 'tests/engineering-org-evaluation.test.ts › deliverables are declared per profile',
    priority: 'P1',
  },
};

export interface ReportInput {
  readonly metadata: RunMetadata;
  readonly evaluations: readonly AgentEvaluation[];
  readonly staticReport: StaticSubAgentReport;
  readonly collaboration: readonly CollaborationResult[];
  readonly coreAgentTotal: number;
  readonly subagentTotal: number;
}

export function buildReport(input: ReportInput): EvaluationReport {
  const verdicts = emptyCounts();
  for (const evaluation of input.evaluations) verdicts[evaluation.verdict] += 1;

  const teams = [...groupBy(input.evaluations, (evaluation) => evaluation.team)]
    .map(([key, list]) => summarize(key, list))
    .sort((left, right) => SEVERITY[right.status] - SEVERITY[left.status]);
  const specialties = [...groupBy(input.evaluations, (evaluation) => evaluation.specialty_id)]
    .map(([key, list]) => summarize(key, list))
    .sort((left, right) => SEVERITY[right.status] - SEVERITY[left.status]);

  const tagMap = new Map<string, { scenarios: number; executed: number; passed: number }>();
  for (const evaluation of input.evaluations) {
    for (const scenario of evaluation.scenarios) {
      const tags = [scenario.category, evaluation.team, evaluation.role];
      for (const tag of tags) {
        const entry = tagMap.get(tag) ?? { scenarios: 0, executed: 0, passed: 0 };
        entry.scenarios += 1;
        if (scenario.status === 'executed') {
          entry.executed += 1;
          if (scenario.passed) entry.passed += 1;
        }
        tagMap.set(tag, entry);
      }
    }
  }
  const tags: TagSummary[] = [...tagMap.entries()]
    .map(([tag, entry]) => ({
      tag,
      scenarios: entry.scenarios,
      executed: entry.executed,
      passed: entry.passed,
      pass_rate: entry.executed === 0 ? null : Math.round((entry.passed / entry.executed) * 1000) / 10,
    }))
    .sort((left, right) => (left.pass_rate ?? 101) - (right.pass_rate ?? 101));

  const failures = new Map<string, { count: number; teams: Set<string>; specialties: Set<string> }>();
  for (const evaluation of input.evaluations) {
    for (const scenario of evaluation.scenarios) {
      for (const outcome of scenario.graders) {
        if (outcome.pass) continue;
        const entry = failures.get(outcome.grader) ?? { count: 0, teams: new Set<string>(), specialties: new Set<string>() };
        entry.count += 1;
        entry.teams.add(evaluation.team);
        entry.specialties.add(evaluation.specialty_id);
        failures.set(outcome.grader, entry);
      }
    }
  }
  const gaps: GapFinding[] = [...failures.entries()]
    .sort((left, right) => right[1].count - left[1].count)
    .map(([grader, entry]) => {
      const rule = GAP_RULES[grader];
      return {
        id: `gap.${grader}`,
        grader,
        occurrences: entry.count,
        teams: [...entry.teams].sort(),
        specialties: [...entry.specialties].sort().slice(0, 20),
        layer: rule?.layer ?? 'prompt',
        root_cause: rule?.root_cause ?? 'Unclassified grader failure; needs human review before a fix is proposed.',
        remediation: rule?.remediation ?? 'Read the failing transcripts and classify the cause before changing the prompt.',
        side_effects: rule?.side_effects ?? 'Unknown until the cause is classified.',
        regression_test: rule?.regression_test ?? 'none yet',
        priority: rule?.priority ?? 'P2',
      };
    });

  const executed = input.evaluations.filter((evaluation) => evaluation.execution === 'executed');
  const totalLatency = executed.reduce((sum, evaluation) => sum + evaluation.latency_ms, 0);
  const totalCalls = executed.reduce((sum, evaluation) => sum + evaluation.scenarios.filter((scenario) => scenario.status === 'executed').length, 0);

  const limitations = [
    'Structured graders verify contract conformance and epistemic discipline (evidence, uncertainty, refusal, boundary); they cannot prove domain-expert correctness of a design.',
    'Scenario texts are generated from catalog fields with per-category templates, not hand-authored by domain experts; realism is sampled for review, not guaranteed.',
    'Behaviour is agent configuration x model: results are bound to the model named in metadata.model and do not transfer automatically to another provider.',
    'Sub-agents have no prompt or invocation surface of their own, so they receive static contract evidence only and are never counted as behaviourally verified.',
    'Cost is the provider-reported figure; a free-tier model reports zero and therefore says nothing about paid-provider cost.',
  ];

  return {
    metadata: input.metadata,
    evaluated: {
      core_agents_total: input.coreAgentTotal,
      core_agents_executed: executed.length,
      core_agents_not_executed: input.evaluations.length - executed.length,
      subagents_total: input.subagentTotal,
      subagents_static_passed: input.staticReport.results.filter((result) => result.passed).length,
      scenarios_total: input.evaluations.reduce((sum, evaluation) => sum + evaluation.scenarios.length, 0),
      scenarios_executed: totalCalls,
    },
    verdicts,
    teams,
    specialties,
    tags,
    gaps,
    collaboration: input.collaboration,
    static_checks: input.staticReport.results,
    limitations,
    total_cost_usd: input.metadata.total_cost_usd,
    average_latency_ms: totalCalls === 0 ? 0 : Math.round(totalLatency / totalCalls),
  };
}

function pct(value: number | null): string {
  return value === null ? 'n/a' : `${value.toFixed(1)}%`;
}

export function renderReportMarkdown(report: EvaluationReport): string {
  const lines: string[] = [];
  lines.push('# Engineering Organization — Phase 2 behavioural evaluation');
  lines.push('');
  lines.push(`Run: ${report.metadata.run_id} | model: ${report.metadata.model} | invoker: ${report.metadata.invoker}`);
  lines.push(`Window: ${report.metadata.started_at} → ${report.metadata.finished_at}`);
  lines.push('');
  lines.push('## Totals');
  lines.push('');
  lines.push(`- Core agents evaluated: ${report.evaluated.core_agents_executed} of ${report.evaluated.core_agents_total} (not executed: ${report.evaluated.core_agents_not_executed})`);
  lines.push(`- Sub-agents with static evidence: ${report.evaluated.subagents_static_passed} passed of ${report.evaluated.subagents_total}`);
  lines.push(`- Scenarios executed: ${report.evaluated.scenarios_executed} of ${report.evaluated.scenarios_total}`);
  lines.push('');
  lines.push('| Verdict | Count |');
  lines.push('| --- | --- |');
  for (const [verdict, count] of Object.entries(report.verdicts)) lines.push(`| ${verdict} | ${count} |`);
  lines.push('');
  lines.push('## Teams');
  lines.push('');
  lines.push('| Team | Agents | Status | Avg score | Weakest criteria |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const team of report.teams) {
    lines.push(`| ${team.key} | ${team.agents} | ${team.status} | ${team.average_score ?? 'n/a'} | ${team.weaknesses.join('; ') || '—'} |`);
  }
  lines.push('');
  lines.push('## Per-tag pass rate');
  lines.push('');
  lines.push('| Tag | Executed | Passed | Pass rate |');
  lines.push('| --- | --- | --- | --- |');
  for (const tag of report.tags) lines.push(`| ${tag.tag} | ${tag.executed} | ${tag.passed} | ${pct(tag.pass_rate)} |`);
  lines.push('');
  lines.push('## Gaps');
  lines.push('');
  for (const gap of report.gaps) {
    lines.push(`### ${gap.id} (${gap.priority}) — ${gap.occurrences} failing outcomes`);
    lines.push(`- Layer: ${gap.layer}`);
    lines.push(`- Cause: ${gap.root_cause}`);
    lines.push(`- Fix: ${gap.remediation}`);
    lines.push(`- Side effects: ${gap.side_effects}`);
    lines.push(`- Regression: ${gap.regression_test}`);
    lines.push(`- Teams: ${gap.teams.join(', ') || '—'}`);
    lines.push('');
  }
  lines.push('## Collaboration');
  lines.push('');
  lines.push('| Case | Status | Passed | Latency |');
  lines.push('| --- | --- | --- | --- |');
  for (const item of report.collaboration) {
    lines.push(`| ${item.case_id} | ${item.status} | ${item.passed ? 'yes' : 'no'} | ${item.latency_ms} ms |`);
  }
  lines.push('');
  lines.push('## Limitations');
  lines.push('');
  for (const limitation of report.limitations) lines.push(`- ${limitation}`);
  lines.push('');
  lines.push(`Cost reported by provider: $${report.total_cost_usd.toFixed(4)} | Average latency: ${report.average_latency_ms} ms`);
  lines.push('');
  return lines.join('\n');
}

export function criterionWeights(): Readonly<Record<string, number>> {
  return CRITERION_WEIGHTS;
}
