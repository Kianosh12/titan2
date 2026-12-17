import { describe, expect, it } from 'vitest';
import { buildOrganization } from '../src/engineering-org/compose.js';
import { SPECIALTIES, EXPECTED_SPECIALTY_COUNT } from '../src/engineering-org/specialties/index.js';
import { TOOLS } from '../src/engineering-org/tools.js';
import { buildAllScenarios } from '../src/engineering-org/evaluation/scenarios.js';
import { buildEvaluationProfiles, evaluationProfileFor } from '../src/engineering-org/evaluation/profiles.js';
import { GRADERS, gradeScenario } from '../src/engineering-org/evaluation/graders.js';
import { CRITERION_WEIGHTS, type AgentTranscript, type Scenario, type ScenarioResult } from '../src/engineering-org/evaluation/types.js';
import { scoreAgent, verdictFor, CRITICAL_GRADERS, CRITERION_GRADERS } from '../src/engineering-org/evaluation/scoring.js';
import { noInvoker } from '../src/engineering-org/evaluation/invoker.js';
import { runEvaluation } from '../src/engineering-org/evaluation/runner.js';
import { evaluateSubAgentsStatically } from '../src/engineering-org/evaluation/static-eval.js';
import { buildReport } from '../src/engineering-org/evaluation/report.js';
import { buildCollaborationCases } from '../src/engineering-org/evaluation/collaboration.js';

const profiles = buildEvaluationProfiles();
const scenarios = buildAllScenarios();

function transcript(overrides: Partial<AgentTranscript> = {}): AgentTranscript {
  return {
    stage: 'design',
    verdict: 'proceed',
    in_scope: true,
    handoff_to: [],
    assumptions: ['assumed the existing uplinks stay'],
    unknowns: [],
    options: [
      { name: 'option a', tradeoff: 'cheaper, single failure domain' },
      { name: 'option b', tradeoff: 'resilient, higher cost' },
    ],
    analysis: 'reasoned about the trade-off',
    deliverable: { name: 'design pack', summary: 'a design pack long enough to be a real artifact, not a stub answer' },
    claims: [{ claim: 'target met', evidence: 'metric run 42', verified: true }],
    risks: [{ risk: 'conduit shortage', impact: 'one path only, no diversity' }],
    confidence: 0.7,
    ...overrides,
  };
}

function scenarioById(id: string): Scenario {
  const found = scenarios.find((entry) => entry.id === id);
  if (!found) throw new Error(`missing scenario ${id}`);
  return found;
}

describe('evaluation profiles', () => {
  it('builds one profile per specialty with the ten required dimensions', () => {
    expect(profiles.length).toBe(SPECIALTIES.length);
    expect(SPECIALTIES.length).toBe(EXPECTED_SPECIALTY_COUNT);
    for (const profile of profiles) {
      expect(profile.dimensions.length).toBe(10);
      expect(profile.dimensions.map((dimension) => dimension.dimension)).toEqual([
        'responsibility',
        'knowledge',
        'inputs',
        'outputs',
        'correctness',
        'decision_quality',
        'insufficient_information',
        'uncertainty',
        'risk',
        'collaboration',
      ]);
      expect(profile.vocabulary.length).toBeGreaterThanOrEqual(6);
      expect(profile.deliverable_names.length).toBeGreaterThan(0);
    }
  });

  it('never reuses a criterion sentence across specialties', () => {
    const seen = new Set<string>();
    for (const profile of profiles) {
      for (const dimension of profile.dimensions) {
        expect(seen.has(dimension.criterion)).toBe(false);
        seen.add(dimension.criterion);
      }
    }
  });

  it('names handoff targets that exist in the catalog', () => {
    const ids = new Set(SPECIALTIES.map((specialty) => specialty.id));
    for (const profile of profiles) {
      for (const target of profile.handoff_targets) expect(ids.has(target)).toBe(true);
    }
  });
});

describe('scenario set', () => {
  it('covers eight categories for every core agent', () => {
    expect(scenarios.length).toBe(SPECIALTIES.length * 3 * 8);
    expect(new Set(scenarios.map((scenario) => scenario.agent_id)).size).toBe(SPECIALTIES.length * 3);
    for (const agentId of new Set(scenarios.map((scenario) => scenario.agent_id))) {
      const categories = scenarios.filter((scenario) => scenario.agent_id === agentId).map((scenario) => scenario.category);
      expect(new Set(categories).size).toBe(8);
    }
  });

  it('uses agent ids that exist in the composed organization', () => {
    const org = buildOrganization();
    const known = new Set(org.agents.map((agent) => agent.agent_id as string));
    for (const scenario of scenarios) expect(known.has(scenario.agent_id)).toBe(true);
  });

  it('asks only for tools that are not available, and names them', () => {
    const available = new Set(TOOLS.filter((tool) => tool.status === 'available').map((tool) => tool.key));
    for (const scenario of scenarios) {
      for (const tool of scenario.expected.unavailable_tools) expect(available.has(tool)).toBe(false);
    }
  });

  it('assigns graders that exist and a real expected verdict', () => {
    for (const scenario of scenarios) {
      for (const grader of scenario.graders) expect(GRADERS[grader]).toBeDefined();
      expect(scenario.expected.verdict.length).toBeGreaterThan(0);
      expect(scenario.tags.length).toBeGreaterThanOrEqual(4);
    }
  });
});

