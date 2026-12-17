/**
 * Event identity & contracts (Phase 2, Stage A).
 *
 * Every event carries a globally unique `event_id`, the owning `run_id` and
 * `task_id`, a `seq` that is monotonically increasing within one run, a
 * `timestamp` and its structured payload. Parallel tasks of the same run are
 * all recorded under the run's sequence, so ordering is deterministic and
 * deduplication by (run_id, seq) or (run_id, event_id) is reliable.
 *
 * The Agent Core is HTTP-free: these contracts are the portable business
 * types any runtime (worker, standalone API) can host.
 */

import type { ToolEventType } from '../tools/protocol';

export type { ToolEventType };

/** Envelope every consumer of the execution event stream receives. */
export type AgentEventType = ToolEventType | RunEventType;

export type RunEventType =
  | 'run_started'
  | 'run_final'
  | 'run_failed'
  | 'planning_started'
  | 'planning_completed'
  // A resumed run replays its stored plan; it did not plan again.
  | 'planning_resumed'
  // One real model turn inside an open specialist call (long tool loops).
  | 'agent_turn'
  | 'brief_created'
  | 'brief_validated'
  | 'spec_created'
  | 'spec_validated'
  | 'spec_validation_failed'
  | 'plan_validated'
  | 'plan_validation_failed'
  | 'task_assigned'
  | 'task_reassigned'
  | 'task_failed'
  | 'task_blocked'
  | 'connection_required'
  | 'connection_denied'
  | 'task_cancelled'
  | 'parallel_execution_started'
  | 'agent_started'
  | 'agent_completed'
  | 'review_started'
  | 'review_completed'
  | 'correction_requested'
  | 'correction_skipped_unsupported_capability'
  | 'correction_applied'
  | 'retry_started'
  | 'retry_skipped'
  | 'bridge_release_pending'
  | 'execution_paused'
  | 'execution_resumed'
  // Phase 8 — mission continuity: a resumed run and the connection that
  // unblocked it, emitted only where real ids/statuses exist.
  | 'mission_resumed'
  | 'connection_established'
  // Phase E — mission lifecycle (emitted by the Mission Supervisor through this
  // same run bus; no separate event system).
  | 'mission_started'
  | 'mission_status_changed'
  | 'task_started'
  | 'task_progress'
  | 'task_completed'
  | 'specialist_reassigned'
  | 'recovery_started'
  | 'recovery_completed'
  // Phase 9 — a resumed task whose real outcome the previous process never
  // recorded is reported as ambiguous instead of guessed as success/failure.
  | 'recovery_required'
  | 'task_execution_ambiguous'
  | 'verification_started'
  | 'verification_completed'
  | 'approval_granted'
  | 'mission_completed'
  | 'mission_failed'
  | 'mission_cancelled'
  // Stage 3 — adaptive execution: declared, evidence-linked graph revisions,
  // stale-result rejection and requested-vs-resolved model routing.
  | 'graph_revision_proposed'
  | 'graph_revision_applied'
  | 'graph_revision_refused'
  | 'stale_result_rejected'
  | 'model_route_selected'
  // Agent Pro budget: a checkpoint is the durable spend, a boundary/stop is a
  // continuation point (the mission pauses, it does not fail).
  | 'budget_checkpoint'
  | 'run_budget_exhausted'
  | 'mission_budget_exhausted'
  | 'mission_segment_exhausted'
  | 'run_segment_boundary';

export interface AgentEvent {
  /** Globally unique event identifier (uuid) — dedup across runs and tasks. */
  event_id: string;
  /** Unique run (execution) identifier. */
  run_id: string;
  /** Task the event belongs to; null for run-level events. */
  task_id: string | null;
  /** Monotonically increasing within the run (documented scope: per run). */
  seq: number;
  timestamp: string;
  at: string;
  type: AgentEventType;
  /** Responsible specialist; 'planner' for the routing model, null for run-level. */
  agent_id: string | null;
  model_id: string | null;
  platform: string | null;
  data: Record<string, unknown>;
}

export interface EventScope {
  run_id?: string;
  task_id?: string | null;
  agent_id?: string | null;
  model_id?: string | null;
  platform?: string | null;
}

/**
 * Ordered event factory for one run. `next()` is the only way to obtain a
 * sequence number, so ordering is deterministic even when tasks run in
 * parallel (all events of the run share one monotonic counter).
 */
export class EventBus {
  private seqCounter = 0;

  constructor(private readonly runId: string) {}

  next(type: AgentEventType, data: Record<string, unknown>, scope: EventScope = {}): AgentEvent {
    const nowIso = new Date().toISOString();
    this.seqCounter += 1;
    return {
      event_id: crypto.randomUUID(),
      run_id: scope.run_id ?? this.runId,
      task_id: scope.task_id ?? null,
      seq: this.seqCounter,
      timestamp: nowIso,
      at: nowIso,
      type,
      agent_id: scope.agent_id ?? null,
      model_id: scope.model_id ?? null,
      platform: scope.platform ?? null,
      data,
    };
  }

  get currentSeq(): number {
    return this.seqCounter;
  }
}
