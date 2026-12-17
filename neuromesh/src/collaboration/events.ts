/**
 * Phase 4 cognitive event protocol.
 *
 * The M2.4 envelope already carries identity, versions, provenance, correlation,
 * idempotency and sparse routes. Phase 4 adds the *cognitive* vocabulary on top
 * and reuses the mesh message as its wire format (`toMeshMessage`), so no second
 * transport or validation stack is introduced.
 *
 * Schema evolution is additive: a 1.x consumer accepts any 1.y event, unknown
 * minor fields are preserved, and a new major version is refused until a
 * converter is registered.
 */
import type { IssueList } from '../validation.js';
import {
  check,
  expectArray,
  expectEnum,
  expectIsoTimestamp,
  expectRecord,
  expectString,
  finish,
} from '../validation.js';
import { isVersion } from '../version.js';
import type { Provenance } from '../contracts/common.js';
import type { FiniteScope } from '../contracts/scope-relations.js';
import type { BrainTypeV2 } from '../contracts/local-brain.js';
import type { MeshClaim, MeshMessage, MeshMessageType, MeshRoute } from '../mesh/contracts.js';
import { MESH_PROTOCOL_VERSION, MESH_SCHEMA_VERSION } from '../mesh/contracts.js';
import { HierarchyError } from '../hierarchy/errors.js';

export const COGNITIVE_EVENT_VERSION = '1.0.0' as const;
export const COGNITIVE_EVENT_KINDS = [
  'mission_announced',
  'task_proposed',
  'capability_requested',
  'brain_discovered',
  'collaboration_requested',
  'collaboration_accepted',
  'collaboration_rejected',
  'evidence_published',
  'finding_published',
  'contradiction_detected',
  'plan_revised',
  'resource_requested',
  'task_completed',
  'task_failed',
  'recovery_initiated',
  'knowledge_proposal_published',
  'task_accepted',
  'task_updated',
  'evidence_requested',
  'model_invocation_started',
  'model_invocation_completed',
  'model_invocation_failed',
  'peer_status_changed',
] as const;
export type CognitiveEventKind = (typeof COGNITIVE_EVENT_KINDS)[number];

/**
 * Names that callers use for a concept that already has a canonical kind.
 * They are resolved here instead of being added as duplicate kinds, so the
 * catalog keeps one entry per distinct thing that can happen.
 */
export const EVENT_KIND_ALIASES: Readonly<Record<string, CognitiveEventKind>> = Object.freeze({
  task_offered: 'task_proposed',
  knowledge_published: 'knowledge_proposal_published',
  node_recovered: 'recovery_initiated',
  evidence_published_unverified: 'evidence_published',
});

export function canonicalEventKind(name: string): CognitiveEventKind | null {
  const alias = EVENT_KIND_ALIASES[name];
  if (alias) return alias;
  return (COGNITIVE_EVENT_KINDS as readonly string[]).includes(name) ? (name as CognitiveEventKind) : null;
}

export const EVENT_MESSAGE_TYPES: Readonly<Record<CognitiveEventKind, MeshMessageType>> = {
  mission_announced: 'notification',
  task_proposed: 'request',
  capability_requested: 'request',
  brain_discovered: 'notification',
  collaboration_requested: 'request',
  collaboration_accepted: 'notification',
  collaboration_rejected: 'notification',
  evidence_published: 'evidence',
  finding_published: 'result',
  contradiction_detected: 'critique',
  plan_revised: 'proposal',
  resource_requested: 'request',
  task_completed: 'result',
  task_failed: 'notification',
  recovery_initiated: 'notification',
  knowledge_proposal_published: 'proposal',
  task_accepted: 'notification',
  task_updated: 'notification',
  evidence_requested: 'request',
  model_invocation_started: 'notification',
  model_invocation_completed: 'notification',
  model_invocation_failed: 'notification',
  peer_status_changed: 'notification',
};

