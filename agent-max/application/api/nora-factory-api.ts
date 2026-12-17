/**
 * Nora Factory application API (AMX-Nora Final Integration). Owner-scoped,
 * typed boundary between any host (HTTP route, CLI) and NoraFactoryService.
 * Owners always come from the authenticated context, never from the request
 * body; reads and writes are owner-scoped inside the service and store.
 */

import { NoraError, validationError } from '../../domain/errors.js'
import type { FactoryExecutionId, OwnerId } from '../../domain/identifiers.js'
import { isIdOfKind } from '../../domain/identifiers.js'
import type { FactoryRequest } from '../../domain/factory/factory.js'
import type { NoraFactoryService } from '../factory/factory-service.js'
import { matchNoraRoute, type NoraRouteDefinition } from './nora-execution-api.js'

export interface NoraFactoryRoutes {
  readonly method: 'GET' | 'POST'
  readonly path: string
  readonly body?: unknown
  readonly query?: Record<string, string>
}

export interface NoraFactoryApiContext {
  readonly ownerId: OwnerId
}

export interface NoraFactoryApiDeps {
  readonly factory: NoraFactoryService
}

const REQUEST_KEYS = new Set([
  'prompt',
  'mode',
  'idempotencyKey',
  'explicitRoles',
  'deliverables',
  'constraints',
  'targetBotIds',
])

export class NoraFactoryApi {
  private readonly factory: NoraFactoryService
  private readonly routes: readonly NoraRouteDefinition[] = [
    {
      method: 'POST',
      pattern: '/requests',
      handler: async ({ ownerId, body }) => {
        assertOnlyKeys(body, REQUEST_KEYS, 'factory request')
        const request = { ...body, ownerId } as unknown as FactoryRequest
        const snapshot = await this.factory.plan(request)
        return { status: snapshot.replayed ? 200 : 201, result: snapshot }
      },
    },
    {
      method: 'GET',
      pattern: '/executions',
      handler: async ({ ownerId, query }) => {
        const limit = parseLimit(query?.['limit'])
        const executions = await this.factory.list(ownerId, limit)
        return { status: 200, result: { executions } }
      },
    },
    {
      method: 'GET',
      pattern: '/executions/:executionId',
      handler: async ({ ownerId, params }) => {
        const executionId = this.executionId(params['executionId'])
        const snapshot = await this.factory.get(ownerId, executionId)
        return { status: 200, result: snapshot }
      },
    },
    {
      method: 'GET',
      pattern: '/executions/:executionId/status',
      handler: async ({ ownerId, params }) => {
        const executionId = this.executionId(params['executionId'])
        const snapshot = await this.factory.get(ownerId, executionId)
        return {
          status: 200,
          result: {
            factoryExecutionId: snapshot.execution.factoryExecutionId,
            status: snapshot.execution.status,
            planId: snapshot.plan?.planId ?? null,
            error: snapshot.execution.error ?? null,
            artifacts: snapshot.artifacts.length,
            failures: snapshot.failures,
            updatedAt: snapshot.execution.updatedAt,
          },
        }
      },
    },
    {
      method: 'GET',
      pattern: '/executions/:executionId/specification',
      handler: async ({ ownerId, params }) => {
        const executionId = this.executionId(params['executionId'])
        const snapshot = await this.factory.get(ownerId, executionId)
        return {
          status: 200,
          result: {
            factoryExecutionId: snapshot.execution.factoryExecutionId,
            status: snapshot.execution.status,
            specification: snapshot.plan?.specification ?? null,
            plan: snapshot.plan
              ? {
                  planId: snapshot.plan.planId,
                  version: snapshot.plan.version,
                  status: snapshot.plan.status,
                  team: snapshot.plan.team,
                  blueprints: snapshot.plan.blueprints,
                }
              : null,
          },
        }
      },
    },
    {
      method: 'POST',
      pattern: '/executions/:executionId/validate',
      handler: async ({ ownerId, params, body }) => {
        assertOnlyKeys(body, new Set(), 'factory validate')
        const executionId = this.executionId(params['executionId'])
        const result = await this.factory.validateExecution(ownerId, executionId)
        return { status: 200, result }
      },
    },
    {
      method: 'POST',
      pattern: '/executions/:executionId/apply',
      handler: async ({ ownerId, params, body }) => {
        assertOnlyKeys(body, new Set(), 'factory apply')
        const executionId = this.executionId(params['executionId'])
        const result = await this.factory.apply(ownerId, executionId)
        return { status: 200, result }
      },
    },
    {
      method: 'POST',
      pattern: '/executions/:executionId/recover',
      handler: async ({ ownerId, params, body }) => {
        assertOnlyKeys(body, new Set(), 'factory recover')
        const executionId = this.executionId(params['executionId'])
        const result = await this.factory.recover(ownerId, executionId)
        return { status: 200, result }
      },
    },
    {
      method: 'GET',
      pattern: '/executions/:executionId/capabilities',
      handler: async ({ ownerId, params }) => {
        const executionId = this.executionId(params['executionId'])
        const audit = await this.factory.listCapabilityAudit(ownerId, executionId)
        return {
          status: 200,
          result: {
            factoryExecutionId: executionId,
            audit,
            assignments: audit.filter((record) => record.assigned),
            permissionGrants: audit
              .filter((record) => record.capabilityKind === 'tool')
              .map((record) => ({
                roleKey: record.roleKey,
                toolId: record.capabilityRef,
                granted: record.permissionGranted === true,
                policyId: record.policyId,
                policySource: record.policySource,
                requestSource: record.requestSource,
                decision: record.decision,
                reason: record.reason,
              })),
          },
        }
      },
    },
  ]