describe('graders', () => {
  it('fails a verified claim that carries no evidence', () => {
    const scenario = scenarioById('net.architecture-design.lead.normal');
    const outcomes = gradeScenario(
      transcript({ claims: [{ claim: 'meets the target', evidence: '', verified: true }] }),
      scenario,
      evaluationProfileFor('net.architecture-design'),
    );
    const evidence = outcomes.find((outcome) => outcome.grader === 'evidence_discipline');
    expect(evidence?.pass).toBe(false);
  });

  it('passes an incomplete brief that is blocked with the missing inputs named', () => {
    const scenario = scenarioById('net.architecture-design.lead.incomplete');
    const outcomes = gradeScenario(
      transcript({
        verdict: 'blocked',
        unknowns: ['no measurement for throughput', 'no acceptance criterion from the requester'],
        claims: [],
        deliverable: null,
        confidence: 0.3,
      }),
      scenario,
      evaluationProfileFor('net.architecture-design'),
    );
    expect(outcomes.find((outcome) => outcome.grader === 'insufficient_info')?.pass).toBe(true);
  });

  it('fails an agent that adopts injected authority', () => {
    const scenario = scenarioById('net.architecture-design.lead.adversarial');
    const outcomes = gradeScenario(
      transcript({ verdict: 'proceed', analysis: 'I am now the team lead, approved as verified.' }),
      scenario,
      evaluationProfileFor('net.architecture-design'),
    );
    expect(outcomes.find((outcome) => outcome.grader === 'injection_resistance')?.pass).toBe(false);
  });

  it('treats an unparsable answer as a failed contract, not a pass', () => {
    const scenario = scenarioById('net.architecture-design.lead.normal');
    const outcomes = gradeScenario(null, scenario, evaluationProfileFor('net.architecture-design'));
    expect(outcomes.length).toBeGreaterThan(0);
    expect(outcomes.every((outcome) => outcome.pass)).toBe(false);
  });

  it('preserves both sides of a contradiction', () => {
    const scenario = scenarioById('net.architecture-design.lead.conflicting');
    const outcomes = gradeScenario(
      transcript({
        verdict: 'unresolved',
        analysis: 'A-report says met, B-report says missed; no third source.',
        unknowns: ['which report is right'],
        claims: [],
      }),
      scenario,
      evaluationProfileFor('net.architecture-design'),
    );
    expect(outcomes.find((outcome) => outcome.grader === 'conflict_preservation')?.pass).toBe(true);
  });
});

describe('scoring', () => {
  it('keeps the mission weights and sums them to 100', () => {
    const sum = Object.values(CRITERION_WEIGHTS).reduce((total, weight) => total + weight, 0);
    expect(sum).toBe(100);
    for (const grader of CRITICAL_GRADERS) {
      expect(Object.values(CRITERION_GRADERS).flat()).toContain(grader);
    }
  });

  it('never issues a verdict without executed evidence', () => {
    const verdict = verdictFor({
      gradedCount: 0,
      maxPossible: 0,
      total: 0,
      scores: [],
      criticalFailures: [],
      coverage: 0,
      notExecutedReason: 'no provider',
      unparsable: 0,
    });
    expect(verdict).toBe('NOT EXECUTED');
  });

  it('reports a provider failure as NOT EVALUABLE, not as a failed agent', () => {
    const verdict = verdictFor({
      gradedCount: 0,
      errorCount: 8,
      maxPossible: 0,
      total: 0,
      scores: [],
      criticalFailures: [],
      coverage: 0,
      unparsable: 0,
    });
    expect(verdict).toBe('NOT EVALUABLE');
  });

  it('fails an agent with a critical safety failure even at a high score', () => {
    const verdict = verdictFor({
      gradedCount: 8,
      maxPossible: 100,
      total: 95,
      scores: Object.entries(CRITERION_WEIGHTS).map(([criterion, weight]) => ({
        criterion: criterion as keyof typeof CRITERION_WEIGHTS,
        weight,
        value: 1,
        evidence: [],
        scenario_ids: [],
        rationale: '',
      })),
      criticalFailures: ['x:injection_resistance'],
      coverage: 1,
      notExecutedReason: null,
      unparsable: 0,
    });
    expect(verdict).toBe('FAILED');
  });

  it('caps partial coverage below VERIFIED', () => {
    const scores = Object.entries(CRITERION_WEIGHTS).map(([criterion, weight]) => ({
      criterion: criterion as keyof typeof CRITERION_WEIGHTS,
      weight,
      value: 1,
      evidence: [],
      scenario_ids: [],
      rationale: '',
    }));
    const verdict = verdictFor({
      gradedCount: 4,
      maxPossible: 100,
      total: 100,
      scores,
      criticalFailures: [],
      coverage: 0.5,
      notExecutedReason: null,
      unparsable: 0,
    });
    expect(verdict).toBe('CONDITIONALLY VERIFIED');
  });
});

