/**
 * Cognitive Mesh contracts (M2.4).
 *
 * A mesh message is a *reference*, never an authority: it names a mission, a
 * sender, a route, a scope and evidence references, and nothing in it can grant
 * a right. Every field is re-derived against the trusted registry at acceptance
 * and again at execution (see `collaboration.ts` and `runtime.ts`).
 *
 * The protocol is sparse by construction: there is no broadcast route. A
 * message is either addressed to one brain or offered to a capability, which the
 * router resolves to a bounded set of eligible brains.
 */

import type { IssueList } from '../validation.js';
import {
  check,
  expectArray,
  expectIsoTimestamp,
  expectNonNegativeNumber,
  expectPositiveInteger,
  expectRecord,
  expectString,
  finish,
} from '../validation.js';
import { assertIdOf } from '../ids.js';
import { isCompatibleContract } from '../version.js';
import type { Provenance } from '../contracts/common.js';
import { validateProvenance } from '../contracts/common.js';
import type { BrainTypeV2 } from '../contracts/local-brain.js';
import type { BrainOwnership } from '../contracts/ownership.js';
import type { FiniteScope } from '../contracts/scope-relations.js';
import { SCOPE_DIMENSIONS, isScopeContained, ownershipScope } from '../contracts/scope-relations.js';
import { LOCAL_BRAIN_MARKER } from '../contracts/local-brain.js';

export const MESH_PROTOCOL_VERSION = '1.0.0';
export const MESH_SCHEMA_VERSION = '1.0.0';
export const MESH_CONTRACT_VERSION = '1.0.0';

export const MESH_MESSAGE_TYPES = [
  'request',
  'proposal',
  'evidence',
  'result',
  'critique',
  'escalation',
  'notification',
] as const;
export type MeshMessageType = (typeof MESH_MESSAGE_TYPES)[number];

/** Sparse routing only: one named recipient, or a capability selector. */
export const MESH_ROUTE_KINDS = ['direct', 'capability'] as const;
export type MeshRouteKind = (typeof MESH_ROUTE_KINDS)[number];

export const MESH_BRAIN_STATES = ['active', 'draining', 'suspended'] as const;
export type MeshBrainState = (typeof MESH_BRAIN_STATES)[number];

export const MESH_PAYLOAD_KINDS = ['inline', 'evidence', 'artifact', 'result', 'proposal', 'critique', 'notice'] as const;
export type MeshPayloadKind = (typeof MESH_PAYLOAD_KINDS)[number];

export const MESH_REJECTION_CODES = [
  'invalid_message',
  'incompatible_version',
  'unknown_sender',
  'unknown_recipient',
  'sender_inactive',
  'recipient_inactive',
  'sender_identity_mismatch',
  'cross_mission',
  'cross_scope',
  'capability_not_advertised',
  'fan_out_exceeded',
  'payload_too_large',
  'depth_exceeded',
  'authority_claim_not_permitted',
  'secret_material_rejected',
  'expired',
  'stale',
  'duplicate',
  'out_of_order',
  'sequence_regression',
  'correlation_mismatch',
  'unknown_causation',
  'loop_detected',
  'backpressure',
  'budget_exhausted',
  'retry_exhausted',
  'unauthorized_escalation',
  'no_eligible_recipient',
  'delivery_failed',
  'circuit_open',
] as const;
export type MeshRejectionCode = (typeof MESH_REJECTION_CODES)[number];

export interface MeshRejection {
  code: MeshRejectionCode;
  message: string;
  path?: string;
}

export interface MeshLimits {
  max_fan_out: number;
  max_concurrent_tasks: number;
  max_messages_per_mission: number;
  max_retries: number;
  max_payload_bytes: number;
  max_depth: number;
  max_execution_units: number;
  max_trace_entries: number;
  max_pending: number;
  max_message_age_ms: number;
  max_clock_skew_ms: number;
  max_consecutive_rejections: number;
}

