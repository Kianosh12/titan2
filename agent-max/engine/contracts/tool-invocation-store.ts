/**
 * Persistence contract for durable tool invocations (production
 * hardening). Every read and write is owner-scoped.
 */

import type { ExecutionId, OwnerId } from '../../domain/identifiers.js'
import type {
  ToolInvocationClaimInput,
  ToolInvocationClaimResult,
  ToolInvocationCompletion,
  ToolInvocationRecord,
} from '../../domain/tools/tool-invocation.js'

export interface ToolInvocationStore {
  /**
   * Atomically claims a logical invocation with a time-bounded lease and
   * a monotonic fencing token. A fresh invocation or an expired lease on
   * an idempotent invocation returns `claimed: true` in `running` state
   * with the new fencing token. An active lease (duplicate request), a
   * previously completed invocation, and `outcome_unknown` return
   * `claimed: false` without creating a second owner or execution; an
   * ambiguous non-idempotent invocation is marked `outcome_unknown`
   * fail-closed and never re-executed automatically.
   */
  claim(input: ToolInvocationClaimInput): Promise<ToolInvocationClaimResult>
  /**
   * Records a terminal result only when the supplied fencing token owns
   * the current, unexpired lease. A stale token or expired lease is
   * rejected and leaves the invocation unchanged.
   */
  complete(
    ownerId: OwnerId,
    invocationId: string,
    completion: ToolInvocationCompletion,
  ): Promise<ToolInvocationRecord>
  /**
   * Extends the current lease only for its active holder (valid, unexpired
   * lease and matching fencing token). An expired lease is never revived,
   * and a reclaim rotates the fencing token so the previous owner is
   * rejected. Renewal never creates an invocation or changes ownership.
   */
  renewLease(
    ownerId: OwnerId,
    invocationId: string,
    now: string,
    fencingToken: number,
    leaseTtlMs?: number,
  ): Promise<ToolInvocationRecord>
  /** Marks `outcome_unknown` only for the current, unexpired lease holder. */
  markOutcomeUnknown(
    ownerId: OwnerId,
    invocationId: string,
    now: string,
    fencingToken: number,
  ): Promise<ToolInvocationRecord>
  getByKey(ownerId: OwnerId, idempotencyKey: string): Promise<ToolInvocationRecord | null>
  listByExecution(ownerId: OwnerId, executionId: ExecutionId): Promise<readonly ToolInvocationRecord[]>
  listByLineageRoot(ownerId: OwnerId, lineageRootId: ExecutionId): Promise<readonly ToolInvocationRecord[]>
}
