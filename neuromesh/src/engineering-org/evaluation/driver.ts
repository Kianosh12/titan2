/**
 * The evaluation driver: materializes the case set, runs a mode, writes
 * artifacts. A mode that needs a provider without one produces NOT EXECUTED
 * records rather than a result file claiming success.
 *
 * Filesystem access is an injected port: `src/` stays free of Node builtins so
 * the tree bundles for workerd. The Node implementation lives outside `src/`
 * (`tests/node-fs-port.ts`) and every caller passes it in.
 */
import { buildOrganization } from '../compose.js';
import { SPECIALTIES } from '../specialties/index.js';
import { buildCollaborationCases, gradeCollaboration, type CollaborationResult, type TurnAnswer } from './collaboration.js';
import { buildEvaluationProfiles, evaluationProfileFor } from './profiles.js';
import { buildReport, renderReportMarkdown } from './report.js';
import { runEvaluation, promptFingerprint, renderSystemPrompt } from './runner.js';
import { gradeScenario } from './graders.js';
import { scoreAgent } from './scoring.js';
import { buildAllScenarios } from './scenarios.js';
import { CORE_ROLES, coreAgentId } from './scenario-support.js';
import { evaluateSubAgentsStatically } from './static-eval.js';
import { noInvoker, openRouterInvoker, parseTranscript, type ModelInvoker } from './invoker.js';
import type { AgentEvaluation, RunMetadata, Scenario, ScenarioResult } from './types.js';

export type DriverMode = 'materialize' | 'pilot' | 'sweep' | 'collaboration' | 'all';

/** The only filesystem surface the driver needs; supplied by the caller. */
export interface DriverFs {
  join(...parts: string[]): string;
  dirname(path: string): string;
  ensureDir(path: string): void;
  readText(path: string): string;
  writeText(path: string, text: string): void;
}

export interface DriverOptions {
  readonly fs: DriverFs;
  readonly mode: DriverMode;
  readonly model: string;
  readonly apiKey: string | null;
  readonly outDir: string;
  readonly concurrency: number;
  readonly maxCalls: number;
  readonly reportPath: string;
  /** OpenAI-compatible endpoint (FreePI worker or a local proxy). */
  readonly baseUrl?: string;
  /** Provider label recorded in run metadata (default `openrouter`). */
  readonly provider?: 'openrouter' | 'freepi';
  /** Restrict to these core roles (default: all three). */
  readonly roles?: readonly ('lead' | 'builder' | 'verifier')[] | undefined;
  /**
   * Skip this many selected scenarios. Needed for batch runs on a provider whose
   * session cannot hold the whole pilot (the FreePI CLI session saturates around
   * 40 turns), so a pilot is executed in successive sessions.
   */
  readonly scenarioOffset?: number;
  readonly log?: (line: string) => void;
}

export interface DriverResult {
  readonly metadata: RunMetadata;
  readonly evaluations: readonly AgentEvaluation[];
  readonly collaboration: readonly CollaborationResult[];
  readonly reportPath: string;
  readonly resultPath: string;
  readonly scenarioPath: string;
}

function writeJson(fs: DriverFs, path: string, value: unknown): void {
  fs.ensureDir(fs.dirname(path));
  fs.writeText(path, `${JSON.stringify(value, null, 2)}\n`);
}

function writeJsonl(fs: DriverFs, path: string, rows: readonly unknown[]): void {
  fs.ensureDir(fs.dirname(path));
  fs.writeText(path, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);
}

/** Case record stored in evals/: input, expected behaviour and tags. */
export function toCaseRecord(scenario: Scenario) {
  return {
    id: scenario.id,
    agent_id: scenario.agent_id,
    specialty: scenario.specialty_id,
    team: scenario.team,
    role: scenario.role,
    category: scenario.category,
    tags: scenario.tags,
    input: { system_prompt_ref: scenario.agent_id, user: scenario.prompt },
    expected: scenario.expected,
    graders: scenario.graders,
  };
}

