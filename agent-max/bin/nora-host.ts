#!/usr/bin/env node
/**
 * Nora backend entrypoint for the Agent Max UI: composes the SQLite backend
 * and serves the Nora HTTP API (/v1/nora/*). Configuration comes from the
 * environment — NORA_API_TOKENS (token -> owner id map), NORA_DB_PATH,
 * NORA_PORT, and the model gateway (MODEL_BASE_URL / MODEL_API_KEY /
 * MODEL_DEFAULT_ID).
 */
import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { composeSqliteBackend } from '../infrastructure/composition/compose-sqlite-backend.js'
import {
  FREEPI_DEFAULT_MODEL_ID,
  FreePiModelProvider,
  discoverFreePiModels,
  freePiRouteOf,
} from '../infrastructure/model/freepi-model-provider.js'
import { createBearerTokenAuthenticator, startNoraHttpHost } from '../infrastructure/http/nora-http-host.js'
import { StormToolProvider } from '../infrastructure/tools/storm-tool-provider.js'

function parseTokens(raw: string): Record<string, string> {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('NORA_API_TOKENS must be a JSON object mapping token -> owner id')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('NORA_API_TOKENS must be a JSON object mapping token -> owner id')
  }
  const tokens: Record<string, string> = {}
  for (const [token, ownerId] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof ownerId !== 'string') throw new Error('NORA_API_TOKENS owner ids must be strings')
    if (token.length === 0 || ownerId.length === 0) throw new Error('NORA_API_TOKENS entries must not be empty')
    tokens[token] = ownerId
  }
  if (Object.keys(tokens).length === 0) throw new Error('NORA_API_TOKENS must not be empty')
  return tokens
}

/**
 * Tokens come from the environment when set; otherwise from the shared
 * owner-only secret file that the Vite proxy reads for the same token.
 */
function loadTokens(): { tokens: Record<string, string>; source: string } {
  const raw = process.env.NORA_API_TOKENS
  if (raw !== undefined && raw.length > 0) return { tokens: parseTokens(raw), source: 'NORA_API_TOKENS' }
  const tokenFile = process.env.NORA_API_TOKENS_FILE ?? resolve(process.cwd(), '.nora-ui-auth.json')
  let fileRaw: string
  try {
    fileRaw = readFileSync(tokenFile, 'utf8')
  } catch {
    throw new Error(`NORA_API_TOKENS is required, or provide an owner-only token file at ${tokenFile}`)
  }
  if ((statSync(tokenFile).mode & 0o077) !== 0) {
    throw new Error(`${tokenFile} must be owner-only (chmod 600)`)
  }
  return { tokens: parseTokens(fileRaw), source: tokenFile }
}

async function main(): Promise<void> {
  const { tokens } = loadTokens()

  const dbPath = process.env.NORA_DB_PATH ?? './nora-data/nora.sqlite'
  const port = Number(process.env.NORA_PORT ?? 8788)

  const stormBaseUrl = process.env.STORM_TOOLS_BASE_URL
  const stormToken = process.env.STORM_TOOLS_TOKEN
  const hmacKey = process.env.NORA_WORKER_HMAC_KEY
  const signingOwner = process.env.NORA_SIGNING_OWNER ?? Object.values(tokens)[0]
  const toolProvider =
    stormBaseUrl !== undefined && stormToken !== undefined
      ? new StormToolProvider({
          baseUrl: stormBaseUrl,
          token: stormToken,
          ...(hmacKey !== undefined && hmacKey.length > 0 && { hmacKey }),
          ...(signingOwner !== undefined && { signingOwner }),
        })
      : undefined
  if (toolProvider !== undefined && (hmacKey === undefined || hmacKey.length === 0)) {
    console.error('[nora] NORA_WORKER_HMAC_KEY is not configured; the Worker refuses signed Nora tools')
  }
  if (toolProvider !== undefined) {
    try {
      const tools = await toolProvider.refresh()
      console.log(`[nora] Storm tool catalogue refreshed: ${tools.length} tools`)
    } catch (error) {
      console.error(`[nora] Storm tool catalogue refresh failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const freePiBaseUrl = process.env.FREEPI_MODEL_BASE_URL ?? process.env.MODEL_BASE_URL ?? stormBaseUrl
  const freePiToken = process.env.FREEPI_MODEL_TOKEN ?? process.env.MODEL_API_KEY ?? stormToken
  const requestedDefault = process.env.MODEL_DEFAULT_ID
  const defaultModelId =
    requestedDefault !== undefined && freePiRouteOf(requestedDefault) !== null
      ? freePiRouteOf(requestedDefault)!
      : FREEPI_DEFAULT_MODEL_ID
  let modelProvider: FreePiModelProvider | undefined
  let availableModels: readonly string[] | undefined
  if (freePiBaseUrl !== undefined) {
    try {
      const catalog = await discoverFreePiModels({
        baseUrl: freePiBaseUrl,
        ...(freePiToken !== undefined && { apiKey: freePiToken }),
      })
      availableModels = catalog.models
      if (catalog.models.length > 0) {
        modelProvider = new FreePiModelProvider({
          baseUrl: freePiBaseUrl,
          ...(freePiToken !== undefined && { apiKey: freePiToken }),
          defaultModelId,
          availableModels: catalog.models,
          // The worker allows a bridge turn 240s; a CLI turn routinely takes
          // 35-45s, so the 60s provider default cuts off valid continuations.
          defaultTimeoutMs: Number(process.env.NORA_MODEL_TIMEOUT_MS ?? 180_000),
        })
      } else {
        console.error('[nora] FreePi model runtime BLOCKED: FreePi CLI bridge is not connected; no model is advertised')
      }
    } catch (error) {
      availableModels = []
      console.error(
        `[nora] FreePi model runtime BLOCKED: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  const host = await startNoraHttpHost({
    dbPath,
    port,
    authenticate: createBearerTokenAuthenticator(tokens),
    // FreePi CLI turns over the bridge take tens of seconds each, so the 60s
    // engine default cannot fit even one tool-call round trip.
    executionBudgetMs: Number(process.env.NORA_EXECUTION_BUDGET_MS ?? 240_000),
    ...(modelProvider !== undefined && { modelProvider }),
    ...(availableModels !== undefined && { availableModels }),
    ...(toolProvider !== undefined && { toolProvider }),
  })
  console.log(`nora host listening on ${host.baseUrl}`)
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
