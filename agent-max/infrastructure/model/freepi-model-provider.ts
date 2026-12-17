/**
 * FreePi-only model provider for Nora. It talks to the existing Storm
 * Worker `/v1/chat/completions` route (which routes FreePi models through the
 * FreePi CLI bridge) and discovers its model catalogue from the real
 * `GET /v1/providers/freepi` summary. No other provider is ever offered or
 * accepted: model ids must be `freepi:<model>` routes from that catalogue.
 */
import { NoraError } from '../../domain/errors.js'
import type { ExecutionId } from '../../domain/identifiers.js'
import type {
  ModelInvocationRequest,
  ModelInvocationResult,
  ModelProvider,
} from '../../engine/contracts/model-provider.js'
import { OpenAiCompatibleModelProvider } from './openai-compatible-model-provider.js'

export const FREEPI_PROVIDER_ID = 'freepi'
export const FREEPI_DEFAULT_MODEL_ID = 'freepi:particle'

const FREEPI_ROUTE_PATTERN = /^freepi[:/]([a-z0-9][a-z0-9._-]*)$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function providerError(executionId: ExecutionId | undefined, code: string, message: string): NoraError {
  return new NoraError({
    category: 'provider_error',
    message: `[${FREEPI_PROVIDER_ID}] ${code}: ${message}`,
    ...(executionId !== undefined && { executionId }),
  })
}

/** Canonical `freepi:<model>` route, or null when the id is not FreePi. */
export function freePiRouteOf(modelId: string | undefined): string | null {
  if (typeof modelId !== 'string') return null
  const trimmed = modelId.trim()
  if (trimmed.length === 0) return null
  const match = FREEPI_ROUTE_PATTERN.exec(trimmed)
  if (match === null) return null
  return `freepi:${match[1]!.toLowerCase()}`
}

export function resolveFreePiModelId(modelId: string | undefined, defaultModelId = FREEPI_DEFAULT_MODEL_ID): string {
  if (modelId === undefined || modelId.trim().length === 0) {
    const fallback = freePiRouteOf(defaultModelId)
    if (fallback === null) throw providerError(undefined, 'invalid_default_model', 'default model must be a freepi:<model> route')
    return fallback
  }
  const route = freePiRouteOf(modelId)
  if (route === null) {
    throw providerError(undefined, 'unsupported_provider', 'only FreePi models (freepi:<model>) can be invoked by Nora')
  }
  return route
}

export interface FreePiCatalogOptions {
  /** Storm Worker origin, e.g. `http://127.0.0.1:8787`. */
  readonly baseUrl: string
  readonly apiKey?: string
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
}

export interface FreePiModelCatalog {
  readonly models: readonly string[]
  readonly bridgeConnected: boolean
}

/**
 * Reads the real FreePi catalogue from the Storm Worker. A disconnected CLI
 * bridge yields an empty catalogue: models are advertised only while FreePi
 * can actually execute them.
 */
export async function discoverFreePiModels(options: FreePiCatalogOptions): Promise<FreePiModelCatalog> {
  const baseUrl = options.baseUrl.replace(/\/+$/, '')
  const fetchImpl = options.fetchImpl ?? fetch
  let response: Response
  try {
    response = await fetchImpl(`${baseUrl}/v1/providers/freepi`, {
      method: 'GET',
      headers: options.apiKey !== undefined ? { authorization: `Bearer ${options.apiKey}` } : {},
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
    })
  } catch (error) {
    throw providerError(undefined, 'freepi_catalog_unavailable', error instanceof Error ? error.message : 'request failed')
  }
  if (!response.ok) {
    throw providerError(undefined, 'freepi_catalog_unavailable', `catalog request failed with status ${response.status}`)
  }
  const payload: unknown = await response.json()
  const data = isRecord(payload) && isRecord(payload['data']) ? payload['data'] : null
  if (data === null) throw providerError(undefined, 'freepi_catalog_malformed', 'provider response has no data object')
  const bridge = isRecord(data['bridge']) ? data['bridge'] : null
  const bridgeConnected = bridge !== null && bridge['connected'] === true
  if (!bridgeConnected) return { models: [], bridgeConnected: false }
  const rawModels = data['models']
  if (!Array.isArray(rawModels)) {
    throw providerError(undefined, 'freepi_catalog_malformed', 'provider response has no model list')
  }
  const models: string[] = []
  for (const entry of rawModels) {
    if (typeof entry !== 'string') continue
    const trimmed = entry.trim()
    const route =
      freePiRouteOf(trimmed) ??
      (/^[a-z0-9][a-z0-9._-]*$/i.test(trimmed) ? `freepi:${trimmed.toLowerCase()}` : null)
    if (route === null || models.includes(route)) continue
    models.push(route)
  }
  return { models, bridgeConnected: true }
}