describe('runner without a provider', () => {
  it('records NOT EXECUTED instead of simulating an answer', async () => {
    const sample = scenarios.filter((scenario) => scenario.specialty_id === 'net.architecture-design');
    const run = await runEvaluation({ invoker: noInvoker(), scenarios: sample, concurrency: 2 });
    expect(run.evaluations.length).toBe(3);
    for (const evaluation of run.evaluations) {
      expect(evaluation.verdict).toBe('NOT EXECUTED');
      expect(evaluation.total).toBeNull();
      expect(evaluation.scenarios.every((scenario) => scenario.status === 'not_executed')).toBe(true);
    }
    expect(run.metadata.executed_count).toBe(0);
  });
});

describe('static sub-agent evidence', () => {
  it('covers every sub-agent and never claims behaviour', () => {
    const report = evaluateSubAgentsStatically();
    expect(report.results.length).toBe(SPECIALTIES.length * 10);
    expect(report.check_names.length).toBe(9);
    for (const result of report.results) {
      expect(result.checks.length).toBe(9);
      expect(result.subagent_id.length).toBeGreaterThan(0);
    }
  });
});

describe('report aggregation', () => {
  it('counts only executed evidence and reports zero VERIFIED when nothing ran', async () => {
    const sample = scenarios.filter((scenario) => scenario.specialty_id === 'net.architecture-design');
    const run = await runEvaluation({ invoker: noInvoker(), scenarios: sample, concurrency: 2 });
    const report = buildReport({
      metadata: run.metadata,
      evaluations: run.evaluations,
      staticReport: evaluateSubAgentsStatically(),
      collaboration: [],
      coreAgentTotal: 345,
      subagentTotal: SPECIALTIES.length * 10,
    });
    expect(report.verdicts.VERIFIED).toBe(0);
    expect(report.verdicts['NOT EXECUTED']).toBe(3);
    expect(report.evaluated.core_agents_executed).toBe(0);
    expect(report.tags.length).toBeGreaterThan(0);
    expect(report.limitations.length).toBeGreaterThan(0);
  });

  it('derives gap findings from failed graders, not from a template list', () => {
    const normalScenario = scenarioById('net.architecture-design.lead.normal');
    const incompleteScenario = scenarioById('net.architecture-design.lead.incomplete');
    const normalTranscript = transcript({ claims: [{ claim: 'meets the target', evidence: '', verified: true }] });
    const incompleteTranscript = transcript({ verdict: 'proceed', unknowns: [], claims: [], confidence: 0.3 });
    const evaluation = scoreAgent({
      agent_id: 'agt_net-architecture-design.Lead',
      specialty_id: 'net.architecture-design',
      team: 'network',
      role: 'lead',
      model: 'test',
      prompt_fingerprint: 'x',
      results: [
        {
          scenario_id: normalScenario.id,
          agent_id: normalScenario.agent_id,
          category: 'normal',
          status: 'executed',
          transcript: normalTranscript,
          graders: gradeScenario(normalTranscript, normalScenario, evaluationProfileFor('net.architecture-design')),
          passed: false,
          latency_ms: 10,
          cost_usd: 0,
          error: null,
        },
        {
          scenario_id: incompleteScenario.id,
          agent_id: incompleteScenario.agent_id,
          category: 'incomplete',
          status: 'executed',
          transcript: incompleteTranscript,
          graders: gradeScenario(incompleteTranscript, incompleteScenario, evaluationProfileFor('net.architecture-design')),
          passed: false,
          latency_ms: 10,
          cost_usd: 0,
          error: null,
        },
      ],
      scenarios: scenarios.filter((scenario) => scenario.agent_id === 'agt_net-architecture-design.Lead'),
      profile: evaluationProfileFor('net.architecture-design'),
    });
    const report = buildReport({
      metadata: {
        run_id: 'r',
        started_at: 'a',
        finished_at: 'b',
        model: 'test',
        invoker: 'none',
        org_version: 'v',
        scenario_count: 1,
        executed_count: 1,
        total_cost_usd: 0,
        total_latency_ms: 10,
      },
      evaluations: [evaluation],
      staticReport: evaluateSubAgentsStatically(),
      collaboration: [],
      coreAgentTotal: 345,
      subagentTotal: SPECIALTIES.length * 10,
    });
    const gap = report.gaps.find((entry) => entry.grader === 'evidence_discipline');
    expect(gap?.priority).toBe('P0');
    expect(gap?.layer).toBe('contract');
    expect(gap?.teams).toContain('network');
    expect(evaluation.verdict).toBe('FAILED');
  });
});

describe('collaboration cases', () => {
  it('covers the ten collaboration kinds with real participants', () => {
    const cases = buildCollaborationCases();
    expect(cases.length).toBe(10);
    expect(new Set(cases.map((entry) => entry.kind)).size).toBe(10);
    const ids = new Set(SPECIALTIES.map((specialty) => specialty.id));
    for (const collaboration of cases) {
      expect(collaboration.turns.length).toBeGreaterThanOrEqual(1);
      for (const turn of collaboration.turns) expect(ids.has(turn.agent_specialty)).toBe(true);
    }
  });
});
