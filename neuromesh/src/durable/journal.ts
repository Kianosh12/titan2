/**
 * Mission event journal rules (M2.3).
 *
 * The journal is append-only and ordered by `sequence` per mission. It is a
 * history of what happened, not a snapshot: current mission state lives in the
 * mission row and the latest checkpoint.
 */

import type { JournalEvent, JournalEventKind, JournalEventType } from './contracts.js';
import {
  JOURNAL_EVENT_KINDS,
  JOURNAL_EVENT_TYPES,
  JOURNAL_SCHEMA_VERSION,
  MAX_EVENT_PAYLOAD_BYTES,
  MAX_JOURNAL_PAGE,
  MAX_EVENTS_PER_COMMIT,
} from './contracts.js';
import { canonicalJson } from './canonical.js';

const REDACTED_KEYS = [
  'secret',
  'password',
  'credential',
  'authorization',
  'api_key',
  'apikey',
  'access_token',
  'refresh_token',
  'private_key',
  'chain_of_thought',
  'chainofthought',
  'cot',
  'reasoning',
];

export function isRedactedKey(key: string): boolean {
  const lowered = key.toLowerCase().replace(/[-.\s]/g, '_');
  return REDACTED_KEYS.some((candidate) => lowered === candidate || lowered.endsWith(`_${candidate}`));
}

/** Safe, bounded payload: secret-like and reasoning-like keys never leave the runtime. */
export function redactPayload(payload: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (isRedactedKey(key)) {
      output[key] = '[redacted]';
      continue;
    }
    if (value !== null && typeof value === 'object') {
      if (Array.isArray(value)) {
        output[key] = value.length > 20 ? value.slice(0, 20) : value;
      } else {
        output[key] = redactPayload(value as Record<string, unknown>);
      }
      continue;
    }
    if (typeof value === 'string' && value.length > 512) {
      output[key] = `${value.slice(0, 512)}…[truncated]`;
      continue;
    }
    output[key] = value;
  }
  return output;
}

export function payloadSize(payload: Record<string, unknown>): number {
  return canonicalJson(payload).length;
}

export function validateJournalEvent(event: JournalEvent): string[] {
  const issues: string[] = [];
  const string = (value: unknown, path: string): void => {
    if (typeof value !== 'string' || value.trim().length === 0) issues.push(`${path} must be a non-empty string`);
  };
  const integer = (value: unknown, path: string): void => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      issues.push(`${path} must be a non-negative integer`);
    }
  };
  string(event.event_id, '$.event_id');
  string(event.mission_id, '$.mission_id');
  string(event.brain_id, '$.brain_id');
  string(event.correlation_id, '$.correlation_id');
  string(event.recorded_at, '$.recorded_at');
  integer(event.revision, '$.revision');
  integer(event.sequence, '$.sequence');
  integer(event.logical_sequence, '$.logical_sequence');
  if (event.sequence < 1) issues.push('$.sequence must start at 1');
  if (!JOURNAL_EVENT_KINDS.includes(event.event_kind as JournalEventKind)) {
    issues.push(`$.event_kind must be one of ${JOURNAL_EVENT_KINDS.join(', ')}`);
  }
  if (!JOURNAL_EVENT_TYPES.includes(event.event_type as JournalEventType)) {
    issues.push(`$.event_type must be one of ${JOURNAL_EVENT_TYPES.join(', ')}`);
  }
  if (event.stage_id !== null) string(event.stage_id, '$.stage_id');
  if (event.idempotency_key !== null) {
    string(event.idempotency_key, '$.idempotency_key');
    if (typeof event.idempotency_key === 'string' && !/^[0-9a-f]{64}$/.test(event.idempotency_key)) {
      issues.push('$.idempotency_key must be a 64-character lowercase hex digest');
    }
  }
  if (event.schema_version !== JOURNAL_SCHEMA_VERSION) {
    issues.push(`$.schema_version must be ${JOURNAL_SCHEMA_VERSION}`);
  }
  if (event.payload === null || typeof event.payload !== 'object' || Array.isArray(event.payload)) {
    issues.push('$.payload must be an object');
  } else {
    const size = payloadSize(event.payload);
    if (size > MAX_EVENT_PAYLOAD_BYTES) {
      issues.push(`$.payload is ${size} bytes; the limit is ${MAX_EVENT_PAYLOAD_BYTES}`);
    }
    for (const key of Object.keys(event.payload)) {
      if (isRedactedKey(key)) issues.push(`$.payload.${key} must be redacted before it is journaled`);
    }
  }
  return issues;
}

export function validateJournalEventOrThrow(event: JournalEvent): void {
  const issues = validateJournalEvent(event);
  if (issues.length > 0) throw new Error(`invalid journal event: ${issues.join('; ')}`);
}

export interface SequenceCheck {
  ok: boolean;
  reason: 'gap' | 'duplicate' | 'out_of_order' | null;
  detail: string;
}

/** Events of one commit must be contiguous, strictly ascending and start after `after`. */
export function checkEventSequence(events: readonly JournalEvent[], after: number): SequenceCheck {
  if (events.length === 0) return { ok: true, reason: null, detail: 'no events' };
  if (events.length > MAX_EVENTS_PER_COMMIT) {
    return { ok: false, reason: 'gap', detail: `at most ${MAX_EVENTS_PER_COMMIT} events per commit` };
  }
  const ids = new Set<string>();
  let expected = after + 1;
  for (const event of events) {
    if (event.sequence !== expected) {
      return {
        ok: false,
        reason: event.sequence <= after ? 'out_of_order' : 'gap',
        detail: `expected sequence ${expected}, received ${event.sequence}`,
      };
    }
    if (ids.has(event.event_id)) {
      return { ok: false, reason: 'duplicate', detail: `duplicate event_id ${event.event_id}` };
    }
    ids.add(event.event_id);
    expected += 1;
  }
  return { ok: true, reason: null, detail: 'contiguous' };
}

/** Detect a hole in a stored page, which means events were lost, not reordered. */
export function detectJournalGap(events: readonly JournalEvent[], fromSequence: number): string | null {
  let expected = fromSequence;
  for (const event of events) {
    if (event.sequence !== expected) {
      return `journal gap: expected ${expected}, found ${event.sequence}`;
    }
    expected += 1;
  }
  return null;
}

export function pageLimit(limit: number | undefined): number {
  if (limit === undefined) return 100;
  if (!Number.isInteger(limit) || limit < 1) return 100;
  return Math.min(limit, MAX_JOURNAL_PAGE);
}