export const DEFAULT_MESH_LIMITS: Readonly<MeshLimits> = Object.freeze({
  max_fan_out: 4,
  max_concurrent_tasks: 3,
  max_messages_per_mission: 200,
  max_retries: 2,
  max_payload_bytes: 4096,
  max_depth: 4,
  max_execution_units: 16,
  max_trace_entries: 256,
  max_pending: 32,
  max_message_age_ms: 300_000,
  max_clock_skew_ms: 60_000,
  max_consecutive_rejections: 3,
});

/** Brains types that govern across domains; they are the only cross-scope routes. */
const GOVERNING_TYPES: readonly BrainTypeV2[] = ['central'];

export interface MeshCapability {
  capability_id: string;
  domain: string;
  actions: readonly string[];
}

export interface MeshCapabilityRef {
  capability_id: string;
  action: string;
}

export interface MeshPayload {
  kind: MeshPayloadKind;
  /** A reference (evidence id, artifact id) or an inline digest; never a secret. */
  ref: string;
  digest: string;
  bytes: number;
  summary?: string;
}

export interface MeshClaim {
  claim_id: string;
  topic: string;
  value: string;
  confidence: 'low' | 'medium' | 'high';
  evidence_ids: readonly string[];
}

export interface MeshDirectRoute {
  kind: 'direct';
  brain_id: string;
}

export interface MeshCapabilityRoute {
  kind: 'capability';
  capability: MeshCapabilityRef;
}

export type MeshRoute = MeshDirectRoute | MeshCapabilityRoute;

export interface MeshMessage {
  message_id: string;
  schema_version: string;
  protocol_version: string;
  type: MeshMessageType;
  mission_id: string;
  sender_brain_id: string;
  sender_brain_type: BrainTypeV2;
  route: MeshRoute;
  correlation_id: string;
  causation_id: string | null;
  depth: number;
  sequence: number;
  scope: FiniteScope;
  capability: MeshCapabilityRef | null;
  unit_id: string | null;
  payload: MeshPayload;
  evidence_refs: readonly string[];
  claims: readonly MeshClaim[];
  created_at: string;
  expires_at: string | null;
  idempotency_key: string;
  provenance: Provenance;
}

/** A frozen, trusted view of one brain; the registry is the only source of these. */
export interface MeshBrainRecord {
  brain_id: string;
  brain_type: BrainTypeV2;
  parent_brain_id: string | null;
  decision_rights: readonly string[];
  scope: FiniteScope;
  ownership: BrainOwnership;
  capabilities: readonly MeshCapability[];
  state: MeshBrainState;
  registered_at: string;
  expires_at: string | null;
}

export interface MeshValidationContext {
  now: string;
  mission_id: string;
  limits: MeshLimits;
  brains: ReadonlyMap<string, MeshBrainRecord>;
  /** Last accepted sequence per sender; a gap means the message is out of order. */
  last_sequence?: ReadonlyMap<string, number>;
  /** Accepted message ids per correlation, used for causation checks. */
  known_message_ids?: ReadonlySet<string>;
  last_correlation_by_message?: ReadonlyMap<string, string>;
  clock_skew_ms?: number;
}

export type MeshDecision =
  | { accepted: true; message: MeshMessage }
  | { accepted: false; code: MeshRejectionCode; reasons: MeshRejection[] };

const MESSAGE_ID = /^msg_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CORRELATION = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const IDEMPOTENCY = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const CLAIM_ID = /^clm_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const CAPABILITY_ID = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;
const ACTION = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;
const SECRET_KEY = /(secret|password|passwd|token|api[_-]?key|credential|private[_-]?key|bearer)/i;
const SECRET_VALUE = /(-----BEGIN [A-Z ]*PRIVATE KEY-----|\bsk-[A-Za-z0-9]{16,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bAKIA[0-9A-Z]{16}\b)/;
const MAX_SUMMARY_CHARS = 512;
const MAX_CLAIMS = 16;

/** Claims of authority are rejected outright: authority never travels in a message. */
const AUTHORITY_CLAIM_KEYS = ['authority', 'authority_record', 'grant', 'grants', 'rights', 'permissions', 'privilege'] as const;

function secretFinding(value: unknown, path = '$'): string | null {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const found = secretFinding(value[index], `${path}[${index}]`);
      if (found) return found;
    }
    return null;
  }
  if (!value || typeof value !== 'object') {
    if (typeof value === 'string' && SECRET_VALUE.test(value)) return path;
    return null;
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEY.test(key) && child !== null && child !== undefined && child !== '') return `${path}.${key}`;
    const found = secretFinding(child, `${path}.${key}`);
    if (found) return found;
  }
  return null;
}