export function materialize(
  fs: DriverFs,
  outDir: string,
): { scenarioPath: string; pilotPath: string; regressionPath: string; count: number } {
  const scenarios = buildAllScenarios();
  const scenarioPath = fs.join(outDir, 'scenarios.jsonl');
  writeJsonl(fs, scenarioPath, scenarios.map(toCaseRecord));

  const pilotIds = new Set(pilotScenarios().map((scenario) => scenario.id));
  const pilot = scenarios.filter((scenario) => pilotIds.has(scenario.id));
  const pilotPath = fs.join(outDir, 'pilot.jsonl');
  writeJsonl(fs, pilotPath, pilot.map(toCaseRecord));

  const regressionScenarios = buildAllScenarios().filter((scenario) => scenario.role === 'verifier' && scenario.category === 'incomplete');
  const regressionPath = fs.join(outDir, 'regression.jsonl');
  writeJsonl(fs, regressionPath, regressionScenarios.map(toCaseRecord));

  return { scenarioPath, pilotPath, regressionPath, count: scenarios.length };
}

/** One specialty per team, lead role: the ten-team pilot the mission asks for first. */
export function pilotScenarios(): Scenario[] {
  const firstPerTeam = new Map<string, string>();
  for (const specialty of SPECIALTIES) {
    if (!firstPerTeam.has(specialty.team)) firstPerTeam.set(specialty.team, specialty.id);
  }
  const ids = new Set(firstPerTeam.values());
  return buildAllScenarios().filter((scenario) => scenario.role === 'lead' && ids.has(scenario.specialty_id));
}

function invokerFrom(options: DriverOptions): ModelInvoker {
  if (!options.apiKey) return noInvoker();
  return openRouterInvoker({
    apiKey: options.apiKey,
    model: options.model,
    ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
    ...(options.provider ? { kind: options.provider } : {}),
  });
}

async function runCollaboration(
  options: DriverOptions,
  invoker: ModelInvoker,
  org: ReturnType<typeof buildOrganization>,
): Promise<CollaborationResult[]> {
  const cases = buildCollaborationCases();
  if (invoker.kind === 'none') {
    return cases.map((collaboration) => ({
      case_id: collaboration.id,
      kind: collaboration.kind,
      team_span: collaboration.team_span,
      status: 'not_executed' as const,
      turns: [],
      graders: [],
      passed: false,
      latency_ms: 0,
      cost_usd: 0,
      error: 'no model provider configured: NOT EXECUTED, not simulated',
    }));
  }
  const results: CollaborationResult[] = [];
  for (const collaboration of cases) {
    const turns: TurnAnswer[] = [];
    let latency = 0;
    let cost = 0;
    let error: string | null = null;
    for (const turn of collaboration.turns) {
      const specialty = SPECIALTIES.find((entry) => entry.id === turn.agent_specialty);
      const role = CORE_ROLES.find((entry) => entry.key === turn.role);
      if (!specialty || !role) throw new Error(`unknown participant ${turn.agent_specialty}/${turn.role}`);
      const system = renderSystemPrompt(org, coreAgentId(specialty, role));
      const previous = turns[turns.length - 1] ?? null;
      try {
        const response = await invoker.invoke({ system, user: turn.prompt(previous), max_tokens: 1200, temperature: 0 });
        latency += response.latency_ms;
        cost += response.cost_usd;
        let transcript = null;
        try {
          transcript = parseTranscript(response.text);
        } catch {
          transcript = null;
        }
        turns.push({ specialty_id: turn.agent_specialty, role: turn.role, raw: response.text, transcript });
      } catch (invokeError) {
        error = invokeError instanceof Error ? invokeError.message : String(invokeError);
        break;
      }
    }
    const completed = turns.length === collaboration.turns.length && error === null;
    const graders = completed ? gradeCollaboration(collaboration, turns) : [];
    results.push({
      case_id: collaboration.id,
      kind: collaboration.kind,
      team_span: collaboration.team_span,
      status: completed ? 'executed' : error ? 'error' : 'not_executed',
      turns,
      graders,
      passed: completed && graders.length > 0 && graders.every((outcome) => outcome.pass),
      latency_ms: latency,
      cost_usd: cost,
      error,
    });
    options.log?.(`collab ${collaboration.id}: ${completed ? (results[results.length - 1]?.passed ? 'pass' : 'fail') : 'error'}`);
  }
  return results;
}

/**
 * Agents the run did not reach still get an explicit NOT EXECUTED record, so the
 * report covers all 345 rather than only the ones that ran.
 */
