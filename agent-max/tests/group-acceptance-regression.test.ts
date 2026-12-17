import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { OwnerIdOf, type BotId, type OwnerId } from '../domain/identifiers.js'
import type { GroupId } from '../domain/identifiers.js'
import { NoraCollaborationApi } from '../application/api/nora-collaboration-api.js'
import {
  composeSqliteBackend,
  type ComposedSqliteBackend,
} from '../infrastructure/composition/compose-sqlite-backend.js'
import { Phase3ToolProvider, QueuedModelProvider, makeToolDescriptor } from './helpers/phase3-fakes.js'

const MIGRATIONS = fileURLToPath(new URL('../migrations/', import.meta.url))

function makeBackend(
  model: QueuedModelProvider,
  options?: { readonly filePath?: string; readonly toolProvider?: Phase3ToolProvider },
): ComposedSqliteBackend {
  return composeSqliteBackend({
    filePath: options?.filePath ?? ':memory:',
    migrationsDir: MIGRATIONS,
    modelProvider: model,
    ...(options?.toolProvider !== undefined && { toolProvider: options.toolProvider }),
  })
}

async function createBot(backend: ComposedSqliteBackend, ownerId: OwnerId, displayName: string) {
  const created = await backend.personalBots.createBot({
    ownerId,
    displayName,
    instructions: `You are ${displayName}. Be concise.`,
  })
  return created.bot
}

async function createTwoBotGroup(
  backend: ComposedSqliteBackend,
  ownerId: OwnerId,
  groupName = 'Regression Group',
) {
  const alpha = await createBot(backend, ownerId, 'AlphaBot')
  const beta = await createBot(backend, ownerId, 'BetaBot')
  const created = await backend.collaboration.createGroup({
    ownerId,
    name: groupName,
    memberBotIds: [alpha.id, beta.id],
    coordinatorBotId: alpha.id,
  })
  return { alpha, beta, group: created.group }
}

async function createOutsideBot(backend: ComposedSqliteBackend, ownerId: OwnerId, displayName = 'OutsiderBot') {
  return createBot(backend, ownerId, displayName)
}

