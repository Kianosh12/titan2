import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, type ProxyOptions } from 'vite'

const API_TARGET = process.env.VITE_API_TARGET ?? 'http://127.0.0.1:8787'
const NORA_API_TARGET = process.env.VITE_NORA_API_TARGET ?? 'http://127.0.0.1:8789'

function firstTokenFromMap(raw: string, sourceName: string): string | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(`${sourceName} must be a JSON object mapping token -> owner id`)
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${sourceName} must be a JSON object mapping token -> owner id`)
  }
  const entries = Object.entries(parsed as Record<string, unknown>)
  const token = entries.find(([, ownerId]) => typeof ownerId === 'string' && ownerId.length > 0)?.[0]
  return token !== undefined && token.length > 0 ? token : null
}

/**
 * Server-side only: the proxy reads the bearer token from the environment or
 * from the owner-only secret file shared with the Nora host. It is never
 * injected into the client bundle (no VITE_ prefix, no import.meta.env).
 */
function readNoraProxyToken(): string | null {
  const envTokens = process.env.NORA_API_TOKENS
  if (envTokens !== undefined && envTokens.length > 0) {
    return firstTokenFromMap(envTokens, 'NORA_API_TOKENS')
  }
  const tokenFile = process.env.NORA_API_TOKENS_FILE ?? resolve(process.cwd(), '.nora-ui-auth.json')
  try {
    return firstTokenFromMap(readFileSync(tokenFile, 'utf8'), tokenFile)
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return null
    throw error
  }
}

/** Server-side only: mirrors the Worker's dev secret so the browser never holds it. */
function readWorkerProxyToken(): string | null {
  const envToken = process.env.UNIFIED_API_KEY
  if (envToken !== undefined && envToken.length > 0) return envToken
  const candidates = [
    resolve(process.cwd(), 'freellmapi/cloudflare/.dev.vars'),
    resolve(process.cwd(), '../freellmapi/cloudflare/.dev.vars'),
  ]
  for (const candidate of candidates) {
    let raw: string
    try {
      raw = readFileSync(candidate, 'utf8')
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') continue
      throw error
    }
    const line = raw.split(/\r?\n/).find((entry) => entry.startsWith('UNIFIED_API_KEY='))
    if (line !== undefined) {
      const value = line.slice('UNIFIED_API_KEY='.length).trim().replace(/^["']|["']$/g, '')
      if (value.length > 0) return value
    }
  }
  return null
}

function serverSideAuth(token: string | null): ProxyOptions {
  return {
    configure(proxy) {
      proxy.on('proxyReq', (proxyReq) => {
        if (token !== null) proxyReq.setHeader('authorization', `Bearer ${token}`)
        else proxyReq.removeHeader('authorization')
      })
    },
  }
}

const noraToken = readNoraProxyToken()
const workerToken = readWorkerProxyToken()

const proxy: Record<string, ProxyOptions> = {
  '/v1/nora': {
    target: NORA_API_TARGET,
    changeOrigin: true,
    ...serverSideAuth(noraToken),
  },
  // `ws: true` carries the Live Preview HMR socket for /v1/workspace/preview/*
  '/v1': {
    target: API_TARGET,
    changeOrigin: true,
    ws: true,
    ...serverSideAuth(workerToken),
  },
  '/api': { target: API_TARGET, changeOrigin: true },
  '/health': { target: API_TARGET, changeOrigin: true },
}

// The frontend app lives in agent-ui/; this root config lets Vite run
// from the repository root (dev and build) while building the real app.
export default defineConfig({
  root: 'agent-ui',
  // Keep browser bundles free of .env.local values; all bearer auth is added by the proxy.
  envDir: false,
  plugins: [react()],
  server: {
    host: true,
    allowedHosts: true,
    proxy,
  },
  preview: {
    host: true,
    allowedHosts: true,
    proxy,
  },
})
