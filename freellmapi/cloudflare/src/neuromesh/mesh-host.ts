/**
 * Neural Collaboration Mesh host (Stage 2).
 *
 * This is the Worker-side runtime for the Library's mesh contracts. The
 * contract layer (`neuromesh/src/mesh/*`: message envelope, validation,
 * routing, membership, limits) is reused unchanged; this module supplies the
 * things a Worker needs and the Library deliberately does not own:
 *
 *  - a durable node registry per mission (`neuromesh_mesh_nodes`),
 *  - a durable per-recipient delivery queue with leases, bounded retry and a
 *    dead-letter state (`neuromesh_mesh_deliveries`),
 *  - evidence with provenance (`neuromesh_mesh_evidence`),
 *  - a projection into the mission event log so the existing SSE stream and
 *    Storm UI show collaboration without a second timeline.
 *
 * Delivery semantics are explicit at-least-once: `publish` persists the
 * envelope and one delivery row per recipient in the same call, `deliver`
 * claims rows under a lease, and a handler outcome either acks (delivered) or
 * schedules a bounded retry and finally a dead letter. Consumers de-duplicate
 * by `(mission_id, message_id, recipient_id)` — a claimed row is the only way
 * a message reaches a handler, and a delivered row is never claimed again.
 *
 * Schema is created lazily with `CREATE TABLE IF NOT EXISTS` (the same shape as
 * the committed migration `d1/migrations/0010_neuromesh_mesh.sql`) so a local
 * or freshly created D1 works without a separate migration step.
 */
import {
  DEFAULT_MESH_LIMITS,
  validateMeshMessage,
  type MeshBrainRecord,
  type MeshLimits,
  type MeshMessage,
  type MeshPayloadKind,
  type MeshValidationContext,
} from '../../../../neuromesh/src/mesh/contracts.js';
import { MeshMembership } from '../../../../neuromesh/src/mesh/membership.js';
import { resolveRoute } from '../../../../neuromesh/src/mesh/routing.js';
import {
  EVENT_MESSAGE_TYPES,
  EVENT_PAYLOAD_KINDS,
  type CognitiveEventKind,
} from '../../../../neuromesh/src/collaboration/events.js';
import type { BrainContractV2 } from '../../../../neuromesh/src/contracts/local-brain.js';
import { validateBrainContractV2 } from '../../../../neuromesh/src/contracts/local-brain.js';
import type { BrainOwnership } from '../../../../neuromesh/src/contracts/ownership.js';
import { CONTRACT_VERSION } from '../../../../neuromesh/src/version.js';
import { cognitiveOrganization } from './cognitive/brains.js';
import { MESH_PROTOCOL_VERSION, MESH_SCHEMA_VERSION } from '../../../../neuromesh/src/mesh/contracts.js';

export const MESH_TABLES = [
  `CREATE TABLE IF NOT EXISTS neuromesh_mesh_nodes (
     mission_id TEXT NOT NULL,
     node_id TEXT NOT NULL,
     node_type TEXT NOT NULL,
     team TEXT,
     domain TEXT NOT NULL,
     capabilities_json TEXT NOT NULL,
     model_route TEXT,
     state TEXT NOT NULL,
     registered_at TEXT NOT NULL,
     PRIMARY KEY (mission_id, node_id)
   )`,
  `CREATE TABLE IF NOT EXISTS neuromesh_mesh_messages (
     mission_id TEXT NOT NULL,
     message_id TEXT NOT NULL,
     kind TEXT NOT NULL,
     sender_id TEXT NOT NULL,
     recipient_id TEXT NOT NULL,
     correlation_id TEXT NOT NULL,
     causation_id TEXT,
     sequence INTEGER NOT NULL,
     depth INTEGER NOT NULL,
     idempotency_key TEXT NOT NULL DEFAULT '',
     evidence_refs_json TEXT NOT NULL,
     envelope_json TEXT NOT NULL,
     payload_json TEXT NOT NULL DEFAULT '',
     created_at TEXT NOT NULL,
     PRIMARY KEY (mission_id, message_id, recipient_id)
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS neuromesh_mesh_messages_idempotency
     ON neuromesh_mesh_messages (mission_id, idempotency_key, recipient_id)`,
  `CREATE TABLE IF NOT EXISTS neuromesh_mesh_deliveries (
     mission_id TEXT NOT NULL,
     message_id TEXT NOT NULL,
     recipient_id TEXT NOT NULL,
     sender_id TEXT NOT NULL,
     sequence INTEGER NOT NULL,
     attempt INTEGER NOT NULL DEFAULT 0,
     max_attempts INTEGER NOT NULL,
     status TEXT NOT NULL,
     available_at TEXT NOT NULL,
     lease_until TEXT,
     last_error TEXT,
     updated_at TEXT NOT NULL,
     PRIMARY KEY (mission_id, message_id, recipient_id)
   )`,
  `CREATE INDEX IF NOT EXISTS neuromesh_mesh_deliveries_ready
     ON neuromesh_mesh_deliveries (mission_id, recipient_id, status, available_at)`,
  `CREATE TABLE IF NOT EXISTS neuromesh_mesh_evidence (
     mission_id TEXT NOT NULL,
     evidence_id TEXT NOT NULL,
     producer_id TEXT NOT NULL,
     producer_type TEXT NOT NULL,
     task_id TEXT,
     version INTEGER NOT NULL,
     topic TEXT NOT NULL,
     claim TEXT NOT NULL,
     value TEXT NOT NULL,
     confidence TEXT NOT NULL,
     content_ref TEXT NOT NULL,
     content_sha256 TEXT NOT NULL,
     verified INTEGER NOT NULL DEFAULT 0,
     verification_status TEXT NOT NULL DEFAULT 'unverified',
     verified_by TEXT,
     verification_ref TEXT,
     supersedes TEXT,
     conflict_with TEXT,
     created_at TEXT NOT NULL,
     PRIMARY KEY (mission_id, evidence_id)
   )`,
];

