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
import type { EventId, MissionId, TeamId } from '../ids.js';
import { assertIdOf } from '../ids.js';
import type { Extensions } from './common.js';

/**
 * Event vocabulary and transport contracts. NeuroMesh publishes structured
 * facts; it never assumes an HTTP, SSE or worker binding. A transport is any
 * object implementing MeshTransport.
 */
export const EVENT_TYPES = [
  'runtime.initialized',
  'runtime.error',
  'brain.registered',
  'agent.registered',
  'skill.registered',
  'tool.registered',
  'unit.created',
  'team.created',
  'config.changed',
  'mission.transitioned',
  'mission.evidence.attached',
  'delegation.issued',
  'adaptation.proposed',
  'validation.failed',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const EVENT_ACTOR_KINDS = ['brain', 'agent', 'team', 'unit', 'runtime', 'human'] as const;
export type EventActorKind = (typeof EVENT_ACTOR_KINDS)[number];

export interface EventActor {
  kind: EventActorKind;
  id: string;
}

export interface MeshEvent {
  event_id: EventId;
  contract_version: string;
  type: EventType;
  channel: string;
  sender: EventActor;
  seq: number;
  at: string;
  correlation_id: string;
  causation_id?: string;
  mission_id?: MissionId;
  team_id?: TeamId;
  payload: Record<string, unknown>;
  extensions?: Extensions;
}

export const MESH_INTENTS = ['request', 'response', 'notify', 'delegate', 'escalate'] as const;
export type MeshIntent = (typeof MESH_INTENTS)[number];

export interface MeshRecipient {
  kind: 'brain' | 'agent' | 'team' | 'broadcast';
  id: string;
}

export interface MeshMessage {
  message_id: string;
  contract_version: string;
  channel: string;
  from: EventActor;
  to: MeshRecipient;
  intent: MeshIntent;
  correlation_id: string;
  causation_id?: string;
  sent_at: string;
  payload: Record<string, unknown>;
}

export interface EventFilter {
  types?: EventType[];
  channels?: string[];
  correlation_id?: string;
  mission_id?: MissionId;
}

export type EventListener = (event: MeshEvent) => void;
export type Unsubscribe = () => void;

/** Transport abstraction only. Phase 1 ships an in-memory implementation. */
export interface MeshTransport {
  publish(event: MeshEvent): void;
  subscribe(filter: EventFilter, listener: EventListener): Unsubscribe;
}

export function validateMeshEvent(value: unknown): MeshEvent {
  const issues: IssueList = [];
  const event = (expectRecord(issues, value, '$') ? value : {}) as Partial<MeshEvent>;
  try {
    expectString(issues, event.event_id, '$.event_id');
    if (typeof event.event_id === 'string') {
      try {
        assertIdOf('event', event.event_id);
      } catch (error) {
        issues.push({ path: '$.event_id', message: (error as Error).message });
      }
    }
    expectString(issues, event.contract_version, '$.contract_version');
    expectEnum(issues, event.type, '$.type', EVENT_TYPES);
    expectString(issues, event.channel, '$.channel');
    if (expectRecord(issues, event.sender, '$.sender')) {
      expectEnum(issues, event.sender.kind, '$.sender.kind', EVENT_ACTOR_KINDS);
      expectString(issues, event.sender.id, '$.sender.id');
    }
    check(issues, Number.isInteger(event.seq) && (event.seq ?? -1) >= 0, '$.seq', 'must be a non-negative integer');
    expectIsoTimestamp(issues, event.at, '$.at');
    expectString(issues, event.correlation_id, '$.correlation_id');
    if (event.mission_id !== undefined) expectString(issues, event.mission_id, '$.mission_id');
    if (event.causation_id !== undefined) expectString(issues, event.causation_id, '$.causation_id');
    if (!expectRecord(issues, event.payload, '$.payload')) {
      // reported by expectRecord
    }
  } finally {
    finish('MeshEvent', issues);
  }
  return event as MeshEvent;
}

export function eventMatches(event: MeshEvent, filter: EventFilter): boolean {
  if (filter.types && !filter.types.includes(event.type)) return false;
  if (filter.channels && !filter.channels.includes(event.channel)) return false;
  if (filter.correlation_id && event.correlation_id !== filter.correlation_id) return false;
  if (filter.mission_id && event.mission_id !== filter.mission_id) return false;
  return true;
}

export interface ObservabilityRecord {
  record_id: string;
  kind: 'log' | 'metric' | 'trace';
  name: string;
  at: string;
  attributes: Record<string, string | number | boolean>;
  correlation_id?: string;
}

export interface ObservabilitySink {
  record(entry: ObservabilityRecord): void;
}

export function validateMeshMessage(value: unknown): MeshMessage {
  const issues: IssueList = [];
  const message = (expectRecord(issues, value, '$') ? value : {}) as Partial<MeshMessage>;
  try {
    expectString(issues, message.message_id, '$.message_id');
    expectString(issues, message.contract_version, '$.contract_version');
    expectString(issues, message.channel, '$.channel');
    if (expectRecord(issues, message.from, '$.from')) {
      expectEnum(issues, message.from.kind, '$.from.kind', EVENT_ACTOR_KINDS);
      expectString(issues, message.from.id, '$.from.id');
    }
    if (expectRecord(issues, message.to, '$.to')) {
      expectEnum(issues, message.to.kind, '$.to.kind', ['brain', 'agent', 'team', 'broadcast']);
      expectString(issues, message.to.id, '$.to.id');
    }
    expectEnum(issues, message.intent, '$.intent', MESH_INTENTS);
    expectString(issues, message.correlation_id, '$.correlation_id');
    expectIsoTimestamp(issues, message.sent_at, '$.sent_at');
    expectRecord(issues, message.payload, '$.payload');
    expectArray(issues, [], '$._noop');
  } finally {
    finish('MeshMessage', issues);
  }
  return message as MeshMessage;
}
