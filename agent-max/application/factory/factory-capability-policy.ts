/**
 * Server-side Factory capability policy. The policy is the only authority
 * that can authorize a capability assignment or a tool permission grant;
 * request text, model output and specification requirements are inputs to
 * the decision, never the decision itself. Without a policy every requested
 * capability is denied (deny-by-default).
 */

import type { FactoryExecutionId, OwnerId } from '../../domain/identifiers.js'
import type {
  FactoryAssignmentSource,
  FactoryCapabilityKind,
} from '../../domain/factory/factory-capability-audit.js'

export interface FactoryCapabilityPolicyRequestItem {
  readonly kind: FactoryCapabilityKind
  readonly ref: string
}

export interface FactoryCapabilityPolicyRequest {
  readonly ownerId: OwnerId
  readonly factoryExecutionId?: FactoryExecutionId
  readonly roleKey?: string
  readonly assignmentSource: FactoryAssignmentSource
  readonly requested: readonly FactoryCapabilityPolicyRequestItem[]
}

export interface FactoryCapabilityPolicyDecision {
  readonly kind: FactoryCapabilityKind
  readonly ref: string
  readonly granted: boolean
  readonly reason: string
}

export interface FactoryCapabilityPolicy {
  readonly policyId: string
  authorize(
    input: FactoryCapabilityPolicyRequest,
  ): Promise<readonly FactoryCapabilityPolicyDecision[]> | readonly FactoryCapabilityPolicyDecision[]
}

export interface AllowlistCapabilityPolicyOptions {
  readonly policyId: string
  readonly allowedTools?: readonly string[]
  readonly allowedSkills?: readonly string[]
  readonly authorizeToolIds?: (ownerId: OwnerId, toolIds: readonly string[]) => Promise<readonly string[]> | readonly string[]
  readonly authorizeSkills?: (ownerId: OwnerId, skills: readonly string[]) => Promise<readonly string[]> | readonly string[]
}

/** Explicit server allowlist policy for tools and skills. */
export function createAllowlistCapabilityPolicy(options: AllowlistCapabilityPolicyOptions): FactoryCapabilityPolicy {
  const policyId = options.policyId.trim()
  if (policyId.length === 0) throw new Error('capability policy requires a non-empty policyId')
  const allowedTools = new Set(options.allowedTools ?? [])
  const allowedSkills = new Set(options.allowedSkills ?? [])
  return {
    policyId,
    async authorize(input) {
      const toolRefs = input.requested.filter((item) => item.kind === 'tool').map((item) => item.ref)
      const skillRefs = input.requested.filter((item) => item.kind === 'skill').map((item) => item.ref)
      const grantedTools = new Set(
        options.authorizeToolIds !== undefined
          ? await options.authorizeToolIds(input.ownerId, toolRefs)
          : toolRefs.filter((ref) => allowedTools.has(ref)),
      )
      const grantedSkills = new Set(
        options.authorizeSkills !== undefined
          ? await options.authorizeSkills(input.ownerId, skillRefs)
          : skillRefs.filter((ref) => allowedSkills.has(ref)),
      )
      return input.requested.map((item) => {
        const granted = item.kind === 'tool' ? grantedTools.has(item.ref) : grantedSkills.has(item.ref)
        return {
          kind: item.kind,
          ref: item.ref,
          granted,
          reason: granted
            ? `${item.kind} "${item.ref}" granted by policy "${policyId}"`
            : `${item.kind} "${item.ref}" denied by policy "${policyId}"`,
        }
      })
    },
  }
}
