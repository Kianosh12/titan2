import { describe, expect, it } from 'vitest';
import {
  CognitiveFabric,
  DEFAULT_SYNTHESIS_POLICY,
  ROUTER_LIMITS,
  SparseEventRouter,
  TopicRecipientSelector,
  applyTopologyProposal,
  discoverCollaborators,
  rollbackTopologyProposal,
  synthesizeFindings,
  toMeshMessage,
  type CollaborativePlan,
  type RecipientSelector,
  type SynthesisEvidence,
  type SynthesisFinding,
  type UnitExecution,
} from '../src/collaboration/index.js';
import { InMemoryEvaluationEvidence } from '../src/hierarchy/evaluation.js';
import { MESH_PROTOCOL_VERSION } from '../src/mesh/contracts.js';
import {
  AGENT_A,
  AGENT_B,
  CENTRAL,
  LATER,
  MISSION_ID,
  NOW,
  TEAM_ALPHA,
  TEAM_BETA,
  evidenceRecord,
  makeEvent,
  missionScope,
  participant,
  provenance,
} from './phase4-fixtures.js';

function routerWith(active: string[] = [CENTRAL, TEAM_ALPHA, TEAM_BETA, AGENT_A, AGENT_B]) {
  const activeSet = new Set(active);
  return new SparseEventRouter({ isActive: (brainId: string) => activeSet.has(brainId), now: () => NOW });
}

function plan(units: CollaborativePlan['units']): CollaborativePlan {
  return { mission_id: MISSION_ID, correlation_id: 'cor_p4', scope: missionScope, units };
}

async function fabricFor(options: {
  participants: ReturnType<typeof participant>[];
  executors: Record<string, () => Promise<UnitExecution>>;
  evidence?: InMemoryEvaluationEvidence;
  router?: SparseEventRouter;
}) {
  const evidence = options.evidence ?? (await InMemoryEvaluationEvidence.create());
  const router = options.router ?? routerWith(options.participants.map((entry) => entry.brain_id));
  const fabric = new CognitiveFabric({
    mission_id: MISSION_ID,
    central_brain_id: CENTRAL,
    participants: () => options.participants,
    executor: (brainId) => options.executors[brainId],
    router,
    evidence,
    now: () => NOW,
    provenance,
  });
  return { fabric, evidence, router };
}

function succeeded() {
  return async (): Promise<UnitExecution> => ({
    status: 'succeeded',
    observed_outcome: 'success',
    self_claimed_outcome: 'success',
    payload: {},
  });
}

const participants = [
  participant(CENTRAL, 'central'),
  participant(TEAM_ALPHA, 'team', {
    scope: missionScope,
    capabilities: [{ capability_id: 'cap_research', domain: 'research', actions: ['investigate'] }],
    decision_rights: ['investigate'],
    reliability: { verified_successes: 4, verified_failures: 0, uncertainty: 0.1, evidence_ids: ['evd_a'] },
    collaboration: { successful: 2, failed: 0, teams: [TEAM_ALPHA] },
    workload: { active_units: 1, max_units: 4 },
  }),
  participant(TEAM_BETA, 'team', {
    scope: missionScope,
    capabilities: [{ capability_id: 'cap_analysis', domain: 'analysis', actions: ['analyze'] }],
    decision_rights: ['analyze'],
    reliability: { verified_successes: 3, verified_failures: 1, uncertainty: 0.2, evidence_ids: ['evd_b'] },
    collaboration: { successful: 1, failed: 0, teams: [TEAM_BETA] },
    workload: { active_units: 1, max_units: 4 },
  }),
  participant(AGENT_A, 'local', {
    scope: missionScope,
    capabilities: [{ capability_id: 'cap_test', domain: 'research', actions: ['verify'] }],
    reliability: { verified_successes: 1, verified_failures: 0, uncertainty: 0.3, evidence_ids: ['evd_c'] },
  }),
];