export function containsSecretMaterial(value: unknown): string | null {
  return secretFinding(value);
}

function canonicalScope(value: unknown, issues: IssueList, path: string): FiniteScope {
  const record = expectRecord(issues, value, path) ? (value as unknown as FiniteScope) : ({ domains: [] } as FiniteScope);
  for (const dimension of SCOPE_DIMENSIONS) {
    const present = record[dimension];
    if (present === undefined) continue;
    if (!Array.isArray(present)) {
      issues.push({ path: `${path}.${dimension}`, message: 'must be an array of strings' });
      continue;
    }
    present.forEach((entry, index) => expectString(issues, entry, `${path}.${dimension}[${index}]`));
  }
  return {
    domains: [...(record.domains ?? [])],
    mission_ids: [...(record.mission_ids ?? [])],
    unit_ids: [...(record.unit_ids ?? [])],
    team_ids: [...(record.team_ids ?? [])],
  };
}

function branchRelation(
  sender: string,
  recipient: string,
  brains: ReadonlyMap<string, MeshBrainRecord>,
  limit = 8,
): 'ancestor' | 'descendant' | 'sibling' | 'unrelated' | 'self' {
  if (sender === recipient) return 'self';
  const chain = (start: string): string[] => {
    const result: string[] = [];
    let current = brains.get(start);
    while (current && result.length < limit) {
      const parent = current.parent_brain_id;
      if (!parent) break;
      result.push(parent);
      current = brains.get(parent);
    }
    return result;
  };
  const senderAncestors = chain(sender);
  const recipientAncestors = chain(recipient);
  if (senderAncestors.includes(recipient)) return 'ancestor';
  if (recipientAncestors.includes(sender)) return 'descendant';
  const senderSet = new Set([sender, ...senderAncestors]);
  if ([recipient, ...recipientAncestors].some((candidate) => senderSet.has(candidate))) return 'sibling';
  return 'unrelated';
}

/** Rights a sender must genuinely hold (from the trusted registry) per message type. */
export const MESH_MESSAGE_RIGHTS: Readonly<Partial<Record<MeshMessageType, readonly string[]>>> = Object.freeze({
  request: ['mission.assign'],
  proposal: ['mission.plan'],
});

function validateRoute(issues: IssueList, route: unknown): void {
  if (!expectRecord(issues, route, '$.route')) return;
  const candidate = route as Partial<MeshRoute>;
  check(
    issues,
    typeof candidate.kind === 'string' && (MESH_ROUTE_KINDS as readonly string[]).includes(candidate.kind as string),
    '$.route.kind',
    `must be one of: ${MESH_ROUTE_KINDS.join(', ')} (there is no broadcast route)`,
  );
  if (candidate.kind === 'direct') {
    try {
      assertIdOf('brain', String((candidate as MeshDirectRoute).brain_id));
    } catch (error) {
      issues.push({ path: '$.route.brain_id', message: (error as Error).message });
    }
  }
  if (candidate.kind === 'capability') {
    const capability = (candidate as MeshCapabilityRoute).capability;
    if (expectRecord(issues, capability, '$.route.capability')) {
      expectString(issues, (capability as MeshCapabilityRef).capability_id, '$.route.capability.capability_id', {
        pattern: CAPABILITY_ID,
      });
      expectString(issues, (capability as MeshCapabilityRef).action, '$.route.capability.action', { pattern: ACTION });
    }
  }
}

export function validateMeshLimits(value: unknown): MeshLimits {
  const issues: IssueList = [];
  const record = expectRecord(issues, value, '$') ? (value as Record<string, unknown>) : {};
  for (const key of Object.keys(DEFAULT_MESH_LIMITS) as (keyof MeshLimits)[]) {
    expectPositiveInteger(issues, record[key], `$.${key}`);
  }
  const limits = record as unknown as MeshLimits;
  if (typeof limits.max_depth === 'number' && limits.max_depth > 8) {
    issues.push({ path: '$.max_depth', message: 'must be <= 8' });
  }
  finish('mesh limits', issues);
  return { ...DEFAULT_MESH_LIMITS, ...limits };
}