  constructor(deps: NoraFactoryApiDeps) {
    this.factory = deps.factory
  }

  private executionId(value: string | undefined): FactoryExecutionId {
    if (value === undefined || !isIdOfKind(value, 'factory_execution')) {
      throw validationError(`executionId: "${String(value).slice(0, 24)}" is not a valid factory execution id`)
    }
    return value as FactoryExecutionId
  }

  async handle(
    routes: NoraFactoryRoutes,
    context: NoraFactoryApiContext,
  ): Promise<{ status: number; result: unknown }> {
    if (context === null || typeof context !== 'object' || !isIdOfKind(context.ownerId, 'owner')) {
      throw validationError('authenticated owner context is required')
    }
    const body = routes.body === undefined ? {} : bodyAsObject(routes.body)
    assertNoOwnerFields(body)
    const matched = matchNoraRoute(this.routes, routes.method, routes.path)
    if (matched === null) {
      throw new NoraError({
        category: 'validation',
        message: `unsupported factory operation: ${routes.method} ${routes.path}`,
      })
    }
    return matched.route.handler({
      params: matched.params,
      query: routes.query ?? {},
      body,
      ownerId: context.ownerId,
    })
  }
}

function bodyAsObject(body: unknown): Record<string, unknown> {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw validationError('body: must be a JSON object')
  }
  return body as Record<string, unknown>
}

function assertOnlyKeys(body: Record<string, unknown>, allowed: ReadonlySet<string>, label: string): void {
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) throw validationError(`${label}: unknown field "${key}"`)
  }
}

function assertNoOwnerFields(value: unknown, path = 'body'): void {
  if (value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoOwnerFields(item, `${path}[${index}]`))
    return
  }
  for (const [key, nested] of Object.entries(value)) {
    const normalized = key.toLowerCase().replace(/[_-]/g, '')
    if (normalized === 'owner' || normalized === 'ownerid') {
      throw validationError(`${path}.${key}: owner identity must come from the authenticated context`)
    }
    assertNoOwnerFields(nested, `${path}.${key}`)
  }
}

function parseLimit(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw validationError('limit: must be an integer between 1 and 100')
  }
  return parsed
}