describe('Phase 4 A: multiple participants collaborate on one mission', () => {
  it('runs dependency-ordered units across two teams and records every outcome', async () => {
    const { fabric } = await fabricFor({
      participants,
      executors: { [TEAM_ALPHA]: succeeded(), [TEAM_BETA]: succeeded() },
    });
    const run = await fabric.run(
      plan([
        { unit_id: 'unt_research', brain_id: TEAM_ALPHA, task_id: 'tsk_r', capability_id: 'cap_research', action: 'investigate', domain: 'research' },
        {
          unit_id: 'unt_analysis',
          brain_id: TEAM_BETA,
          task_id: 'tsk_a',
          capability_id: 'cap_analysis',
          action: 'analyze',
          domain: 'analysis',
          depends_on: ['unt_research'],
        },
      ]),
    );
    const statuses = new Map(run.units.map((unit) => [unit.unit_id, unit.status]));
    expect([...statuses.keys()].sort()).toEqual(['unt_analysis', 'unt_research']);
    expect(statuses.get('unt_research')).toBe('succeeded');
    expect(statuses.get('unt_analysis')).toBe('succeeded');
    const kinds = run.events.map((event) => event.kind);
    expect(kinds).toContain('mission_announced');
    expect(kinds.filter((kind) => kind === 'task_completed')).toHaveLength(2);
    expect(run.evidence_ids).toHaveLength(2);
  });
});

describe('Phase 4 B: sparse routing reaches only matching teams', () => {
  it('delivers a research evidence event to the research team only', () => {
    const router = routerWith();
    router.subscribe({ subscription_id: 'sub_alpha', subscriber_brain_id: TEAM_ALPHA, kind: 'topic', topics: ['mesh/evidence/research'], created_at: NOW });
    router.subscribe({ subscription_id: 'sub_beta', subscriber_brain_id: TEAM_BETA, kind: 'topic', topics: ['mesh/evidence/analysis'], created_at: NOW });
    const decision = router.route(
      makeEvent({
        event_id: 'cev_b1',
        kind: 'evidence_published',
        producer: { brain_id: AGENT_A, brain_type: 'local' },
        payload: { topic: 'mesh/evidence/research', summary: 'result', refs: [], data: {} },
      }),
    );
    expect(decision.recipients).toEqual([TEAM_ALPHA]);
    expect(decision.considered).toBe(2);
  });
});

describe('Phase 4 C: capability discovery matches collaborators and reports gaps', () => {
  const query = { mission_id: MISSION_ID, capability_id: 'cap_research', action: 'investigate', domain: 'research', scope: missionScope };

  it('selects the capable, in-scope participant', () => {
    const result = discoverCollaborators(query, participants);
    expect(result.matches[0]?.brain_id).toBe(TEAM_ALPHA);
    expect(result.matches[0]?.capability.capability_id).toBe('cap_research');
    expect(result.rejected.map((entry) => entry.brain_id).sort()).toEqual([AGENT_A, CENTRAL, TEAM_BETA].sort());
  });

  it('refuses a participant whose scope does not cover the mission', () => {
    const outsider = participant(TEAM_BETA, 'team', {
      scope: { domains: ['analysis'], mission_ids: ['msn_other'] },
      capabilities: [{ capability_id: 'cap_research', domain: 'research', actions: ['investigate'] }],
    });
    const result = discoverCollaborators(query, [outsider]);
    expect(result.matches).toHaveLength(0);
    expect(result.rejected[0]?.reason).toContain('scope');
  });
});