/** Additive columns for databases created before the evidence certainty rule. */
const MESH_EVIDENCE_COLUMNS: readonly { table: string; name: string; ddl: string }[] = [
  { table: 'neuromesh_mesh_evidence', name: 'verification_status', ddl: "ALTER TABLE neuromesh_mesh_evidence ADD COLUMN verification_status TEXT NOT NULL DEFAULT 'unverified'" },
  { table: 'neuromesh_mesh_evidence', name: 'verified_by', ddl: 'ALTER TABLE neuromesh_mesh_evidence ADD COLUMN verified_by TEXT' },
  { table: 'neuromesh_mesh_evidence', name: 'verification_ref', ddl: 'ALTER TABLE neuromesh_mesh_evidence ADD COLUMN verification_ref TEXT' },
  { table: 'neuromesh_mesh_messages', name: 'payload_json', ddl: "ALTER TABLE neuromesh_mesh_messages ADD COLUMN payload_json TEXT NOT NULL DEFAULT ''" },
];

export type MeshNodeType = 'central' | 'team' | 'specialist';

export interface MeshNodeSpec {
  node_id: string;
  node_type: MeshNodeType;
  team: string | null;
  domain: string;
  /** Capability ids scoped to the node's own domain. */
  capabilities: readonly { capability_id: string; actions: readonly string[] }[];
  model_route: string | null;
}

export interface StoredMeshNode extends MeshNodeSpec {
  mission_id: string;
  state: 'active' | 'quarantined';
  registered_at: string;
}

export interface MeshTarget {
  node?: string;
  capability?: { capability_id: string; action: string };
}

export interface MeshPublishInput {
  from: string;
  kind: CognitiveEventKind;
  to: MeshTarget;
  summary: string;
  payload?: Record<string, unknown>;
  evidence_refs?: readonly string[];
  claims?: readonly {
    claim_id?: string;
    topic: string;
    value: string;
    confidence: 'low' | 'medium' | 'high';
    evidence_ids?: readonly string[];
  }[];
  correlation_id?: string;
  causation_id?: string | null;
  depth?: number;
  idempotency_key?: string;
  payload_kind?: MeshPayloadKind;
  ref?: string;
  expires_at?: string | null;
}

export type MeshPublishStatus = 'dispatched' | 'duplicate' | 'rejected';

export interface MeshPublishResult {
  status: MeshPublishStatus;
  message_id: string | null;
  recipients: readonly string[];
  code: string | null;
  reasons: readonly { code: string; message: string }[];
}

export interface MeshDeliveryRow {
  mission_id: string;
  message_id: string;
  recipient_id: string;
  sender_id: string;
  sequence: number;
  attempt: number;
  max_attempts: number;
  status: 'pending' | 'inflight' | 'delivered' | 'dead';
  available_at: string;
  lease_until: string | null;
  last_error: string | null;
  envelope_json: string;
  kind: CognitiveEventKind;
}

export interface MeshHandlerOutcome {
  ok: boolean;
  /** A non-retryable failure is dead-lettered at once. */
  retryable?: boolean;
  error?: string;
}

export type MeshHandler = (row: MeshDeliveryRow, message: MeshMessage) => Promise<MeshHandlerOutcome>;

export interface MeshHostOptions {
  db: D1Database;
  mission_id: string;
  nodes: readonly MeshNodeSpec[];
  now?: () => string;
  limits?: Partial<MeshLimits>;
  /** Retry backoff: `base * 2^(attempt-1)`, capped. */
  backoffBaseMs?: number;
  maxBackoffMs?: number;
  leaseMs?: number;
  maxAttempts?: number;
  /** Projection into the mission event log (the single mission timeline). */
  onEvent?: (kind: string, payload: Record<string, unknown>, at: string) => Promise<void>;
}

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BACKOFF_BASE_MS = 250;
const DEFAULT_MAX_BACKOFF_MS = 4_000;
const DEFAULT_LEASE_MS = 30_000;

function clockFrom(now?: () => string): () => string {
  return now ?? (() => new Date().toISOString());
}

function addMs(iso: string, ms: number): string {
  return new Date(Date.parse(iso) + ms).toISOString();
}

/** A child brain contract for a specialist agent inside its own team. */
export function specialistBrainContract(input: {
  node_id: string;
  team: string;
  domain: string;
  parent_brain_id: string;
}): BrainContractV2 {
  return validateBrainContractV2({
    brain_id: input.node_id,
    contract_version: CONTRACT_VERSION,
    version: '1.0.0',
    type: 'local',
    name: `Specialist ${input.node_id}`,
    domain: input.domain,
    charter: `Executes ${input.domain} work delegated by ${input.parent_brain_id}.`,
    decision_rights: ['mission.assign'],
    autonomy: { level: 'bounded', decisions_within_budget: true, escalation_rules: ['escalate to the team brain'] },
    governance: {
      parent_brain_id: input.parent_brain_id,
      child_brain_ids: [],
      arbitration: 'escalate',
      policy_inheritance: 'inherit_then_override',
    },
    scope: { domains: [input.domain], mission_ids: [], unit_ids: [], team_ids: [`tm_${input.team}`] },
    delegation: { grants: [], max_depth: 1, revocable: true },
    owned_agent_ids: [],
    skill_ids: [],
    tool_ids: [],
    resource_ids: [],
    prompt_layer_refs: ['global_constitution'],
    provenance: { origin: 'authored', sources: [] },
  } as unknown);
}

function ownershipFor(brain: BrainContractV2): BrainOwnership {
  const authored = cognitiveOrganization().ownerships.find((entry) => entry.brain_id === brain.brain_id);
  if (authored) return authored;
  return {
    ownership_id: `own_${brain.brain_id.replace(/^brn_/, '')}`,
    brain_id: brain.brain_id,
    parent_brain_id: brain.governance.parent_brain_id,
    domain_scopes: brain.scope.domains.map((domain) => ({
      scope_id: `scp_${domain.replace(/[^a-z0-9]/gi, '_')}`,
      domain,
      exclusive: false,
    })),
    department_scopes: [],
    unit_scopes: [],
    team_ownerships: brain.scope.team_ids.map((teamId) => ({
      team_id: teamId,
      managing_team_brain_id: brain.governance.parent_brain_id ?? brain.brain_id,
      member_agent_ids: [],
    })),
    provenance: { origin: 'authored', sources: [] },
  } as unknown as BrainOwnership;
}