export function validateMeshMessage(value: unknown, context: MeshValidationContext): MeshDecision {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<MeshMessage>;

  expectString(issues, record.message_id, '$.message_id', { pattern: MESSAGE_ID });
  expectString(issues, record.schema_version, '$.schema_version');
  expectString(issues, record.protocol_version, '$.protocol_version');
  for (const key of ['schema_version', 'protocol_version'] as const) {
    const version = record[key];
    if (typeof version === 'string' && !isCompatibleContract(version, MESH_CONTRACT_VERSION)) {
      issues.push({ path: `$.${key}`, message: 'must be compatible with the current MESH_PROTOCOL_VERSION major' });
    }
  }
  check(
    issues,
    typeof record.type === 'string' && (MESH_MESSAGE_TYPES as readonly string[]).includes(record.type as string),
    '$.type',
    `must be one of: ${MESH_MESSAGE_TYPES.join(', ')}`,
  );
  try {
    assertIdOf('mission', String(record.mission_id));
  } catch (error) {
    issues.push({ path: '$.mission_id', message: (error as Error).message });
  }
  try {
    assertIdOf('brain', String(record.sender_brain_id));
  } catch (error) {
    issues.push({ path: '$.sender_brain_id', message: (error as Error).message });
  }
  expectString(issues, record.correlation_id, '$.correlation_id', { pattern: CORRELATION });
  if (record.causation_id !== null && record.causation_id !== undefined) {
    expectString(issues, record.causation_id, '$.causation_id', { pattern: MESSAGE_ID });
  }
  expectNonNegativeNumber(issues, record.depth, '$.depth');
  expectPositiveInteger(issues, record.sequence, '$.sequence');
  expectString(issues, record.idempotency_key, '$.idempotency_key', { pattern: IDEMPOTENCY });
  expectIsoTimestamp(issues, record.created_at, '$.created_at');
  if (record.expires_at !== null && record.expires_at !== undefined) {
    expectIsoTimestamp(issues, record.expires_at, '$.expires_at');
  }
  validateRoute(issues, record.route);
  if (record.capability !== null && record.capability !== undefined) {
    if (expectRecord(issues, record.capability, '$.capability')) {
      const capability = record.capability as MeshCapabilityRef;
      expectString(issues, capability.capability_id, '$.capability.capability_id', { pattern: CAPABILITY_ID });
      expectString(issues, capability.action, '$.capability.action', { pattern: ACTION });
    }
  }
  if (record.unit_id !== null && record.unit_id !== undefined) expectString(issues, record.unit_id, '$.unit_id');
  const scope = canonicalScope(record.scope, issues, '$.scope');
  if (scope.domains.length === 0) {
    issues.push({ path: '$.scope.domains', message: 'an empty domain set authorizes nothing' });
  }

  if (expectRecord(issues, record.payload, '$.payload')) {
    const payload = record.payload as Partial<MeshPayload>;
    check(
      issues,
      typeof payload.kind === 'string' && (MESH_PAYLOAD_KINDS as readonly string[]).includes(payload.kind as string),
      '$.payload.kind',
      `must be one of: ${MESH_PAYLOAD_KINDS.join(', ')}`,
    );
    expectString(issues, payload.ref, '$.payload.ref');
    expectString(issues, payload.digest, '$.payload.digest', { pattern: DIGEST });
    expectNonNegativeNumber(issues, payload.bytes, '$.payload.bytes');
    if (typeof payload.bytes === 'number' && payload.bytes > context.limits.max_payload_bytes) {
      issues.push({
        path: '$.payload.bytes',
        message: `exceeds the payload limit of ${context.limits.max_payload_bytes} bytes`,
      });
    }
    if (payload.summary !== undefined) {
      expectString(issues, payload.summary, '$.payload.summary');
      if (typeof payload.summary === 'string' && payload.summary.length > MAX_SUMMARY_CHARS) {
        issues.push({ path: '$.payload.summary', message: `must be at most ${MAX_SUMMARY_CHARS} characters` });
      }
    }
  }

  expectArray(issues, record.evidence_refs, '$.evidence_refs');
  if (Array.isArray(record.evidence_refs)) {
    record.evidence_refs.forEach((refValue, index) => expectString(issues, refValue, `$.evidence_refs[${index}]`));
  }
  if (record.claims !== undefined) {
    const claims = expectArray(issues, record.claims, '$.claims') ? record.claims : [];
    if (claims.length > MAX_CLAIMS) {
      issues.push({ path: '$.claims', message: `a message may carry at most ${MAX_CLAIMS} claims` });
    }
    if (Array.isArray(record.claims)) {
      record.claims.forEach((claim, index) => {
        const path = `$.claims[${index}]`;
        if (!expectRecord(issues, claim, path)) return;
        const candidate = claim as Partial<MeshClaim>;
        expectString(issues, candidate.claim_id, `${path}.claim_id`, { pattern: CLAIM_ID });
        expectString(issues, candidate.topic, `${path}.topic`);
        expectString(issues, candidate.value, `${path}.value`);
        if (typeof candidate.topic === 'string' && candidate.topic.length > 128) {
          issues.push({ path: `${path}.topic`, message: 'must be at most 128 characters' });
        }
        if (typeof candidate.value === 'string' && candidate.value.length > 512) {
          issues.push({ path: `${path}.value`, message: 'must be at most 512 characters' });
        }
        check(
          issues,
          candidate.confidence === 'low' || candidate.confidence === 'medium' || candidate.confidence === 'high',
          `${path}.confidence`,
          'must be one of: low, medium, high',
        );
        expectArray(issues, candidate.evidence_ids, `${path}.evidence_ids`);
      });
    }
  }
  validateProvenance(issues, record.provenance, '$.provenance');

  for (const key of AUTHORITY_CLAIM_KEYS) {
    if ((record as Record<string, unknown>)[key] !== undefined) {
      issues.push({ path: `$.${key}`, message: 'a message may not carry an authority claim; authority is re-derived, never transported' });
    }
  }
  const secretPath = secretFinding(value);
  if (secretPath) {
    issues.push({ path: secretPath, message: 'message contains secret-like material; payloads must carry references, not secrets' });
  }

  // Trusted-registry checks. None of these trusts a field the sender wrote.
  const sender = typeof record.sender_brain_id === 'string' ? context.brains.get(record.sender_brain_id) : undefined;
  if (!sender) {
    issues.push({ path: '$.sender_brain_id', message: 'sender is not registered in the mesh' });
  }
  if (typeof record.mission_id === 'string' && record.mission_id !== context.mission_id) {
    issues.push({ path: '$.mission_id', message: 'message belongs to another mission (cross-mission isolation)' });
  }
  if (sender) {
    if (record.sender_brain_type !== sender.brain_type) {
      issues.push({ path: '$.sender_brain_type', message: 'sender type does not match the registered brain' });
    }
    const owned = ownershipScope(sender.ownership);
    if (!isScopeContained(scope, owned)) {
      issues.push({ path: '$.scope', message: "message scope exceeds the sender's registered ownership" });
    }
    if (!isScopeContained(scope, sender.scope)) {
      issues.push({ path: '$.scope', message: "message scope exceeds the sender's registered brain scope" });
    }
    if (sender.state !== 'active') {
      issues.push({ path: '$.sender_brain_id', message: `sender is ${sender.state}, not active` });
    }
    const requiredRights = MESH_MESSAGE_RIGHTS[record.type as MeshMessageType] ?? [];
    const missing = requiredRights.filter((right) => !sender.decision_rights.includes(right));
    if (missing.length > 0) {
      issues.push({
        path: '$.type',
        message: `sender holds no right for ${String(record.type)} (missing ${missing.join(', ')})`,
      });
    }
    const route = record.route as MeshRoute | undefined;
    if (route?.kind === 'direct') {
      const recipientId = route.brain_id;
      const recipient = context.brains.get(recipientId);
      if (!recipient) {
        issues.push({ path: '$.route.brain_id', message: 'recipient is not registered in the mesh' });
      } else {
        if (recipient.state !== 'active') {
          issues.push({ path: '$.route.brain_id', message: `recipient is ${recipient.state}, not active` });
        }
        const relation = branchRelation(String(record.sender_brain_id), recipientId, context.brains);
        if (relation === 'self') {
          issues.push({ path: '$.route.brain_id', message: 'a brain cannot address itself' });
        }
        const governed = GOVERNING_TYPES.includes(recipient.brain_type);
        const sharesScope = SCOPE_DIMENSIONS.some((dimension) => {
          const mine = scope[dimension] ?? [];
          const theirs = recipient.scope[dimension] ?? [];
          return mine.some((entry) => theirs.includes(entry));
        });
        if (!governed && relation === 'unrelated' && !sharesScope) {
          issues.push({
            path: '$.route.brain_id',
            message: 'recipient is outside the sender branch and shares no scope (cross-scope collaboration refused)',
          });
        }
        if (String(record.type) === 'escalation' && !governed && relation !== 'ancestor') {
          issues.push({ path: '$.route.brain_id', message: 'escalation must reach an ancestor or the governing brain' });
        }
      }
    }
    if (route?.kind === 'capability') {
      const capability = (route as MeshCapabilityRoute).capability;
      const advertised = sender.capabilities.some(
        (candidate) =>
          candidate.capability_id === capability.capability_id && candidate.actions.includes(capability.action),
      );
      if (record.type === 'request') {
        // A requester does not need to hold the capability it asks for, but a
        // capability route must at least name a known action.
        if (!capability?.capability_id || !capability?.action) {
          issues.push({ path: '$.route.capability', message: 'a capability route requires capability_id and action' });
        }
      } else if (!advertised) {
        issues.push({ path: '$.route.capability', message: 'sender does not advertise the routed capability' });
      }
    }
  }

  // Freshness and ordering against trusted observations.
  const nowMs = Date.parse(context.now);
  const createdMs = typeof record.created_at === 'string' ? Date.parse(record.created_at) : Number.NaN;
  const skew = context.clock_skew_ms ?? context.limits.max_clock_skew_ms;
  if (Number.isFinite(createdMs) && Number.isFinite(nowMs)) {
    if (createdMs - nowMs > skew) {
      issues.push({ path: '$.created_at', message: 'message timestamp is too far in the future' });
    } else if (nowMs - createdMs > context.limits.max_message_age_ms) {
      issues.push({ path: '$.created_at', message: 'message is older than the accepted age (stale)' });
    }
  }
  if (typeof record.expires_at === 'string' && Number.isFinite(nowMs)) {
    const expiresMs = Date.parse(record.expires_at);
    if (Number.isFinite(expiresMs) && expiresMs <= nowMs) {
      issues.push({ path: '$.expires_at', message: 'message has expired' });
    }
  }
  if (typeof record.depth === 'number' && record.depth > context.limits.max_depth) {
    issues.push({ path: '$.depth', message: `collaboration depth exceeds ${context.limits.max_depth}` });
  }
  const last = context.last_sequence?.get(String(record.sender_brain_id));
  if (last !== undefined && typeof record.sequence === 'number' && record.sequence <= last) {
    issues.push({ path: '$.sequence', message: `sequence ${record.sequence} does not advance past ${last} (stale or replayed)` });
  }
  if (record.causation_id) {
    const parentCorrelation = context.last_correlation_by_message?.get(record.causation_id);
    if (context.known_message_ids && !context.known_message_ids.has(record.causation_id)) {
      issues.push({ path: '$.causation_id', message: 'causation references an unknown or refused message' });
    } else if (parentCorrelation !== undefined && parentCorrelation !== record.correlation_id) {
      issues.push({ path: '$.causation_id', message: 'causation parent belongs to another correlation' });
    }
  }

  if (issues.length > 0) {
    const reason = issues[0];
    return {
      accepted: false,
      code: classifyRejection(reason?.message ?? '', reason?.path ?? ''),
      reasons: issues.map((issue) => ({ code: classifyRejection(issue.message, issue.path), message: issue.message, path: issue.path })),
    };
  }
  return {
    accepted: true,
    message: {
      ...(record as MeshMessage),
      scope,
      claims: (record.claims ?? []) as readonly MeshClaim[],
      evidence_refs: (record.evidence_refs ?? []) as readonly string[],
    },
  };
}

