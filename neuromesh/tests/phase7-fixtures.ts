/**
 * Phase 7 integration fixtures.
 *
 * These compose the accepted engines over one deterministic clock and one
 * evidence store per test. Values are synthetic test evidence, never model
 * inference or benchmark data.
 */
import { CognitiveFabric, SparseEventRouter, type FabricParticipant } from '../src/collaboration/index.js';
import {
  CentralEvaluationRole,
  HierarchicalRuntime,
  InMemoryEvaluationEvidence,
  OrganizationRegistry,
  type AgentExecution,
  type MissionPlan,
  type OriginalEvidence,
} from '../src/hierarchy/index.js';
import { InMemoryMemoryPort, MemoryFabric } from '../src/memory/fabric.js';
import { InMemoryLearningStore } from '../src/learning/memory.js';
import { NeuroplasticityController } from '../src/learning/plasticity.js';
import { CognitivePlanningEngine } from '../src/planning/engine.js';
import { brief, models, policyWith } from './phase5-fixtures.js';
import {
  MISSION as P3_MISSION,
  centralBrainContract,
  centralNode,
  teamBrainContract,
  teamNode,
  agentNode,
} from './phase3-fixtures.js';

export const P7_MISSION = P3_MISSION;
export const P7_NOW = '2026-12-06T00:00:00.000Z';
export const CENTRAL = 'brn_core';

export const MISSION_SCOPE = { domains: ['engineering', 'analysis', 'research'], mission_ids: [P7_MISSION] };

export function p7Brief() {
  return brief({
    brief_id: 'brf_p7',
    mission_id: P7_MISSION,
    objective: 'make the payment pipeline resilient to partial failure',
    scope: MISSION_SCOPE,
    explicit: {
      outcomes: ['identify failure modes', 'produce a hardening plan'],
      constraints: [],
      acceptance_criteria: ['failure modes are evidence-backed'],
      capabilities: ['reasoning'],
      deliverables: ['hardening report'],
    },
  });
}

function evidenceFor(taskId: string, id: string): Omit<OriginalEvidence, 'digest'> {
  return {
    evidence_id: id,
    mission_id: P7_MISSION,
    task_id: taskId,
    attempt_id: `exec_${taskId}_1`,
    producer_brain_id: 'brn_independent_verifier',
    producer_agent_id: null,
    producer_context_id: 'ctx_independent_verifier',
    producer_kind: 'independent',
    evidence_level: 'verified',
    claimed_outcome: 'success',
    observed_outcome: 'success',
    payload: { task: taskId, artifact: `${taskId}.txt`, verified: true },
    produced_at: P7_NOW,
    supersedes: null,
  };
}

export function p7MissionPlan(overrides: { failTask?: string; removeTask?: string } = {}): MissionPlan {
  const tasks = [
    { task_id: 't1', agent_id: 'agt_alpha1', capability_id: 'cap_analysis', action: 'analyze', domain: 'analysis' },
    { task_id: 't2', agent_id: 'agt_alpha2', capability_id: 'cap_analysis', action: 'analyze', domain: 'analysis', depends_on: ['t1'] },
    { task_id: 't3', agent_id: 'agt_beta1', capability_id: 'cap_research', action: 'analyze', domain: 'research' },
  ].filter((task) => task.task_id !== overrides.removeTask);
  return {
    mission_id: P7_MISSION,
    teams: [
      { team_id: 'brn_team_alpha', tasks: tasks.filter((task) => task.domain === 'analysis') },
      { team_id: 'brn_team_beta', tasks: tasks.filter((task) => task.domain === 'research') },
    ],
    local_decisions: [
      {
        decision_id: 'dec_local_alpha',
        mission_id: P7_MISSION,
        brain_id: 'brn_team_alpha',
        area: 'local_planning',
        right: 'mission.plan',
        target: { domains: ['analysis'], team_ids: ['brn_team_alpha'] },
        impact: 'routine',
        reversible: true,
        estimated_cost: 2,
        conflict_kind: null,
      },
    ],
    independent_evidence: [
      evidenceFor('t1', 'evd_ind_t1'),
      evidenceFor('t2', 'evd_ind_t2'),
      evidenceFor('t3', 'evd_ind_t3'),
    ],
    independent_claims: [
      { task_id: 't1', evidence_ids: ['evd_ind_t1'], evaluator_id: 'eval_t1', evaluator_group: 'verification', claimed_outcome: 'success', summary: 't1 verified' },
      { task_id: 't2', evidence_ids: ['evd_ind_t2'], evaluator_id: 'eval_t2', evaluator_group: 'verification', claimed_outcome: 'success', summary: 't2 verified' },
      { task_id: 't3', evidence_ids: ['evd_ind_t3'], evaluator_id: 'eval_t3', evaluator_group: 'verification', claimed_outcome: 'success', summary: 't3 verified' },
    ],
  };
}

