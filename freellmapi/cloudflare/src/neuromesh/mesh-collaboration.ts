/**
 * Mission-level neural collaboration protocol (Stage 2).
 *
 * Runs after the central brain's cognitive cycle, using the team brains that
 * cycle actually activated. Nodes are independent: each has its own mailbox,
 * its own model route and its own failure domain. Peer exchanges are addressed
 * peer-to-peer (directly or by capability) — the central brain receives
 * findings and a digest, and is never used as a relay for peer traffic.
 *
 * Fail-open, like cognition: a mesh failure is recorded as an event and the
 * mission continues on its plan/execute path.
 */
import {
  CENTRAL_BRAIN_DOMAIN,
  CENTRAL_BRAIN_ID,
  brainForTeam,
  cognitiveOrganization,
  teamBrainId,
} from './cognitive/brains.js';
import { MeshHost, type MeshDeliveryRow, type MeshNodeSpec } from './mesh-host.js';

export interface MeshModelRequest {
  node_id: string;
  node_type: MeshNodeSpec['node_type'];
  team: string | null;
  domain: string;
  model_route: string | null;
  system: string;
  prompt: string;
  /** The mission's own CLI conversation, so a node turn never lands in the shared session. */
  session?: { key: string; id?: string | null } | null;
}

export interface MeshModelReply {
  status: 'ok' | 'failed';
  text: string;
  requested_model: string | null;
  actual_model: string | null;
  platform: string | null;
  latency_ms: number;
  error: string | null;
  usage?: unknown;
}

export type MeshNodeModel = (request: MeshModelRequest) => Promise<MeshModelReply>;

export interface MeshRunInput {
  db: D1Database;
  mission_id: string;
  objective: string;
  /** The team brains the central brain's cycle activated, with their cycles. */
  activated: readonly { brain_id: string; team: string | null; cycle_id: string | null; verdict: string | null }[];
  /** Per-node model invoker; null keeps collaboration event-only (no model calls). */
  model: MeshNodeModel | null;
  /** FreePi route the team nodes run on; non-FreePi values fall back to the default. */
  default_route?: string | null;
  /** Mission-scoped CLI conversation every node turn runs in. */
  session?: { key: string; id?: string | null } | null;
  emit: (kind: string, payload: Record<string, unknown>, at: string) => Promise<void>;
  now?: () => string;
  maxTeamNodes?: number;
}

export interface MeshRunSummary {
  applied: boolean;
  reason: string | null;
  nodes: string[];
  published: number;
  rejected: number;
  duplicates: number;
  delivered: number;
  failed: number;
  dead: number;
  retries: number;
  evidence_ids: string[];
  model_invocations: {
    node_id: string;
    requested_model: string | null;
    actual_model: string | null;
    route_source: MeshRouteSource;
    requested_route: string | null;
    platform: string | null;
    status: 'ok' | 'failed';
    latency_ms: number;
    error: string | null;
    usage: { input_tokens?: number; output_tokens?: number; total_tokens?: number } | null;
  }[];
  peer_edges: { from: string; to: string; kind: string }[];
  max_concurrent: number;
  latency_ms: number;
}

const MAX_TEAM_NODES = 3;
const EVIDENCE_REQUEST = { capability_id: 'evidence_exchange', action: 'provide' };
const COORDINATION = { capability_id: 'mission_coordination', action: 'coordinate' };
/** Every team node must run on a real FreePi CLI route: the mesh invoker is FreePi. */
export const DEFAULT_MESH_ROUTE = 'freepi:particle';

export type MeshRouteSource = 'mission' | 'policy_default' | 'policy_freepi_only';

export interface MeshRouteResolution {
  /** The route actually requested from the invoker. */
  route: string;
  /** Where it came from; `policy_*` means the mission's own route was replaced. */
  source: MeshRouteSource;
  /** The route the mission asked for, before any documented policy. */
  requested: string | null;
}

