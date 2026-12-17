/**
 * MCP (JSON-RPC 2.0 over Streamable HTTP) endpoint for the FreePi CLI tool
 * boundary. The FreePi CLI sees Storm tools as `mcp__nora__<toolId>` native
 * tool definitions; every tool call comes back here, is bound to the active
 * Nora execution boundary for the authenticated owner, and executes through
 * the Nora runtime (validation, permission, idempotency, StormToolProvider).
 */
import { NoraError, redactSecrets } from '../../domain/errors.js'
import type { OwnerId } from '../../domain/identifiers.js'
import type { ModelToolDescriptor } from '../../engine/contracts/model-provider.js'
import type { BoundaryToolCallInput, BoundaryToolCallResult } from '../../engine/runtime/nora-runtime.js'

export interface McpToolCatalogPort {
  listTools(): readonly {
    readonly toolId: string
    readonly description: string
    readonly inputSchema: Readonly<Record<string, unknown>>
    readonly permissionMetadata?: { readonly requiresApproval?: boolean }
  }[]
  refresh?(context?: { readonly ownerId?: string }): Promise<
    readonly {
      readonly toolId: string
      readonly description: string
      readonly inputSchema: Readonly<Record<string, unknown>>
      readonly permissionMetadata?: { readonly requiresApproval?: boolean }
    }[]
  >
}

export interface McpHostPort {
  readonly runtime: {
    listBoundaryTools(ownerId: OwnerId): readonly ModelToolDescriptor[] | null
    executeBoundaryToolCall(ownerId: OwnerId, input: BoundaryToolCallInput): Promise<BoundaryToolCallResult>
  }
  readonly toolProvider?: McpToolCatalogPort
}

const DEFAULT_PROTOCOL_VERSION = '2025-03-26'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function rpcResult(id: unknown, result: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, result }
}

function rpcError(id: unknown, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } }
}

async function listedTools(host: McpHostPort, ownerId: OwnerId): Promise<readonly ModelToolDescriptor[]> {
  const active = host.runtime.listBoundaryTools(ownerId)
  if (active !== null) return active
  const provider = host.toolProvider
  if (provider === undefined) return []
  let descriptors
  try {
    descriptors = provider.refresh !== undefined ? await provider.refresh({ ownerId }) : provider.listTools()
  } catch {
    descriptors = provider.listTools()
  }
  return descriptors.map((descriptor) => ({
    toolId: descriptor.toolId,
    name: descriptor.toolId,
    description: descriptor.description,
    inputSchema: descriptor.inputSchema,
  }))
}

function toolResultEnvelope(result: BoundaryToolCallResult): Record<string, unknown> {
  if (result.ok) {
    const text = typeof result.output === 'string' ? result.output : JSON.stringify(result.output ?? null)
    return {
      // secret_read is the one authorised path that returns real secret values
      // to the Nora model; persisted copies stay redacted in the runtime.
      content: [{ type: 'text', text: result.toolId === 'secret_read' ? text : redactSecrets(text) }],
      structuredContent: {
        ok: true,
        toolId: result.toolId,
        toolCallId: result.toolCallId,
        ...(result.invocationId !== undefined && { invocationId: result.invocationId }),
        ...(result.replayed === true && { replayed: true }),
      },
    }
  }
  return {
    content: [{ type: 'text', text: redactSecrets(result.error?.message ?? 'tool call failed') }],
    isError: true,
    structuredContent: {
      ok: false,
      toolId: result.toolId,
      toolCallId: result.toolCallId,
      ...(result.invocationId !== undefined && { invocationId: result.invocationId }),
      ...(result.error !== undefined && { error: result.error }),
    },
  }
}

async function handleSingleMessage(host: McpHostPort, ownerId: OwnerId, message: unknown): Promise<unknown | null> {
  if (!isRecord(message) || typeof message['method'] !== 'string') {
    return rpcError(isRecord(message) ? message['id'] : null, -32600, 'invalid JSON-RPC request')
  }
  const id = message['id']
  const method = message['method']
  if (method.startsWith('notifications/')) return null
  try {
    if (method === 'initialize') {
      const params = isRecord(message['params']) ? message['params'] : {}
      const protocolVersion =
        typeof params['protocolVersion'] === 'string' ? params['protocolVersion'] : DEFAULT_PROTOCOL_VERSION
      return rpcResult(id, {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'nora-tools', version: '1.0.0' },
      })
    }
    if (method === 'ping') return rpcResult(id, {})
    if (method === 'tools/list') {
      const tools = await listedTools(host, ownerId)
      return rpcResult(id, {
        tools: tools.map((tool) => ({
          name: tool.toolId,
          description: tool.description,
          inputSchema: tool.inputSchema,
        })),
      })
    }
    if (method === 'tools/call') {
      const params = isRecord(message['params']) ? message['params'] : {}
      const name = typeof params['name'] === 'string' ? params['name'] : ''
      if (name.length === 0) {
        return rpcResult(id, {
          content: [{ type: 'text', text: 'tool name is required' }],
          isError: true,
        })
      }
      const args = params['arguments'] === undefined ? {} : params['arguments']
      const meta = isRecord(params['_meta']) ? params['_meta'] : {}
      const toolCallId =
        typeof meta['toolCallId'] === 'string' && meta['toolCallId'].length > 0 ? meta['toolCallId'] : undefined
      const result = await host.runtime.executeBoundaryToolCall(ownerId, {
        toolName: name,
        arguments: args,
        ...(toolCallId !== undefined && { toolCallId }),
      })
      return rpcResult(id, toolResultEnvelope(result))
    }
    return rpcError(id, -32601, `method not found: ${method}`)
  } catch (error) {
    if (error instanceof NoraError) return rpcError(id, -32603, redactSecrets(error.message))
    return rpcError(id, -32603, 'tool boundary failure')
  }
}

/** Handles one JSON-RPC message or batch. Returns null for notifications (HTTP 202). */
export async function handleNoraMcpMessage(
  host: McpHostPort,
  ownerId: OwnerId,
  message: unknown,
): Promise<unknown | null> {
  if (Array.isArray(message)) {
    const responses = []
    for (const item of message) {
      const response = await handleSingleMessage(host, ownerId, item)
      if (response !== null) responses.push(response)
    }
    return responses.length > 0 ? responses : null
  }
  return handleSingleMessage(host, ownerId, message)
}