/** A node's advertisement domain is the domain its contract actually owns. */
function domainFor(node: MeshNodeSpec): string {
  const authored = cognitiveOrganization().brains.find((brain) => brain.brain_id === node.node_id);
  return authored ? (authored.scope.domains[0] ?? node.domain) : node.domain;
}

function contractForNode(node: MeshNodeSpec): BrainContractV2 {
  // Real brains keep their authored contracts: the mesh must not invent a
  // second definition of who a team brain is.
  const authored = cognitiveOrganization().brains.find((brain) => brain.brain_id === node.node_id);
  if (authored) return authored;
  return validateBrainContractV2({
    brain_id: node.node_id,
    contract_version: CONTRACT_VERSION,
    version: '1.0.0',
    type: 'local',
    name: node.node_id,
    domain: node.domain,
    charter: `Specialist node for ${node.domain} work inside the ${node.team ?? 'mission'} team.`,
    decision_rights: ['mission.assign'],
    autonomy: {
      level: 'bounded',
      decisions_within_budget: true,
      escalation_rules: [`escalate to brn_team_${node.team ?? 'central'} outside ${node.domain}`],
    },
    governance: {
      parent_brain_id: `brn_team_${node.team ?? 'central'}`,
      child_brain_ids: [],
      arbitration: 'escalate',
      policy_inheritance: 'inherit_then_override',
    },
    scope: {
      domains: [node.domain],
      mission_ids: [],
      unit_ids: [],
      team_ids: node.team ? [`tm_${node.team}`] : [],
    },
    delegation: { grants: [], max_depth: 1, revocable: true },
    owned_agent_ids: [],
    skill_ids: [],
    tool_ids: [],
    resource_ids: [],
    prompt_layer_refs: ['global_constitution'],
    provenance: { origin: 'authored', sources: [] },
  } as unknown);
}

function membershipFor(missionId: string, nodes: readonly MeshNodeSpec[], at: string): MeshMembership {
  const membership = new MeshMembership();
  for (const node of nodes) {
    const contract = contractForNode(node);
    const ownership = ownershipFor(contract);
    membership.register({
      brain: contract,
      ownership,
      capabilities: node.capabilities.map((capability) => ({
        capability_id: capability.capability_id,
        domain: domainFor(node),
        actions: [...capability.actions],
      })),
      state: 'active',
      now: at,
    });
    void missionId;
  }
  return membership;
}

function idFor(prefix: string): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : Math.random().toString(36).slice(2);
  return `${prefix}_${random.slice(0, 24)}`;
}