describe('Phase 4 D: a participant joins and leaves a temporary group', () => {
  it('creates expiring links and prunes them after expiry', () => {
    const router = routerWith();
    const link = router.temporaryLink({
      link_id: 'lnk_1',
      brain_a: TEAM_ALPHA,
      brain_b: AGENT_A,
      topic: 'mesh/direct/alpha',
      created_at: NOW,
      ttl_ms: 3_600_000,
    });
    expect(link).toHaveLength(2);
    const direct = makeEvent({
      event_id: 'cev_d1',
      producer: { brain_id: AGENT_A, brain_type: 'local' },
      payload: { topic: 'mesh/direct/alpha', summary: 'ping', refs: [], data: {} },
    });
    expect(router.route(direct).recipients).toEqual([TEAM_ALPHA]);
    expect(router.pruneExpired(LATER)).toEqual(['lnk_1_a2b', 'lnk_1_b2a'].sort());
    expect(router.subscriptions()).toHaveLength(0);
  });
});

describe('Phase 4 E: independent investigation agrees independently', () => {
  it('marks agreement independent only when each brain has its own verified evidence', () => {
    const findings: SynthesisFinding[] = [
      { finding_id: 'fnd_a', brain_id: TEAM_ALPHA, topic: 'mesh/finding/research', value: 'cause=X', confidence: 0.8, uncertainty: 0.1, method: 'experiment', evidence_ids: ['evd_a'], produced_at: NOW, supersedes: null },
      { finding_id: 'fnd_b', brain_id: TEAM_BETA, topic: 'mesh/finding/research', value: 'cause=X', confidence: 0.7, uncertainty: 0.2, method: 'static-analysis', evidence_ids: ['evd_b'], produced_at: NOW, supersedes: null },
    ];
    const evidence: SynthesisEvidence[] = [
      evidenceRecord({ evidence_id: 'evd_a', producer_brain_id: AGENT_A, independent: true }),
      evidenceRecord({ evidence_id: 'evd_b', producer_brain_id: AGENT_B, independent: true }),
    ];
    const result = synthesizeFindings({ mission_id: MISSION_ID, findings, evidence }, DEFAULT_SYNTHESIS_POLICY);
    const topic = result.topics[0]!;
    expect(topic.agreement).toBe('independent');
    expect(topic.consensus_value).toBe('cause=X');
    expect(result.overall_status).toBe('supported');
  });
});

describe('Phase 4 H: routine collaboration does not need the Central Brain', () => {
  it('never routes routine task events to the Central Brain', async () => {
    const { fabric, router } = await fabricFor({
      participants,
      executors: { [TEAM_ALPHA]: succeeded() },
    });
    const run = await fabric.run(plan([{ unit_id: 'unt_r', brain_id: TEAM_ALPHA, task_id: 'tsk_r', capability_id: 'cap_research', action: 'investigate', domain: 'research' }]));
    for (const event of run.events) {
      expect(router.route(event).recipients).not.toContain(CENTRAL);
    }
  });
});

describe('Phase 4 K: duplicate events do not duplicate outcomes', () => {
  it('deduplicates a repeated event per recipient', () => {
    const router = routerWith();
    router.subscribe({ subscription_id: 'sub_alpha', subscriber_brain_id: TEAM_ALPHA, kind: 'topic', topics: ['mesh/finding/research'], created_at: NOW });
    const event = makeEvent({ event_id: 'cev_k1' });
    expect(router.enqueue(TEAM_ALPHA, event)).toBe('queued');
    expect(router.enqueue(TEAM_ALPHA, event)).toBe('duplicate');
    expect(router.drain(TEAM_ALPHA)).toHaveLength(1);
  });

  it('skips a unit whose committed evidence already exists', async () => {
    const { fabric } = await fabricFor({ participants, executors: { [TEAM_ALPHA]: succeeded() } });
    const units = [{ unit_id: 'unt_r', brain_id: TEAM_ALPHA, task_id: 'tsk_r', capability_id: 'cap_research', action: 'investigate', domain: 'research' }];
    await fabric.run(plan(units));
    const second = await fabric.run(plan(units));
    expect(second.units[0]?.status).toBe('skipped_duplicate');
  });
});

