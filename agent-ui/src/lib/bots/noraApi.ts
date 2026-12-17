/**
 * Browser client for the Nora HTTP host (/v1/nora). Transport only:
 * authentication is a bearer token whose owner context is resolved on the
 * server; the client never sends, chooses or stores an owner id. Every
 * DTO is the real response shape of the Nora application APIs.
 */

export const NORA_API_PREFIX = '/v1/nora'

export type ExecutionStatus =
  | 'created'
  | 'queued'
  | 'initializing'
  | 'running'
  | 'waiting'
  | 'completed'
  | 'failed'
  | 'cancelled'

export interface PersonalBotDto {
  readonly id: string
  readonly displayName: string
  readonly description?: string
  readonly avatar?: string
  readonly status: 'active' | 'archived'
  readonly createdAt: string
  readonly updatedAt: string
  readonly archivedAt?: string
  readonly activeVersion: number
  readonly isDefault: boolean
  readonly agentId: string
  readonly metadata?: Readonly<Record<string, string | number | boolean>>
}

export interface PersonalBotRecordDto {
  readonly bot: PersonalBotDto
  readonly configuration: unknown
}

export interface ConversationDto {
  readonly id: string
  readonly botId: string
  readonly title?: string
  readonly status: 'active' | 'archived'
  readonly createdAt: string
  readonly updatedAt: string
  readonly archivedAt?: string
}

export interface ConversationMessageDto {
  readonly id: string
  readonly conversationId: string
  readonly botId: string
  readonly role: 'user' | 'assistant' | 'tool'
  readonly content: string
  readonly executionId?: string
  readonly sequence: number
  readonly createdAt: string
}

export interface ExecutionDto {
  readonly executionId: string
  readonly agentId?: string
  readonly conversationId?: string
  readonly requestId?: string
  readonly status: ExecutionStatus
  readonly createdAt: string
  readonly updatedAt: string
  readonly failure?: unknown
}

export interface SubmitMessageResultDto {
  readonly conversationId: string
  readonly execution: ExecutionDto
  readonly userMessage: ConversationMessageDto
  readonly replayed: boolean
}

export interface ExecutionResultDto {
  readonly executionId: string
  readonly status: ExecutionStatus
  readonly conversationId?: string
  readonly content: string | null
  readonly failure?: unknown
  readonly createdAt: string
  readonly updatedAt: string
  readonly finishedAt?: string
}

export interface ToolDescriptorDto {
  readonly toolId: string
  readonly description?: string
  readonly requiresApproval?: boolean
}

export interface ModelCatalogDto {
  readonly models: readonly string[]
  readonly state: 'available' | 'unavailable'
  readonly message?: string
}

export const FREEPI_MODEL_PATTERN = /^freepi:[a-z0-9][a-z0-9._-]*$/i

export interface CreateBotRequest {
  readonly displayName: string
  readonly description?: string
  readonly avatar?: string
  readonly instructions?: string
  readonly configuration?: unknown
  readonly metadata?: Readonly<Record<string, string | number | boolean>>
}

export interface NoraApiClientOptions {
  /** Nora host origin; empty means same origin (the proxy authenticates server-side). */
  readonly baseUrl?: string
  readonly fetchImpl?: typeof fetch
  readonly requestTimeoutMs?: number
  readonly pollIntervalMs?: number
  readonly executionTimeoutMs?: number
  readonly sleep?: (ms: number) => Promise<void>
}

export interface NoraApiErrorInit {
  readonly status: number
  readonly code: string
  readonly message: string
  readonly requestId?: string
  readonly category?: string
  readonly retryability?: string
}

export class NoraApiError extends Error {
  readonly status: number
  readonly code: string
  readonly requestId?: string
  readonly category?: string
  readonly retryability?: string

  constructor(init: NoraApiErrorInit) {
    super(init.message)
    this.name = 'NoraApiError'
    this.status = init.status
    this.code = init.code
    this.requestId = init.requestId
    this.category = init.category
    this.retryability = init.retryability
  }
}

const TERMINAL_STATUSES: readonly ExecutionStatus[] = ['completed', 'failed', 'cancelled']
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000
const DEFAULT_POLL_INTERVAL_MS = 300
const DEFAULT_EXECUTION_TIMEOUT_MS = 120_000

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Reads VITE_NORA_API_URL from the build environment; authentication stays server-side. */
export function browserNoraConfig(): { baseUrl: string } {
  const baseUrl = import.meta.env.VITE_NORA_API_URL
  return {
    baseUrl: typeof baseUrl === 'string' ? baseUrl : '',
  }
}

