/**
 * Factory Team Designer (Phase B §2.3). Shapes a validated specification
 * into a team dependency graph with shared and role-level capabilities,
 * enforcing team-size and acyclic-dependency constraints. It is fully
 * data-driven: no fixed bot count or template is assumed.
 */

import type { CapabilityRequirement, FactorySpecification, TeamRoleSpec, TeamSpecification } from '../../domain/factory/factory.js'
import { createTeamSpecification } from '../../domain/factory/factory.js'
import type { TeamId } from '../../domain/identifiers.js'

export interface TeamDesignerOptions {
  readonly teamId?: TeamId
  readonly roleCapabilities?: Readonly<Record<string, readonly CapabilityRequirement[]>>
}

export class FactoryTeamDesigner {
  design(specification: FactorySpecification, options: TeamDesignerOptions = {}): TeamSpecification {
    const roles: TeamRoleSpec[] = specification.roles.map((role) => {
      const extra = options.roleCapabilities?.[role.roleKey] ?? []
      const merged = new Map<string, CapabilityRequirement>()
      for (const capability of [...specification.requiredCapabilities, ...extra]) {
        merged.set(`${capability.kind}:${capability.ref}`, capability)
      }
      return {
        roleKey: role.roleKey,
        name: role.name,
        responsibility: role.responsibility,
        required: role.required,
        dependsOn: [...role.dependsOn],
        capabilities: [...merged.values()],
        deliverables: [...role.deliverables],
      }
    })
    const name = `Team: ${specification.objective}`.slice(0, 200)
    return createTeamSpecification({
      ...(options.teamId !== undefined && { teamId: options.teamId }),
      ownerId: specification.ownerId,
      name,
      roles,
      sharedCapabilities: [...specification.requiredCapabilities],
      constraints: specification.constraints,
    })
  }
}
