/**
 * Durable tool invocation identity and state (production hardening).
 * One invocation is identified by its owner, lineage root, plan step,
 * tool and argument digest; the same logical call maps to the same
 * invocation across restarts and resumes.
 */

import type { ExecutionId, OwnerId } from '../identifiers.js'

export const TOOL_INVOCATION_STATUSES = [
  'pending',
  'running',
  'succeeded',
  'failed',
  'outcome_unknown',
] as const

export const DEFAULT_TOOL_INVOCATION_LEASE_TTL_MS = 30_000

export type ToolInvocationStatus = (typeof TOOL_INVOCATION_STATUSES)[number]

export interface ToolInvocationError {
  readonly category: string
  readonly code: string
  readonly message: string
}

export interface ToolInvocationRecord {
  readonly invocationId: string
  readonly ownerId: OwnerId
  readonly executionId: ExecutionId
  readonly lineageRootId: ExecutionId
  readonly planStepId?: string
  readonly toolId: string
  readonly idempotencyKey: string
  readonly argsDigest: string
  readonly status: ToolInvocationStatus
  readonly idempotent: boolean
  readonly attempt: number
  readonly result?: unknown
  readonly error?: ToolInvocationError
  readonly leaseOwner?: string
  readonly leaseExpiresAt?: string
  readonly fencingToken?: number
  readonly createdAt: string
  readonly updatedAt: string
  readonly completedAt?: string
}

export interface ToolInvocationClaimInput {
  readonly ownerId: OwnerId
  readonly executionId: ExecutionId
  readonly lineageRootId: ExecutionId
  readonly planStepId?: string
  readonly toolId: string
  readonly idempotencyKey: string
  readonly argsDigest: string
  readonly idempotent: boolean
  readonly now: string
  readonly leaseOwner?: string
  readonly leaseTtlMs?: number
}

export interface ToolInvocationClaimResult {
  readonly record: ToolInvocationRecord
  readonly claimed: boolean
  /** Fencing token of the freshly acquired lease; present only when claimed. */
  readonly fencingToken?: number
}

export interface ToolInvocationCompletion {
  readonly status: 'succeeded' | 'failed' | 'outcome_unknown'
  readonly result?: unknown
  readonly error?: ToolInvocationError
  readonly now: string
  /** Fencing token granted by the claim that owns the current lease. */
  readonly fencingToken: number
}

/** Deterministic 32-bit FNV-1a digest, browser-safe and dependency-free. */
export function digestText(text: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/** Stable invocation identity for one (owner, idempotency key) pair. */
export function toolInvocationIdOf(ownerId: OwnerId, idempotencyKey: string): string {
  return `inv_${digestText(`${ownerId}:${idempotencyKey}`)}${digestText(idempotencyKey)}`
}

/** Stable idempotency key for one logical tool call across resumes. */
export function toolInvocationKeyOf(input: {
  readonly lineageRootId: string
  readonly planStepId?: string
  readonly toolId: string
  readonly argsDigest: string
}): string {
  return `${input.lineageRootId}:${input.planStepId ?? 'unplanned'}:${input.toolId}:${input.argsDigest}`
}