export const EVENT_PAYLOAD_KINDS: Readonly<Record<CognitiveEventKind, MeshMessage['payload']['kind']>> = {
  mission_announced: 'notice',
  task_proposed: 'proposal',
  capability_requested: 'proposal',
  brain_discovered: 'notice',
  collaboration_requested: 'proposal',
  collaboration_accepted: 'notice',
  collaboration_rejected: 'notice',
  evidence_published: 'evidence',
  finding_published: 'result',
  contradiction_detected: 'critique',
  plan_revised: 'proposal',
  resource_requested: 'proposal',
  task_completed: 'result',
  task_failed: 'notice',
  recovery_initiated: 'notice',
  knowledge_proposal_published: 'proposal',
  task_accepted: 'notice',
  task_updated: 'notice',
  evidence_requested: 'proposal',
  model_invocation_started: 'notice',
  model_invocation_completed: 'result',
  model_invocation_failed: 'notice',
  peer_status_changed: 'notice',
};

/** Additive per-kind schema registry. A major bump needs a converter, not a silent pass. */
export const EVENT_SCHEMAS: Readonly<Record<CognitiveEventKind, { version: string; required_fields: readonly string[] }>> =
  Object.fromEntries(
    COGNITIVE_EVENT_KINDS.map((kind) => [kind, { version: COGNITIVE_EVENT_VERSION, required_fields: ['topic', 'summary'] }]),
  ) as unknown as Record<CognitiveEventKind, { version: string; required_fields: readonly string[] }>;