async function digestOf(value: unknown): Promise<string> {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  const bytes = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * The default idempotency key names the *logical operation*, not the attempt:
 * sender, kind, recipients, correlation/causation and the payload digest. A
 * retry after an uncertain D1 write recomputes the same key, so the second
 * insert is a duplicate instead of a second event. The per-sender `sequence`
 * is deliberately excluded — it advances on every attempt. A caller that needs
 * two byte-identical messages passes its own key.
 */
async function stableIdempotencyKey(input: {
  mission: string;
  from: string;
  kind: CognitiveEventKind;
  to: MeshPublishInput['to'];
  correlation: string;
  causation: string | null;
  payload_digest: string;
}): Promise<string> {
  const scope = input.to.node
    ? `direct:${input.to.node}`
    : `capability:${input.to.capability?.capability_id ?? '*'}:${input.to.capability?.action ?? '*'}`;
  const digest = await digestOf(
    JSON.stringify([input.mission, input.from, input.kind, scope, input.correlation, input.causation, input.payload_digest]),
  );
  return `idem_${digest.slice(0, 56)}`;
}

/**
 * Volatile fields that a retried attempt legitimately rewrites (timing, usage,
 * per-attempt refs). The fingerprint covers the substantive payload only, so a
 * retry is a duplicate while a different claim under the same key is a conflict.
 */
const VOLATILE_PAYLOAD_KEYS = new Set([
  'ref',
  'at',
  'started_at',
  'completed_at',
  'attempt',
  'duration_ms',
  'latency_ms',
  'status',
  'error',
  'usage',
  'verified',
  'version',
]);

function stablePayload(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stablePayload);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      if (VOLATILE_PAYLOAD_KEYS.has(key)) continue;
      out[key] = stablePayload((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/** The reviewer's payload fingerprint: substantive payload, kind, sender and claims. */
async function payloadFingerprint(message: MeshMessage): Promise<string> {
  return digestOf(
    JSON.stringify([
      message.type,
      message.sender_brain_id,
      message.payload.kind,
      message.payload.summary ?? null,
      stablePayload(message.payload),
      message.evidence_refs,
      message.claims.map((claim) => [claim.topic, claim.value, claim.confidence, claim.evidence_ids]),
    ]),
  );
}

/**
 * Bounded exponential backoff with jitter: `base * 2^(attempt-1)`, jittered into
 * `[0.5x, 1.5x)` from a digest of the delivery and attempt, then capped at
 * `maxBackoffMs`. Jitter is deterministic per delivery so retries stay testable
 * and a retried row never re-randomises into a tight loop.
 */
function jitteredBackoff(bounds: {
  baseMs: number;
  maxMs: number;
  attempt: number;
  seed: string;
}): { baseMs: number; delayMs: number } {
  const baseMs = Math.min(bounds.baseMs * 2 ** Math.max(0, bounds.attempt - 1), bounds.maxMs);
  let hash = 0x811c9dc5;
  for (let index = 0; index < bounds.seed.length; index += 1) {
    hash ^= bounds.seed.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const fraction = (hash % 10_000) / 10_000;
  const delayMs = Math.min(bounds.maxMs, Math.round(baseMs * (0.5 + fraction)));
  return { baseMs, delayMs };
}

const CONTENT_DIGEST = /^(sha256:)?[0-9a-f]{64}$/;

export interface MeshEvidenceVerification {
  status: 'verified' | 'unverified';
  verified_by: string | null;
  verification_ref: string | null;
  reasons: string[];
}

/**
 * Evidence certainty rule (Stage 2, defect C).
 *
 * A producer's assertion is never verified evidence. `verified` is granted only
 * when every element of the chain is present and names someone other than the
 * producer: mission + task association, a producer identity, a real content
 * digest of the cited source, an evidence reference, and a verification record
 * from a different party. Anything else is stored as `unverified`, so a claim
 * can never be read as a verified finding.
 */
export function evaluateEvidenceClaim(input: {
  mission_id: string;
  producer: string;
  task_id: string | null | undefined;
  content_ref: string;
  content_sha256: string;
  verified_by?: string | null;
  verification_ref?: string | null;
  claimed_verified?: boolean;
}): MeshEvidenceVerification {
  const reasons: string[] = [];
  if (!input.mission_id) reasons.push('missing_mission');
  if (!input.task_id) reasons.push('missing_task');
  if (!input.producer) reasons.push('missing_producer');
  if (!input.content_ref) reasons.push('missing_evidence_ref');
  if (!CONTENT_DIGEST.test(input.content_sha256)) reasons.push('content_digest_not_sha256');
  const verifiedBy = input.verified_by ?? null;
  if (!verifiedBy) reasons.push('missing_verifier');
  else if (verifiedBy === input.producer) reasons.push('self_verification');
  if (!input.verification_ref) reasons.push('missing_verification_ref');
  const verified = reasons.length === 0;
  if (!verified && input.claimed_verified) reasons.push('claimed_verified_without_proof');
  return {
    status: verified ? 'verified' : 'unverified',
    verified_by: verified ? verifiedBy : null,
    verification_ref: verified ? (input.verification_ref ?? null) : null,
    reasons,
  };
}

/**
 * One mission's collaboration fabric. Instances are cheap: durable state lives
 * in D1, so a resumed run rebuilds membership from the node registry and the
 * delivery queue continues where it stopped.
 */
export class MeshHost {
  readonly #db: D1Database;
  readonly #missionId: string;
  readonly #now: () => string;
  readonly #limits: MeshLimits;
  readonly #nodes: Map<string, MeshNodeSpec>;
  readonly #membership: MeshMembership;
  readonly #backoffBaseMs: number;
  readonly #maxBackoffMs: number;
  readonly #leaseMs: number;
  readonly #maxAttempts: number;
  readonly #onEvent: MeshHostOptions['onEvent'];
  #ready: Promise<void> | null = null;
  #sequence: Map<string, number> = new Map();

  constructor(options: MeshHostOptions) {
    this.#db = options.db;
    this.#missionId = options.mission_id;
    this.#now = clockFrom(options.now);
    this.#limits = { ...DEFAULT_MESH_LIMITS, ...(options.limits ?? {}) };
    this.#nodes = new Map(options.nodes.map((node) => [node.node_id, node]));
    this.#membership = membershipFor(options.mission_id, options.nodes, this.#now());
    this.#backoffBaseMs = options.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS;
    this.#maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
    this.#leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
    this.#maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.#onEvent = options.onEvent;
  }

  get missionId(): string {
    return this.#missionId;
  }

  get limits(): MeshLimits {
    return this.#limits;
  }

  nodeIds(): string[] {
    return [...this.#nodes.keys()];
  }

  node(nodeId: string): MeshNodeSpec | null {
    return this.#nodes.get(nodeId) ?? null;
  }

  /** Peers that advertise a capability, excluding the caller. */
  discover(input: { capability_id: string; action?: string; exclude?: string; domain?: string }): string[] {
    const domains = input.domain ? [input.domain] : [...new Set([...this.#nodes.values()].map((node) => domainFor(node)))];
    // Containment is evaluated against each candidate's own owned scope, so a
    // multi-domain query is run per domain and merged.
    const ids = new Set<string>();
    for (const domain of domains) {
      const found = this.#membership.discover({
        capability_id: input.capability_id,
        ...(input.action ? { action: input.action } : {}),
        scope: { domains: [domain], mission_ids: [], unit_ids: [], team_ids: [] },
        ...(input.exclude ? { exclude_brain_id: input.exclude } : {}),
        require_containment: true,
      });
      for (const record of found) ids.add(record.brain_id);
    }
    return [...ids].filter((id) => this.#nodes.has(id));
  }

  /** Creates the additive tables (idempotent) and records the node registry. */
  async open(): Promise<void> {
    if (!this.#ready) {
      this.#ready = (async () => {
        for (const statement of MESH_TABLES) await this.#db.prepare(statement).run();
        await this.#ensureEvidenceColumns();
        const at = this.#now();
        for (const node of this.#nodes.values()) {
          await this.#db
            .prepare(
              `INSERT INTO neuromesh_mesh_nodes
                 (mission_id, node_id, node_type, team, domain, capabilities_json, model_route, state, registered_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)
               ON CONFLICT (mission_id, node_id) DO UPDATE SET
                 capabilities_json = excluded.capabilities_json,
                 model_route = excluded.model_route,
                 state = 'active'`,
            )
            .bind(
              this.#missionId,
              node.node_id,
              node.node_type,
              node.team,
              node.domain,
              JSON.stringify(node.capabilities),
              node.model_route,
              at,
            )
            .run();
        }
      })();
    }
    return this.#ready;
  }

  /** Additive migration: older databases gain the evidence-certainty columns. */
  async #ensureEvidenceColumns(): Promise<void> {
    const byTable = new Map<string, Set<string>>();
    for (const column of MESH_EVIDENCE_COLUMNS) {
      if (!byTable.has(column.table)) {
        const info = await this.#db.prepare(`PRAGMA table_info(${column.table})`).all<{ name: string }>();
        byTable.set(column.table, new Set((info.results ?? []).map((row) => row.name)));
      }
      if (!byTable.get(column.table)?.has(column.name)) await this.#db.prepare(column.ddl).run();
    }
  }

  async #nextSequence(sender: string): Promise<number> {
    if (!this.#sequence.has(sender)) {
      const row = await this.#db
        .prepare('SELECT COALESCE(MAX(sequence), 0) AS last FROM neuromesh_mesh_messages WHERE mission_id = ? AND sender_id = ?')
        .bind(this.#missionId, sender)
        .first<{ last: number }>();
      this.#sequence.set(sender, Number(row?.last ?? 0));
    }
    const next = (this.#sequence.get(sender) ?? 0) + 1;
    this.#sequence.set(sender, next);
    return next;
  }

  async publish(input: MeshPublishInput): Promise<MeshPublishResult> {
    await this.open();
    const at = this.#now();
    const sender = this.#nodes.get(input.from);
    if (!sender) {
      return { status: 'rejected', message_id: null, recipients: [], code: 'unknown_sender', reasons: [{ code: 'unknown_sender', message: `node ${input.from} is not in this mission mesh` }] };
    }
    const sequence = await this.#nextSequence(sender.node_id);
    const messageId = idFor('msg');
    const payloadRef = input.ref ?? `evt_${messageId.slice(4, 16)}`;
    const summary = input.summary.slice(0, 512);
    const evidenceRefs = [...(input.evidence_refs ?? [])];
    const senderDomain = domainFor(sender);
    const stable = stablePayload(input.payload ?? summary);
    const digest = await digestOf(JSON.stringify(stable));
    const correlationId = input.correlation_id ?? `cor_${this.#missionId}`;
    const causationId = input.causation_id ?? null;
    const idempotencyKey =
      input.idempotency_key ??
      (await stableIdempotencyKey({
        mission: this.#missionId,
        from: sender.node_id,
        kind: input.kind,
        to: input.to,
        correlation: correlationId,
        causation: causationId,
        payload_digest: digest,
      }));
    const message: MeshMessage = {
      message_id: messageId,
      schema_version: MESH_SCHEMA_VERSION,
      protocol_version: MESH_PROTOCOL_VERSION,
      type: EVENT_MESSAGE_TYPES[input.kind],
      mission_id: this.#missionId,
      sender_brain_id: sender.node_id,
      sender_brain_type: sender.node_type === 'specialist' ? 'local' : sender.node_type,
      route: input.to.node
        ? { kind: 'direct', brain_id: input.to.node }
        : { kind: 'capability', capability: { ...(input.to.capability as { capability_id: string; action: string }) } },
      correlation_id: correlationId,
      causation_id: causationId,
      depth: input.depth ?? 0,
      sequence,
      scope: {
        domains: [senderDomain],
        mission_ids: [],
        unit_ids: [],
        team_ids: sender.team ? [`tm_${sender.team}`] : [],
      },
      capability: input.to.capability ? { ...input.to.capability } : null,
      unit_id: null,
      payload: {
        kind: input.payload_kind ?? EVENT_PAYLOAD_KINDS[input.kind],
        ref: payloadRef,
        digest,
        bytes: JSON.stringify(stable).length,
        summary,
      },
      evidence_refs: evidenceRefs,
      claims: (input.claims ?? []).map((claim, index) => ({
        claim_id: claim.claim_id ?? `clm_${index}`,
        topic: claim.topic,
        value: claim.value,
        confidence: claim.confidence,
        evidence_ids: [...(claim.evidence_ids ?? [])],
      })),
      created_at: at,
      expires_at: input.expires_at ?? addMs(at, this.#limits.max_message_age_ms),
      idempotency_key: idempotencyKey,
      provenance: { origin: 'generated', sources: [] },
    };

    const context = await this.#validationContext();
    const validation = validateMeshMessage(message, context);
    if (!validation.accepted) {
      const reasons = validation.reasons.map((issue) => ({ code: issue.code, message: `${issue.path ?? '$'}: ${issue.message}` }));
      await this.#emit('mesh.rejected', { sender: sender.node_id, kind: input.kind, reasons }, at);
      return { status: 'rejected', message_id: null, recipients: [], code: validation.code, reasons };
    }
    const route = resolveRoute(validation.message, this.#membership, this.#limits);
    if (!route.ok) {
      const reasons = route.reasons.map((reason) => ({ code: reason.code, message: reason.message }));
      await this.#emit('mesh.rejected', { sender: sender.node_id, kind: input.kind, reasons }, at);
      return { status: 'rejected', message_id: null, recipients: [], code: reasons[0]?.code ?? 'invalid_message', reasons };
    }

    const envelope = validation.message;
    const expiresAt = envelope.expires_at;
    if (envelope.claims.some((claim) => claim.confidence === 'high' && claim.evidence_ids.length === 0)) {
      const reasons = [{ code: 'evidence_required', message: 'a high-confidence claim must cite evidence; unverified findings stay at medium or low' }];
      await this.#emit('mesh.rejected', { sender: sender.node_id, kind: input.kind, reasons }, at);
      return { status: 'rejected', message_id: null, recipients: [], code: 'evidence_required', reasons };
    }
    let inserted = 0;
    for (const recipient of route.recipients) {
      const result = await this.#db
        .prepare(
          `INSERT OR IGNORE INTO neuromesh_mesh_messages
             (mission_id, message_id, kind, sender_id, recipient_id, correlation_id, causation_id, sequence, depth,
              idempotency_key, evidence_refs_json, envelope_json, payload_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          this.#missionId,
          envelope.message_id,
          input.kind,
          envelope.sender_brain_id,
          recipient,
          envelope.correlation_id,
          envelope.causation_id,
          envelope.sequence,
          envelope.depth,
          envelope.idempotency_key,
          JSON.stringify(envelope.evidence_refs),
          JSON.stringify(envelope),
          JSON.stringify(input.payload ?? summary),
          at,
        )
        .run();
      if (!result.meta.changes) continue;
      inserted += 1;
      await this.#db
        .prepare(
          `INSERT INTO neuromesh_mesh_deliveries
             (mission_id, message_id, recipient_id, sender_id, sequence, attempt, max_attempts, status, available_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 0, ?, 'pending', ?, ?)
           ON CONFLICT (mission_id, message_id, recipient_id) DO NOTHING`,
        )
        .bind(this.#missionId, envelope.message_id, recipient, envelope.sender_brain_id, envelope.sequence, this.#maxAttempts, at, at)
        .run();
    }

    const status: MeshPublishStatus = inserted > 0 ? 'dispatched' : 'duplicate';
    if (status === 'duplicate') {
      const existing = await this.#db
        .prepare(
          `SELECT message_id, envelope_json FROM neuromesh_mesh_messages
           WHERE mission_id = ? AND idempotency_key = ?`,
        )
        .bind(this.#missionId, envelope.idempotency_key)
        .all<{ message_id: string; envelope_json: string }>();
      const rows = existing.results ?? [];
      const fingerprint = await payloadFingerprint(envelope);
      for (const row of rows) {
        const prior = JSON.parse(row.envelope_json) as MeshMessage;
        if ((await payloadFingerprint(prior)) !== fingerprint) {
          const reasons = [
            {
              code: 'idempotency_conflict',
              message: `idempotency key ${envelope.idempotency_key} already belongs to ${row.message_id} with a different payload`,
            },
          ];
          await this.#emit('mesh.rejected', {
            sender: envelope.sender_brain_id,
            kind: input.kind,
            reasons,
            idempotency_key: envelope.idempotency_key,
          }, at);
          return { status: 'rejected', message_id: row.message_id, recipients: route.recipients, code: 'idempotency_conflict', reasons };
        }
      }
      await this.#emit('mesh.duplicate', {
        message_id: rows[0]?.message_id ?? envelope.message_id,
        kind: input.kind,
        sender: envelope.sender_brain_id,
        idempotency_key: envelope.idempotency_key,
      }, at);
      return {
        status,
        message_id: rows[0]?.message_id ?? envelope.message_id,
        recipients: route.recipients,
        code: null,
        reasons: [],
      };
    }
    await this.#emit('mesh.published', {
      message_id: envelope.message_id,
      kind: input.kind,
      message_type: envelope.type,
      sender: envelope.sender_brain_id,
      recipients: route.recipients,
      sequence: envelope.sequence,
      correlation_id: envelope.correlation_id,
      causation_id: envelope.causation_id,
      evidence_refs: envelope.evidence_refs,
      expires_at: expiresAt,
      summary,
    }, at);
    return { status, message_id: envelope.message_id, recipients: route.recipients, code: null, reasons: [] };
  }

  /**
   * Claims up to `limit` ready deliveries for one node and runs `handler` on
   * each. Lease reclaim makes a crashed consumer's rows deliverable again; a
   * delivered row is never claimed twice.
   *
   * A handler that *throws* is treated as a crashed consumer: the claim (lease)
   * is left untouched and the row becomes deliverable again when that lease
   * expires. Retryable failures must be *returned* (`{ ok: false, retryable:
   * true }`), which reschedules them with backoff instead of holding a lease.
   */
  async deliver(nodeId: string, handler: MeshHandler, limit = 8): Promise<{ handled: number; failed: number; dead: number }> {
    await this.open();
    const rows = await this.#claim(nodeId, limit);
    let handled = 0;
    let failed = 0;
    let dead = 0;
    for (const row of rows) {
      const at = this.#now();
      let outcome: MeshHandlerOutcome;
      try {
        outcome = await handler(row, JSON.parse(row.envelope_json) as MeshMessage);
      } catch (error) {
        failed += 1;
        await this.#emit(
          'mesh.delivery_abandoned',
          {
            message_id: row.message_id,
            recipient: row.recipient_id,
            attempt: row.attempt,
            lease_until: row.lease_until,
            error: (error as Error).message.slice(0, 400),
          },
          at,
        );
        continue;
      }
      if (outcome.ok) {
        await this.#db
          .prepare(
            `UPDATE neuromesh_mesh_deliveries SET status = 'delivered', lease_until = NULL, last_error = NULL, updated_at = ?
             WHERE mission_id = ? AND message_id = ? AND recipient_id = ?`,
          )
          .bind(at, this.#missionId, row.message_id, row.recipient_id)
          .run();
        handled += 1;
        continue;
      }
      failed += 1;
      const retryable = outcome.retryable !== false && row.attempt < row.max_attempts;
      const error = (outcome.error ?? 'handler failed').slice(0, 400);
      if (!retryable) {
        await this.#db
          .prepare(
            `UPDATE neuromesh_mesh_deliveries SET status = 'dead', lease_until = NULL, last_error = ?, updated_at = ?
             WHERE mission_id = ? AND message_id = ? AND recipient_id = ?`,
          )
          .bind(error, at, this.#missionId, row.message_id, row.recipient_id)
          .run();
        dead += 1;
        await this.#emit('mesh.delivery_dead', { message_id: row.message_id, recipient: row.recipient_id, attempt: row.attempt, error }, at);
        continue;
      }
      const pacing = jitteredBackoff({
        baseMs: this.#backoffBaseMs,
        maxMs: this.#maxBackoffMs,
        attempt: row.attempt,
        seed: `${this.#missionId}:${row.message_id}:${row.recipient_id}:${row.attempt}`,
      });
      const backoff = pacing.delayMs;
      await this.#db
        .prepare(
          `UPDATE neuromesh_mesh_deliveries SET status = 'pending', lease_until = NULL, last_error = ?, available_at = ?, updated_at = ?
           WHERE mission_id = ? AND message_id = ? AND recipient_id = ?`,
        )
        .bind(error, addMs(at, backoff), at, this.#missionId, row.message_id, row.recipient_id)
        .run();
      await this.#emit('mesh.delivery_retry', { message_id: row.message_id, recipient: row.recipient_id, attempt: row.attempt, error, backoff_ms: backoff, base_backoff_ms: pacing.baseMs }, at);
    }
    return { handled, failed, dead };
  }

  /**
   * Delivers to several nodes at once. Nodes are independent: a slow or failing
   * node cannot block the others, and each node's failures stay in its own
   * queue.
   */
  async deliverParallel(
    nodeIds: readonly string[],
    handlerFor: (nodeId: string) => MeshHandler,
  ): Promise<Record<string, { handled: number; failed: number; dead: number }>> {
    const entries = await Promise.all(
      nodeIds.map(async (nodeId) => [nodeId, await this.deliver(nodeId, handlerFor(nodeId))] as const),
    );
    return Object.fromEntries(entries);
  }

  /** Reclaims expired leases so a resumed run processes what a stopped one held. */
  async recover(): Promise<number> {
    await this.open();
    const at = this.#now();
    const reclaimed = await this.#db
      .prepare(
        `UPDATE neuromesh_mesh_deliveries SET status = 'pending', lease_until = NULL, updated_at = ?
         WHERE mission_id = ? AND status = 'inflight' AND lease_until IS NOT NULL AND lease_until < ?`,
      )
      .bind(at, this.#missionId, at)
      .run();
    const count = Number(reclaimed.meta.changes ?? 0);
    if (count > 0) await this.#emit('mesh.recovered', { reclaimed: count, at }, at);
    return count;
  }

  async recordEvidence(input: {
    producer: string;
    producer_type: string;
    task_id?: string | null;
    topic: string;
    claim: string;
    value: string;
    confidence: 'low' | 'medium' | 'high';
    content_ref: string;
    content_sha256: string;
    /** A producer's assertion is never recorded as verified evidence. */
    verified?: boolean;
    /** Required for `verified`: a different party's verification of the source. */
    verified_by?: string | null;
    verification_ref?: string | null;
    supersedes?: string | null;
  }): Promise<{
    evidence_id: string;
    version: number;
    conflict_with: string | null;
    conflicting: boolean;
    verification_status: 'verified' | 'unverified';
    unverified_reasons: readonly string[];
  }> {
    await this.open();
    const at = this.#now();
    const verification = evaluateEvidenceClaim({
      mission_id: this.#missionId,
      producer: input.producer,
      task_id: input.task_id,
      content_ref: input.content_ref,
      content_sha256: input.content_sha256,
      verified_by: input.verified_by,
      verification_ref: input.verification_ref,
      claimed_verified: input.verified === true,
    });
    const prior = await this.#db
      .prepare(
        `SELECT evidence_id, value, version FROM neuromesh_mesh_evidence
         WHERE mission_id = ? AND topic = ? ORDER BY version ASC`,
      )
      .bind(this.#missionId, input.topic)
      .all<{ evidence_id: string; value: string; version: number }>();
    const history = prior.results ?? [];
    const version = history.length + 1;
    const conflict = history.find((entry) => entry.value !== input.value) ?? null;
    const evidenceId = idFor('evd');
    await this.#db
      .prepare(
        `INSERT INTO neuromesh_mesh_evidence
           (mission_id, evidence_id, producer_id, producer_type, task_id, version, topic, claim, value, confidence,
            content_ref, content_sha256, verified, verification_status, verified_by, verification_ref,
            supersedes, conflict_with, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        this.#missionId,
        evidenceId,
        input.producer,
        input.producer_type,
        input.task_id ?? null,
        version,
        input.topic,
        input.claim,
        input.value,
        input.confidence,
        input.content_ref,
        input.content_sha256,
        verification.status === 'verified' ? 1 : 0,
        verification.status,
        verification.verified_by,
        verification.verification_ref,
        input.supersedes ?? null,
        conflict?.evidence_id ?? null,
        at,
      )
      .run();
    await this.#emit('mesh.evidence_recorded', {
      evidence_id: evidenceId,
      producer: input.producer,
      topic: input.topic,
      version,
      confidence: input.confidence,
      verified: verification.status === 'verified',
      verification_status: verification.status,
      unverified_reasons: verification.reasons,
      conflict_with: conflict?.evidence_id ?? null,
    }, at);
    if (conflict) {
      await this.#emit('mesh.conflict_detected', {
        evidence_id: evidenceId,
        conflicts_with: conflict.evidence_id,
        topic: input.topic,
        producer: input.producer,
      }, at);
    }
    return {
      evidence_id: evidenceId,
      version,
      conflict_with: conflict?.evidence_id ?? null,
      conflicting: conflict !== null,
      verification_status: verification.status,
      unverified_reasons: verification.reasons,
    };
  }

  /** Truthful operational state for the read API; counts come from D1. */
  async snapshot(): Promise<{
    mission_id: string;
    nodes: StoredMeshNode[];
    delivered: number;
    pending: number;
    inflight: number;
    dead: number;
    retries: number;
    messages: number;
    evidence: { total: number; conflicts: number; verified: number; unverified: number };
    model_invocations: {
      node_id: string;
      kind: string;
      requested_model: string | null;
      requested_route: string | null;
      route_source: string | null;
      actual_model: string | null;
      platform: string | null;
      status: string | null;
      latency_ms: number | null;
      at: string;
    }[];
    peers: { from: string; to: string; messages: number }[];
  }> {
    await this.open();
    const nodes = await this.#db
      .prepare(
        `SELECT mission_id, node_id, node_type, team, domain, capabilities_json, model_route, state, registered_at
         FROM neuromesh_mesh_nodes WHERE mission_id = ? ORDER BY node_id`,
      )
      .bind(this.#missionId)
      .all<Record<string, unknown>>();
    const counts = await this.#db
      .prepare(
        `SELECT status, COUNT(*) AS total,
                COALESCE(SUM(CASE WHEN attempt > 1 THEN attempt - 1 ELSE 0 END), 0) AS retries
         FROM neuromesh_mesh_deliveries WHERE mission_id = ? GROUP BY status`,
      )
      .bind(this.#missionId)
      .all<{ status: string; total: number; retries: number }>();
    const messages = await this.#db
      .prepare('SELECT COUNT(*) AS total FROM neuromesh_mesh_messages WHERE mission_id = ?')
      .bind(this.#missionId)
      .first<{ total: number }>();
    const evidence = await this.#db
      .prepare(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(CASE WHEN conflict_with IS NOT NULL THEN 1 ELSE 0 END), 0) AS conflicts,
                COALESCE(SUM(CASE WHEN verified = 1 THEN 1 ELSE 0 END), 0) AS verified
         FROM neuromesh_mesh_evidence WHERE mission_id = ?`,
      )
      .bind(this.#missionId)
      .first<{ total: number; conflicts: number; verified: number }>();
    const peers = await this.#db
      .prepare(
        `SELECT sender_id AS "from", recipient_id AS "to", COUNT(*) AS messages
         FROM neuromesh_mesh_messages WHERE mission_id = ? GROUP BY sender_id, recipient_id ORDER BY messages DESC`,
      )
      .bind(this.#missionId)
      .all<{ from: string; to: string; messages: number }>();
    const byStatus = new Map((counts.results ?? []).map((row) => [row.status, Number(row.total)]));
    const retries = (counts.results ?? []).reduce((sum, row) => sum + Number(row.retries ?? 0), 0);
    const invocations = await this.#db
      .prepare(
        `SELECT sender_id AS node_id, kind, payload_json, created_at AS at
         FROM neuromesh_mesh_messages
         WHERE mission_id = ? AND kind IN ('model_invocation_started', 'model_invocation_completed', 'model_invocation_failed')
         ORDER BY created_at ASC, rowid ASC`,
      )
      .bind(this.#missionId)
      .all<{ node_id: string; kind: string; payload_json: string; at: string }>();
    const modelInvocations = (invocations.results ?? []).map((row) => {
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(row.payload_json || '{}') as Record<string, unknown>;
      } catch {
        payload = {};
      }
      return {
        node_id: row.node_id,
        kind: row.kind,
        requested_model: (payload.requested_model as string) ?? null,
        requested_route: (payload.requested_route as string) ?? null,
        route_source: (payload.route_source as string) ?? null,
        actual_model: (payload.actual_model as string) ?? null,
        platform: (payload.platform as string) ?? null,
        status: (payload.status as string) ?? null,
        latency_ms: typeof payload.latency_ms === 'number' ? payload.latency_ms : null,
        at: row.at,
      };
    });
    return {
      mission_id: this.#missionId,
      nodes: (nodes.results ?? []).map((row) => ({
        mission_id: String(row.mission_id),
        node_id: String(row.node_id),
        node_type: String(row.node_type) as MeshNodeType,
        team: row.team === null ? null : String(row.team),
        domain: String(row.domain),
        capabilities: JSON.parse(String(row.capabilities_json)) as MeshNodeSpec['capabilities'],
        model_route: row.model_route === null ? null : String(row.model_route),
        state: String(row.state) as 'active' | 'quarantined',
        registered_at: String(row.registered_at),
      })),
      delivered: byStatus.get('delivered') ?? 0,
      pending: byStatus.get('pending') ?? 0,
      inflight: byStatus.get('inflight') ?? 0,
      dead: byStatus.get('dead') ?? 0,
      retries,
      messages: Number(messages?.total ?? 0),
      evidence: {
        total: Number(evidence?.total ?? 0),
        conflicts: Number(evidence?.conflicts ?? 0),
        verified: Number(evidence?.verified ?? 0),
        unverified: Number(evidence?.total ?? 0) - Number(evidence?.verified ?? 0),
      },
      peers: (peers.results ?? []).map((row) => ({ from: String(row.from), to: String(row.to), messages: Number(row.messages) })),
      model_invocations: modelInvocations,
    };
  }

  async #claim(nodeId: string, limit: number): Promise<MeshDeliveryRow[]> {
    const at = this.#now();
    const claimed = await this.#db
      .prepare(
        `SELECT d.mission_id, d.message_id, d.recipient_id, d.sender_id, d.sequence, d.attempt, d.max_attempts,
                d.status, d.available_at, d.lease_until, d.last_error, m.envelope_json, m.kind
         FROM neuromesh_mesh_deliveries d
         JOIN neuromesh_mesh_messages m
           ON m.mission_id = d.mission_id AND m.message_id = d.message_id AND m.recipient_id = d.recipient_id
         WHERE d.mission_id = ? AND d.recipient_id = ?
           AND (d.status = 'pending' AND d.available_at <= ?
                OR d.status = 'inflight' AND d.lease_until IS NOT NULL AND d.lease_until < ?)
         -- A mailbox is drained in publication order: sequence is the sender's
         -- own counter, so two senders interleave and a later request would
         -- overtake the task it depends on. created_at, then insert order.
         ORDER BY m.created_at ASC, d.rowid ASC
         LIMIT ?`,
      )
      .bind(this.#missionId, nodeId, at, at, limit)
      .all<MeshDeliveryRow>();
    const rows = claimed.results ?? [];
    const lease = addMs(at, this.#leaseMs);
    for (const row of rows) {
      await this.#db
        .prepare(
          `UPDATE neuromesh_mesh_deliveries SET status = 'inflight', attempt = attempt + 1, lease_until = ?, updated_at = ?
           WHERE mission_id = ? AND message_id = ? AND recipient_id = ?`,
        )
        .bind(lease, at, this.#missionId, row.message_id, row.recipient_id)
        .run();
    }
    return rows.map((row) => ({
      ...row,
      sequence: Number(row.sequence),
      attempt: Number(row.attempt) + 1,
      max_attempts: Number(row.max_attempts),
      kind: row.kind as CognitiveEventKind,
    }));
  }

  async #validationContext(): Promise<MeshValidationContext> {
    const bras = new Map<string, MeshBrainRecord>();
    for (const node of this.#nodes.values()) {
      const contract = contractForNode(node);
      bras.set(node.node_id, {
        brain_id: node.node_id,
        brain_type: contract.type,
        parent_brain_id: contract.governance.parent_brain_id ?? null,
        decision_rights: [...contract.decision_rights],
        scope: {
          domains: [domainFor(node)],
          mission_ids: [this.#missionId],
          unit_ids: [],
          team_ids: node.team ? [`tm_${node.team}`] : [],
        },
        ownership: ownershipFor(contract),
        capabilities: node.capabilities.map((capability) => ({
          capability_id: capability.capability_id,
          domain: domainFor(node),
          actions: [...capability.actions],
        })),
        state: 'active',
        registered_at: this.#now(),
        expires_at: null,
      });
    }
    const known = await this.#db
      .prepare('SELECT DISTINCT message_id FROM neuromesh_mesh_messages WHERE mission_id = ?')
      .bind(this.#missionId)
      .all<{ message_id: string }>();
    return {
      now: this.#now(),
      mission_id: this.#missionId,
      limits: this.#limits,
      brains: bras,
      known_message_ids: new Set((known.results ?? []).map((row) => row.message_id)),
      clock_skew_ms: this.#limits.max_clock_skew_ms,
    };
  }

  async #emit(kind: string, payload: Record<string, unknown>, at: string): Promise<void> {
    if (!this.#onEvent) return;
    try {
      await this.#onEvent(kind, payload, at);
    } catch {
      /* the timeline projection must never break collaboration */
    }
  }
}
