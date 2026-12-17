/**
 * Execution plan domain model (Phase 4). A plan belongs to exactly one
 * owner and one Nora execution; it records the diagnosed intent, ordered
 * steps, retry/replan/stop decisions and budget usage. It is data over the
 * existing NoraEngine state machine, never a second lifecycle.
 */

import type { AgentId, ExecutionId, OwnerId, PlanId, TaskId } from '../identifiers.js'
import { PlanIdOf, TaskIdOf } from '../identifiers.js'
import { validationError } from '../errors.js'
import type { BudgetUsage, ExecutionBudget } from './budget.js'
import { assertSafeText } from './content-policy.js'

export type PlanIntent = 'answer' | 'tool_execution' | 'multi_step' | 'delegation'
export type PlanStatus = 'active' | 'completed' | 'failed'
export type PlanStepStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped'
export type PlanDecisionKind = 'continue' | 'retry' | 'replan' | 'stop'

export interface PlanStep {
  readonly stepId: TaskId
  readonly index: number
  readonly title: string
  readonly description: string
  readonly capability?: string
  readonly toolId?: string
  readonly dependsOn: readonly TaskId[]
  readonly status: PlanStepStatus
  readonly attempts: number
  readonly maxAttempts: number
  readonly outputSummary?: string
  readonly error?: string
  readonly startedAt?: string
  readonly finishedAt?: string
}

export interface PlanDecision {
  readonly at: string
  readonly stepId?: TaskId
  readonly kind: PlanDecisionKind
  readonly reason: string
  readonly attempt?: number
}

export interface ExecutionPlan {
  readonly id: PlanId
  readonly ownerId: OwnerId
  readonly executionId: ExecutionId
  readonly agentId: AgentId
  readonly goal: string
  readonly intent: PlanIntent
  readonly status: PlanStatus
  readonly revision: number
  readonly steps: readonly PlanStep[]
  readonly decisions: readonly PlanDecision[]
  readonly budget: ExecutionBudget
  readonly usage: BudgetUsage
  readonly createdAt: string
  readonly updatedAt: string
}

export interface PlanStepDraft {
  readonly title: string
  readonly description: string
  readonly capability?: string
  readonly toolId?: string
  readonly maxAttempts?: number
}

const INTENTS: readonly PlanIntent[] = ['answer', 'tool_execution', 'multi_step', 'delegation']
const PLAN_STATUSES: readonly PlanStatus[] = ['active', 'completed', 'failed']
const STEP_STATUSES: readonly PlanStepStatus[] = ['pending', 'running', 'completed', 'failed', 'skipped']
const DECISION_KINDS: readonly PlanDecisionKind[] = ['continue', 'retry', 'replan', 'stop']

export function validateExecutionPlan(plan: unknown): void {
  if (plan === null || typeof plan !== 'object' || Array.isArray(plan)) {
    throw validationError('plan: must be an object')
  }
  const candidate = plan as ExecutionPlan
  assertSafeText(String(candidate.goal ?? ''), 'plan.goal')
  if (!INTENTS.includes(candidate.intent)) throw validationError('plan.intent: invalid')
  if (!PLAN_STATUSES.includes(candidate.status)) throw validationError('plan.status: invalid')
  if (!Array.isArray(candidate.steps) || candidate.steps.length === 0) {
    throw validationError('plan.steps: must be a non-empty array')
  }
  if (candidate.steps.length > candidate.budget.maxSteps) {
    throw validationError(`plan.steps: exceeds budget maxSteps (${candidate.budget.maxSteps})`)
  }
  const indexById = new Map<string, number>()
  candidate.steps.forEach((step, index) => {
    if (step.index !== index) throw validationError(`plan.steps[${index}].index: must match position`)
    if (!STEP_STATUSES.includes(step.status)) throw validationError(`plan.steps[${index}].status: invalid`)
    if (!Number.isInteger(step.attempts) || step.attempts < 0) throw validationError(`plan.steps[${index}].attempts: invalid`)
    if (!Number.isInteger(step.maxAttempts) || step.maxAttempts < 1) throw validationError(`plan.steps[${index}].maxAttempts: invalid`)
    assertSafeText(step.title, `plan.steps[${index}].title`)
    assertSafeText(step.description, `plan.steps[${index}].description`)
    for (const dependency of step.dependsOn) {
      const dependencyIndex = indexById.get(dependency)
      if (dependencyIndex === undefined || dependencyIndex >= index) {
        throw validationError(`plan.steps[${index}].dependsOn: dependencies must reference earlier steps (acyclic)`)
      }
    }
    indexById.set(step.stepId, index)
  })
  for (const decision of candidate.decisions) {
    if (!DECISION_KINDS.includes(decision.kind)) throw validationError('plan.decisions: invalid decision kind')
    assertSafeText(decision.reason, 'plan.decision.reason')
  }
}

