/**
 * The single authoritative mission lifecycle contract.
 *
 * The persisted `neuromesh_missions.status` column keeps its six-value
 * vocabulary (`0008_neuromesh.sql` CHECK constraint), because relaxing a CHECK
 * constraint means a table rebuild that this phase does not authorize. A run
 * parked on a sensitive-tool approval is therefore stored as `paused` plus the
 * parked run result, and `approval_required` is derived here — once, for every
 * reader (API response, SSE projection, runner, UI).
 *
 * Rules this module encodes:
 * - `approval_required` is not `failed` and not terminal.
 * - A Supervisor pause (`paused`) is never a failed task.
 * - The persisted `status` is a projection; `lifecycle_status` is the contract.
 * - A decided approval (granted or rejected) is no longer pending.
 */
import type { MissionRecord, MissionStatus } from './store.js';

export type MissionLifecycleStatus = MissionStatus | 'approval_required';

/** Statuses after which a mission can never continue. */
export const TERMINAL_LIFECYCLE_STATUSES: ReadonlySet<MissionLifecycleStatus> = new Set([
  'completed',
  'failed',
  'cancelled',
]);

/** Statuses from which a caller may legitimately ask for continuation. */
export const RESUMABLE_LIFECYCLE_STATUSES: ReadonlySet<MissionLifecycleStatus> = new Set([
  'queued',
  'running',
  'paused',
  'approval_required',
]);

export interface PendingApproval {
  /** Stable identifier of the parked approval, persisted with the run. */
  approval_id: string;
  /** The one run that is waiting; a grant resumes this run, never a new one. */
  run_id: string;
  /** The exact tools the run asked for. A grant may not widen this list. */
  tools: string[];
  /** Why the run stopped: the task/blocked reason, quoted from the run. */
  reason: string;
  requested_at: string;
  decided: 'granted' | 'rejected' | null;
  decided_at: string | null;
}

export function isTerminalLifecycle(status: MissionLifecycleStatus): boolean {
  return TERMINAL_LIFECYCLE_STATUSES.has(status);
}

export function isResumableLifecycle(status: MissionLifecycleStatus): boolean {
  return RESUMABLE_LIFECYCLE_STATUSES.has(status);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * The parked approval recorded on the mission row's result document, or null.
 * Only an undecided approval with a real run id and at least one tool counts as
 * pending: a decided, empty or id-less record is never presented as actionable.
 */
export function pendingApprovalOf(mission: Pick<MissionRecord, 'result'>): PendingApproval | null {
  const result = asRecord(mission.result);
  const record = asRecord(result?.approval_required);
  if (!record) return null;
  const decided = record.decided === 'granted' || record.decided === 'rejected' ? record.decided : null;
  const approvalId = typeof record.approval_id === 'string' ? record.approval_id : '';
  const runId = typeof record.run_id === 'string' ? record.run_id : '';
  const tools = Array.isArray(record.tools) ? record.tools.filter((tool): tool is string => typeof tool === 'string') : [];
  return {
    approval_id: approvalId,
    run_id: runId,
    tools,
    reason: typeof record.reason === 'string' ? record.reason : '',
    requested_at: typeof record.requested_at === 'string' ? record.requested_at : '',
    decided,
    decided_at: typeof record.decided_at === 'string' ? record.decided_at : null,
  };
}

/** A parked approval the Worker may still act on. */
export function actionableApprovalOf(mission: Pick<MissionRecord, 'result'>): PendingApproval | null {
  const approval = pendingApprovalOf(mission);
  if (!approval) return null;
  if (approval.decided !== null) return null;
  if (!approval.approval_id || !approval.run_id || approval.tools.length === 0) return null;
  return approval;
}

/**
 * Derived lifecycle status. An undecided parked approval outranks the persisted
 * column, because a run held open by the engine is not finished: the old runner
 * wrote `failed` for exactly that state, and that projection must never outrank
 * the approval. `completed` and `cancelled` are never overridden.
 */
export function lifecycleStatusOf(mission: Pick<MissionRecord, 'status' | 'result'>): MissionLifecycleStatus {
  if (mission.status === 'completed' || mission.status === 'cancelled') return mission.status;
  if (actionableApprovalOf(mission)) return 'approval_required';
  return mission.status;
}

/** The public shape of the lifecycle fields every mission response carries. */
export function lifecycleFields(mission: Pick<MissionRecord, 'status' | 'result'>) {
  const approval = pendingApprovalOf(mission);
  const lifecycle = lifecycleStatusOf(mission);
  return {
    lifecycle_status: lifecycle,
    terminal: isTerminalLifecycle(lifecycle),
    resumable: isResumableLifecycle(lifecycle) && lifecycle !== 'approval_required',
    pending_approval: lifecycle === 'approval_required' && approval ? approval : null,
  };
}