const EVENT_ID = /^cev_[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
const TOPIC = /^[a-z][a-z0-9_./:-]{0,191}$/;
const HEX_DIGEST = /^(sha256:)?[a-f0-9]{64}$/;

export interface EventClaim {
  claim_id: string;
  topic: string;
  value: string;
  confidence: 'low' | 'medium' | 'high';
  evidence_ids: string[];
}

export interface CognitiveEventPayload {
  topic: string;
  summary: string;
  refs: string[];
  data: Record<string, unknown>;
}

export interface CognitiveEvent {
  event_id: string;
  kind: CognitiveEventKind;
  schema_version: string;
  producer_brain_id: string;
  producer_brain_type: BrainTypeV2;
  mission_id: string;
  task_id: string | null;
  scope: FiniteScope;
  correlation_id: string;
  causation_id: string | null;
  depth: number;
  sequence: number;
  topic: string;
  payload: CognitiveEventPayload;
  evidence_refs: string[];
  claims: EventClaim[];
  created_at: string;
  expires_at: string | null;
  idempotency_key: string;
  digest: string;
  provenance: Provenance;
}

export interface CreateEventInput {
  event_id: string;
  kind: CognitiveEventKind;
  producer: { brain_id: string; brain_type: BrainTypeV2 };
  mission_id: string;
  task_id?: string | null;
  scope: FiniteScope;
  correlation_id: string;
  causation_id?: string | null;
  depth?: number;
  sequence: number;
  payload: CognitiveEventPayload;
  evidence_refs?: string[];
  claims?: EventClaim[];
  created_at: string;
  expires_at?: string | null;
  idempotency_key: string;
  digest: string;
  provenance: Provenance;
}

export function validateCognitiveEvent(value: unknown): CognitiveEvent {
  const issues: IssueList = [];
  const event = (expectRecord(issues, value, '$') ? value : {}) as Partial<CognitiveEvent>;
  try {
    if (typeof event.event_id !== 'string' || !EVENT_ID.test(event.event_id)) {
      issues.push({ path: '$.event_id', message: 'must match cev_<name>' });
    }
    expectEnum(issues, event.kind, '$.kind', COGNITIVE_EVENT_KINDS);
    expectString(issues, event.schema_version, '$.schema_version');
    if (typeof event.schema_version === 'string') {
      if (!isVersion(event.schema_version)) issues.push({ path: '$.schema_version', message: 'must be semver' });
      else if (event.schema_version.split('.')[0] !== '1') {
        issues.push({ path: '$.schema_version', message: 'unsupported major event schema version' });
      }
    }
    expectString(issues, event.producer_brain_id, '$.producer_brain_id');
    expectEnum(issues, event.producer_brain_type, '$.producer_brain_type', ['central', 'team', 'local'] as const);
    expectString(issues, event.mission_id, '$.mission_id');
    if (event.task_id !== null && event.task_id !== undefined) expectString(issues, event.task_id, '$.task_id');
    if (expectRecord(issues, event.scope, '$.scope')) {
      expectArray(issues, (event.scope as FiniteScope).domains, '$.scope.domains', { minLength: 1 });
    }
    expectString(issues, event.correlation_id, '$.correlation_id');
    if (event.causation_id !== null && event.causation_id !== undefined) expectString(issues, event.causation_id, '$.causation_id');
    if (typeof event.depth !== 'number' || !Number.isInteger(event.depth) || event.depth < 0 || event.depth > 8) {
      issues.push({ path: '$.depth', message: 'must be an integer in [0,8]' });
    }
    if (typeof event.sequence !== 'number' || !Number.isInteger(event.sequence) || event.sequence < 1) {
      issues.push({ path: '$.sequence', message: 'must be a positive integer' });
    }
    if (typeof event.topic !== 'string' || !TOPIC.test(event.topic)) issues.push({ path: '$.topic', message: 'malformed topic' });
    if (expectRecord(issues, event.payload, '$.payload')) {
      const payload = event.payload as Partial<CognitiveEventPayload>;
      if (typeof payload.topic !== 'string' || !TOPIC.test(payload.topic)) issues.push({ path: '$.payload.topic', message: 'malformed topic' });
      expectString(issues, payload.summary, '$.payload.summary', { minLength: 4 });
      expectArray(issues, payload.refs, '$.payload.refs');
      if (!expectRecord(issues, payload.data, '$.payload.data')) {
        issues.push({ path: '$.payload.data', message: 'data must be an object' });
      }
    }
    expectArray(issues, event.evidence_refs, '$.evidence_refs');
    expectArray(issues, event.claims, '$.claims');
    if (Array.isArray(event.claims)) {
      event.claims.forEach((claim, index) => {
        const path = `$.claims[${index}]`;
        if (!expectRecord(issues, claim, path)) return;
        const entry = claim as Partial<EventClaim>;
        for (const key of ['claim_id', 'topic', 'value'] as const) expectString(issues, entry[key], `${path}.${key}`);
        expectEnum(issues, entry.confidence, `${path}.confidence`, ['low', 'medium', 'high'] as const);
        expectArray(issues, entry.evidence_ids, `${path}.evidence_ids`);
      });
    }
    expectIsoTimestamp(issues, event.created_at, '$.created_at');
    if (event.expires_at !== null && event.expires_at !== undefined) expectIsoTimestamp(issues, event.expires_at, '$.expires_at');
    expectString(issues, event.idempotency_key, '$.idempotency_key', { minLength: 8 });
    if (typeof event.digest !== 'string' || !HEX_DIGEST.test(event.digest)) {
      issues.push({ path: '$.digest', message: 'must be a sha256 hex digest' });
    }
    if (expectRecord(issues, event.provenance, '$.provenance')) {
      const provenance = event.provenance as Partial<Provenance>;
      if (!provenance.origin) issues.push({ path: '$.provenance.origin', message: 'origin is required' });
      expectArray(issues, provenance.sources, '$.provenance.sources');
    }
  } finally {
    finish('CognitiveEvent', issues);
  }
  return event as CognitiveEvent;
}

export function createCognitiveEvent(input: CreateEventInput): CognitiveEvent {
  return validateCognitiveEvent({
    event_id: input.event_id,
    kind: input.kind,
    schema_version: COGNITIVE_EVENT_VERSION,
    producer_brain_id: input.producer.brain_id,
    producer_brain_type: input.producer.brain_type,
    mission_id: input.mission_id,
    task_id: input.task_id ?? null,
    scope: input.scope,
    correlation_id: input.correlation_id,
    causation_id: input.causation_id ?? null,
    depth: input.depth ?? 0,
    sequence: input.sequence,
    topic: input.payload.topic,
    payload: {
      topic: input.payload.topic,
      summary: input.payload.summary,
      refs: [...input.payload.refs],
      data: { ...input.payload.data },
    },
    evidence_refs: [...(input.evidence_refs ?? [])],
    claims: (input.claims ?? []).map((claim) => ({ ...claim, evidence_ids: [...claim.evidence_ids] })),
    created_at: input.created_at,
    expires_at: input.expires_at ?? null,
    idempotency_key: input.idempotency_key,
    digest: input.digest,
    provenance: input.provenance,
  });
}

/** Topic matching: exact, `*` for one segment and `#` for a subtree. */
export function topicMatches(pattern: string, topic: string): boolean {
  const patternParts = pattern.split('/');
  const topicParts = topic.split('/');
  for (let index = 0; index < patternParts.length; index += 1) {
    const part = patternParts[index]!;
    if (part === '#') return topicParts.length >= index;
    if (part === '*') {
      if (topicParts[index] === undefined) return false;
      continue;
    }
    if (part !== topicParts[index]) return false;
  }
  return patternParts.length === topicParts.length;
}

export function toMeshMessage(
  eventInput: unknown,
  options: { route: MeshRoute; recipient: string; sequence: number; now?: string },
): MeshMessage {
  const event = validateCognitiveEvent(eventInput);
  const claims: MeshClaim[] = event.claims.map((claim) => ({
    claim_id: claim.claim_id,
    topic: claim.topic,
    value: claim.value,
    confidence: claim.confidence,
    evidence_ids: [...claim.evidence_ids],
  }));
  return {
    message_id: `${event.event_id}.${options.sequence}`,
    schema_version: MESH_SCHEMA_VERSION,
    protocol_version: MESH_PROTOCOL_VERSION,
    type: EVENT_MESSAGE_TYPES[event.kind],
    mission_id: event.mission_id,
    sender_brain_id: event.producer_brain_id,
    sender_brain_type: event.producer_brain_type,
    route: options.route,
    correlation_id: event.correlation_id,
    causation_id: event.causation_id,
    depth: event.depth,
    sequence: options.sequence,
    scope: {
      domains: [...event.scope.domains],
      mission_ids: [...(event.scope.mission_ids ?? [])],
      unit_ids: [...(event.scope.unit_ids ?? [])],
      team_ids: [...(event.scope.team_ids ?? [])],
    },
    capability: null,
    unit_id: event.task_id,
    payload: {
      kind: EVENT_PAYLOAD_KINDS[event.kind],
      ref: event.payload.refs[0] ?? event.event_id,
      digest: event.digest,
      bytes: new TextEncoder().encode(JSON.stringify(event.payload)).length,
      summary: event.payload.summary,
    },
    evidence_refs: [...event.evidence_refs],
    claims,
    created_at: event.created_at,
    expires_at: event.expires_at,
    idempotency_key: `${event.idempotency_key}:${options.recipient}`,
    provenance: event.provenance,
  };
}

export function eventHasExpired(event: CognitiveEvent, now: string): boolean {
  return event.expires_at !== null && Date.parse(event.expires_at) <= Date.parse(now);
}

export function assertEventSchemaSupported(schemaVersion: string): void {
  if (!isVersion(schemaVersion) || schemaVersion.split('.')[0] !== '1') {
    throw new HierarchyError('invalid_contract', `event schema ${schemaVersion} is not supported`);
  }
}

export function assertClaimEvidence(claims: readonly EventClaim[]): void {
  const issues: IssueList = [];
  for (const [index, claim] of claims.entries()) {
    if (claim.confidence === 'high' && claim.evidence_ids.length === 0) {
      issues.push({ path: `$.claims[${index}]`, message: 'a high-confidence claim needs evidence' });
    }
  }
  finish('EventClaims', issues);
}

export function isCognitiveEventKind(value: string): value is CognitiveEventKind {
  return (COGNITIVE_EVENT_KINDS as readonly string[]).includes(value);
}

export function eventTopic(kind: CognitiveEventKind): string {
  return `mesh/${kind.replace(/_/g, '/')}`;
}

export function assertNonEmptyTopic(topic: string): void {
  if (!TOPIC.test(topic)) throw new HierarchyError('invalid_contract', `malformed topic "${topic}"`);
}

export { check };