export interface Phase7StackOptions {
  failTask?: string;
  removeTask?: string;
  /** Claim success while the executor reports failure for this task. */
  claimMismatchTask?: string;
}

export async function phase7Stack(options: Phase7StackOptions = {}) {
  const registry = new OrganizationRegistry({ now: () => P7_NOW });
  registry.register(centralNode());
  registry.register(teamNode('brn_team_alpha', 'analysis'));
  registry.register(teamNode('brn_team_beta', 'research'));
  registry.register(agentNode('agt_alpha1', 'brn_team_alpha', 'analysis', ['analyze', 'collect']));
  registry.register(agentNode('agt_alpha2', 'brn_team_alpha', 'analysis', ['analyze']));
  registry.register(agentNode('agt_beta1', 'brn_team_beta', 'research', ['analyze']));

  const evidence = await InMemoryEvaluationEvidence.create();
  const evaluation = new CentralEvaluationRole({ central_brain_id: CENTRAL, port: evidence, now: () => P7_NOW });
  const brains = [centralBrainContract(), teamBrainContract('brn_team_alpha', 'analysis'), teamBrainContract('brn_team_beta', 'research')];
  const calls: string[] = [];
  const runtime = new HierarchicalRuntime({
    mission_id: P7_MISSION,
    central_brain: brains[0]!,
    registry,
    brain_contracts: brains,
    evidence,
    evaluation,
    run_agent: async (task): Promise<AgentExecution> => {
      calls.push(task.task_id);
      if (task.task_id === options.failTask) {
        return {
          status: 'failed',
          observed_outcome: 'failure',
          self_claimed_outcome: task.task_id === options.claimMismatchTask ? 'success' : 'failure',
          payload: {},
          failure_reason: 'injected failure',
          committed: false,
        };
      }
      return {
        status: 'succeeded',
        observed_outcome: 'success',
        self_claimed_outcome: 'success',
        payload: { artifact: `${task.task_id}.txt` },
        committed: true,
      };
    },
    now: () => P7_NOW,
    max_parallel: 2,
  });

  const built = models();
  const planning = new CognitivePlanningEngine({
    model_intelligence: { profiles: built.profiles, evaluations: built.evaluations, policy: policyWith() },
    now: () => P7_NOW,
  });

  const port = new InMemoryMemoryPort();
  const memory = new MemoryFabric(port, { central_brain_id: CENTRAL });
  const store = new InMemoryLearningStore();
  const plasticity = new NeuroplasticityController(store, undefined, () => P7_NOW);

  return { registry, evidence, evaluation, runtime, planning, memory, port, store, plasticity, calls, brains };
}

export const PARTICIPANTS: FabricParticipant[] = [
  { brain_id: CENTRAL, brain_type: 'central', scope: MISSION_SCOPE },
  { brain_id: 'brn_team_alpha', brain_type: 'team', scope: MISSION_SCOPE },
  { brain_id: 'brn_team_beta', brain_type: 'team', scope: MISSION_SCOPE },
];

export async function phase7Fabric(
  evidence: Awaited<ReturnType<typeof InMemoryEvaluationEvidence.create>>,
  executors: Record<string, () => Promise<{ status: 'succeeded' | 'failed' | 'partial'; observed_outcome: 'success' | 'failure' | 'partial' | 'unknown'; self_claimed_outcome: 'success' | 'failure' | 'partial' | 'unknown'; payload: Record<string, unknown>; failure_reason?: string }>>,
) {
  const router = new SparseEventRouter({ isActive: (brainId: string) => PARTICIPANTS.some((entry) => entry.brain_id === brainId), now: () => P7_NOW });
  return new CognitiveFabric({
    mission_id: P7_MISSION,
    central_brain_id: CENTRAL,
    participants: () => PARTICIPANTS,
    executor: (brainId: string) => executors[brainId],
    router,
    evidence,
    now: () => P7_NOW,
    provenance: { origin: 'authored', sources: [] },
  });
}
