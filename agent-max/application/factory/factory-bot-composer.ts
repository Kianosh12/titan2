/**
 * Factory Bot Composer (Phase B §2.4). Converts validated blueprints into
 * declarative BotBlueprints that can be materialized through the existing
 * PersonalBotService. It never persists anything and never creates a
 * second bot store or registry.
 */

import { validationError } from '../../domain/errors.js'
import { createBlueprintId } from '../../domain/factory/factory.js'
import type {
  BotBlueprint,
  BotCapabilityAssignment,
  FactorySpecification,
  TeamSpecification,
} from '../../domain/factory/factory.js'
import type { BotId, OwnerId } from '../../domain/identifiers.js'

export interface FactoryBotComposerOptions {
  readonly targetBotIds?: Readonly<Record<string, BotId>>
}

export class FactoryBotComposer {
  compose(input: {
    readonly ownerId: OwnerId
    readonly team: TeamSpecification
    readonly assignments: readonly BotCapabilityAssignment[]
    readonly specification?: FactorySpecification
    readonly options?: FactoryBotComposerOptions
  }): BotBlueprint[] {
    const assignmentByRole = new Map(input.assignments.map((assignment) => [assignment.roleKey, assignment]))
    const blueprints: BotBlueprint[] = []
    for (const role of input.team.roles) {
      if (role.required === false) continue
      const assignment = assignmentByRole.get(role.roleKey)
      if (assignment === undefined) {
        throw validationError(`bot composition: missing capability assignment for role "${role.roleKey}"`)
      }
      const targetBotId = input.options?.targetBotIds?.[role.roleKey]
      const constraints = input.specification?.constraints ?? input.team.constraints
      const limits: { maxSteps?: number; timeoutMs?: number } = {}
      if (constraints.maxSteps !== undefined) limits.maxSteps = constraints.maxSteps
      if (constraints.maxDurationMs !== undefined) limits.timeoutMs = constraints.maxDurationMs
      const blueprint: BotBlueprint = {
        blueprintId: createBlueprintId(),
        ownerId: input.ownerId,
        roleKey: role.roleKey,
        displayName: role.name.slice(0, 200),
        description: role.responsibility.slice(0, 280),
        instructions: assignment.instructions,
        toolPermissions: assignment.toolIds.map((toolId) => ({ toolId, allowed: true })),
        skillRefs: [...assignment.skillRefs],
        capabilityRefs: [
          ...assignment.toolIds.map((toolId) => `tool:${toolId}`),
          ...assignment.skillRefs.map((name) => `skill:${name}`),
          ...assignment.libraryRefs.map((ref) => `library:${ref}`),
        ],
        libraryRefs: [...assignment.libraryRefs],
        ...(Object.keys(limits).length > 0 && { limits }),
        status: 'validated',
        ...(targetBotId !== undefined && { targetBotId }),
      }
      blueprints.push(blueprint)
    }
    return blueprints
  }
}
