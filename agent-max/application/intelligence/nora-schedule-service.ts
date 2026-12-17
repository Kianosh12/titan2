/**
 * NoraScheduleService (Phase 6): owner-scoped recurring task schedules.
 * Each due slot is claimed exactly once by a unique schedule-run record
 * (owner, schedule, scheduledFor), so repeated or concurrent ticks never
 * launch duplicate executions for the same slot.
 */

import { randomUUID } from 'node:crypto'
import type { BotId, ExecutionId, OwnerId, ScheduleId } from '../../domain/identifiers.js'
import { ScheduleIdOf } from '../../domain/identifiers.js'
import { NoraError, resourceNotFoundError, validationError } from '../../domain/errors.js'
import { assertBotSelectable } from '../../domain/bots/personal-bot.js'
import {
  createSchedule,
  isScheduleDue,
  recordScheduleRun,
  setScheduleStatus,
  type ScheduleRecord,
  type ScheduleRunRecord,
} from '../../domain/memory/persistent-intelligence.js'
import type { PersistentIntelligenceStore } from '../../engine/contracts/persistent-intelligence-store.js'
import type { NoraExecutionService } from '../execution/nora-execution-service.js'
import type { PersonalBotService } from '../bots/personal-bot-service.js'

export interface NoraScheduleServiceDeps {
  readonly store: PersistentIntelligenceStore
  readonly executions: NoraExecutionService
  readonly personalBots: PersonalBotService
  readonly now?: () => string
  readonly newScheduleId?: () => ScheduleId
  readonly newRunId?: () => string
}

export interface CreateScheduleRequest {
  readonly ownerId: OwnerId
  readonly botId: BotId
  readonly name: string
  readonly task: string
  readonly cadenceMs: number
  readonly startAt?: string
  readonly maxRuns?: number
}

export interface ScheduleTickResult {
  readonly run: ScheduleRunRecord
  readonly executionId?: string
  readonly status: ScheduleRunRecord['status']
}

export interface ScheduleTickOptions {
  readonly now?: string
  readonly waitForCompletion?: boolean
  readonly waitTimeoutMs?: number
}

export class NoraScheduleService {
  private readonly store: PersistentIntelligenceStore
  private readonly executions: NoraExecutionService
  private readonly personalBots: PersonalBotService
  private readonly now: () => string
  private readonly newScheduleId: () => ScheduleId
  private readonly newRunId: () => string
  private inFlightTick: Promise<readonly ScheduleTickResult[]> | null = null

  constructor(deps: NoraScheduleServiceDeps) {
    this.store = deps.store
    this.executions = deps.executions
    this.personalBots = deps.personalBots
    this.now = deps.now ?? (() => new Date().toISOString())
    this.newScheduleId = deps.newScheduleId ?? (() => ScheduleIdOf.create())
    this.newRunId = deps.newRunId ?? (() => `run_${randomUUID()}`)
  }

  async create(request: CreateScheduleRequest): Promise<ScheduleRecord> {
    const owned = await this.personalBots.getBot(request.botId, request.ownerId)
    assertBotSelectable(owned.bot)
    const schedule = createSchedule({
      scheduleId: this.newScheduleId(),
      ownerId: request.ownerId,
      botId: request.botId,
      name: request.name,
      task: request.task,
      cadenceMs: request.cadenceMs,
      ...(request.startAt !== undefined && { startAt: request.startAt }),
      ...(request.maxRuns !== undefined && { maxRuns: request.maxRuns }),
      now: this.now(),
    })
    await this.store.saveSchedule(schedule)
    return schedule
  }

  async get(scheduleId: ScheduleId, ownerId: OwnerId): Promise<ScheduleRecord | null> {
    return this.store.getSchedule(scheduleId, ownerId)
  }

  async list(ownerId: OwnerId): Promise<readonly ScheduleRecord[]> {
    return this.store.listSchedules(ownerId)
  }

  async pause(scheduleId: ScheduleId, ownerId: OwnerId): Promise<ScheduleRecord> {
    const record = await this.requireOwned(scheduleId, ownerId)
    const paused = setScheduleStatus(record, 'paused', this.now())
    const saved = await this.store.updateSchedule(paused, record.updatedAt)
    if (saved === null) throw validationError(`schedule "${scheduleId}" was modified concurrently`)
    return saved
  }