/** Idempotency key for one user submission (sent as requestId on POST /executions). */
export function newRequestId(): string {
  const cryptoApi = globalThis.crypto
  if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === 'function') {
    return `ui_${cryptoApi.randomUUID()}`
  }
  return `ui_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`
}

export function isTerminalExecutionStatus(status: ExecutionStatus): boolean {
  return TERMINAL_STATUSES.includes(status)
}

export function failureMessageOf(failure: unknown): string | null {
  if (typeof failure === 'string' && failure.trim().length > 0) return failure
  if (isRecord(failure) && typeof failure['message'] === 'string' && failure['message'].trim().length > 0) {
    return failure['message']
  }
  return null
}

export class NoraApiClient {
  private readonly baseUrl: string
  private readonly fetchImpl: typeof fetch
  private readonly requestTimeoutMs: number
  private readonly pollIntervalMs: number
  private readonly executionTimeoutMs: number
  private readonly sleep: (ms: number) => Promise<void>

  constructor(options: NoraApiClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '')
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
    this.executionTimeoutMs = options.executionTimeoutMs ?? DEFAULT_EXECUTION_TIMEOUT_MS
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  }

  private async request<T>(
    method: string,
    path: string,
    options: {
      readonly body?: unknown
      readonly query?: Record<string, string | undefined>
      readonly timeoutMs?: number
    } = {},
  ): Promise<T> {
    const search = new URLSearchParams()
    if (options.query !== undefined) {
      for (const [key, value] of Object.entries(options.query)) {
        if (value !== undefined) search.set(key, value)
      }
    }
    const queryString = search.toString()
    const url = `${this.baseUrl}${NORA_API_PREFIX}${path}${queryString.length > 0 ? `?${queryString}` : ''}`
    const headers: Record<string, string> = { accept: 'application/json' }
    const init: RequestInit = { method, headers }
    if (options.body !== undefined) {
      headers['content-type'] = 'application/json'
      init.body = JSON.stringify(options.body)
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? this.requestTimeoutMs)
    init.signal = controller.signal
    let response: Response
    try {
      response = await this.fetchImpl(url, init)
    } catch (error) {
      if (controller.signal.aborted) {
        throw new NoraApiError({
          status: 0,
          code: 'request_timeout',
          message: 'Nora API request timed out',
          retryability: 'retryable',
        })
      }
      const detail = error instanceof Error ? error.message : String(error)
      throw new NoraApiError({
        status: 0,
        code: 'network_error',
        message: `Nora API is unreachable: ${detail}`,
        retryability: 'retryable',
      })
    } finally {
      clearTimeout(timer)
    }

    const text = await response.text()
    let payload: unknown = null
    if (text.length > 0) {
      try {
        payload = JSON.parse(text) as unknown
      } catch {
        payload = null
      }
    }
    if (!response.ok) {
      const errorBody = isRecord(payload) && isRecord(payload['error']) ? payload['error'] : {}
      const requestId =
        typeof errorBody['requestId'] === 'string' ? errorBody['requestId'] : response.headers.get('x-request-id') ?? undefined
      throw new NoraApiError({
        status: response.status,
        code: typeof errorBody['code'] === 'string' ? errorBody['code'] : `http_${response.status}`,
        message:
          typeof errorBody['message'] === 'string'
            ? errorBody['message']
            : `Nora API request failed with status ${response.status}`,
        ...(requestId !== undefined && { requestId }),
        ...(typeof errorBody['category'] === 'string' && { category: errorBody['category'] }),
        ...(typeof errorBody['retryability'] === 'string' && { retryability: errorBody['retryability'] }),
      })
    }
    if (payload === null) {
      throw new NoraApiError({ status: response.status, code: 'invalid_response', message: 'Nora API returned an empty response' })
    }
    return payload as T
  }

  private async botRecord(method: string, path: string, body?: unknown): Promise<PersonalBotRecordDto> {
    const payload = await this.request<unknown>(method, path, body !== undefined ? { body } : {})
    if (!isRecord(payload) || !isRecord(payload['bot']) || typeof payload['bot']['id'] !== 'string') {
      throw new NoraApiError({ status: 502, code: 'invalid_response', message: 'Nora API returned an invalid bot payload' })
    }
    return payload as unknown as PersonalBotRecordDto
  }

  async listBots(options: { readonly includeArchived?: boolean } = {}): Promise<PersonalBotDto[]> {
    const payload = await this.request<unknown>('GET', '/personal-bots', {
      query: options.includeArchived ? { includeArchived: 'true' } : {},
    })
    if (!isRecord(payload) || !Array.isArray(payload['bots'])) {
      throw new NoraApiError({ status: 502, code: 'invalid_response', message: 'Nora API returned an invalid bot list' })
    }
    return payload['bots'] as PersonalBotDto[]
  }

  ensureDefaultBot(): Promise<PersonalBotRecordDto> {
    return this.botRecord('POST', '/personal-bots/default')
  }

  getBot(botId: string): Promise<PersonalBotRecordDto> {
    return this.botRecord('GET', `/personal-bots/${encodeURIComponent(botId)}`)
  }

  createBot(request: CreateBotRequest): Promise<PersonalBotRecordDto> {
    return this.botRecord('POST', '/personal-bots', request)
  }

  renameBot(botId: string, displayName: string): Promise<PersonalBotRecordDto> {
    return this.botRecord('POST', `/personal-bots/${encodeURIComponent(botId)}/rename`, { displayName })
  }

  updateBotMetadata(
    botId: string,
    changes: {
      readonly description?: string
      readonly avatar?: string
      readonly metadata?: Readonly<Record<string, string | number | boolean>>
    },
  ): Promise<PersonalBotRecordDto> {
    return this.botRecord('PATCH', `/personal-bots/${encodeURIComponent(botId)}`, changes)
  }

  updateBotConfiguration(botId: string, configuration: unknown): Promise<PersonalBotRecordDto> {
    return this.botRecord('PUT', `/personal-bots/${encodeURIComponent(botId)}/configuration`, { configuration })
  }

  archiveBot(botId: string): Promise<PersonalBotRecordDto> {
    return this.botRecord('POST', `/personal-bots/${encodeURIComponent(botId)}/archive`)
  }

  restoreBot(botId: string): Promise<PersonalBotRecordDto> {
    return this.botRecord('POST', `/personal-bots/${encodeURIComponent(botId)}/restore`)
  }

  async listBotVersions(botId: string): Promise<readonly Record<string, unknown>[]> {
    const payload = await this.request<unknown>('GET', `/personal-bots/${encodeURIComponent(botId)}/versions`)
    if (!isRecord(payload) || !Array.isArray(payload['versions'])) {
      throw new NoraApiError({ status: 502, code: 'invalid_response', message: 'Nora API returned an invalid version list' })
    }
    return payload['versions'] as readonly Record<string, unknown>[]
  }

  async listConversations(botId: string, options: { readonly includeArchived?: boolean } = {}): Promise<ConversationDto[]> {
    const payload = await this.request<unknown>('GET', '/conversations', {
      query: { botId, ...(options.includeArchived ? { includeArchived: 'true' } : {}) },
    })
    if (!isRecord(payload) || !Array.isArray(payload['conversations'])) {
      throw new NoraApiError({ status: 502, code: 'invalid_response', message: 'Nora API returned an invalid conversation list' })
    }
    return payload['conversations'] as ConversationDto[]
  }

  /** Most recently updated active conversation for the bot, or a new server-persisted one. */
  async openConversation(botId: string): Promise<ConversationDto> {
    const conversations = await this.listConversations(botId)
    const active = conversations
      .filter((conversation) => conversation.status === 'active')
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    if (active[0] !== undefined) return active[0]
    const payload = await this.request<unknown>('POST', '/conversations', { body: { botId } })
    if (!isRecord(payload) || !isRecord(payload['conversation']) || typeof payload['conversation']['id'] !== 'string') {
      throw new NoraApiError({ status: 502, code: 'invalid_response', message: 'Nora API returned an invalid conversation payload' })
    }
    return payload['conversation'] as unknown as ConversationDto
  }

  async listMessages(conversationId: string, options: { readonly limit?: number } = {}): Promise<ConversationMessageDto[]> {
    const payload = await this.request<unknown>('GET', `/conversations/${encodeURIComponent(conversationId)}/messages`, {
      query: options.limit !== undefined ? { limit: String(options.limit) } : {},
    })
    if (!isRecord(payload) || !Array.isArray(payload['messages'])) {
      throw new NoraApiError({ status: 502, code: 'invalid_response', message: 'Nora API returned an invalid message list' })
    }
    return payload['messages'] as ConversationMessageDto[]
  }

  submitMessage(input: {
    readonly botId: string
    readonly conversationId?: string
    readonly message: string
    readonly requestId: string
  }): Promise<SubmitMessageResultDto> {
    const body = {
      botId: input.botId,
      message: input.message,
      requestId: input.requestId,
      ...(input.conversationId !== undefined && { conversationId: input.conversationId }),
    }
    return this.request<SubmitMessageResultDto>('POST', '/executions', { body }).then((payload) => {
      if (!isRecord(payload) || !isRecord(payload['execution']) || typeof payload['execution']['executionId'] !== 'string') {
        throw new NoraApiError({ status: 502, code: 'invalid_response', message: 'Nora API returned an invalid execution payload' })
      }
      return payload as unknown as SubmitMessageResultDto
    })
  }

  getExecutionResult(executionId: string): Promise<ExecutionResultDto> {
    return this.request<ExecutionResultDto>('GET', `/executions/${encodeURIComponent(executionId)}/result`)
  }

  async cancelExecution(executionId: string): Promise<ExecutionDto> {
    const payload = await this.request<unknown>('POST', `/executions/${encodeURIComponent(executionId)}/cancel`)
    if (!isRecord(payload) || !isRecord(payload['execution'])) {
      throw new NoraApiError({ status: 502, code: 'invalid_response', message: 'Nora API returned an invalid execution payload' })
    }
    return payload['execution'] as unknown as ExecutionDto
  }

  /**
   * Polls the persisted execution result until it reaches a terminal state.
   * A disconnected browser can reconnect and call this again with the same
   * execution id; the backend execution itself is never cancelled here.
   */
  async waitForExecution(executionId: string, options: { readonly timeoutMs?: number } = {}): Promise<ExecutionResultDto> {
    const timeoutMs = options.timeoutMs ?? this.executionTimeoutMs
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const result = await this.getExecutionResult(executionId)
      if (isTerminalExecutionStatus(result.status)) return result
      if (Date.now() >= deadline) {
        throw new NoraApiError({
          status: 504,
          code: 'execution_timeout',
          message: `execution ${executionId} did not finish within ${timeoutMs}ms`,
          retryability: 'retryable',
        })
      }
      await this.sleep(this.pollIntervalMs)
    }
  }

  /** Real FreePi-only model catalog and availability state (GET /models). */
  async getModelCatalog(): Promise<ModelCatalogDto> {
    const payload = await this.request<unknown>('GET', '/models')
    if (!isRecord(payload) || !Array.isArray(payload['models'])) {
      throw new NoraApiError({ status: 502, code: 'invalid_response', message: 'Nora API returned an invalid model list' })
    }
    const models: string[] = []
    for (const raw of payload['models']) {
      if (typeof raw !== 'string') continue
      const trimmed = raw.trim()
      if (!FREEPI_MODEL_PATTERN.test(trimmed)) continue
      const normalized = `freepi:${trimmed.slice('freepi:'.length).toLowerCase()}`
      if (!models.includes(normalized)) models.push(normalized)
    }
    return {
      models,
      state: models.length > 0 ? 'available' : 'unavailable',
      ...(typeof payload['message'] === 'string' && { message: payload['message'] }),
    }
  }

  /** Model ids the backend can actually execute (GET /models). */
  async listModels(): Promise<string[]> {
    const catalog = await this.getModelCatalog()
    return [...catalog.models]
  }

  /** Tools actually available from the Nora/Storm backend (GET /tools). */
  async listTools(): Promise<ToolDescriptorDto[]> {
    const payload = await this.request<unknown>('GET', '/tools')
    if (!isRecord(payload) || !Array.isArray(payload['tools'])) {
      throw new NoraApiError({ status: 502, code: 'invalid_response', message: 'Nora API returned an invalid tool list' })
    }
    const tools: ToolDescriptorDto[] = []
    for (const raw of payload['tools']) {
      if (!isRecord(raw) || typeof raw['toolId'] !== 'string' || raw['toolId'].trim().length === 0) continue
      tools.push({
        toolId: raw['toolId'],
        ...(typeof raw['description'] === 'string' && { description: raw['description'] }),
        ...(typeof raw['requiresApproval'] === 'boolean' && { requiresApproval: raw['requiresApproval'] }),
      })
    }
    return tools
  }

  /** Persisted owner-scoped execution events after `after` (GET /events). */
  async listEvents(
    options: {
      readonly after?: string;
      readonly limit?: number;
      readonly botId?: string;
      readonly groupId?: string;
      readonly conversationId?: string;
      readonly executionId?: string;
    } = {},
  ): Promise<readonly Record<string, unknown>[]> {
    const payload = await this.request<unknown>('GET', '/events', {
      query: {
        ...(options.after !== undefined && { after: options.after }),
        ...(options.limit !== undefined && { limit: String(options.limit) }),
        ...(options.botId !== undefined && { botId: options.botId }),
        ...(options.groupId !== undefined && { groupId: options.groupId }),
        ...(options.conversationId !== undefined && { conversationId: options.conversationId }),
        ...(options.executionId !== undefined && { executionId: options.executionId }),
      },
    })
    if (!isRecord(payload) || !Array.isArray(payload['events'])) {
      throw new NoraApiError({ status: 502, code: 'invalid_response', message: 'Nora API returned an invalid event list' })
    }
    return payload['events'] as readonly Record<string, unknown>[]
  }

  async listGroups(options: { readonly includeArchived?: boolean } = {}): Promise<readonly Record<string, unknown>[]> {
    const payload = await this.request<unknown>('GET', '/collaboration/groups', {
      query: options.includeArchived ? { includeArchived: 'true' } : {},
    })
    if (!isRecord(payload) || !Array.isArray(payload['groups'])) {
      throw new NoraApiError({ status: 502, code: 'invalid_response', message: 'Nora API returned an invalid group list' })
    }
    return payload['groups'] as readonly Record<string, unknown>[]
  }

  groupDetails(groupId: string): Promise<Record<string, unknown>> {
    return this.request<unknown>('GET', `/collaboration/groups/${encodeURIComponent(groupId)}`).then((payload) =>
      isRecord(payload) ? payload : {},
    )
  }

  updateGroupRemote(
    groupId: string,
    changes: { readonly name?: string; readonly config?: Record<string, unknown> },
  ): Promise<unknown> {
    return this.request<unknown>('PATCH', `/collaboration/groups/${encodeURIComponent(groupId)}`, {
      body: {
        ...(changes.name !== undefined && { name: changes.name }),
        ...(changes.config !== undefined && { config: changes.config }),
      },
    })
  }

  archiveGroupRemote(groupId: string): Promise<unknown> {
    return this.request<unknown>('POST', `/collaboration/groups/${encodeURIComponent(groupId)}/archive`, { body: {} })
  }

  routeGroupMessage(input: {
    readonly groupId: string
    readonly message: string
    readonly requestId?: string
    readonly dedupeKey?: string
  }): Promise<Record<string, unknown>> {
    return this.request<unknown>('POST', `/collaboration/groups/${encodeURIComponent(input.groupId)}/messages/route`, {
      body: {
        message: input.message,
        ...(input.requestId !== undefined && { requestId: input.requestId }),
        ...(input.dedupeKey !== undefined && { dedupeKey: input.dedupeKey }),
      },
      timeoutMs: 90_000,
    }).then((payload) => (isRecord(payload) ? payload : {}))
  }

  createDelegation(input: {
    readonly parentBotId: string
    readonly delegateBotId: string
    readonly task: string
    readonly parentExecutionId?: string
    readonly idempotencyKey?: string
    readonly run?: boolean
  }): Promise<Record<string, unknown>> {
    return this.request<unknown>('POST', '/collaboration/delegations', {
      body: {
        parentBotId: input.parentBotId,
        delegateBotId: input.delegateBotId,
        task: input.task,
        ...(input.parentExecutionId !== undefined && { parentExecutionId: input.parentExecutionId }),
        ...(input.idempotencyKey !== undefined && { idempotencyKey: input.idempotencyKey }),
        ...(input.run !== undefined && { run: input.run }),
      },
    }).then((payload) => (isRecord(payload) ? payload : {}))
  }

  listDelegations(parentBotId?: string): Promise<readonly Record<string, unknown>[]> {
    return this.request<unknown>('GET', '/collaboration/delegations', {
      query: parentBotId !== undefined ? { parentBotId } : {},
    }).then((payload) =>
      isRecord(payload) && Array.isArray(payload['delegations'])
        ? (payload['delegations'] as readonly Record<string, unknown>[])
        : [],
    )
  }

  createGroup(input: { readonly name: string; readonly memberBotIds: readonly string[]; readonly coordinatorBotId: string }): Promise<unknown> {
    return this.request<unknown>('POST', '/collaboration/groups', {
      body: { name: input.name, memberBotIds: [...input.memberBotIds], coordinatorBotId: input.coordinatorBotId },
    })
  }

  groupMembers(groupId: string): Promise<readonly Record<string, unknown>[]> {
    return this.request<unknown>('GET', `/collaboration/groups/${encodeURIComponent(groupId)}/members`).then((payload) =>
      isRecord(payload) && Array.isArray(payload['members']) ? (payload['members'] as readonly Record<string, unknown>[]) : [],
    )
  }

  groupMessages(groupId: string, requesterBotId: string): Promise<readonly Record<string, unknown>[]> {
    return this.request<unknown>('GET', `/collaboration/groups/${encodeURIComponent(groupId)}/messages`, {
      query: { requesterBotId },
    }).then((payload) => (isRecord(payload) && Array.isArray(payload['messages']) ? (payload['messages'] as readonly Record<string, unknown>[]) : []))
  }

  postGroupMessage(input: {
    readonly groupId: string
    readonly senderBotId: string
    readonly content: string
    readonly dedupeKey: string
  }): Promise<unknown> {
    return this.request<unknown>('POST', `/collaboration/groups/${encodeURIComponent(input.groupId)}/messages`, {
      body: { senderBotId: input.senderBotId, kind: 'note', content: input.content, dedupeKey: input.dedupeKey },
    })
  }

  addGroupMember(groupId: string, botId: string, role: 'member' | 'coordinator' = 'member'): Promise<unknown> {
    return this.request<unknown>('POST', `/collaboration/groups/${encodeURIComponent(groupId)}/members`, {
      body: { botId, role },
    })
  }

  addGroupTask(input: {
    readonly groupId: string
    readonly title: string
    readonly description: string
    readonly assignedBotId?: string
    readonly dedupeKey?: string
  }): Promise<Record<string, unknown>> {
    return this.request<unknown>('POST', `/collaboration/groups/${encodeURIComponent(input.groupId)}/tasks`, {
      body: {
        title: input.title,
        description: input.description,
        ...(input.assignedBotId !== undefined && { assignedBotId: input.assignedBotId }),
        ...(input.dedupeKey !== undefined && { dedupeKey: input.dedupeKey }),
      },
    }).then((payload) => (isRecord(payload) ? payload : {}))
  }

  runGroup(groupId: string): Promise<unknown> {
    return this.request<unknown>('POST', `/collaboration/groups/${encodeURIComponent(groupId)}/run`, { timeoutMs: 180_000 })
  }

  groupTasks(groupId: string): Promise<readonly Record<string, unknown>[]> {
    return this.request<unknown>('GET', `/collaboration/groups/${encodeURIComponent(groupId)}/tasks`).then((payload) =>
      isRecord(payload) && Array.isArray(payload['tasks']) ? (payload['tasks'] as readonly Record<string, unknown>[]) : [],
    )
  }

  /** Creates (or replays, by idempotencyKey) a factory request: POST /factory/requests. */
  createFactoryRequest(input: {
    readonly prompt: string
    readonly idempotencyKey: string
  }): Promise<Record<string, unknown>> {
    return this.request<unknown>('POST', '/factory/requests', {
      body: { prompt: input.prompt, idempotencyKey: input.idempotencyKey },
    }).then((payload) => (isRecord(payload) ? payload : {}))
  }

  factoryExecution(executionId: string): Promise<Record<string, unknown>> {
    return this.request<unknown>('GET', `/factory/executions/${encodeURIComponent(executionId)}`).then((payload) =>
      isRecord(payload) ? payload : {},
    )
  }

  validateFactoryExecution(executionId: string): Promise<Record<string, unknown>> {
    return this.request<unknown>('POST', `/factory/executions/${encodeURIComponent(executionId)}/validate`, {
      body: {},
    }).then((payload) => (isRecord(payload) ? payload : {}))
  }

  applyFactoryExecution(executionId: string): Promise<Record<string, unknown>> {
    return this.request<unknown>('POST', `/factory/executions/${encodeURIComponent(executionId)}/apply`, {
      body: {},
    }).then((payload) => (isRecord(payload) ? payload : {}))
  }
}