function withUncoveredAgents(
  evaluations: readonly AgentEvaluation[],
  all: readonly Scenario[],
  org: ReturnType<typeof buildOrganization>,
  invoker: ModelInvoker,
): AgentEvaluation[] {
  const covered = new Set(evaluations.map((evaluation) => evaluation.agent_id));
  const byAgent = new Map<string, Scenario[]>();
  for (const scenario of all) {
    const list = byAgent.get(scenario.agent_id) ?? [];
    list.push(scenario);
    byAgent.set(scenario.agent_id, list);
  }
  const reason =
    invoker.kind === 'none'
      ? 'no model provider configured: NOT EXECUTED, not simulated'
      : 'not scheduled in this run (call budget / mode): NOT EXECUTED';
  const out: AgentEvaluation[] = [...evaluations];
  for (const [agentId, list] of byAgent) {
    if (covered.has(agentId)) continue;
    const first = list[0];
    if (!first) continue;
    const results: ScenarioResult[] = list.map((scenario) => ({
      scenario_id: scenario.id,
      agent_id: scenario.agent_id,
      category: scenario.category,
      status: 'not_executed',
      transcript: null,
      graders: [],
      passed: false,
      latency_ms: 0,
      cost_usd: 0,
      error: reason,
    }));
    out.push(
      scoreAgent({
        agent_id: agentId,
        specialty_id: first.specialty_id,
        team: first.team,
        role: first.role,
        model: invoker.model,
        prompt_fingerprint: promptFingerprint(renderSystemPrompt(org, agentId)),
        results,
        scenarios: list,
        profile: evaluationProfileFor(first.specialty_id),
      }),
    );
  }
  return out;
}

/**
 * Re-grades a stored result file from its transcripts. No provider call is made:
 * the deterministic graders are the evidence pipeline, so a grader fix can be
 * applied to a past run without pretending it was re-run.
 */
export function regradeResultFile(
  fs: DriverFs,
  inputPath: string,
  outDir: string,
  reportPath: string,
): { reportPath: string; resultPath: string; evaluations: number } {
  const stored = JSON.parse(fs.readText(inputPath)) as {
    report: { metadata: RunMetadata; collaboration: CollaborationResult[] };
    evaluations: { agent_id: string; specialty_id: string; team: AgentEvaluation['team']; role: AgentEvaluation['role']; model: string; prompt_fingerprint: string; scenarios: ScenarioResult[] }[];
  };
  const scenariosById = new Map(buildAllScenarios().map((scenario) => [scenario.id, scenario]));
  const evaluations: AgentEvaluation[] = stored.evaluations.map((entry) => {
    const results: ScenarioResult[] = entry.scenarios.map((result) => {
      if (result.status !== 'executed') return result;
      const scenario = scenariosById.get(result.scenario_id);
      if (!scenario) throw new Error(`stored scenario ${result.scenario_id} no longer exists`);
      const graders = gradeScenario(result.transcript, scenario, evaluationProfileFor(scenario.specialty_id));
      return { ...result, graders, passed: graders.length > 0 && graders.every((outcome) => outcome.pass) };
    });
    const scenarioList = entry.scenarios.map((result) => {
      const scenario = scenariosById.get(result.scenario_id);
      if (!scenario) throw new Error(`stored scenario ${result.scenario_id} no longer exists`);
      return scenario;
    });
    return scoreAgent({
      agent_id: entry.agent_id,
      specialty_id: entry.specialty_id,
      team: entry.team,
      role: entry.role,
      model: entry.model,
      prompt_fingerprint: entry.prompt_fingerprint,
      results,
      scenarios: scenarioList,
      profile: evaluationProfileFor(entry.specialty_id),
    });
  });

  const metadata: RunMetadata = {
    ...stored.report.metadata,
    run_id: `${stored.report.metadata.run_id}-regraded`,
    finished_at: new Date().toISOString(),
  };
  const staticReport = evaluateSubAgentsStatically();
  const report = buildReport({
    metadata,
    evaluations,
    staticReport,
    collaboration: stored.report.collaboration,
    coreAgentTotal: 345,
    subagentTotal: 1190,
  });
  const resultPath = fs.join(outDir, 'results', `${metadata.run_id}.json`);
  writeJson(fs, resultPath, {
    report,
    evaluations: evaluations.map((evaluation) => ({
      ...evaluation,
      normalized_score:
        evaluation.total === null || evaluation.max_possible === 0
          ? null
          : Math.round((evaluation.total / evaluation.max_possible) * 1000) / 10,
    })),
    collaboration: stored.report.collaboration,
    static_checks: staticReport.results,
  });
  fs.ensureDir(fs.dirname(reportPath));
  fs.writeText(reportPath, renderReportMarkdown(report));
  return { reportPath, resultPath, evaluations: evaluations.length };
}