/**
 * Route policy (Stage 2, defect B), explicit and reported — never silent.
 *
 * The mesh invoker speaks only the FreePi CLI bridge, so:
 *  - an absent/`auto` mission route resolves to `DEFAULT_MESH_ROUTE`
 *    (`source: policy_default`);
 *  - a mission route naming another provider resolves to `DEFAULT_MESH_ROUTE`
 *    (`source: policy_freepi_only`) and the substitution is reported.
 * In both cases the invocation records the requested route separately from the
 * route actually used, so a substitution is never presented as use of the
 * requested model.
 */
export function resolveMeshRoute(route: string | null | undefined): MeshRouteResolution {
  const requested = (route ?? '').trim() || null;
  if (requested && /^freepi(:|$)/i.test(requested)) {
    return { route: requested, source: 'mission', requested };
  }
  return { route: DEFAULT_MESH_ROUTE, source: requested ? 'policy_freepi_only' : 'policy_default', requested };
}

export function meshRouteFor(route: string | null | undefined): string {
  return resolveMeshRoute(route).route;
}

async function sha256Hex(value: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Node specs for the mission mesh: central brain, activated team brains. */
export function missionMeshNodes(
  activated: MeshRunInput['activated'],
  maxTeamNodes = MAX_TEAM_NODES,
  modelRoute: string = DEFAULT_MESH_ROUTE,
): MeshNodeSpec[] {
  const organization = cognitiveOrganization();
  const nodes: MeshNodeSpec[] = [
    {
      node_id: CENTRAL_BRAIN_ID,
      node_type: 'central',
      team: null,
      domain: CENTRAL_BRAIN_DOMAIN,
      capabilities: [
        { capability_id: COORDINATION.capability_id, actions: [COORDINATION.action] },
        { capability_id: EVIDENCE_REQUEST.capability_id, actions: [EVIDENCE_REQUEST.action] },
      ],
      model_route: null,
    },
  ];
  const seen = new Set<string>();
  for (const cycle of activated) {
    if (!cycle.team || seen.has(cycle.team)) continue;
    if (nodes.length >= maxTeamNodes + 1) break;
    seen.add(cycle.team);
    const brain = brainForTeam(organization, cycle.team);
    nodes.push({
      node_id: brain.brain_id,
      node_type: 'team',
      team: cycle.team,
      domain: brain.scope.domains[0] ?? cycle.team,
      capabilities: [
        { capability_id: EVIDENCE_REQUEST.capability_id, actions: [EVIDENCE_REQUEST.action] },
        ...(organization.teamSpecialties[cycle.team] ?? [])
          .slice(0, 3)
          .map((specialty) => ({ capability_id: String(specialty), actions: ['provide'] })),
      ],
      model_route: modelRoute,
    });
  }
  return nodes;
}

function evidenceTopic(node: MeshNodeSpec): string {
  return `mesh.finding.${node.node_id}`;
}

/**
 * The mesh contract caps idempotency keys at 128 characters, and a cycle id
 * (`cyc_<mission>_<brain>_run1`) is already ~70: keep only its run suffix.
 */
function runSuffix(cycleId: string | null | undefined): string {
  const tail = (cycleId ?? '').split('_').pop() ?? '';
  const safe = tail.replace(/[^A-Za-z0-9.-]/g, '');
  return safe.length > 0 ? safe.slice(-16) : 'none';
}

/**
 * Runs one collaboration round for a mission and returns what actually
 * happened (counts, evidence ids, model invocations, peer edges).
 */
export async function runMeshCollaboration(input: MeshRunInput): Promise<MeshRunSummary> {
  const started = Date.now();
  const now = input.now ?? (() => new Date().toISOString());
  const route = resolveMeshRoute(input.default_route);
  const nodes = missionMeshNodes(input.activated, input.maxTeamNodes, route.route);
  const teamNodes = nodes.filter((node) => node.node_type === 'team');
  const host = new MeshHost({
    db: input.db,
    mission_id: input.mission_id,
    nodes,
    now,
    onEvent: input.emit,
    // A mesh round is a bounded synchronous run: a retried delivery has to land
    // inside it, so the backoff is shorter than one round's own duration.
    backoffBaseMs: 25,
    maxBackoffMs: 200,
  });
  const summary: MeshRunSummary = {
    applied: false,
    reason: null,
    nodes: nodes.map((node) => node.node_id),
    published: 0,
    rejected: 0,
    duplicates: 0,
    delivered: 0,
    failed: 0,
    dead: 0,
    retries: 0,
    evidence_ids: [],
    model_invocations: [],
    peer_edges: [],
    max_concurrent: 0,
    latency_ms: 0,
  };
  if (teamNodes.length === 0) {
    summary.reason = 'no_team_brain_activated';
    summary.latency_ms = Date.now() - started;
    return summary;
  }

  await host.open();
  // Lease reclaim hands back rows whose consumer died; they are not retries
  // yet, and the reclaim count travels in the presence payload.
  const reclaimed = await host.recover();

  // Live concurrency measurement: handlers mark when they are inside a model
  // call, so the reported overlap is measured, not assumed.
  let running = 0;
  const observe = (delta: number) => {
    running += delta;
    summary.max_concurrent = Math.max(summary.max_concurrent, running);
  };

  const publish = async (body: Parameters<MeshHost['publish']>[0]) => {
    const result = await host.publish(body);
    if (result.status === 'dispatched') summary.published += 1;
    else if (result.status === 'duplicate') summary.duplicates += 1;
    else summary.rejected += 1;
    if (result.status === 'dispatched') {
      for (const recipient of result.recipients) {
        summary.peer_edges.push({ from: body.from, to: recipient, kind: body.kind });
      }
    }
    return result;
  };

  const cycleFor = new Map(input.activated.map((cycle) => [cycle.brain_id, cycle]));
  const findings = new Map<string, { evidence_id: string; version: number; text: string; topic: string; model: string | null }>();

  // 1. Presence: every node announces itself to its peers.
  for (const node of nodes) {
    await publish({
      from: node.node_id,
      kind: 'peer_status_changed',
      to: { node: node.node_id === CENTRAL_BRAIN_ID ? teamNodes[0]?.node_id : CENTRAL_BRAIN_ID },
      summary: `${node.node_id} joined the mission mesh`,
      payload: { node_id: node.node_id, node_type: node.node_type, team: node.team, state: 'active', reclaimed },
      idempotency_key: `${input.mission_id}:join:${node.node_id}`,
    });
  }

  // 2. The central brain offers coordination work to each team brain directly.
  for (const node of teamNodes) {
    await publish({
      from: CENTRAL_BRAIN_ID,
      kind: 'task_proposed',
      to: { node: node.node_id },
      summary: `coordinate ${node.domain} work for the mission`,
      payload: { task: 'team_collaboration_round', domain: node.domain, objective: input.objective.slice(0, 240) },
      correlation_id: `cor_${input.mission_id}`,
      idempotency_key: `${input.mission_id}:offer:${node.node_id}`,
    });
  }

  // 3. Peer discovery from the live membership, then a direct peer request.
  //    The requester asks a peer that advertises evidence_exchange; addresses
  //    are resolved by the mesh, never by the central brain.
  const requesters: MeshNodeSpec[] = [];
  for (const node of teamNodes) {
    const peers = host.discover({ capability_id: EVIDENCE_REQUEST.capability_id, exclude: node.node_id });
    const peer = peers.find((id) => id !== CENTRAL_BRAIN_ID) ?? null;
    if (!peer) continue;
    requesters.push(node);
    await publish({
      from: node.node_id,
      kind: 'evidence_requested',
      to: { node: peer },
      summary: `request evidence from ${peer} for ${node.domain}`,
      payload: { topic: evidenceTopic(node), question: `share the current finding for ${node.domain}`, peer },
      correlation_id: `cor_${input.mission_id}`,
      idempotency_key: `${input.mission_id}:request:${node.node_id}:${peer}`,
    });
  }

  // 4. Every node drains its own mailbox concurrently. A handler that needs
  //    evidence invokes that node's own model and answers its requester
  //    directly.
  const handlerFor = (node: MeshNodeSpec) => async (row: MeshDeliveryRow) => {
    const peer = input.activated.find((cycle) => cycle.brain_id === row.sender_id);
    if (row.kind === 'task_proposed') {
      await publish({
        from: node.node_id,
        kind: 'task_accepted',
        to: { node: row.sender_id },
        summary: `${node.node_id} accepted ${String(row.kind)} work`,
        payload: { task_id: row.message_id, cycle_id: peer?.cycle_id ?? null },
        correlation_id: `cor_${input.mission_id}`,
        causation_id: row.message_id,
        idempotency_key: `${input.mission_id}:accept:${row.message_id}`,
      });
      const cycle = cycleFor.get(node.node_id);
      const topic = evidenceTopic(node);
      if (input.model) {
        const modelRoute = node.model_route ?? route.route;
        const invocationId = `min_${row.message_id.slice(4, 18)}`;
        const at = now();
        await publish({
          from: node.node_id,
          kind: 'model_invocation_started',
          to: { node: CENTRAL_BRAIN_ID },
          summary: `${node.node_id} invoking ${modelRoute}`,
          payload: {
            invocation_id: invocationId,
            requested_model: modelRoute,
            requested_route: route.requested,
            route_source: route.source,
            provider: 'freepi',
            mission_id: input.mission_id,
          },
          correlation_id: `cor_${input.mission_id}`,
          causation_id: row.message_id,
          idempotency_key: `${input.mission_id}:model-start:${row.message_id}`,
        });
        observe(1);
        let reply: MeshModelReply;
        try {
          reply = await input.model({
            node_id: node.node_id,
            node_type: node.node_type,
            team: node.team,
            domain: node.domain,
            model_route: modelRoute,
            system: 'You are a NeuroMesh team brain producing one verifiable finding for its domain. Answer in one short paragraph.',
            prompt: `Mission: ${input.objective.slice(0, 400)}\nDomain: ${node.domain}\nPlanner verdict: ${cycle?.verdict ?? 'unknown'}\nState one concrete, checkable finding for ${node.domain}.`,
            ...(input.session ? { session: input.session } : {}),
          });
        } catch (error) {
          reply = {
            status: 'failed',
            text: '',
            requested_model: modelRoute,
            actual_model: null,
            platform: null,
            latency_ms: Date.now() - Date.parse(at),
            error: (error as Error).message,
            usage: null,
          };
        } finally {
          observe(-1);
        }
        const requested = reply.requested_model ?? modelRoute;
        summary.model_invocations.push({
          node_id: node.node_id,
          requested_model: requested,
          actual_model: reply.actual_model,
          route_source: route.source,
          requested_route: route.requested,
          platform: reply.platform,
          status: reply.status,
          latency_ms: reply.latency_ms,
          error: reply.error,
          usage: reply.usage ?? null,
        });
        await publish({
          from: node.node_id,
          kind: reply.status === 'ok' ? 'model_invocation_completed' : 'model_invocation_failed',
          to: { node: CENTRAL_BRAIN_ID },
          summary: `${node.node_id} ${reply.status === 'ok' ? 'completed' : 'failed'} a model invocation`,
          payload: {
            invocation_id: invocationId,
            provider: 'freepi',
            requested_model: requested,
            requested_route: route.requested,
            route_source: route.source,
            actual_model: reply.actual_model,
            platform: reply.platform,
            latency_ms: reply.latency_ms,
            status: reply.status,
            error: reply.error,
            usage: reply.usage ?? null,
          },
          correlation_id: `cor_${input.mission_id}`,
          causation_id: row.message_id,
          idempotency_key: `${input.mission_id}:model-end:${row.message_id}:${row.attempt}`,
        });
        if (reply.status !== 'ok') {
          return { ok: false, retryable: true, error: reply.error ?? 'model invocation failed' };
        }
        const text = reply.text.trim().slice(0, 400);
        const record = await host.recordEvidence({
          producer: node.node_id,
          producer_type: node.node_type,
          topic,
          claim: `${node.domain} finding from ${requested}`,
          value: text,
          confidence: 'medium',
          content_ref: `model:${reply.actual_model ?? 'unknown'}:${invocationId}`,
          content_sha256: await sha256Hex(`${invocationId}\n${text}`),
          task_id: row.message_id,
        });
        summary.evidence_ids.push(record.evidence_id);
        // Kept for the peer exchange of later rounds: a peer is answered from
        // this node's own recorded finding, never with a second model call.
        findings.set(node.node_id, {
          evidence_id: record.evidence_id,
          version: record.version,
          text,
          topic,
          model: reply.actual_model,
        });
        await publish({
          from: node.node_id,
          kind: 'evidence_published',
          to: { node: CENTRAL_BRAIN_ID },
          summary: `${node.domain} finding reported to the central brain`,
          evidence_refs: [record.evidence_id],
          claims: [{ topic, value: text, confidence: 'medium', evidence_ids: [record.evidence_id] }],
          payload: {
            evidence_id: record.evidence_id,
            topic,
            version: record.version,
            conflict_with: record.conflict_with,
            verified: false,
            producer_model: reply.actual_model,
            cycle_id: cycle?.cycle_id ?? null,
            verdict: cycle?.verdict ?? null,
          },
          correlation_id: `cor_${input.mission_id}`,
          causation_id: row.message_id,
          idempotency_key: `${input.mission_id}:finding:${node.node_id}:${runSuffix(cycle?.cycle_id)}:${row.attempt}`,
        });
        return { ok: true };
      }
      await publish({
        from: node.node_id,
        kind: 'knowledge_proposal_published',
        to: { node: CENTRAL_BRAIN_ID },
        summary: `${node.domain} finding reported to the central brain`,
        payload: {
          domain: node.domain,
          cycle_id: cycle?.cycle_id ?? null,
          verdict: cycle?.verdict ?? null,
          finding: `${node.domain} cycle ${cycle?.verdict ?? 'reported'}`,
        },
        correlation_id: `cor_${input.mission_id}`,
        causation_id: row.message_id,
        idempotency_key: `${input.mission_id}:finding:${node.node_id}:${runSuffix(cycle?.cycle_id)}:${row.attempt}`,
      });
      return { ok: true };
    }

    if (row.kind === 'evidence_requested') {
      await publish({
        from: node.node_id,
        kind: 'collaboration_requested',
        to: { node: row.sender_id },
        summary: `${node.node_id} started work on ${row.sender_id}'s evidence request`,
        payload: { request_id: row.message_id, topic: evidenceTopic(node) },
        correlation_id: `cor_${input.mission_id}`,
        causation_id: row.message_id,
        idempotency_key: `${input.mission_id}:working:${row.message_id}`,
      });
      const topic = evidenceTopic(node);
      const finding = findings.get(node.node_id);
      if (finding) {
        await publish({
          from: node.node_id,
          kind: 'evidence_published',
          to: { node: row.sender_id },
          summary: `${node.node_id} answered ${row.sender_id} from its recorded finding`,
          evidence_refs: [finding.evidence_id],
          claims: [{ topic, value: finding.text, confidence: 'medium', evidence_ids: [finding.evidence_id] }],
          payload: {
            evidence_id: finding.evidence_id,
            topic,
            version: finding.version,
            conflict_with: null,
            verified: false,
            producer_model: finding.model,
          },
          correlation_id: `cor_${input.mission_id}`,
          causation_id: row.message_id,
          idempotency_key: `${input.mission_id}:answer:${row.message_id}`,
        });
        return { ok: true };
      }
      // No finding on record for this node yet (its own model call failed or is
      // still queued): say so with an evidence record instead of inventing one.
      // It is an availability note, not a claim about the domain, so it lives on
      // its own topic: otherwise it would contest the finding it precedes.
      const answerTopic = `mesh.answer.${node.node_id}`;
      const value = input.model ? 'unavailable:pending_finding' : 'unavailable:no_model_route';
      const record = await host.recordEvidence({
        producer: node.node_id,
        producer_type: node.node_type,
        topic: answerTopic,
        claim: `${node.domain} evidence requested by ${row.sender_id}`,
        value,
        confidence: 'low',
        content_ref: `mission:${input.mission_id}:request:${row.message_id}`,
        content_sha256: await sha256Hex(`${row.message_id}\n${value}`),
        task_id: row.message_id,
      });
      summary.evidence_ids.push(record.evidence_id);
      await publish({
        from: node.node_id,
        kind: 'evidence_published',
        to: { node: row.sender_id },
        summary: `${node.node_id} answered ${row.sender_id} without a finding`,
        evidence_refs: [record.evidence_id],
        claims: [{ topic: answerTopic, value, confidence: 'low', evidence_ids: [record.evidence_id] }],
        correlation_id: `cor_${input.mission_id}`,
        causation_id: row.message_id,
        idempotency_key: `${input.mission_id}:answer:${row.message_id}`,
      });
      return { ok: true };
    }

    if (row.kind === 'evidence_published') {
      // Provenance is carried forward: the requester stores the producer, its
      // evidence id and the claim, and acknowledges through the fabric.
      const claimed = (row.envelope_json ? (JSON.parse(row.envelope_json) as { claims?: { topic: string; value: string }[] }).claims ?? [] : []);
      const first = claimed[0];
      if (first) {
        const received = await host.recordEvidence({
          producer: node.node_id,
          producer_type: node.node_type,
          topic: `mesh.received.${row.sender_id}`,
          claim: `received from ${row.sender_id}`,
          value: first.value.slice(0, 400),
          confidence: 'medium',
          content_ref: `peer:${row.sender_id}:${row.message_id}`,
          content_sha256: await sha256Hex(`${row.message_id}\n${first.value.slice(0, 400)}`),
          task_id: row.message_id,
          supersedes: null,
        });
        summary.evidence_ids.push(received.evidence_id);
      }
      await publish({
        from: node.node_id,
        kind: 'collaboration_accepted',
        to: { node: row.sender_id },
        summary: `${node.node_id} accepted evidence from ${row.sender_id}`,
        payload: { message_id: row.message_id, producer: row.sender_id },
        correlation_id: `cor_${input.mission_id}`,
        causation_id: row.message_id,
        idempotency_key: `${input.mission_id}:accept-evidence:${row.message_id}`,
      });
      return { ok: true };
    }

    return { ok: true };
  };

  // Drain in rounds: a node's own replies become other nodes' work next round.
  // A round that makes no progress but still has queued work is waiting on a
  // retry's backoff, so wait for it instead of dropping the finding.
  const ROUNDS = 4;
  let drained = 0;
  for (let round = 0; round < ROUNDS; round += 1) {
    const results = await host.deliverParallel(
      nodes.map((node) => node.node_id),
      (nodeId) => handlerFor(nodes.find((node) => node.node_id === nodeId) as MeshNodeSpec),
    );
    let progressed = 0;
    for (const result of Object.values(results)) {
      summary.delivered += result.handled;
      summary.failed += result.failed;
      summary.dead += result.dead;
      progressed += result.handled + result.failed + result.dead;
    }
    drained += progressed;
    if (progressed > 0) continue;
    const queued = (await host.snapshot()).pending;
    if (queued === 0 || round === ROUNDS - 1) break;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  void drained;

  const snapshot = await host.snapshot();
  const deliveries = snapshot.delivered + snapshot.pending + snapshot.inflight + snapshot.dead;
  summary.retries += Math.max(0, snapshot.retries - deliveries);

  // Central brain digest: counts and references, never a replay of peer traffic.
  const at = now();
  await input.emit(
    'mesh.summary',
    {
      applied: true,
      nodes: summary.nodes,
      published: summary.published,
      rejected: summary.rejected,
      duplicates: summary.duplicates,
      delivered: summary.delivered,
      failed: summary.failed,
      dead: summary.dead,
      retries: summary.retries,
      evidence_ids: summary.evidence_ids,
      model_invocations: summary.model_invocations,
      peer_edges: summary.peer_edges,
      max_concurrent: summary.max_concurrent,
      pending: snapshot.pending,
      conflicts: snapshot.evidence.conflicts,
      objective: 'collaboration_digest',
    },
    at,
  );
  summary.applied = true;
  summary.latency_ms = Date.now() - started;
  return summary;
}
