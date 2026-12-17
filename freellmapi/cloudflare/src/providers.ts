/**
 * Platform registry for the Workers port: every seeded free-tier platform is
 * served through its OpenAI-compatible endpoint so one adapter covers the
 * whole pool (mirrors server/src/providers/openai-compat.ts endpoints).
 */

export interface PlatformEndpoint {
  baseUrl: string;
  /** Optional path rewriting for providers that expose model ids in the URL. */
  authHeader?: string;
  authPrefix?: string;
  extraHeaders?: Record<string, string>;
}

export const PLATFORM_ENDPOINTS: Record<string, PlatformEndpoint> = {
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1' },
  freemodel: { baseUrl: 'https://freemodel.in/v1' },
  cerebras: { baseUrl: 'https://api.cerebras.ai/v1' },
  groq: { baseUrl: 'https://api.groq.com/openai/v1' },
  sambanova: { baseUrl: 'https://api.sambanova.ai/v1' },
  mistral: { baseUrl: 'https://api.mistral.ai/v1' },
  github: { baseUrl: 'https://models.github.ai/inference' },
  nvidia: { baseUrl: 'https://integrate.api.nvidia.com/v1' },
  cohere: { baseUrl: 'https://api.cohere.ai/compatibility/v1' },
  moonshot: { baseUrl: 'https://api.moonshot.ai/v1' },
  zhipu: { baseUrl: 'https://open.bigmodel.cn/api/paas/v4' },
  minimax: { baseUrl: 'https://api.minimax.chat/v1' },
  huggingface: { baseUrl: 'https://router.huggingface.co/v1' },
  google: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  cloudflare: { baseUrl: 'https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1' },
};

/**
 * Service catalog for the main provider management surface. Every primary
 * platform is listed with its classification and lifecycle; HTTP-capable
 * platforms have a PLATFORM_ENDPOINTS entry, while CLI-integrated providers
 * (FreePi) are CORE/ACTIVE through their supported integration and have no
 * HTTP endpoint — so no API key can be stored and no chat can be routed to
 * them over HTTP until an official API exists.
 */
export type ProviderClassification = 'core' | 'extended';
export type ProviderLifecycle = 'active' | 'inactive';
export type ProviderIntegration = 'http' | 'cli';

export interface ProviderCatalogEntry {
  id: string;
  displayName: string;
  classification: ProviderClassification;
  lifecycle: ProviderLifecycle;
  integration: ProviderIntegration;
}

export const PROVIDER_CATALOG: ProviderCatalogEntry[] = [
  { id: 'openrouter', displayName: 'OpenRouter', classification: 'core', lifecycle: 'active', integration: 'http' },
  { id: 'freemodel', displayName: 'FreeModel', classification: 'core', lifecycle: 'active', integration: 'http' },
  { id: 'cerebras', displayName: 'Cerebras', classification: 'core', lifecycle: 'active', integration: 'http' },
  { id: 'groq', displayName: 'Groq', classification: 'core', lifecycle: 'active', integration: 'http' },
  { id: 'google', displayName: 'Google AI', classification: 'core', lifecycle: 'active', integration: 'http' },
  { id: 'github', displayName: 'GitHub Models', classification: 'core', lifecycle: 'active', integration: 'http' },
  { id: 'mistral', displayName: 'Mistral', classification: 'core', lifecycle: 'active', integration: 'http' },
  { id: 'sambanova', displayName: 'SambaNova', classification: 'core', lifecycle: 'active', integration: 'http' },
  { id: 'nvidia', displayName: 'NVIDIA NIM', classification: 'core', lifecycle: 'active', integration: 'http' },
  { id: 'cohere', displayName: 'Cohere', classification: 'core', lifecycle: 'active', integration: 'http' },
  { id: 'moonshot', displayName: 'Moonshot', classification: 'core', lifecycle: 'active', integration: 'http' },
  { id: 'zhipu', displayName: 'Zhipu AI', classification: 'core', lifecycle: 'active', integration: 'http' },
  { id: 'minimax', displayName: 'MiniMax', classification: 'core', lifecycle: 'active', integration: 'http' },
  { id: 'huggingface', displayName: 'Hugging Face', classification: 'core', lifecycle: 'active', integration: 'http' },
  { id: 'cloudflare', displayName: 'Cloudflare Workers AI', classification: 'core', lifecycle: 'active', integration: 'http' },
  {
    id: 'freepi',
    displayName: 'FreePi',
    classification: 'core',
    lifecycle: 'active',
    integration: 'cli',
  },
];

export function catalogEntryFor(platform: string): ProviderCatalogEntry | null {
  return PROVIDER_CATALOG.find((p) => p.id === platform) ?? null;
}

export function endpointFor(platform: string, accountId?: string): PlatformEndpoint | null {
  const endpoint = PLATFORM_ENDPOINTS[platform];
  if (!endpoint) return null;
  if (!endpoint.baseUrl.includes('{account_id}')) return endpoint;
  if (!accountId) return null;
  return { ...endpoint, baseUrl: endpoint.baseUrl.replace('{account_id}', accountId) };
}
