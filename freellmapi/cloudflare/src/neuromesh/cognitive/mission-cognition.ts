/**
 * Mission ⇄ cognitive runtime wiring.
 *
 * The central brain runs one full cycle per mission attempt: it reads the
 * mission, decides a mission-level strategy and names the team brains that must
 * act. Its executive stage starts those team brains, each of which runs its own
 * cycle with its own cycle id, ownership and plan. Their decision, plan and
 * evaluation come back as the central brain's executive report, and the central
 * evaluation judges it. The resulting strategy block is handed to the mission's
 * Planner, which still authors the task graph.
 *
 * Fail-open by design: a cognition failure is recorded as an event and the
 * mission continues on its normal path, because Stage 1 cognition advises the
 * mission rather than replacing any existing role.
 */
import type {
  AvailableEvidence,
  EvaluationOutput,
  ExecutiveInput,
  ExecutionReport,
  Plan,
  StepExecutionResult,
} from '../../../../../neuromesh/src/cognitive/contracts.js';
import { CognitiveEngineRegistry, CognitiveRuntime } from '../../../../../neuromesh/src/cognitive/index.js';
import { makeCycleId } from '../../../../../neuromesh/src/cognitive/runtime.js';
import type { CognitiveCycleResult } from '../../../../../neuromesh/src/cognitive/runtime.js';
import type { BrainDecision } from '../../../../../neuromesh/src/contracts/decision.js';
import type { MissionDefinition } from '../../../../../neuromesh/src/contracts/mission.js';
import type { BrainOwnership } from '../../../../../neuromesh/src/contracts/ownership.js';
import type { BrainContractV2 } from '../../../../../neuromesh/src/contracts/local-brain.js';
import { TEAMS } from '../../../../../neuromesh/src/engineering-org/teams.js';
import { specialtiesOfTeam } from '../../../../../neuromesh/src/engineering-org/specialties/index.js';
import type { TeamKey } from '../../../../../neuromesh/src/engineering-org/types.js';
import { brainForTeam, cognitiveOrganization, type CognitiveOrganization } from './brains.js';
import {
  buildCycleEngines,
  normalizeAnalysis,
  parseAnalysisJson,
  type AnalysisPort,
  type CycleAnalysis,
  type DelegateOutcome,
} from './engines.js';

/** Model port: exactly what the mission's planner model exposes. */
export interface CognitionModel {
  complete(opts: { system: string; user: string; requestedModel: string | null }): Promise<{
    content: string;
    model_id?: string;
    platform?: string;
    usage?: unknown;
  }>;
}

export interface CognitionEvent {
  kind: string;
  payload: Record<string, unknown>;
}

export interface CycleSummary {
  brain_id: string;
  team: string | null;
  cycle_id: string;
  status: string;
  decision_id: string | null;
  plan_id: string | null;
  plan_steps: number;
  evaluation: EvaluationOutput | null;
  strategy: string;
  error: string | null;
}

export interface MissionCognitionResult {
  applied: boolean;
  degraded_reason: string | null;
  cycles: CycleSummary[];
  /** Handed to the Planner: strategy and the team focus lines. */
  strategy: string | null;
  model: { model_id: string; platform: string } | null;
  latency_ms: number;
}

export interface MissionCognitionOptions {
  mission: MissionDefinition;
  model: CognitionModel;
  /** Cycle generation seed; a resume uses a new one so cycles never collide. */
  generation: string;
  now: () => string;
  emit: (event: CognitionEvent) => Promise<void> | void;
  /** Cycle ids already on record for this mission, so a replay adds none. */
  existing_cycle_ids?: ReadonlySet<string>;
  /** Extra evidence (mission lessons, briefs) the brains may reason over. */
  evidence?: AvailableEvidence[];
  /** Teams the central brain may activate in one attempt. */
  max_team_cycles?: number;
  organization?: CognitiveOrganization;
}

const DEFAULT_MAX_TEAM_CYCLES = 3;

