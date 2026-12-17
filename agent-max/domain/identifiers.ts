/**
 * Nora identity primitives.
 *
 * Every identifier in the Agent Max engine is a branded string with a
 * fixed prefix so that identities of different kinds can never be
 * substituted for one another (agent vs execution vs conversation …).
 */

declare const brand: unique symbol

export type Brand<T, B extends string> = T & { readonly [brand]: B }

export type AgentId = Brand<string, 'AgentId'>
export type BotId = Brand<string, 'BotId'>
export type ExecutionId = Brand<string, 'ExecutionId'>
export type TaskId = Brand<string, 'TaskId'>
export type ConversationId = Brand<string, 'ConversationId'>
export type MessageId = Brand<string, 'MessageId'>
export type EventId = Brand<string, 'EventId'>
export type CorrelationId = Brand<string, 'CorrelationId'>
/** Owner is always a user/tenant identity — never an agent identity. */
export type OwnerId = Brand<string, 'OwnerId'>
export type PlanId = Brand<string, 'PlanId'>
export type MemoryId = Brand<string, 'MemoryId'>
export type ExperienceId = Brand<string, 'ExperienceId'>
export type SkillId = Brand<string, 'SkillId'>
export type DelegationId = Brand<string, 'DelegationId'>
export type GroupId = Brand<string, 'GroupId'>
export type ScheduleId = Brand<string, 'ScheduleId'>
export type EvidenceId = Brand<string, 'EvidenceId'>
export type FactoryExecutionId = Brand<string, 'FactoryExecutionId'>
export type FactoryPlanId = Brand<string, 'FactoryPlanId'>
export type FactoryArtifactId = Brand<string, 'FactoryArtifactId'>
export type BlueprintId = Brand<string, 'BlueprintId'>
export type TeamId = Brand<string, 'TeamId'>
export type ProfileId = Brand<string, 'ProfileId'>
export type EvaluationId = Brand<string, 'EvaluationId'>
export type ProposalId = Brand<string, 'ProposalId'>

export const ID_PREFIXES = {
  agent: 'agt',
  bot: 'bot',
  execution: 'exc',
  task: 'tsk',
  conversation: 'cnv',
  message: 'msg',
  event: 'evt',
  owner: 'own',
  correlation: 'cor',
  plan: 'pln',
  memory: 'mem',
  experience: 'exp',
  skill: 'skl',
  delegation: 'dlg',
  group: 'grp',
  schedule: 'sch',
  evidence: 'evd',
  factory_execution: 'fex',
  factory_plan: 'fpl',
  factory_artifact: 'far',
  blueprint: 'bpl',
  team: 'tem',
  profile: 'prf',
  evaluation: 'evl',
  proposal: 'prp',
} as const

export type IdKind = keyof typeof ID_PREFIXES

const ID_PATTERN = /^[a-z]{3}_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export function isIdOfKind(value: unknown, kind: IdKind): value is string {
  return (
    typeof value === 'string' &&
    value.startsWith(`${ID_PREFIXES[kind]}_`) &&
    ID_PATTERN.test(value)
  )
}

function castId(value: unknown, kind: IdKind): string {
  if (!isIdOfKind(value, kind)) {
    throw new Error(`invalid ${kind} id: "${String(value).slice(0, 12)}…" does not match "${ID_PREFIXES[kind]}_<uuid>"`)
  }
  return value
}

/**
 * RFC 4122 v4 UUID. Uses crypto.randomUUID when the context offers it and
 * falls back to crypto.getRandomValues (available outside secure contexts)
 * so ids can be created in embedded or plain-http browser previews too.
 */
export function newUuid(): string {
  const source = globalThis.crypto
  if (typeof source.randomUUID === 'function') return source.randomUUID()
  const bytes = new Uint8Array(16)
  source.getRandomValues(bytes)
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function makeId(kind: IdKind): string {
  return `${ID_PREFIXES[kind]}_${newUuid()}`
}

export type IdOfType<K extends IdKind> =
  K extends 'agent' ? AgentId
  : K extends 'bot' ? BotId
  : K extends 'execution' ? ExecutionId
  : K extends 'task' ? TaskId
  : K extends 'conversation' ? ConversationId
  : K extends 'message' ? MessageId
  : K extends 'event' ? EventId
  : K extends 'owner' ? OwnerId
  : K extends 'plan' ? PlanId
  : K extends 'memory' ? MemoryId
  : K extends 'experience' ? ExperienceId
  : K extends 'skill' ? SkillId
  : K extends 'delegation' ? DelegationId
  : K extends 'group' ? GroupId
  : K extends 'schedule' ? ScheduleId
  : K extends 'evidence' ? EvidenceId
  : K extends 'factory_execution' ? FactoryExecutionId
  : K extends 'factory_plan' ? FactoryPlanId
  : K extends 'factory_artifact' ? FactoryArtifactId
  : K extends 'blueprint' ? BlueprintId
  : K extends 'team' ? TeamId
  : K extends 'profile' ? ProfileId
  : K extends 'evaluation' ? EvaluationId
  : K extends 'proposal' ? ProposalId
  : CorrelationId

function idFactory<K extends IdKind>(kind: K) {
  return {
    create(): IdOfType<K> {
      return makeId(kind) as IdOfType<K>
    },
    /** Casts an externally supplied string after validating its shape. */
    of(value: string): IdOfType<K> {
      return castId(value, kind) as IdOfType<K>
    },
    is(value: unknown): value is IdOfType<K> {
      return isIdOfKind(value, kind)
    },
  }
}

export const AgentIdOf = idFactory('agent')
export const BotIdOf = idFactory('bot')
export const ExecutionIdOf = idFactory('execution')
export const TaskIdOf = idFactory('task')
export const ConversationIdOf = idFactory('conversation')
export const MessageIdOf = idFactory('message')
export const EventIdOf = idFactory('event')
export const OwnerIdOf = idFactory('owner')
export const CorrelationIdOf = idFactory('correlation')
export const PlanIdOf = idFactory('plan')
export const MemoryIdOf = idFactory('memory')
export const ExperienceIdOf = idFactory('experience')
export const SkillIdOf = idFactory('skill')
export const DelegationIdOf = idFactory('delegation')
export const GroupIdOf = idFactory('group')
export const ScheduleIdOf = idFactory('schedule')
export const EvidenceIdOf = idFactory('evidence')
export const FactoryExecutionIdOf = idFactory('factory_execution')
export const FactoryPlanIdOf = idFactory('factory_plan')
export const FactoryArtifactIdOf = idFactory('factory_artifact')
export const BlueprintIdOf = idFactory('blueprint')
export const TeamIdOf = idFactory('team')
export const ProfileIdOf = idFactory('profile')
export const EvaluationIdOf = idFactory('evaluation')
export const ProposalIdOf = idFactory('proposal')