export function createExecutionPlan(args: {
  readonly ownerId: OwnerId
  readonly executionId: ExecutionId
  readonly agentId: AgentId
  readonly goal: string
  readonly intent: PlanIntent
  readonly budget: ExecutionBudget
  readonly steps: readonly PlanStepDraft[]
  readonly now: string
}): ExecutionPlan {
  const goal = args.goal.trim()
  assertSafeText(goal, 'plan.goal')
  if (goal.length === 0) throw validationError('plan.goal: must be a non-empty string')
  if (args.steps.length === 0) throw validationError('plan.steps: must contain at least one step')
  if (args.steps.length > args.budget.maxSteps) {
    throw validationError(`plan.steps: exceeds budget maxSteps (${args.budget.maxSteps})`)
  }
  const stepIds = args.steps.map(() => TaskIdOf.create())
  const steps: PlanStep[] = args.steps.map((draft, index) => {
    assertSafeText(draft.title, `plan.steps[${index}].title`)
    assertSafeText(draft.description, `plan.steps[${index}].description`)
    return {
      stepId: stepIds[index] as TaskId,
      index,
      title: draft.title,
      description: draft.description,
      ...(draft.capability !== undefined && { capability: draft.capability }),
      ...(draft.toolId !== undefined && { toolId: draft.toolId }),
      dependsOn: index === 0 ? [] : [stepIds[index - 1] as TaskId],
      status: 'pending',
      attempts: 0,
      maxAttempts: draft.maxAttempts ?? 2,
    }
  })
  const plan: ExecutionPlan = {
    id: PlanIdOf.create(),
    ownerId: args.ownerId,
    executionId: args.executionId,
    agentId: args.agentId,
    goal,
    intent: args.intent,
    status: 'active',
    revision: 1,
    steps,
    decisions: [],
    budget: args.budget,
    usage: { steps: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0 },
    createdAt: args.now,
    updatedAt: args.now,
  }
  validateExecutionPlan(plan)
  return plan
}

function replaceStep(plan: ExecutionPlan, stepId: TaskId, patch: Partial<PlanStep>, now: string, status?: PlanStatus): ExecutionPlan {
  let found = false
  const steps = plan.steps.map((step) => {
    if (step.stepId !== stepId) return step
    found = true
    return { ...step, ...patch }
  })
  if (!found) throw validationError(`plan step "${stepId}" does not exist`)
  return { ...plan, steps, ...(status !== undefined && { status }), updatedAt: now }
}

export function startPlanStep(plan: ExecutionPlan, stepId: TaskId, now: string): ExecutionPlan {
  return replaceStep(plan, stepId, { status: 'running', attempts: plan.steps.find((s) => s.stepId === stepId)!.attempts + 1, startedAt: now }, now)
}

