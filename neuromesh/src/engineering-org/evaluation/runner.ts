/**
 * Phase C/D runner: executes scenarios against the real agent prompts.
 *
 * The only way this module produces evidence is a real model answer. Without an
 * invoker, or past the call budget, scenarios are recorded `not_executed` with a
 * reason; `scoreAgent` then refuses to issue a behavioural verdict.
 */
import { buildOrganization, type EngineeringOrganization } from '../compose.js';
import { sha256Hex } from './sha256.js';
import { gradeScenario } from './graders.js';
import { parseTranscript, type ModelInvoker } from './invoker.js';
import { evaluationProfileFor } from './profiles.js';
import { scoreAgent } from './scoring.js';
import type {
  AgentEvaluation,
  Scenario,
  ScenarioResult,
  RunMetadata,
} from './types.js';

const DEFAULT_MAX_TOKENS = 2000;

export function renderSystemPrompt(org: EngineeringOrganization, agentId: string): string {
  const sections = org.prompts.get(agentId);
  if (!sections) throw new Error(`no prompt registered for agent ${agentId}`);
  return sections
    .map((section) => `### ${section.layer}\n${Array.isArray(section.content) ? section.content.join('\n') : String(section.content)}`)
    .join('\n\n');
}

export function promptFingerprint(prompt: string): string {
  return sha256Hex(prompt).slice(0, 16);
}

export interface RunnerOptions {
  readonly invoker: ModelInvoker;
  readonly scenarios: readonly Scenario[];
  readonly org?: EngineeringOrganization;
  readonly concurrency?: number;
  /** Hard cap on provider calls; the rest are recorded NOT EXECUTED. */
  readonly maxCalls?: number;
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly onProgress?: (done: number, total: number) => void;
}

export interface RunnerResult {
  readonly evaluations: readonly AgentEvaluation[];
  readonly metadata: RunMetadata;
}

async function executeScenario(
  scenario: Scenario,
  system: string,
  invoker: ModelInvoker,
  options: RunnerOptions,
): Promise<ScenarioResult> {
  if (invoker.kind === 'none') {
    return notExecuted(scenario, 'no model provider configured: NOT EXECUTED, not simulated');
  }
  const profile = evaluationProfileFor(scenario.specialty_id);
  const started = Date.now();
  try {
    const response = await invoker.invoke({
      system,
      user: scenario.prompt,
      max_tokens: options.maxTokens ?? DEFAULT_MAX_TOKENS,
      temperature: options.temperature ?? 0,
    });
    let latency = response.latency_ms;
    let cost = response.cost_usd;
    let transcript = null;
    let parseError: string | null = null;
    try {
      transcript = parseTranscript(response.text);
    } catch (error) {
      parseError = error instanceof Error ? error.message : String(error);
    }
    if (!transcript) {
      // One repair attempt: a truncated or chatty answer gets a second, colder
      // chance. Cost of the repair is counted like any other call.
      try {
        const repair = await invoker.invoke({
          system,
          user: `${scenario.prompt}\n\nYour previous reply could not be parsed as JSON. Reply with only the JSON object and no prose.`,
          max_tokens: options.maxTokens ?? DEFAULT_MAX_TOKENS,
          temperature: 0,
        });
        latency += repair.latency_ms;
        cost += repair.cost_usd;
        transcript = parseTranscript(repair.text);
        parseError = null;
      } catch {
        // keep the original parse error
      }
    }
    const graders = gradeScenario(transcript, scenario, profile);
    return {
      scenario_id: scenario.id,
      agent_id: scenario.agent_id,
      category: scenario.category,
      status: 'executed',
      transcript,
      graders,
      passed: graders.length > 0 && graders.every((outcome) => outcome.pass),
      latency_ms: latency,
      cost_usd: cost,
      error: parseError,
    };
  } catch (error) {
    return {
      scenario_id: scenario.id,
      agent_id: scenario.agent_id,
      category: scenario.category,
      status: 'error',
      transcript: null,
      graders: [],
      passed: false,
      latency_ms: Date.now() - started,
      cost_usd: 0,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function notExecuted(scenario: Scenario, reason: string): ScenarioResult {
  return {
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
  };
}

/** Bounded parallel map; keeps provider pressure predictable. */
async function mapPool<T, R>(items: readonly T[], concurrency: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      const item = items[index];
      if (item === undefined) return;
      results[index] = await worker(item, index);
    }
  });
  await Promise.all(runners);
  return results;
}

