import { randomUUID } from 'node:crypto'
import type { FactoryExecutionId, OwnerId } from '../identifiers.js'

export type FactoryCapabilityKind = 'tool' | 'skill'

export type FactoryCapabilityDecision = 'granted' | 'denied_by_policy' | 'denied_default'

export type FactoryPolicySource = 'policy' | 'deny_default' | 'legacy_tool_policy'

export type FactoryAssignmentSource = 'explicit' | 'model' | 'deterministic'

export interface FactoryCapabilityAuditRecord {
  readonly grantId: string
  readonly executionId: FactoryExecutionId
  readonly ownerId: OwnerId
  readonly roleKey: string
  readonly capabilityKind: FactoryCapabilityKind
  readonly capabilityRef: string
  readonly assigned: boolean
  readonly permissionGranted?: boolean
  readonly decision: FactoryCapabilityDecision
  readonly policyId: string
  readonly policySource: FactoryPolicySource
  readonly requestSource: FactoryAssignmentSource
  readonly reason: string
  readonly createdAt: string
}

/** Audit entry produced by capability assembly before an execution id is known. */
export interface FactoryCapabilityAuditDraft {
  readonly roleKey: string
  readonly capabilityKind: FactoryCapabilityKind
  readonly capabilityRef: string
  readonly assigned: boolean
  readonly permissionGranted?: boolean
  readonly decision: FactoryCapabilityDecision
  readonly policyId: string
  readonly policySource: FactoryPolicySource
  readonly requestSource: FactoryAssignmentSource
  readonly reason: string
}

export function createFactoryCapabilityAuditRecord(input: {
  readonly executionId: FactoryExecutionId
  readonly ownerId: OwnerId
  readonly draft: FactoryCapabilityAuditDraft
  readonly createdAt: string
  readonly grantId?: string
}): FactoryCapabilityAuditRecord {
  return {
    grantId: input.grantId ?? `fcg_${randomUUID()}`,
    executionId: input.executionId,
    ownerId: input.ownerId,
    roleKey: input.draft.roleKey,
    capabilityKind: input.draft.capabilityKind,
    capabilityRef: input.draft.capabilityRef,
    assigned: input.draft.assigned,
    ...(input.draft.permissionGranted !== undefined && { permissionGranted: input.draft.permissionGranted }),
    decision: input.draft.decision,
    policyId: input.draft.policyId,
    policySource: input.draft.policySource,
    requestSource: input.draft.requestSource,
    reason: input.draft.reason,
    createdAt: input.createdAt,
  }
}