describe('Phase 4 L: failure isolation', () => {
  it('blocks dependent units but leaves unrelated work completed', async () => {
    const { fabric } = await fabricFor({
      participants,
      executors: {
        [TEAM_ALPHA]: async () => ({ status: 'failed', observed_outcome: 'failure', self_claimed_outcome: 'failure', payload: {}, failure_reason: 'boom' }),
        [TEAM_BETA]: succeeded(),
      },
    });
    const run = await fabric.run(
      plan([
        { unit_id: 'unt_bad', brain_id: TEAM_ALPHA, task_id: 'tsk_1', capability_id: 'cap_research', action: 'investigate', domain: 'research' },
        { unit_id: 'unt_after', brain_id: TEAM_BETA, task_id: 'tsk_2', capability_id: 'cap_analysis', action: 'analyze', domain: 'analysis', depends_on: ['unt_bad'] },
        { unit_id: 'unt_ok', brain_id: TEAM_BETA, task_id: 'tsk_3', capability_id: 'cap_analysis', action: 'analyze', domain: 'analysis' },
      ]),
    );
    const byId = new Map(run.units.map((unit) => [unit.unit_id, unit.status]));
    expect(byId.get('unt_bad')).toBe('failed');
    expect(byId.get('unt_after')).toBe('blocked');
    expect(byId.get('unt_ok')).toBe('succeeded');
    expect(run.failures.map((failure) => failure.unit_id)).toEqual(['unt_bad', 'unt_after']);
  });
});

describe('Phase 4 M: interrupted collaboration recovery', () => {
  it('restores only live subscriptions, keeps committed work and revalidates authority', async () => {
    const { fabric, router } = await fabricFor({ participants, executors: { [TEAM_ALPHA]: succeeded() } });
    router.subscribe({ subscription_id: 'sub_tmp', subscriber_brain_id: TEAM_ALPHA, kind: 'temporary', topics: ['mesh/direct/x'], created_at: NOW, expires_at: LATER });
    const units = [
      { unit_id: 'unt_r', brain_id: TEAM_ALPHA, task_id: 'tsk_r', capability_id: 'cap_research', action: 'investigate', domain: 'research' },
      { unit_id: 'unt_a', brain_id: TEAM_BETA, task_id: 'tsk_a', capability_id: 'cap_analysis', action: 'analyze', domain: 'analysis' },
    ];
    await fabric.run(plan([units[0]!]));
    const checkpoint = fabric.checkpoint();
    expect(checkpoint.completed_unit_ids).toEqual(['unt_r']);
    const recovery = fabric.recover(checkpoint, {
      isActive: (brainId: string) => brainId === TEAM_ALPHA,
      now: LATER,
      plan: plan(units),
    });
    expect(recovery.completed_unit_ids).toEqual(['unt_r']);
    expect(recovery.resumable_unit_ids).toEqual(['unt_a']);
    expect(recovery.dropped_subscriptions).toContain('sub_tmp');
    expect(recovery.restored_subscriptions).not.toContain('sub_tmp');
    expect(recovery.authority_revalidated).toBe(true);
  });
});

describe('Phase 4 P: adaptive topology is reversible', () => {
  it('applies and rolls back a subscription change and a selector swap', () => {
    const router = routerWith();
    const original = router.selector;
    const replacement = new TopicRecipientSelector();
    const record = applyTopologyProposal(router, {
      proposal_id: 'top_1',
      contract_version: '1.0.0',
      mission_id: MISSION_ID,
      changes: [
        { kind: 'add_topic_subscription', subscription: { subscription_id: 'sub_new', subscriber_brain_id: TEAM_BETA, kind: 'topic', topics: ['mesh/finding/research'], created_at: NOW } },
        { kind: 'switch_selector', selector: replacement },
      ],
      evidence_ids: ['evd_top'],
      rationale: 'teams report correlated failures over direct links',
      risk: 'low',
      reversible: true,
      created_at: NOW,
    });
    expect(router.subscriptions().map((subscription) => subscription.subscription_id)).toEqual(['sub_new']);
    expect(router.selector).toBe(replacement);
    const rollback = rollbackTopologyProposal(router, record);
    expect(rollback.reverted).toContain('removed:sub_new');
    expect(rollback.reverted).toContain(`selector:${original.strategy_id}`);
    expect(router.selector).toBe(original);
    expect(router.subscriptions()).toHaveLength(0);
  });
});

