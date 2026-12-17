import type { IssueList } from '../validation.js';
import { check, expectIsoTimestamp, expectRecord, expectString, finish } from '../validation.js';
import { isCompatibleContract } from '../version.js';
import type { BrainId, MissionId } from '../ids.js';
import { assertIdOf } from '../ids.js';
import type { Provenance } from './common.js';
import { validateProvenance } from './common.js';

export const BRAIN_MESSAGE_TYPES = [
  'mission_assignment',
  'delegation_request',
  'delegation_response',
  'local_status',
  'decision_proposal',
  'decision_response',
  'evidence_submission',
  'resource_request',
  'arbitration_request',
  'escalation',
  'mission_update',
] as const;
export type BrainMessageType = (typeof BRAIN_MESSAGE_TYPES)[number];

export const MESSAGE_PAYLOAD_KINDS = ['artifact', 'evidence', 'decision', 'plan', 'inline'] as const;
export type MessagePayloadKind = (typeof MESSAGE_PAYLOAD_KINDS)[number];

export const CORRELATION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const MESSAGE_ID = /^msg_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** The minimum a directory must expose; no graph or store is imported. */
export interface BrainDirectoryEntry {
  brain_id: string;
  type: string;
  governance: { parent_brain_id: string | null };
  decision_rights: readonly string[];
}

export interface MessagePayloadReference {
  kind: MessagePayloadKind;
  ref: string;
}

export interface BrainMessage {
  message_id: string;
  sender_brain_id: BrainId;
  recipient_brain_id: BrainId;
  mission_id: MissionId;
  correlation_id: string;
  message_type: BrainMessageType;
  payload_reference: MessagePayloadReference;
  created_at: string;
  schema_version: string;
  provenance: Provenance;
}

export interface BrainMessageContext {
  brains: ReadonlyMap<string, BrainDirectoryEntry>;
  /** Authority areas required of the sender, by message type. */
  required_rights?: Partial<Record<BrainMessageType, readonly string[]>>;
}

export function ancestryOf(brainId: string, brains: ReadonlyMap<string, BrainDirectoryEntry>, limit = 8): string[] {
  const chain: string[] = [];
  let current = brains.get(brainId);
  while (current && chain.length < limit) {
    const parent = current.governance.parent_brain_id;
    if (!parent) break;
    chain.push(parent);
    current = brains.get(parent);
  }
  return chain;
}

/** nearest common ancestor, used to allow sibling coordination inside one branch. */
export function commonAncestor(a: string, b: string, brains: ReadonlyMap<string, BrainDirectoryEntry>): string | null {
  const ancestors = new Set([a, ...ancestryOf(a, brains)]);
  const chain = [b, ...ancestryOf(b, brains)];
  for (const candidate of chain) if (ancestors.has(candidate)) return candidate;
  return null;
}

function isAncestorOf(ancestor: string, descendant: string, brains: ReadonlyMap<string, BrainDirectoryEntry>): boolean {
  return ancestryOf(descendant, brains).includes(ancestor);
}

function relation(a: string, b: string, brains: ReadonlyMap<string, BrainDirectoryEntry>): 'ancestor' | 'descendant' | 'sibling' | 'unrelated' | 'self' {
  if (a === b) return 'self';
  // Describes the recipient (b) relative to the sender (a).
  if (isAncestorOf(b, a, brains)) return 'ancestor';
  if (isAncestorOf(a, b, brains)) return 'descendant';
  const common = commonAncestor(a, b, brains);
  return common ? 'sibling' : 'unrelated';
}