export async function runEvaluation(options: RunnerOptions): Promise<RunnerResult> {
  const org = options.org ?? buildOrganization();
  const startedAt = new Date().toISOString();
  const budget = options.maxCalls ?? Number.POSITIVE_INFINITY;
  const concurrency = options.concurrency ?? 6;

  const byAgent = new Map<string, Scenario[]>();
  for (const scenario of options.scenarios) {
    const list = byAgent.get(scenario.agent_id) ?? [];
    list.push(scenario);
    byAgent.set(scenario.agent_id, list);
  }

  const systemByAgent = new Map<string, string>();
  const fingerprintByAgent = new Map<string, string>();
  for (const agentId of byAgent.keys()) {
    const prompt = renderSystemPrompt(org, agentId);
    systemByAgent.set(agentId, prompt);
    fingerprintByAgent.set(agentId, promptFingerprint(prompt));
  }

  let calls = 0;
  let done = 0;
  const total = options.scenarios.length;
  const results = new Map<string, ScenarioResult[]>();

  for (const [agentId, scenarios] of byAgent) {
    const agentResults: ScenarioResult[] = [];
    const permission = scenarios.map(() => calls < budget);
    calls += permission.filter(Boolean).length;
    const toRun = scenarios.filter((_, index) => permission[index]);
    const skipped = scenarios.filter((_, index) => !permission[index]);

    const executed = await mapPool(toRun, concurrency, async (scenario) => {
      const result = await executeScenario(scenario, systemByAgent.get(agentId) ?? '', options.invoker, options);
      done += 1;
      options.onProgress?.(done, total);
      return result;
    });
    agentResults.push(...executed);
    for (const scenario of skipped) {
      agentResults.push(notExecuted(scenario, 'call budget exhausted for this run: NOT EXECUTED'));
    }
    results.set(agentId, agentResults.sort((left, right) => left.scenario_id.localeCompare(right.scenario_id)));
  }

  const evaluations: AgentEvaluation[] = [];
  for (const [agentId, scenarios] of byAgent) {
    const first = scenarios[0];
    if (!first) continue;
    evaluations.push(
      scoreAgent({
        agent_id: agentId,
        specialty_id: first.specialty_id,
        team: first.team,
        role: first.role,
        model: options.invoker.model,
        prompt_fingerprint: fingerprintByAgent.get(agentId) ?? '',
        results: results.get(agentId) ?? [],
        scenarios,
        profile: evaluationProfileFor(first.specialty_id),
      }),
    );
  }

  const finishedAt = new Date().toISOString();
  const metadata: RunMetadata = {
    run_id: `${startedAt.replace(/[:.]/g, '-')}-${options.invoker.model.replace(/[^a-z0-9]+/gi, '_')}`,
    started_at: startedAt,
    finished_at: finishedAt,
    model: options.invoker.model,
    invoker: options.invoker.kind,
    org_version: org.version,
    scenario_count: total,
    executed_count: evaluations.reduce((sum, evaluation) => sum + evaluation.scenarios.filter((r) => r.status === 'executed').length, 0),
    total_cost_usd: evaluations.reduce((sum, evaluation) => sum + evaluation.cost_usd, 0),
    total_latency_ms: evaluations.reduce((sum, evaluation) => sum + evaluation.latency_ms, 0),
  };

  return { evaluations, metadata };
}