describe('Phase 4 Q: resource budgets bound the mesh', () => {
  it('refuses oversized plans and stops queue growth with backpressure', async () => {
    const { fabric } = await fabricFor({ participants, executors: { [TEAM_ALPHA]: succeeded() } });
    const units = Array.from({ length: ROUTER_LIMITS.max_subscriptions + 1 }, (_, index) => ({
      unit_id: `unt_${index}`,
      brain_id: TEAM_ALPHA,
      task_id: `tsk_${index}`,
      capability_id: 'cap_research',
      action: 'investigate',
      domain: 'research',
    }));
    await expect(fabric.run(plan(units))).rejects.toThrow();

    const router = routerWith();
    router.subscribe({ subscription_id: 'sub_alpha', subscriber_brain_id: TEAM_ALPHA, kind: 'topic', topics: ['mesh/finding/#'], created_at: NOW });
    for (let index = 0; index < ROUTER_LIMITS.max_queue_per_brain; index += 1) {
      expect(router.enqueue(TEAM_ALPHA, makeEvent({ event_id: `cev_q${index}` }))).toBe('queued');
    }
    expect(router.enqueue(TEAM_ALPHA, makeEvent({ event_id: 'cev_q_overflow' }))).toBe('backpressure');
    expect(router.backpressureEvents).toBe(1);
  });
});

describe('Phase 4 R: routing is replaceable', () => {
  it('honours a custom selector without touching the router core', () => {
    const router = routerWith();
    router.subscribe({ subscription_id: 'sub_alpha', subscriber_brain_id: TEAM_ALPHA, kind: 'topic', topics: ['mesh/finding/research'], created_at: NOW });
    router.subscribe({ subscription_id: 'sub_beta', subscriber_brain_id: TEAM_BETA, kind: 'topic', topics: ['mesh/finding/research'], created_at: NOW });
    const onlyBeta: RecipientSelector = {
      strategy_id: 'only-beta',
      strategy_version: '1.0.0',
      select: (event, subscriptions) =>
        subscriptions
          .filter((subscription) => subscription.subscriber_brain_id === TEAM_BETA)
          .map((subscription) => subscription.subscriber_brain_id)
          .filter((brainId) => brainId !== event.producer_brain_id),
    };
    router.setSelector(onlyBeta);
    expect(router.route(makeEvent({ event_id: 'cev_r1' })).recipients).toEqual([TEAM_BETA]);
    router.setSelector(new TopicRecipientSelector());
    expect(router.route(makeEvent({ event_id: 'cev_r3' })).recipients).toEqual([TEAM_BETA]);
    const fromBeta = makeEvent({ event_id: 'cev_r4', producer: { brain_id: TEAM_BETA, brain_type: 'team' } });
    expect(router.route(fromBeta).recipients).toEqual([TEAM_ALPHA]);
  });
});

describe('Phase 4 S: M2.4 envelope compatibility', () => {
  it('carries a Phase 4 event as an M2.4 mesh message with the M2.4 protocol version', () => {
    const message = toMeshMessage(makeEvent({ event_id: 'cev_s1' }), { route: { kind: 'direct', brain_id: TEAM_ALPHA }, recipient: TEAM_ALPHA, sequence: 7, now: NOW });
    expect(message.protocol_version).toBe(MESH_PROTOCOL_VERSION);
    expect(message.sender_brain_id).toBe(TEAM_ALPHA);
  });
});