export function validateBrainMessage(value: unknown, context: BrainMessageContext): BrainMessage {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<BrainMessage>;

  expectString(issues, record.message_id, '$.message_id', { pattern: MESSAGE_ID });
  for (const key of ['sender_brain_id', 'recipient_brain_id'] as const) {
    try {
      assertIdOf('brain', String(record[key]));
    } catch (error) {
      issues.push({ path: `$.${key}`, message: (error as Error).message });
    }
  }
  try {
    assertIdOf('mission', String(record.mission_id));
  } catch (error) {
    issues.push({ path: '$.mission_id', message: (error as Error).message });
  }
  expectString(issues, record.correlation_id, '$.correlation_id', { pattern: CORRELATION_PATTERN });
  check(
    issues,
    typeof record.message_type === 'string' && (BRAIN_MESSAGE_TYPES as readonly string[]).includes(record.message_type),
    '$.message_type',
    `must be one of: ${BRAIN_MESSAGE_TYPES.join(', ')}`,
  );
  if (expectRecord(issues, record.payload_reference, '$.payload_reference')) {
    const payload = record.payload_reference as Partial<MessagePayloadReference>;
    check(
      issues,
      typeof payload.kind === 'string' && (MESSAGE_PAYLOAD_KINDS as readonly string[]).includes(payload.kind),
      '$.payload_reference.kind',
      `must be one of: ${MESSAGE_PAYLOAD_KINDS.join(', ')}`,
    );
    expectString(issues, payload.ref, '$.payload_reference.ref');
  }
  expectIsoTimestamp(issues, record.created_at, '$.created_at');
  expectString(issues, record.schema_version, '$.schema_version');
  if (typeof record.schema_version === 'string' && !isCompatibleContract(record.schema_version)) {
    issues.push({ path: '$.schema_version', message: 'must be compatible with the current contract major' });
  }
  validateProvenance(issues, record.provenance, '$.provenance');

  const senderId = typeof record.sender_brain_id === 'string' ? record.sender_brain_id : '';
  const recipientId = typeof record.recipient_brain_id === 'string' ? record.recipient_brain_id : '';
  const sender = context.brains.get(senderId);
  const recipient = context.brains.get(recipientId);
  if (!sender) issues.push({ path: '$.sender_brain_id', message: 'unknown sender brain' });
  if (!recipient) issues.push({ path: '$.recipient_brain_id', message: 'unknown recipient brain' });
  if (sender && recipient) {
    const relationKind = relation(senderId, recipientId, context.brains);
    if (relationKind === 'self') {
      issues.push({ path: '$.recipient_brain_id', message: 'a brain cannot address itself' });
    }
    if (relationKind === 'unrelated') {
      issues.push({ path: '$.recipient_brain_id', message: 'recipient is outside the sender branch (no shared ancestor)' });
    }
    const required = context.required_rights?.[record.message_type as BrainMessageType];
    if (required) {
      const missing = required.filter((right) => !sender.decision_rights.includes(right));
      if (missing.length > 0) {
        issues.push({
          path: '$.sender_brain_id',
          message: `sender lacks the right(s) required for ${record.message_type}: ${missing.join(', ')}`,
        });
      }
    }
    switch (record.message_type) {
      case 'escalation':
      case 'arbitration_request':
      case 'delegation_request':
      case 'resource_request':
        if (relationKind !== 'ancestor') {
          issues.push({ path: '$.recipient_brain_id', message: `${record.message_type} must go to an ancestor brain` });
        }
        break;
      case 'mission_assignment':
        if (relationKind !== 'descendant') {
          issues.push({ path: '$.recipient_brain_id', message: 'mission_assignment must go to a descendant brain' });
        }
        break;
      case 'local_status':
        if (relationKind !== 'ancestor') {
          issues.push({ path: '$.recipient_brain_id', message: 'local_status must go to an ancestor brain' });
        }
        break;
      case 'evidence_submission':
        if (relationKind !== 'ancestor' && relationKind !== 'sibling') {
          issues.push({ path: '$.recipient_brain_id', message: 'evidence_submission must stay inside the branch' });
        }
        break;
      default:
        break;
    }
  }
  finish('brain message', issues);
  return value as BrainMessage;
}