function classifyRejection(message: string, path: string): MeshRejectionCode {
  if (path.includes('payload.bytes')) return 'payload_too_large';
  if (message.includes('secret-like')) return 'secret_material_rejected';
  if (message.includes('authority claim')) return 'authority_claim_not_permitted';
  if (message.includes('compatible')) return 'incompatible_version';
  if (message.includes('not registered in the mesh')) {
    return path.startsWith('$.route') ? 'unknown_recipient' : 'unknown_sender';
  }
  if (message.includes('cross-mission')) return 'cross_mission';
  if (message.includes('cross-scope')) return 'cross_scope';
  if (message.includes('not active')) return path.startsWith('$.route') ? 'recipient_inactive' : 'sender_inactive';
  if (message.includes('does not match the registered brain')) return 'sender_identity_mismatch';
  if (message.includes('older than the accepted age')) return 'stale';
  if (message.includes('future')) return 'stale';
  if (message.includes('has expired')) return 'expired';
  if (message.includes('does not advance')) return 'sequence_regression';
  if (message.includes('unknown or refused')) return 'unknown_causation';
  if (message.includes('another correlation')) return 'correlation_mismatch';
  if (message.includes('escalation must reach')) return 'unauthorized_escalation';
  if (message.includes('collaboration depth')) return 'depth_exceeded';
  if (message.includes('exceeds the sender')) return 'cross_scope';
  if (message.includes('holds no right')) return 'authority_claim_not_permitted';
  if (message.includes('cannot address itself')) return 'invalid_message';
  return 'invalid_message';
}

