/**
 * Factory Validator (Phase B §2.6). Independently re-checks a FactoryPlan
 * against live server state before it is persisted or applied: schema,
 * owner identity, role graph, tool availability + server authorization,
 * validated skills, owner-scoped target bots, model configuration and
 * budget limits. It never trusts model approval claims.
 */

import type { FactoryPlan, FactoryValidationResult } from '../../domain/factory/factory.js'
import { validateFactoryPlan } from '../../domain/factory/factory.js'
import type { FactoryCapabilityPolicy } from './factory-capability-policy.js'
import type { ToolProvider } from '../../engine/contracts/tool-provider.js'
import type { PersonalBotService } from '../bots/personal-bot-service.js'
import type { NoraSkillService } from '../intelligence/nora-skill-service.js'
import type { FactoryToolPolicy } from './factory-capability-assembler.js'

export interface FactoryValidatorDeps {
  readonly personalBots: PersonalBotService
  readonly skills: NoraSkillService
  readonly toolProvider?: ToolProvider
  readonly toolPolicy?: FactoryToolPolicy
  readonly capabilityPolicy?: FactoryCapabilityPolicy
}

export class FactoryValidator {
  private readonly personalBots: PersonalBotService
  private readonly skills: NoraSkillService
  private readonly toolProvider?: ToolProvider
  private readonly toolPolicy?: FactoryToolPolicy
  private readonly capabilityPolicy?: FactoryCapabilityPolicy

  constructor(deps: FactoryValidatorDeps) {
    this.personalBots = deps.personalBots
    this.skills = deps.skills
    this.toolProvider = deps.toolProvider
    this.toolPolicy = deps.toolPolicy
    this.capabilityPolicy = deps.capabilityPolicy
  }

  async validate(plan: FactoryPlan): Promise<FactoryValidationResult> {
    const structural = validateFactoryPlan(plan)
    const errors = [...structural.errors]
    const warnings = [...structural.warnings]

    const requestedTools = new Set<string>()
    const requestedSkills = new Set<string>()
    for (const blueprint of plan.blueprints) {
      for (const permission of blueprint.toolPermissions) {
        if (permission.allowed) requestedTools.add(permission.toolId)
      }
      for (const skill of blueprint.skillRefs) requestedSkills.add(skill)
    }

    const availableToolIds = new Set((this.toolProvider?.listTools() ?? []).map((tool) => tool.toolId))
    const authorizedToolIds = new Set<string>()
    const authorizedSkillRefs = new Set<string>()
    let skillsPolicyChecked = false
    if (this.capabilityPolicy !== undefined) {
      skillsPolicyChecked = true
      try {
        const decisions = await this.capabilityPolicy.authorize({
          ownerId: plan.ownerId,
          factoryExecutionId: plan.factoryExecutionId,
          assignmentSource: plan.specification.source,
          requested: [
            ...[...requestedTools].map((ref) => ({ kind: 'tool' as const, ref })),
            ...[...requestedSkills].map((ref) => ({ kind: 'skill' as const, ref })),
          ],
        })
        for (const decision of decisions) {
          if (!decision.granted) continue
          if (decision.kind === 'tool') authorizedToolIds.add(decision.ref)
          else authorizedSkillRefs.add(decision.ref)
        }
      } catch (error) {
        errors.push(`capability authorization failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    } else if (this.toolPolicy !== undefined) {
      try {
        const authorized = await this.toolPolicy.authorizeToolIds(plan.ownerId, [...requestedTools])
        for (const toolId of authorized) authorizedToolIds.add(toolId)
      } catch (error) {
        errors.push(`tool authorization failed: ${error instanceof Error ? error.message : String(error)}`)
      }
      if (requestedSkills.size > 0) {
        // Legacy tool policy: skills remain governed by the validated skill registry.
        skillsPolicyChecked = true
        for (const skill of requestedSkills) authorizedSkillRefs.add(skill)
      }
    }
    for (const toolId of requestedTools) {
      if (!availableToolIds.has(toolId)) errors.push(`blueprint tool "${toolId}" is not available`)
      if (!authorizedToolIds.has(toolId)) errors.push(`blueprint tool "${toolId}" is not authorized by server policy`)
    }

    if (requestedSkills.size > 0) {
      if (!skillsPolicyChecked) {
        for (const skill of requestedSkills) {
          errors.push(`blueprint skill "${skill}" is not authorized by server policy`)
        }
      } else {
        const usable = await this.skills.usableSkills(plan.ownerId)
        const usableNames = new Set(usable.map((skill) => skill.name))
        const knownUnusable = new Set(
          (await this.skills.list(plan.ownerId))
            .filter((skill) => skill.status !== 'validated')
            .map((skill) => skill.name),
        )
        for (const skill of requestedSkills) {
          if (!authorizedSkillRefs.has(skill)) {
            errors.push(`blueprint skill "${skill}" is not authorized by server policy`)
            continue
          }
          if (usableNames.has(skill)) continue
          if (knownUnusable.has(skill)) errors.push(`blueprint skill "${skill}" is not validated`)
          else errors.push(`blueprint skill "${skill}" is not available for this owner`)
        }
      }
    }

    for (const blueprint of plan.blueprints) {
      const prefs = blueprint.modelPreferences
      if (prefs !== undefined) {
        if (prefs.temperature !== undefined && (typeof prefs.temperature !== 'number' || prefs.temperature < 0 || prefs.temperature > 2)) {
          errors.push(`blueprint "${blueprint.roleKey}": temperature must be between 0 and 2`)
        }
        if (prefs.maxOutputTokens !== undefined && (!Number.isInteger(prefs.maxOutputTokens) || prefs.maxOutputTokens < 1)) {
          errors.push(`blueprint "${blueprint.roleKey}": maxOutputTokens must be a positive integer`)
        }
        if (prefs.preferredModelId !== undefined && (typeof prefs.preferredModelId !== 'string' || prefs.preferredModelId.length === 0 || prefs.preferredModelId.length > 128)) {
          errors.push(`blueprint "${blueprint.roleKey}": preferredModelId is invalid`)
        }
      }
      if (
        blueprint.limits?.timeoutMs !== undefined &&
        plan.team.constraints.maxDurationMs !== undefined &&
        blueprint.limits.timeoutMs > plan.team.constraints.maxDurationMs
      ) {
        errors.push(`blueprint "${blueprint.roleKey}": timeoutMs exceeds the plan's maxDurationMs budget`)
      }
      if (blueprint.targetBotId !== undefined) {
        try {
          const existing = await this.personalBots.getBot(blueprint.targetBotId, plan.ownerId)
          if (existing.bot.status !== 'active') {
            errors.push(`blueprint "${blueprint.roleKey}": target bot "${blueprint.targetBotId}" is not active`)
          }
        } catch {
          errors.push(`blueprint "${blueprint.roleKey}": target bot "${blueprint.targetBotId}" does not exist for this owner`)
        }
      }
    }

    return { ok: errors.length === 0, errors, warnings }
  }
}
