/**
 * Storm Connect — Audit Log (Phase 1).
 *
 * One row per lifecycle change and per capability call, including refusals.
 * Detail is scrubbed before it is stored: no credential value, no token-shape
 * string and no ciphertext ever lands in `connect_audit`.
 */

import type { ConnectionStore, AuditInput, AuditOutcome } from './store';
import { scrubSecrets } from './vault';

export const AUDIT_ACTIONS = [
  'connection.created',
  'connection.create_reused',
  'connection.validated',
  'connection.refreshed',
  'connection.disabled',
  'connection.enabled',
  'connection.updated',
  'connection.health_checked',
  'connection.deleted',
  'grant.created',
  'grant.revoked',
  'capability.executed',
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export interface AuditRequest {
  ownerId: string;
  connectionId: string;
  actor: { kind: 'user' | 'agent'; id: string };
  action: AuditAction;
  capability?: string;
  outcome: AuditOutcome;
  errorCode?: string;
  detail?: Record<string, unknown>;
}

/** Writes an audit row; failures here must not mask the caller's real result. */
export async function recordAudit(
  store: ConnectionStore,
  entry: AuditRequest,
  knownSecrets: readonly string[] = [],
): Promise<void> {
  const input: AuditInput = {
    owner_id: entry.ownerId,
    connection_id: entry.connectionId,
    actor_kind: entry.actor.kind,
    actor_id: entry.actor.id,
    action: entry.action,
    outcome: entry.outcome,
  };
  if (entry.capability) input.capability = entry.capability;
  if (entry.errorCode) input.error_code = entry.errorCode;
  if (entry.detail) input.detail = scrubSecrets(entry.detail, knownSecrets);
  try {
    await store.appendAudit(input);
  } catch (error) {
    // The audit sink is best-effort: a D1 hiccup must surface in the log, not
    // turn a successful connector call into a failure.
    console.error(`[connect-audit] failed to record ${entry.action}: ${(error as Error).message}`);
  }
}