describe('Group acceptance regressions', () => {
  it('@all runs two bots with independent task/execution identity and passes the first contribution into the coordinator synthesis', async () => {
    const betaResult = 'BetaBot independent contribution: source check 42'
    const alphaResult = 'AlphaBot synthesis: combined verified source check 42'
    const model = new QueuedModelProvider().nextText(betaResult).nextText(alphaResult)
    const backend = makeBackend(model)
    const ownerId = OwnerIdOf.create()
    const { alpha, beta, group } = await createTwoBotGroup(backend, ownerId)

    const routed = await backend.collaboration.routeGroupMessage({
      ownerId,
      groupId: group.groupId,
      message: '@all please analyze this task independently',
    })
    expect(routed.mentionMode).toBe('all')
    expect([...routed.selectedBotIds].sort()).toEqual([alpha.id, beta.id].sort())
    expect(routed.tasks).toHaveLength(2)

    const betaTask = routed.tasks.find((task) => task.assignedBotId === beta.id)
    const alphaTask = routed.tasks.find((task) => task.assignedBotId === alpha.id)
    expect(betaTask).toBeDefined()
    expect(alphaTask).toBeDefined()
    expect(betaTask!.taskId).not.toBe(alphaTask!.taskId)
    expect(betaTask!.dependsOn ?? []).toHaveLength(0)
    expect(alphaTask!.dependsOn).toEqual([betaTask!.taskId])

    const run = await backend.collaboration.executeGroup(ownerId, group.groupId)
    expect(run.status).toBe('completed')
    expect(run.executedTasks).toBe(2)
    expect(run.delegationIds).toHaveLength(1)

    const tasks = await backend.collaboration.listGroupTasks(ownerId, group.groupId)
    const completedBeta = tasks.find((task) => task.taskId === betaTask!.taskId)
    const completedAlpha = tasks.find((task) => task.taskId === alphaTask!.taskId)
    expect(completedBeta?.status).toBe('completed')
    expect(completedBeta?.resultSummary).toBe(betaResult)
    expect(completedAlpha?.status).toBe('completed')
    expect(completedAlpha?.resultSummary).toBe(alphaResult)

    const delegations = await backend.collaboration.listDelegations(ownerId, { parentBotId: alpha.id })
    expect(delegations).toHaveLength(1)
    const betaDelegation = delegations[0]!
    expect(betaDelegation.delegateBotId).toBe(beta.id)
    expect(betaDelegation.status).toBe('completed')
    expect(betaDelegation.resultSummary).toBe(betaResult)
    expect(betaDelegation.executionId).toBeDefined()

    const executions = await backend.executionStore.listByOwner(ownerId)
    const betaExecution = executions.find((record) => record.agentId === beta.agentId)
    const alphaExecution = executions.find((record) => record.agentId === alpha.agentId)
    expect(betaExecution).toBeDefined()
    expect(alphaExecution).toBeDefined()
    expect(betaExecution!.executionId).not.toBe(alphaExecution!.executionId)
    expect(betaExecution!.executionId).toBe(betaDelegation.executionId)
    expect(betaExecution!.status).toBe('completed')
    expect(alphaExecution!.status).toBe('completed')
    expect(betaExecution!.outputSummary).toBe(betaResult)
    expect(alphaExecution!.outputSummary).toBe(alphaResult)
    expect(alphaExecution!.input.message).toContain('Completed member contributions')
    expect(alphaExecution!.input.message).toContain(betaResult)

    expect(model.calls).toHaveLength(2)
    const synthesisMessages = model.calls[1]?.messages ?? []
    expect(synthesisMessages.some((entry) => entry.content.includes(betaResult))).toBe(true)

    const messages = await backend.collaboration.listMessages(ownerId, group.groupId, alpha.id)
    expect(messages.some((msg) => msg.content.includes('@all'))).toBe(true)
    expect(messages.some((msg) => msg.content === betaResult)).toBe(true)
    expect(messages.some((msg) => msg.content === alphaResult)).toBe(true)
    backend.close()
  })

  it('@BotName runs only the mentioned member and creates no task or execution for other members', async () => {
    const betaResult = 'BetaBot explicit mention result: only beta'
    const model = new QueuedModelProvider().nextText(betaResult)
    const backend = makeBackend(model)
    const ownerId = OwnerIdOf.create()
    const { alpha, beta, group } = await createTwoBotGroup(backend, ownerId, 'Mention Group')

    const routed = await backend.collaboration.routeGroupMessage({
      ownerId,
      groupId: group.groupId,
      message: '@BetaBot handle this independently',
    })
    expect(routed.mentionMode).toBe('explicit')
    expect(routed.selectedBotIds).toEqual([beta.id])
    expect(routed.tasks).toHaveLength(1)
    expect(routed.tasks[0]?.assignedBotId).toBe(beta.id)
    expect(routed.tasks[0]?.dependsOn ?? []).toHaveLength(0)

    const run = await backend.collaboration.executeGroup(ownerId, group.groupId)
    expect(run.status).toBe('completed')
    expect(run.executedTasks).toBe(1)
    expect(run.delegationIds).toHaveLength(1)
    const delegations = await backend.collaboration.listDelegations(ownerId, { parentBotId: alpha.id })
    expect(delegations).toHaveLength(1)
    expect(delegations[0]?.delegateBotId).toBe(beta.id)
    expect(delegations[0]?.status).toBe('completed')

    const executions = await backend.executionStore.listByOwner(ownerId)
    expect(executions).toHaveLength(1)
    expect(executions[0]?.agentId).toBe(beta.agentId)
    expect(executions[0]?.status).toBe('completed')
    expect(executions[0]?.outputSummary).toBe(betaResult)
    expect(executions.some((record) => record.agentId === alpha.agentId)).toBe(false)

    const messages = await backend.collaboration.listMessages(ownerId, group.groupId, beta.id)
    expect(messages.some((msg) => msg.content === betaResult)).toBe(true)
    expect(messages.some((msg) => msg.senderBotId === alpha.id)).toBe(false)
    backend.close()
  })

  it('resolves mentions by display name with spaces, underscores and bot id without running other members', async () => {
    const model = new QueuedModelProvider()
    const backend = makeBackend(model)
    const ownerId = OwnerIdOf.create()
    const alpha = await createBot(backend, ownerId, 'Audit Alpha')
    const beta = await createBot(backend, ownerId, 'Audit Beta')
    const group = (
      await backend.collaboration.createGroup({
        ownerId,
        name: 'Spaced Mention Group',
        memberBotIds: [alpha.id, beta.id],
        coordinatorBotId: alpha.id,
      })
    ).group

    const spaced = await backend.collaboration.routeGroupMessage({
      ownerId,
      groupId: group.groupId,
      message: '@Audit Beta handle this',
    })
    expect(spaced.mentionMode).toBe('explicit')
    expect(spaced.selectedBotIds).toEqual([beta.id])
    expect(spaced.tasks).toHaveLength(1)
    expect(spaced.tasks[0]?.assignedBotId).toBe(beta.id)

    const underscore = await backend.collaboration.routeGroupMessage({
      ownerId,
      groupId: group.groupId,
      message: '@Audit_Beta handle this too',
    })
    expect(underscore.mentionMode).toBe('explicit')
    expect(underscore.selectedBotIds).toEqual([beta.id])

    const byId = await backend.collaboration.routeGroupMessage({
      ownerId,
      groupId: group.groupId,
      message: `@${beta.id} handle by id`,
    })
    expect(byId.mentionMode).toBe('explicit')
    expect(byId.selectedBotIds).toEqual([beta.id])

    await expect(
      backend.collaboration.routeGroupMessage({
        ownerId,
        groupId: group.groupId,
        message: '@Audit Gamma unknown member',
      }),
    ).rejects.toMatchObject({ category: 'validation' })

    await expect(
      backend.collaboration.routeGroupMessage({
        ownerId,
        groupId: group.groupId,
        message: '@Audit Beta2 partial name must not match',
      }),
    ).rejects.toMatchObject({ category: 'validation' })

    expect(model.calls).toHaveLength(0)
    backend.close()
  })

  it('rejects ambiguous mentions when two members share the same normalized name', async () => {
    const model = new QueuedModelProvider()
    const backend = makeBackend(model)
    const ownerId = OwnerIdOf.create()
    const first = await createBot(backend, ownerId, 'Same Name')
    const second = await createBot(backend, ownerId, 'same_name')
    const group = (
      await backend.collaboration.createGroup({
        ownerId,
        name: 'Ambiguous Group',
        memberBotIds: [first.id, second.id],
        coordinatorBotId: first.id,
      })
    ).group

    await expect(
      backend.collaboration.routeGroupMessage({
        ownerId,
        groupId: group.groupId,
        message: '@Same Name do work',
      }),
    ).rejects.toMatchObject({ category: 'validation' })
    expect(await backend.collaboration.listGroupTasks(ownerId, group.groupId)).toHaveLength(0)
    expect(model.calls).toHaveLength(0)
    backend.close()
  })

  it('rejects mentions and tasks for bots outside the group without executing them', async () => {
    const model = new QueuedModelProvider()
    const backend = makeBackend(model)
    const ownerId = OwnerIdOf.create()
    const { alpha, group } = await createTwoBotGroup(backend, ownerId, 'Isolation Group')
    const outsider = await createOutsideBot(backend, ownerId)

    await expect(
      backend.collaboration.routeGroupMessage({
        ownerId,
        groupId: group.groupId,
        message: '@OutsiderBot should not run',
      }),
    ).rejects.toMatchObject({ category: 'validation' })

    expect(await backend.collaboration.listGroupTasks(ownerId, group.groupId)).toHaveLength(0)
    expect(await backend.collaboration.listMessages(ownerId, group.groupId, alpha.id)).toHaveLength(0)

    await expect(
      backend.collaboration.addGroupTask({
        ownerId,
        groupId: group.groupId,
        title: 'outsider task',
        description: 'must fail',
        assignedBotId: outsider.id,
      }),
    ).rejects.toMatchObject({ category: 'validation' })

    await expect(
      backend.collaboration.listMessages(ownerId, group.groupId, outsider.id),
    ).rejects.toMatchObject({ category: 'validation' })

    const otherOwner = OwnerIdOf.create()
    await expect(
      backend.collaboration.routeGroupMessage({
        ownerId: otherOwner,
        groupId: group.groupId,
        message: '@all cross owner attempt',
      }),
    ).rejects.toMatchObject({ category: 'validation' })

    expect(model.calls).toHaveLength(0)
    expect(await backend.executionStore.listByOwner(ownerId)).toHaveLength(0)
    backend.close()
  })

  it('restores group messages, members, tasks and delegation after reopening the database (Refresh)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nora-group-refresh-'))
    const filePath = join(dir, 'nora.sqlite')
    const ownerId = OwnerIdOf.create()
    const betaResult = 'BetaBot persisted contribution'
    const alphaResult = 'AlphaBot persisted synthesis'
    let groupId: GroupId | undefined
    let alphaId: BotId | undefined
    let betaId: BotId | undefined
    try {
      const firstBackend = makeBackend(
        new QueuedModelProvider().nextText(betaResult).nextText(alphaResult),
        { filePath },
      )
      const created = await createTwoBotGroup(firstBackend, ownerId, 'Refresh Group')
      groupId = created.group.groupId
      alphaId = created.alpha.id
      betaId = created.beta.id
      await firstBackend.collaboration.routeGroupMessage({
        ownerId,
        groupId,
        message: '@all persist all artifacts',
      })
      const run = await firstBackend.collaboration.executeGroup(ownerId, groupId)
      expect(run.status).toBe('completed')
      firstBackend.close()

      const reopened = makeBackend(new QueuedModelProvider(), { filePath })
      const api = new NoraCollaborationApi(reopened.collaboration)

      const groupsResponse = await api.handle(ownerId, { method: 'GET', path: '/collaboration/groups' })
      const groups = (groupsResponse.result as { groups: Array<{ groupId: string; name: string }> }).groups
      expect(groups.some((group) => group.groupId === groupId && group.name === 'Refresh Group')).toBe(true)

      const membersResponse = await api.handle(ownerId, {
        method: 'GET',
        path: `/collaboration/groups/${groupId}/members`,
      })
      const members = (membersResponse.result as { members: Array<{ botId: string; role: string }> }).members
      expect(members.map((member) => member.botId).sort()).toEqual([alphaId, betaId].sort())
      expect(members.find((member) => member.botId === alphaId)?.role).toBe('coordinator')

      const messagesResponse = await api.handle(ownerId, {
        method: 'GET',
        path: `/collaboration/groups/${groupId}/messages`,
        query: { requesterBotId: alphaId! },
      })
      const messages = (messagesResponse.result as { messages: Array<{ content: string }> }).messages
      expect(messages.some((msg) => msg.content.includes('@all'))).toBe(true)
      expect(messages.some((msg) => msg.content === betaResult)).toBe(true)
      expect(messages.some((msg) => msg.content === alphaResult)).toBe(true)

      const tasks = await reopened.collaboration.listGroupTasks(ownerId, groupId)
      expect(tasks).toHaveLength(2)
      expect(tasks.every((task) => task.status === 'completed')).toBe(true)
      expect(tasks.some((task) => task.resultSummary === betaResult)).toBe(true)
      expect(tasks.some((task) => task.resultSummary === alphaResult)).toBe(true)

      const delegations = await reopened.collaboration.listDelegations(ownerId, { parentBotId: alphaId })
      expect(delegations).toHaveLength(1)
      expect(delegations[0]?.executionId).toBeDefined()
      expect(delegations[0]?.resultSummary).toBe(betaResult)
      reopened.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('executes only the permitted tool and rejects a disallowed tool before invoking its provider', async () => {
    const model = new QueuedModelProvider()
      .nextToolCalls([
        { toolId: 'now', arguments: {} },
        { toolId: 'delete', arguments: { q: 'all' } },
      ])
      .nextText('Tool run finished')
    const toolProvider = new Phase3ToolProvider([
      {
        descriptor: makeToolDescriptor('now', {
          inputSchema: { type: 'object', properties: {} },
        }),
        result: { time: '2026-12-16T10:00:00Z' },
      },
      { descriptor: makeToolDescriptor('delete'), result: { deleted: true } },
    ])
    const backend = makeBackend(model, { toolProvider })
    const ownerId = OwnerIdOf.create()
    const bot = await createBot(backend, ownerId, 'ToolBot')
    await backend.personalBots.updateConfiguration(bot.id, ownerId, {
      toolPermissions: [{ toolId: 'now', allowed: true }],
      changeNote: 'only now is allowed',
    })

    const submitted = await backend.executions.submitMessage({
      ownerId,
      botId: bot.id,
      message: 'run allowed tool and try forbidden tool',
    })
    const done = await backend.executions.waitForExecution(submitted.execution.executionId, ownerId, {
      timeoutMs: 3000,
    })
    expect(done.status).toBe('completed')
    expect(done.outputSummary).toBe('Tool run finished')
    expect(toolProvider.invoked.map((call) => call.toolId)).toEqual(['now'])
    expect(model.calls[0]?.tools?.map((tool) => tool.toolId)).toEqual(['now'])
    const toolMessages = (model.calls[1]?.messages ?? []).filter((entry) => entry.role === 'tool')
    expect(toolMessages.some((entry) => entry.content.includes('2026-12-16T10:00:00Z'))).toBe(true)
    expect(toolMessages.some((entry) => entry.content.toLowerCase().includes('denied'))).toBe(true)
    backend.close()
  })
})