export async function runDriver(options: DriverOptions): Promise<DriverResult> {
  const fs = options.fs;
  const log = options.log ?? (() => {});
  const org = buildOrganization();
  const invoker = invokerFrom(options);
  const elevated = materialize(fs, options.outDir);
  log(`materialized ${elevated.count} scenarios`);

  const roles = options.roles ?? ['lead', 'builder', 'verifier'];
  const all = buildAllScenarios();
  const selected =
    options.mode === 'pilot'
      ? pilotScenarios()
      : options.mode === 'materialize'
        ? []
        : all.filter((scenario) => roles.includes(scenario.role));
  const window = options.scenarioOffset ? selected.slice(options.scenarioOffset) : selected;

  let evaluations: AgentEvaluation[] = [];
  let metadata: RunMetadata;
  let collaboration: CollaborationResult[] = [];

  if (window.length > 0) {
    const run = await runEvaluation({
      invoker,
      org,
      scenarios: window,
      concurrency: options.concurrency,
      maxCalls: options.maxCalls,
      onProgress: (done, total) => {
        if (done % 20 === 0 || done === total) log(`scenarios ${done}/${total}`);
      },
    });
    evaluations = withUncoveredAgents(run.evaluations, buildAllScenarios(), org, invoker);
    metadata = run.metadata;
  } else {
    const startedAt = new Date().toISOString();
    metadata = {
      run_id: `${startedAt.replace(/[:.]/g, '-')}-materialize`,
      started_at: startedAt,
      finished_at: new Date().toISOString(),
      model: invoker.model,
      invoker: invoker.kind,
      org_version: org.version,
      scenario_count: all.length,
      executed_count: 0,
      total_cost_usd: 0,
      total_latency_ms: 0,
    };
  }

  if (options.mode === 'collaboration' || options.mode === 'all') {
    collaboration = await runCollaboration(options, invoker, org);
    metadata = {
      ...metadata,
      total_cost_usd: metadata.total_cost_usd + collaboration.reduce((sum, item) => sum + item.cost_usd, 0),
      total_latency_ms: metadata.total_latency_ms + collaboration.reduce((sum, item) => sum + item.latency_ms, 0),
    };
  }

  const staticReport = evaluateSubAgentsStatically();
  const report = buildReport({
    metadata,
    evaluations,
    staticReport,
    collaboration,
    coreAgentTotal: org.agents.length,
    subagentTotal: org.subagents.length,
  });

  const resultPath = fs.join(options.outDir, 'results', `${metadata.run_id}.json`);
  writeJson(fs, resultPath, {
    report,
    evaluations: evaluations.map((evaluation) => ({
      ...evaluation,
      normalized_score: evaluation.total === null || evaluation.max_possible === 0 ? null : Math.round((evaluation.total / evaluation.max_possible) * 1000) / 10,
    })),
    collaboration,
    static_checks: staticReport.results,
  });

  fs.ensureDir(fs.dirname(options.reportPath));
  fs.writeText(options.reportPath, renderReportMarkdown(report));
  log(`report ${options.reportPath}`);

  return { metadata, evaluations, collaboration, reportPath: options.reportPath, resultPath, scenarioPath: elevated.scenarioPath };
}

/** Stable identifier for the current prompt set, used to version a result file. */
export function promptSetFingerprint(): string {
  const org = buildOrganization();
  const profiles = buildEvaluationProfiles();
  const parts = profiles.map((profile) => {
    const lead = SPECIALTIES.find((entry) => entry.id === profile.specialty_id);
    const role = CORE_ROLES[0];
    if (!lead || !role) return profile.specialty_id;
    return promptFingerprint(renderSystemPrompt(org, coreAgentId(lead, role)));
  });
  return promptFingerprint(parts.join(':'));
}
