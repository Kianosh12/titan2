/**
 * Nora's deterministic task planner (Phase 4). It analyzes the request
 * intent, selects permitted tools by capability/description match and
 * decomposes the task into an acyclic execution plan. It never grants a
 * tool permission: callers pass only tools already permitted for the agent.
 */

import type { ToolDescriptor } from '../contracts/tool-provider.js'
import type { PlanIntent, PlanStepDraft } from '../../domain/intelligence/plan.js'

export interface TaskPlanAnalysis {
  readonly intent: PlanIntent
  readonly goal: string
  readonly summary: string
  readonly selectedTools: readonly ToolDescriptor[]
  readonly steps: readonly PlanStepDraft[]
  readonly requiredCapabilities: readonly string[]
}

const DELEGATION_PATTERN = /\b(delegate|sub-?agent|teammate|collaborat|group chat|hand off|واگذار|همکار|همکاری|تیم|زیرعامل)\b/i
const MULTI_STEP_PATTERN = /\b(then|after that|first[,\s].*second|step\s*\d|multiple steps|pipeline|then\b|سپس|بعد از آن|مرحله)\b/i
const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'please', 'could', 'would', 'should',
  'what', 'when', 'where', 'which', 'about', 'then', 'after', 'before', 'make', 'give', 'show',
  'را', 'از', 'به', 'در', 'که', 'با', 'برای', 'یک', 'این', 'آن', 'کن', 'کنید', 'است',
])

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9\u0600-\u06FF]+/)
    .filter((token) => token.length >= 3 && !STOP_WORDS.has(token))
}

function toolText(tool: ToolDescriptor): string {
  const capabilities = tool.capabilityMetadata
    ? Object.entries(tool.capabilityMetadata)
        .flatMap(([key, value]) => [key, typeof value === 'string' ? value : Array.isArray(value) ? value.join(' ') : ''])
        .join(' ')
    : ''
  return `${tool.toolId} ${tool.name} ${tool.description} ${capabilities}`.toLowerCase()
}

export function analyzeIntent(message: string, permittedTools: readonly ToolDescriptor[]): PlanIntent {
  if (DELEGATION_PATTERN.test(message)) return 'delegation'
  if (MULTI_STEP_PATTERN.test(message) || (message.length > 240 && permittedTools.length > 0)) return 'multi_step'
  if (permittedTools.length > 0) {
    const terms = new Set(tokens(message))
    const matches = permittedTools.some((tool) => {
      const haystack = tokens(toolText(tool))
      return haystack.some((term) => terms.has(term))
    })
    if (matches) return 'tool_execution'
  }
  return 'answer'
}

export function selectToolsForRequest(
  message: string,
  permittedTools: readonly ToolDescriptor[],
  maxTools = 3,
): readonly ToolDescriptor[] {
  if (permittedTools.length === 0) return []
  const limit = Number.isFinite(maxTools) ? Math.max(0, Math.floor(maxTools)) : 3
  if (limit === 0) return []
  const seen = new Set<string>()
  const uniqueTools: ToolDescriptor[] = []
  for (const tool of permittedTools) {
    if (tool.toolId.trim().length === 0 || seen.has(tool.toolId)) continue
    seen.add(tool.toolId)
    uniqueTools.push(tool)
  }
  if (uniqueTools.length === 0) return []
  const terms = new Set(tokens(message))
  const scored = uniqueTools.map((tool, index) => {
    const toolTerms = new Set(tokens(toolText(tool)))
    let score = 0
    for (const term of terms) if (toolTerms.has(term)) score += 1
    return { tool, score, index }
  })
  const matched = scored
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
  if (matched.length > 0) return matched.slice(0, limit).map((entry) => entry.tool)
  return uniqueTools.slice(0, Math.min(limit, uniqueTools.length))
}

export function decomposeTask(message: string, permittedTools: readonly ToolDescriptor[]): TaskPlanAnalysis {
  const goal = message.trim()
  const intent = analyzeIntent(goal, permittedTools)
  const selectedTools = intent === 'delegation' || intent === 'answer' ? [] : selectToolsForRequest(goal, permittedTools)
  const requiredCapabilities = Array.from(
    new Set(
      selectedTools.flatMap((tool) => {
        const metadata = tool.capabilityMetadata
        if (metadata === undefined) return []
        const declared = metadata['capabilities'] ?? metadata['capability']
        if (Array.isArray(declared)) return declared.filter((value): value is string => typeof value === 'string')
        if (typeof declared === 'string') return [declared]
        return []
      }),
    ),
  )
  const steps: PlanStepDraft[] = []
  for (const tool of selectedTools) {
    steps.push({
      title: `Run ${tool.name}`,
      description: `Invoke permitted tool "${tool.toolId}" for the request using its declared capability.`,
      ...(requiredCapabilities.length > 0 && { capability: requiredCapabilities[0] as string }),
      toolId: tool.toolId,
    })
  }
  if (intent === 'delegation') {
    steps.push({
      title: 'Delegate subtask to a Nora sub-agent',
      description: 'Route the delegated work to an owner-scoped sub-agent under NoraEngine control.',
      capability: 'delegation',
    })
  }
  steps.push({
    title: 'Synthesize final answer',
    description: 'Evaluate gathered outputs, record a decision and produce the final response.',
    capability: 'reasoning',
    maxAttempts: 1,
  })
  return {
    intent,
    goal,
    summary: `${intent}: ${steps.length} step(s)`,
    selectedTools,
    steps,
    requiredCapabilities,
  }
}