  async resume(scheduleId: ScheduleId, ownerId: OwnerId): Promise<ScheduleRecord> {
    const record = await this.requireOwned(scheduleId, ownerId)
    const resumed = setScheduleStatus(record, 'active', this.now())
    const saved = await this.store.updateSchedule(resumed, record.updatedAt)
    if (saved === null) throw validationError(`schedule "${scheduleId}" was modified concurrently`)
    return saved
  }

  async remove(scheduleId: ScheduleId, ownerId: OwnerId): Promise<void> {
    const removed = await this.store.deleteSchedule(scheduleId, ownerId)
    if (!removed) throw resourceNotFoundError(`schedule "${scheduleId}" does not exist for this owner`)
  }

  async listRuns(ownerId: OwnerId, scheduleId?: ScheduleId): Promise<readonly ScheduleRunRecord[]> {
    return this.store.listScheduleRuns(ownerId, scheduleId)
  }

  /**
   * Runs every due schedule for the owner at `at`. Ticks are serialized in
   * this service instance, and the unique run slot makes concurrent or
   * repeated ticks idempotent even across instances.
   */
  async runDue(ownerId: OwnerId, options: ScheduleTickOptions = {}): Promise<readonly ScheduleTickResult[]> {
    if (this.inFlightTick !== null) await this.inFlightTick.catch(() => undefined)
    const tick = this.performTick(ownerId, options)
    this.inFlightTick = tick
    try {
      return await tick
    } finally {
      if (this.inFlightTick === tick) this.inFlightTick = null
    }
  }

  private async performTick(ownerId: OwnerId, options: ScheduleTickOptions): Promise<readonly ScheduleTickResult[]> {
    const at = options.now ?? this.now()
    const schedules = await this.store.listSchedules(ownerId)
    const results: ScheduleTickResult[] = []
    for (const schedule of schedules) {
      if (!isScheduleDue(schedule, at)) continue
      const scheduledFor = schedule.nextRunAt
      const now = at
      const runId = this.newRunId()
      const claimed = await this.store.saveScheduleRun({
        runId,
        scheduleId: schedule.scheduleId,
        ownerId,
        scheduledFor,
        status: 'started',
        createdAt: now,
      })
      if (!claimed.appended) continue
      const advanced = recordScheduleRun(schedule, now)
      await this.store.updateSchedule(advanced, schedule.updatedAt)
      let submitted: { readonly executionId: ExecutionId } | null = null
      try {
        const submittedResult = await this.executions.submitMessage({
          ownerId,
          botId: schedule.botId,
          message: schedule.task,
          requestId: `schedule:${claimed.run.runId}`,
        })
        submitted = submittedResult.execution
      } catch (error) {
        const message = error instanceof NoraError ? error.message : 'schedule execution could not be started'
        const failedRun: ScheduleRunRecord = { ...claimed.run, status: 'failed', errorMessage: message.slice(0, 500) }
        await this.store.saveScheduleRun(failedRun)
        results.push({ run: failedRun, status: 'failed' })
        continue
      }
      let run: ScheduleRunRecord = { ...claimed.run, executionId: submitted.executionId }
      await this.store.saveScheduleRun(run)
      if (options.waitForCompletion === true) {
        try {
          const record = await this.executions.waitForExecution(submitted.executionId, ownerId, {
            timeoutMs: options.waitTimeoutMs ?? 10_000,
          })
          run =
            record.status === 'completed'
              ? { ...run, status: 'completed' }
              : { ...run, status: 'failed', errorMessage: `execution ended with status ${record.status}` }
        } catch (error) {
          run = {
            ...run,
            status: 'failed',
            errorMessage: (error instanceof Error ? error.message : 'execution did not finish').slice(0, 500),
          }
        }
        await this.store.saveScheduleRun(run)
      }
      results.push({ run, executionId: submitted.executionId, status: run.status })
    }
    return results
  }

  private async requireOwned(scheduleId: ScheduleId, ownerId: OwnerId): Promise<ScheduleRecord> {
    const record = await this.store.getSchedule(scheduleId, ownerId)
    if (record === null) throw resourceNotFoundError(`schedule "${scheduleId}" does not exist for this owner`)
    return record
  }
}
