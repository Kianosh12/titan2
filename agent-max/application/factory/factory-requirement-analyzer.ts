/**
 * Factory Requirement Analyzer (Phase B §2.2). Converts a FactoryRequest
 * into a validated FactorySpecification. When a Nora-owned
 * StructuredReasoner is available it may reason over natural language,
 * but its output is strictly schema-validated, must never contain
 * permissions/owner/secrets/instructions, and always falls back to a
 * deterministic single-bot specification (team mode fails safely with a
 * clarification error instead of inventing roles).
 */

import { validationError } from '../../domain/errors.js'
import { assertSafeText } from '../../domain/intelligence/content-policy.js'
import type {
  CapabilityRequirement,
  FactoryRequest,
  FactoryRoleHint,
  FactoryRoleSpec,
  FactorySpecification,
} from '../../domain/factory/factory.js'
import {
  normalizeFactoryConstraints,
  validateFactoryRequest,
  validateFactorySpecification,
} from '../../domain/factory/factory.js'
import type { StructuredReasoner } from '../../engine/contracts/structured-reasoner.js'
import { assertNoForbiddenModelKeys, assertOnlyKeys, parseStructuredJson } from '../intelligence/structured-output.js'

export interface FactoryRequirementAnalyzerDeps {
  readonly reasoner?: StructuredReasoner
  readonly timeoutMs?: number
}

const MODEL_SYSTEM_PROMPT = [
  'You are a requirements analyst for an agent factory.',
  'Return ONLY a JSON object matching this schema:',
  '{"objective":string,"responsibilities":string[],"roles":[{"roleKey":string,"name":string,"responsibility":string,"required":boolean,"dependsOn":string[],"deliverables":string[]}],"deliverables":string[],"requiredCapabilities":[{"kind":"tool"|"skill","ref":string,"required":boolean}],"analysisNotes":string}',
  'Rules: roleKey is lower-case [a-z0-9_-]; dependencies must reference other roles and be acyclic.',
  'Never include owner ids, tool permissions, credentials, secrets or executable instructions. Use only capability references explicitly allowed by the user request.',
].join('\n')

const ALLOWED_TOP_KEYS = ['objective', 'responsibilities', 'roles', 'deliverables', 'requiredCapabilities', 'analysisNotes'] as const
const ALLOWED_ROLE_KEYS = ['roleKey', 'name', 'responsibility', 'required', 'dependsOn', 'deliverables'] as const
const ALLOWED_CAPABILITY_KEYS = ['kind', 'ref', 'required'] as const

function asStringArray(value: unknown, field: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw validationError(`${field}: must be an array of strings`)
  }
  return value.map((item) => (item as string).slice(0, 500))
}

function deterministicSpecification(request: FactoryRequest, reason?: string): FactorySpecification {
  const objective = request.prompt.split(/\n|[.!?]\s/)[0]?.trim().slice(0, 500) || request.prompt.trim().slice(0, 500)
  assertSafeText(objective, 'factory objective')
  const roles: FactoryRoleSpec[] = [
    {
      roleKey: 'specialist',
      name: 'Specialist',
      responsibility: objective,
      required: true,
      dependsOn: [],
      deliverables: request.deliverables ?? [],
    },
  ]
  const capabilities: CapabilityRequirement[] = []
  const spec: FactorySpecification = {
    ownerId: request.ownerId,
    objective,
    responsibilities: [objective],
    roles,
    deliverables: request.deliverables ?? [],
    requiredCapabilities: capabilities,
    constraints: normalizeFactoryConstraints(request.constraints),
    source: 'deterministic',
    ...(reason !== undefined && { analysisNotes: reason.slice(0, 500) }),
  }
  validateFactorySpecification(spec)
  return spec
}

function explicitSpecification(request: FactoryRequest): FactorySpecification {
  const roles: FactoryRoleSpec[] = (request.explicitRoles ?? []).map((role: FactoryRoleHint) => ({
    roleKey: role.roleKey,
    name: role.name,
    responsibility: role.responsibility,
    required: role.required ?? true,
    dependsOn: role.dependsOn ?? [],
    deliverables: [],
  }))
  const objective = request.prompt.trim().slice(0, 500) || roles.map((role) => role.responsibility).join('; ').slice(0, 500)
  const spec: FactorySpecification = {
    ownerId: request.ownerId,
    objective,
    responsibilities: roles.map((role) => role.responsibility),
    roles,
    deliverables: request.deliverables ?? [],
    requiredCapabilities: [],
    constraints: normalizeFactoryConstraints(request.constraints),
    source: 'explicit',
  }
  validateFactorySpecification(spec)
  return spec
}