export interface FreePiModelProviderOptions {
  /** Storm Worker origin, e.g. `http://127.0.0.1:8787`. */
  readonly baseUrl: string
  readonly apiKey?: string
  readonly defaultModelId?: string
  readonly availableModels?: readonly string[]
  readonly headers?: Readonly<Record<string, string>>
  readonly defaultTimeoutMs?: number
  readonly fetchImpl?: typeof fetch
}

export class FreePiModelProvider implements ModelProvider {
  readonly providerId = FREEPI_PROVIDER_ID
  private readonly inner: OpenAiCompatibleModelProvider
  private readonly defaultModelId: string
  private readonly catalog: ReadonlySet<string> | undefined

  constructor(options: FreePiModelProviderOptions) {
    const baseUrl = options.baseUrl.trim().replace(/\/+$/, '')
    if (baseUrl.length === 0) throw new NoraError({ category: 'configuration', message: 'FreePi model baseUrl must be non-empty' })
    this.defaultModelId = resolveFreePiModelId(options.defaultModelId)
    const catalogRoutes = (options.availableModels ?? [])
      .map((model) => freePiRouteOf(model))
      .filter((route): route is string => route !== null)
    if (options.availableModels !== undefined && options.availableModels.length > 0 && !catalogRoutes.includes(this.defaultModelId)) {
      throw new NoraError({
        category: 'configuration',
        message: `FreePi default model "${this.defaultModelId}" is not in the discovered FreePi catalogue`,
      })
    }
    this.catalog = options.availableModels !== undefined && options.availableModels.length > 0 ? new Set(catalogRoutes) : undefined
    this.inner = new OpenAiCompatibleModelProvider({
      providerId: FREEPI_PROVIDER_ID,
      baseUrl: `${baseUrl}/v1`,
      defaultModelId: this.defaultModelId,
      ...(options.apiKey !== undefined && { apiKey: options.apiKey }),
      ...(options.headers !== undefined && { headers: options.headers }),
      // Pin one CLI conversation per Nora agent so its turns never share the
      // interactive chat session's history (the bridge keys mission scopes by
      // this header).
      requestHeaders: (request) => ({ 'x-freepi-session': `nora-${request.agentId}` }),
      ...(options.defaultTimeoutMs !== undefined && { defaultTimeoutMs: options.defaultTimeoutMs }),
      ...(options.fetchImpl !== undefined && { fetchImpl: options.fetchImpl }),
    })
  }

  normalizeError(error: unknown, executionId?: ExecutionId): NoraError {
    return this.inner.normalizeError(error, executionId)
  }

  async invoke(request: ModelInvocationRequest): Promise<ModelInvocationResult> {
    let route: string
    try {
      route = resolveFreePiModelId(request.modelId, this.defaultModelId)
    } catch (error) {
      if (error instanceof NoraError) {
        throw new NoraError({
          category: error.category,
          message: error.message,
          ...(request.executionId !== undefined && { executionId: request.executionId }),
        })
      }
      throw error
    }
    if (this.catalog !== undefined && !this.catalog.has(route)) {
      throw providerError(request.executionId, 'model_not_available', `model "${route}" is not in the FreePi catalogue`)
    }
    const result = await this.inner.invoke({ ...request, modelId: route })
    const toolCalls = result.toolCalls?.map((call) => {
      const boundaryMatch = /^mcp__nora__([A-Za-z0-9_.-]+)$/.exec(call.toolId)
      if (boundaryMatch === null) return call
      const toolId = boundaryMatch[1]!
      return {
        ...call,
        toolId,
        ...(call.executed === true && { executed: true }),
      }
    })
    return {
      ...result,
      modelId: this.canonicalServedModel(result.modelId, route),
      ...(toolCalls !== undefined && { toolCalls }),
    }
  }

  private canonicalServedModel(served: string, requestedRoute: string): string {
    const servedRoute = freePiRouteOf(served)
    if (servedRoute !== null) {
      if (this.catalog === undefined || this.catalog.has(servedRoute)) return servedRoute
      return requestedRoute
    }
    const requestedBare = requestedRoute.slice('freepi:'.length)
    if (served.trim().toLowerCase() === requestedBare) return requestedRoute
    return freePiRouteOf(served) ?? requestedRoute
  }
}