export function completePlanStep(plan: ExecutionPlan, stepId: TaskId, outputSummary: string, now: string): ExecutionPlan {
  const summary = outputSummary.length > 500 ? `${outputSummary.slice(0, 500)}…` : outputSummary
  assertSafeText(summary, 'plan.step.outputSummary')
  return replaceStep(plan, stepId, { status: 'completed', outputSummary: summary, finishedAt: now }, now)
}

export function failPlanStep(plan: ExecutionPlan, stepId: TaskId, error: string, now: string): ExecutionPlan {
  assertSafeText(error, 'plan.step.error')
  return replaceStep(plan, stepId, { status: 'failed', error: error.slice(0, 500), finishedAt: now }, now)
}

export function skipPlanStep(plan: ExecutionPlan, stepId: TaskId, now: string): ExecutionPlan {
  return replaceStep(plan, stepId, { status: 'skipped', finishedAt: now }, now)
}

export function rejectPlanStep(plan: ExecutionPlan, stepId: TaskId, reason: string, now: string): ExecutionPlan {
  assertSafeText(reason, 'plan.decision.reason')
  const current = plan.steps.find((s) => s.stepId === stepId)
  const attempt = current?.attempts ?? 0
  const decision: PlanDecision = { at: now, stepId, kind: 'retry', reason: reason.slice(0, 500), attempt }
  const next = replaceStep(plan, stepId, { status: 'pending', error: reason.slice(0, 500) }, now)
  return { ...next, decisions: [...next.decisions, decision] }
}

export function recordPlanDecision(plan: ExecutionPlan, decision: Omit<PlanDecision, 'at'>, now: string): ExecutionPlan {
  assertSafeText(decision.reason, 'plan.decision.reason')
  const entry: PlanDecision = {
    at: now,
    ...decision,
    ...(decision.stepId !== undefined && { stepId: decision.stepId }),
    reason: decision.reason.slice(0, 500),
  }
  return { ...plan, decisions: [...plan.decisions, entry], updatedAt: now }
}

export function updatePlanUsage(plan: ExecutionPlan, usage: ExecutionPlan['usage'], now: string): ExecutionPlan {
  return { ...plan, usage, updatedAt: now }
}

export function replanPlan(plan: ExecutionPlan, intent: PlanIntent, steps: readonly PlanStepDraft[], reason: string, now: string): ExecutionPlan {
  assertSafeText(reason, 'plan.decision.reason')
  if (steps.length === 0 || steps.length > plan.budget.maxSteps) {
    throw validationError(`plan.steps: must contain between 1 and ${plan.budget.maxSteps} steps`)
  }
  const stepIds = steps.map(() => TaskIdOf.create())
  const nextSteps: PlanStep[] = steps.map((draft, index) => ({
    stepId: stepIds[index] as TaskId,
    index,
    title: draft.title,
    description: draft.description,
    ...(draft.capability !== undefined && { capability: draft.capability }),
    ...(draft.toolId !== undefined && { toolId: draft.toolId }),
    dependsOn: index === 0 ? [] : [stepIds[index - 1] as TaskId],
    status: 'pending',
    attempts: 0,
    maxAttempts: draft.maxAttempts ?? 2,
  }))
  const next: ExecutionPlan = {
    ...plan,
    intent,
    revision: plan.revision + 1,
    steps: nextSteps,
    decisions: [...plan.decisions, { at: now, kind: 'replan', reason: reason.slice(0, 500) }],
    updatedAt: now,
  }
  validateExecutionPlan(next)
  return next
}

export function finishPlan(plan: ExecutionPlan, status: 'completed' | 'failed', now: string): ExecutionPlan {
  return { ...plan, status, updatedAt: now }
}

export function planStepById(plan: ExecutionPlan, stepId: TaskId | undefined): PlanStep | undefined {
  if (stepId === undefined) return undefined
  return plan.steps.find((step) => step.stepId === stepId)
}

export function nextPendingPlanStep(plan: ExecutionPlan): PlanStep | undefined {
  return plan.steps.find((step) => step.status === 'pending' || step.status === 'running')
}