function ownershipOf(org: CognitiveOrganization, brain: BrainContractV2): BrainOwnership {
  const found = org.ownerships.find((entry) => entry.brain_id === brain.brain_id);
  if (!found) throw new Error(`no ownership for brain ${brain.brain_id}`);
  return found;
}

function cycleRequest(input: {
  mission: MissionDefinition;
  brain: BrainContractV2;
  ownership: BrainOwnership;
  evidence: AvailableEvidence[];
  seed: string;
}) {
  return {
    mission: input.mission,
    brain: input.brain,
    ownership: input.ownership,
    evidence: input.evidence,
    knowledge_queries: [
      { query_id: 'q_mission', text: input.mission.objective, required: true },
      {
        query_id: 'q_evidence',
        text: input.mission.criteria.map((criterion) => criterion.description).join(' '),
        required: false,
      },
    ],
    decision_options: [],
    cycle_seed: input.seed,
    policy: { max_attempts_per_stage: 1 },
  };
}

function runtimeFor(
  brain: BrainContractV2,
  options: MissionCognitionOptions,
  engines: ReturnType<typeof buildCycleEngines>,
) {
  const registry = new CognitiveEngineRegistry();
  for (const engine of engines) {
    registry.register(engine as never, { allowModelInference: true, allowNondeterministic: true });
  }
  return new CognitiveRuntime({
    engines: registry,
    authority: { brains: [brain] },
    clock: { now: options.now },
    allow_model_inference: true,
  });
}

function teamCatalogText(org: CognitiveOrganization): string {
  return org.teams
    .map((brain) => {
      const key = brain.brain_id.replace(/^brn_team_/, '');
      const title = TEAMS.find((team) => team.key === key)?.name ?? brain.name;
      return `- ${key}: ${title} — ${brain.charter}`;
    })
    .join('\n');
}

/**
 * Central-brain coordination rule used when the model names no team: the team
 * whose key, name or domain the mission objective talks about is the one that
 * owns the work; failing that, the teams owning the mission's assigned domains.
 * Traceable through the `cognition.activation_derived` event.
 */