/** Advertised capability must live inside what the brain already owns; this can only narrow. */
export function validateCapabilityAdvertisement(
  capabilities: readonly MeshCapability[],
  record: Pick<MeshBrainRecord, 'brain_id' | 'brain_type' | 'scope' | 'ownership'>,
): MeshCapability[] {
  const issues: IssueList = [];
  const owned = ownershipScope(record.ownership);
  const seen = new Set<string>();
  expectArray(issues, capabilities, '$.capabilities', { minLength: 1 });
  capabilities.forEach((capability, index) => {
    const path = `$.capabilities[${index}]`;
    if (!expectRecord(issues, capability, path)) return;
    expectString(issues, capability.capability_id, `${path}.capability_id`, { pattern: CAPABILITY_ID });
    expectString(issues, capability.domain, `${path}.domain`);
    expectArray(issues, capability.actions, `${path}.actions`, { minLength: 1 });
    (capability.actions ?? []).forEach((action, actionIndex) =>
      expectString(issues, action, `${path}.actions[${actionIndex}]`, { pattern: ACTION }),
    );
    const key = `${capability.capability_id}:${capability.domain}`;
    if (seen.has(key)) issues.push({ path: `${path}.capability_id`, message: 'duplicate capability advertisement' });
    seen.add(key);
    if (
      typeof capability.domain === 'string' &&
      (!owned.domains.includes(capability.domain) || !record.scope.domains.includes(capability.domain))
    ) {
      issues.push({
        path: `${path}.domain`,
        message: `brain ${record.brain_id} does not own domain "${capability.domain}"; capabilities cannot widen ownership`,
      });
    }
    if (record.brain_type === 'local' && record.ownership.team_ownerships.length === 0) {
      issues.push({ path: `${path}.domain`, message: 'a local brain must own a team before advertising capabilities' });
    }
  });
  finish('mesh capability advertisement', issues);
  return capabilities.map((capability) => ({
    capability_id: capability.capability_id,
    domain: capability.domain,
    actions: [...capability.actions],
  }));
}

/** Local brains are marked in extensions; the mesh never infers locality from a name. */
export function isMeshLocalBrain(record: { brain_type: BrainTypeV2; capabilities: readonly MeshCapability[]; brain_id?: string }): boolean {
  return record.brain_type === 'local' && record.capabilities.length > 0;
}

export function localMarker(): string {
  return LOCAL_BRAIN_MARKER;
}