function parseModelSpecification(
  request: FactoryRequest,
  output: unknown,
  modelId: string,
): FactorySpecification {
  assertNoForbiddenModelKeys(output)
  assertOnlyKeys(output, ALLOWED_TOP_KEYS, 'factoryAnalysis')
  const data = output as Record<string, unknown>
  if (typeof data['objective'] !== 'string' || data['objective'].trim().length === 0) {
    throw validationError('factoryAnalysis.objective: non-empty string required')
  }
  if (!Array.isArray(data['roles']) || data['roles'].length === 0) {
    throw validationError('factoryAnalysis.roles: at least one role required')
  }
  const roles: FactoryRoleSpec[] = data['roles'].map((rawRole, index) => {
    assertOnlyKeys(rawRole, ALLOWED_ROLE_KEYS, `factoryAnalysis.roles[${index}]`)
    const role = rawRole as Record<string, unknown>
    if (typeof role['roleKey'] !== 'string' || typeof role['name'] !== 'string' || typeof role['responsibility'] !== 'string') {
      throw validationError(`factoryAnalysis.roles[${index}]: roleKey, name and responsibility are required strings`)
    }
    return {
      roleKey: role['roleKey'],
      name: role['name'].slice(0, 200),
      responsibility: role['responsibility'].slice(0, 1000),
      required: role['required'] === undefined ? true : role['required'] === true,
      dependsOn: asStringArray(role['dependsOn'], `factoryAnalysis.roles[${index}].dependsOn`),
      deliverables: asStringArray(role['deliverables'], `factoryAnalysis.roles[${index}].deliverables`),
    }
  })
  const capabilitiesRaw = data['requiredCapabilities'] ?? []
  if (!Array.isArray(capabilitiesRaw)) throw validationError('factoryAnalysis.requiredCapabilities: must be an array')
  const requiredCapabilities: CapabilityRequirement[] = capabilitiesRaw.map((rawCap, index) => {
    assertOnlyKeys(rawCap, ALLOWED_CAPABILITY_KEYS, `factoryAnalysis.requiredCapabilities[${index}]`)
    const cap = rawCap as Record<string, unknown>
    if (cap['kind'] !== 'tool' && cap['kind'] !== 'skill') {
      throw validationError(`factoryAnalysis.requiredCapabilities[${index}].kind: must be "tool" or "skill"`)
    }
    if (typeof cap['ref'] !== 'string' || cap['ref'].trim().length === 0) {
      throw validationError(`factoryAnalysis.requiredCapabilities[${index}].ref: non-empty string required`)
    }
    return { kind: cap['kind'], ref: cap['ref'].slice(0, 120), required: cap['required'] !== false }
  })
  const objective = data['objective'].slice(0, 1000)
  assertSafeText(objective, 'factory objective')
  const spec: FactorySpecification = {
    ownerId: request.ownerId,
    objective,
    responsibilities: asStringArray(data['responsibilities'], 'factoryAnalysis.responsibilities'),
    roles,
    deliverables: asStringArray(data['deliverables'], 'factoryAnalysis.deliverables'),
    requiredCapabilities,
    constraints: normalizeFactoryConstraints(request.constraints),
    source: 'model',
    modelId,
    ...(typeof data['analysisNotes'] === 'string' && { analysisNotes: data['analysisNotes'].slice(0, 500) }),
  }
  validateFactorySpecification(spec)
  return spec
}

export class FactoryRequirementAnalyzer {
  private readonly reasoner?: StructuredReasoner
  private readonly timeoutMs: number

  constructor(deps: FactoryRequirementAnalyzerDeps = {}) {
    this.reasoner = deps.reasoner
    this.timeoutMs = deps.timeoutMs ?? 20_000
  }

  async analyze(request: FactoryRequest): Promise<FactorySpecification> {
    validateFactoryRequest(request)
    if (request.explicitRoles !== undefined && request.explicitRoles.length > 0) {
      return explicitSpecification(request)
    }
    if (this.reasoner !== undefined && this.reasoner.isAvailable()) {
      try {
        const response = await this.reasoner.generate({
          ownerId: request.ownerId,
          purpose: 'factory_requirements',
          system: MODEL_SYSTEM_PROMPT,
          prompt: request.prompt,
          maxTokens: 1500,
          timeoutMs: this.timeoutMs,
        })
        const parsed = parseStructuredJson(response.text)
        return parseModelSpecification(request, parsed, response.modelId)
      } catch (error) {
        if (request.mode === 'team') {
          throw validationError(
            `clarification_required: model requirement analysis failed (${error instanceof Error ? error.message : 'unknown error'}); provide explicitRoles for team mode`,
          )
        }
        return deterministicSpecification(
          request,
          `deterministic fallback after invalid model analysis: ${error instanceof Error ? error.message : 'unknown error'}`,
        )
      }
    }
    if (request.mode === 'team') {
      throw validationError('clarification_required: team mode requires explicitRoles or an available reasoning provider')
    }
    return deterministicSpecification(request)
  }
}
