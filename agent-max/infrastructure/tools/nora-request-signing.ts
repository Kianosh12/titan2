/**
 * Nora ↔ Worker request signing (Agent Max). Mirrors the Worker verifier in
 * `freellmapi/cloudflare/src/nora-auth.ts`: HMAC-SHA256 over the canonical
 * request line (method, path, timestamp, nonce, signed execution context and
 * raw body SHA-256).
 */
import { createHash, createHmac, randomBytes } from 'node:crypto'

export const NORA_SIGNATURE_VERSION = 'nora-v1'

export interface NoraSigningContext {
  readonly owner: string
  readonly executionId: string
  readonly botId: string
  readonly groupId: string
  readonly agentId: string
}

export interface NoraSignInput {
  readonly method: string
  readonly pathname: string
  readonly body: string
  readonly key: string
  readonly context: NoraSigningContext
  readonly timestamp?: string
  readonly nonce?: string
}

export function buildNoraCanonical(input: {
  readonly method: string
  readonly pathname: string
  readonly timestamp: string
  readonly nonce: string
  readonly context: NoraSigningContext
  readonly bodyHash: string
}): string {
  return [
    NORA_SIGNATURE_VERSION,
    input.method.toUpperCase(),
    input.pathname,
    input.timestamp,
    input.nonce,
    input.context.owner,
    input.context.executionId,
    input.context.botId,
    input.context.groupId,
    input.context.agentId,
    input.bodyHash,
  ].join('\n')
}

export function signNoraRequest(input: NoraSignInput): Record<string, string> {
  const timestamp = input.timestamp ?? String(Math.floor(Date.now() / 1000))
  const nonce = input.nonce ?? randomBytes(24).toString('base64url')
  const bodyHash = createHash('sha256').update(input.body, 'utf8').digest('hex')
  const canonical = buildNoraCanonical({
    method: input.method,
    pathname: input.pathname,
    timestamp,
    nonce,
    context: input.context,
    bodyHash,
  })
  const signature = createHmac('sha256', input.key).update(canonical, 'utf8').digest('hex')
  return {
    'x-nora-timestamp': timestamp,
    'x-nora-nonce': nonce,
    'x-nora-owner': input.context.owner,
    'x-nora-execution-id': input.context.executionId,
    'x-nora-bot-id': input.context.botId,
    'x-nora-group-id': input.context.groupId,
    'x-nora-agent-id': input.context.agentId,
    'x-nora-signature': signature,
  }
}