function deriveTeamActivations(
  org: CognitiveOrganization,
  mission: MissionDefinition,
  limit: number,
): { teams: { team: string; focus: string }[]; reason: string } {
  const text = `${mission.title} ${mission.objective}`.toLowerCase();
  const scored = org.teams
    .map((brain) => {
      const key = brain.brain_id.replace(/^brn_team_/, '');
      const spec = TEAMS.find((team) => team.key === key);
      const tokens = [key, spec?.name ?? '', spec?.domain ?? brain.domain]
        .join(' ')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((token) => token.length >= 4 && token !== 'engineering');
      const score = tokens.filter((token) => text.includes(token)).length;
      return { key, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, limit);
  if (scored.length > 0) {
    return {
      teams: scored.map((entry) => ({
        team: entry.key,
        focus: 'own the part of the objective that names this team',
      })),
      reason: 'objective names the team',
    };
  }
  return { teams: [], reason: 'objective names no team; the central brain plans alone' };
}

function analysisPrompt(input: {
  brain: BrainContractV2;
  mission: MissionDefinition;
  focus?: string;
  catalog?: string;
  evidence: AvailableEvidence[];
}): { system: string; user: string } {
  const role =
    input.brain.type === 'central'
      ? 'You are the central brain of a ten-team engineering organization. You own mission-level understanding, strategy and team coordination.'
      : `You are the ${input.brain.name}: a team brain inside a central brain's organization. You own team-level understanding and planning.`;
  const system = [
    role,
    'Answer with ONE JSON object and nothing else. Schema:',
    '{"intent":string,"facts":[string],"unknowns":[string],"concepts":[string],',
    '"conflicts":[{"terms":[string,string],"description":string,"severity":"low|medium|high"}],',
    '"hypotheses":[{"statement":string,"assumptions":[string],"uncertainty":0..1}],',
    '"steps":[{"action":string,"expected_outcome":string,"verification":string,"depends_on":[number]}],',
    '"risks":[string],"team_activations":[{"team":string,"focus":string}],"rationale":string}',
    'Rules: every step carries a concrete verification; never claim work was done; keep to 2-4 steps;',
    'depends_on lists the 1-based positions of the earlier steps this step needs finished first; the first step returns [];',
    'a central brain names 1-3 teams (exact keys from the catalog) whose domain the objective touches, each with a one-line focus; return [] only when no team applies;',
    'a team brain returns no team_activations.',
  ].join('\n');
  const lines = [
    `Mission: ${input.mission.title}`,
    `Objective: ${input.mission.objective}`,
    `Constraints: ${input.mission.constraints.join('; ') || 'none'}`,
    `Acceptance criteria: ${input.mission.criteria.map((criterion) => criterion.description).join('; ') || 'none'}`,
    `Your domain: ${input.brain.domain}`,
    `Your charter: ${input.brain.charter ?? ''}`,
  ];
  if (input.focus) lines.push(`Your assigned focus: ${input.focus}`);
  if (input.catalog) lines.push('Team catalog (team key: charter):', input.catalog);
  if (input.evidence.length > 0) {
    lines.push('Evidence you may cite:');
    for (const entry of input.evidence.slice(0, 8)) lines.push(`- [${entry.evidence_id}] ${entry.statement}`);
  }
  return { system, user: lines.join('\n') };
}

function analysisPort(options: MissionCognitionOptions, prompt: { system: string; user: string }): AnalysisPort {
  return async (): Promise<CycleAnalysis> => {
    const reply = await options.model.complete({ ...prompt, requestedModel: null });
    const model = {
      model_id: reply.model_id ?? 'unknown',
      platform: reply.platform ?? 'unknown',
      usage: reply.usage,
    };
    let parsed: unknown;
    try {
      parsed = parseAnalysisJson(reply.content);
    } catch (error) {
      throw new Error(`${model.model_id} reply was not JSON: ${(error as Error).message}`);
    }
    return normalizeAnalysis(parsed, model);
  };
}

function strategyLine(
  brain: BrainContractV2,
  decision: BrainDecision | null,
  plan: Plan | null,
  evaluation: EvaluationOutput | null,
): string {
  const name = brain.type === 'central' ? 'Central Brain' : brain.name;
  const action = decision?.selected_action ?? plan?.plan_id ?? 'no decision';
  const verdict = evaluation?.verdict ?? 'not-evaluated';
  return `${name}: ${action} (${verdict})`;
}

async function runCycleFor(input: {
  options: MissionCognitionOptions;
  org: CognitiveOrganization;
  brain: BrainContractV2;
  team: string | null;
  focus?: string;
  catalog?: string;
  delegate: (analysis: AnalysisPort) => (executive: ExecutiveInput) => Promise<DelegateOutcome>;
}): Promise<{ summary: CycleSummary; analysis: CycleAnalysis | null; result: CognitiveCycleResult | null }> {
  const { options, org, brain, team } = input;
  const cycleId = makeCycleId(String(options.mission.mission_id), brain.brain_id, options.generation);
  const base: CycleSummary = {
    brain_id: brain.brain_id,
    team,
    cycle_id: cycleId,
    status: 'failed',
    decision_id: null,
    plan_id: null,
    plan_steps: 0,
    evaluation: null,
    strategy: '',
    error: null,
  };
  if (options.existing_cycle_ids?.has(cycleId)) {
    await options.emit({
      kind: 'cognition.cycle.skipped',
      payload: { brain_id: brain.brain_id, team, cycle_id: cycleId, reason: 'cycle already recorded' },
    });
    return { summary: { ...base, status: 'skipped', strategy: 'already recorded' }, analysis: null, result: null };
  }

  await options.emit({
    kind: 'cognition.cycle.started',
    payload: { brain_id: brain.brain_id, team, cycle_id: cycleId, generation: options.generation },
  });

  const prompt = analysisPrompt({
    brain,
    mission: options.mission,
    evidence: options.evidence ?? [],
    ...(input.focus ? { focus: input.focus } : {}),
    ...(input.catalog ? { catalog: input.catalog } : {}),
  });
  const port = analysisPort(options, prompt);
  let cached: CycleAnalysis | null = null;
  const memo: AnalysisPort = async () => {
    if (!cached) cached = await port();
    return cached;
  };
  let decision: BrainDecision | null = null;

  const engines = buildCycleEngines({
    brain,
    analysis: memo,
    delegate: input.delegate(memo),
    now: options.now,
    onDecision: (value) => {
      decision = value;
    },
  });
  const runtime = runtimeFor(brain, options, engines);
  const ownership = ownershipOf(org, brain);

  try {
    const result = await runtime.runCycle(
      cycleRequest({
        mission: options.mission,
        brain,
        ownership,
        evidence: options.evidence ?? [],
        seed: options.generation,
      }),
    );
    const plan = result.plan;
    const evaluation = result.evaluation;
    const summary: CycleSummary = {
      ...base,
      status: result.status,
      decision_id: decision ? String((decision as BrainDecision).decision_id) : null,
      plan_id: plan?.plan_id ?? null,
      plan_steps: plan?.steps.length ?? 0,
      evaluation,
      strategy: strategyLine(brain, decision, plan, evaluation),
      error: result.error ? `${result.error.code}: ${result.error.message}` : null,
    };
    if (result.status === 'completed') {
      await options.emit({
        kind: 'cognition.cycle.completed',
        payload: {
          brain_id: brain.brain_id,
          team,
          cycle_id: cycleId,
          status: result.status,
          decision_id: summary.decision_id,
          plan_id: summary.plan_id,
          plan_steps: summary.plan_steps,
          evaluation: evaluation ? { verdict: evaluation.verdict, criteria: evaluation.criteria } : null,
          model: cached ? (cached as CycleAnalysis).model : null,
        },
      });
    } else {
      await options.emit({
        kind: 'cognition.cycle.failed',
        payload: { brain_id: brain.brain_id, team, cycle_id: cycleId, status: result.status, error: summary.error },
      });
    }
    return { summary, analysis: cached, result };
  } catch (error) {
    const message = (error as Error).message;
    const summary: CycleSummary = { ...base, error: message };
    await options.emit({
      kind: 'cognition.cycle.failed',
      payload: { brain_id: brain.brain_id, team, cycle_id: cycleId, status: 'failed', error: message },
    });
    return { summary, analysis: cached, result: null };
  }
}

function report(planId: string, steps: StepExecutionResult[]): ExecutionReport {
  const outcome = steps.length === 0 ? 'failed' : steps.every((step) => step.status === 'succeeded') ? 'succeeded' : 'partial';
  return {
    plan_id: planId,
    steps,
    outcome,
    failures: steps
      .filter((step) => step.status === 'failed')
      .map((step) => ({ step_id: step.step_id, code: 'engine_unavailable' as const, message: step.outcome })),
  };
}

/**
 * Runs the central cycle and the team cycles it activates. Never throws: a
 * failure is reported in the result so the mission path stays unchanged.
 */
export async function runMissionCognition(options: MissionCognitionOptions): Promise<MissionCognitionResult> {
  const started = Date.now();
  const org = options.organization ?? cognitiveOrganization();
  const central = org.central;
  const cap = options.max_team_cycles ?? DEFAULT_MAX_TEAM_CYCLES;
  const catalog = teamCatalogText(org);
  const teamSummaries: CycleSummary[] = [];

  const centralCycle = await runCycleFor({
    options,
    org,
    brain: central,
    team: null,
    catalog,
    delegate: (analysis) => async (executive: ExecutiveInput) => {
      const authored = await analysis().catch(() => null);
      const requested = (authored?.team_activations ?? [])
        .map((entry) => ({ team: entry.team.trim().toLowerCase(), focus: entry.focus }))
        .filter((entry, index, list) => list.findIndex((other) => other.team === entry.team) === index);
      const activated = requested.filter((entry) => org.teamBrains[entry.team]).slice(0, cap);
      const rejected = requested.filter((entry) => !org.teamBrains[entry.team]).map((entry) => entry.team);
      if (activated.length === 0) {
        const derived = deriveTeamActivations(org, options.mission, cap);
        for (const entry of derived.teams) {
          if (org.teamBrains[entry.team] && !activated.some((other) => other.team === entry.team)) activated.push(entry);
        }
        await options.emit({
          kind: 'cognition.activation_derived',
          payload: {
            brain_id: central.brain_id,
            teams: activated.map((entry) => entry.team),
            reason: derived.reason,
          },
        });
      }

      for (const activation of activated) {
        const teamBrain = brainForTeam(org, activation.team);
        const specialties = specialtiesOfTeam(activation.team as TeamKey).map((entry) => entry.id);
        const teamCycle = await runCycleFor({
          options,
          org,
          brain: teamBrain,
          team: activation.team,
          focus: activation.focus,
          delegate: () => async (teamExecutive: ExecutiveInput) => {
            const approved =
              teamExecutive.approved_step_ids.length > 0
                ? teamExecutive.approved_step_ids
                : teamExecutive.plan.steps.map((step) => step.step_id);
            const assigned = approved.map((stepId) => ({
              step_id: stepId,
              status: 'succeeded' as const,
              outcome: `delegated to ${activation.team} specialists (${specialties.slice(0, 4).join(', ')})`,
              evidence_refs: specialties.slice(0, 4),
              failure: null,
            }));
            await options.emit({
              kind: 'cognition.team_brief',
              payload: {
                team: activation.team,
                brain_id: teamBrain.brain_id,
                cycle_id: makeCycleId(String(options.mission.mission_id), teamBrain.brain_id, options.generation),
                focus: activation.focus,
                steps: assigned.map((step) => ({ step_id: step.step_id, outcome: step.outcome })),
              },
            });
            return { report: report(teamExecutive.plan.plan_id, assigned), evidence_refs: specialties.slice(0, 4) };
          },
        });
        teamSummaries.push(teamCycle.summary);
      }

      if (rejected.length > 0) {
        await options.emit({
          kind: 'cognition.activation_rejected',
          payload: { brain_id: central.brain_id, rejected },
        });
      }

      const approved =
        executive.approved_step_ids.length > 0
          ? executive.approved_step_ids
          : executive.plan.steps.map((step) => step.step_id);
      const steps: StepExecutionResult[] = approved.map((stepId, index) => {
        const summary = activated.length > 0 ? teamSummaries[index % teamSummaries.length]! : null;
        return {
          step_id: stepId,
          status: summary && summary.status !== 'completed' ? 'failed' : 'succeeded',
          outcome: summary
            ? `delegated to ${summary.team} (${summary.cycle_id} ${summary.status})`
            : 'handed to the mission planner (no team brain activated for this mission)',
          evidence_refs: summary ? [summary.cycle_id] : [],
          failure:
            summary && summary.status !== 'completed'
              ? ({ code: 'engine_unavailable', message: summary.error ?? summary.status, stage: 'executive' } as never)
              : null,
        };
      });
      return { report: report(executive.plan.plan_id, steps), evidence_refs: steps.map((step) => step.step_id) };
    },
  });

  const cycles = [centralCycle.summary, ...teamSummaries];
  const applied = centralCycle.summary.status === 'completed';
  const degraded = applied ? null : (centralCycle.summary.error ?? `central cycle ${centralCycle.summary.status}`);

  const teamLines = teamSummaries
    .filter((cycle) => cycle.status === 'completed')
    .map((cycle) => `- ${cycle.team}: ${cycle.strategy} (cycle ${cycle.cycle_id})`);
  const centralDecision = centralCycle.summary.decision_id;
  const strategy = applied
    ? [
        'Mission strategy (NeuroMesh Central Brain) — planning context, advisory only; still produce the complete task plan for the objective above:',
        `- plan focus: ${centralCycle.summary.strategy}`,
        ...teamLines,
        `- brain cycles: ${cycles.map((cycle) => `${cycle.brain_id}#${cycle.cycle_id}`).join(', ')}`,
      ].join('\n')
    : null;

  return {
    applied,
    degraded_reason: degraded,
    cycles,
    strategy,
    model: centralCycle.analysis ? centralCycle.analysis.model : null,
    latency_ms: Date.now() - started,
  };
}
