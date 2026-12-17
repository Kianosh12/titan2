/**
 * FreePi provider definition — a CORE, ACTIVE FreeLLMAPI provider whose
 * supported integration is the official free-pi CLI (interactive session on
 * the user's machine). FreePi publishes no documented public model API and its
 * terms forbid bypassing its usage controls, so this module exposes the
 * provider identity and model catalog without claiming any HTTP capability.
 *
 * When an official FreePi model API is published, connecting it is additive:
 * add a PlatformEndpoint entry for 'freepi' in src/providers.ts, flip
 * HTTP_CAPABLE to true and map the API transport here. Nothing else changes.
 */

export const FREEPI_PROVIDER_ID = 'freepi';

/** Integration surface this provider is operational through today. */
export const FREEPI_INTEGRATION = 'cli' as const;

/**
 * Model ids as reported by the official CLI `/model` listing for a signed-in
 * account (2026-11). Metadata only — never routed over the HTTP inference API.
 */
export const FREEPI_MODEL_CATALOG = [
  'particle',
  'deepseek-v4.1-flash',
  'glm-5.3-flash',
  'fusion',
  'gemini-4-carbon',
  'deepseek-v4-pro',
  'deepseek-v4.1-flash-600tps',
] as const;

/**
 * The models the composer offers under the FreePi provider, in display order.
 *
 * Ids are the real CLI model ids of `FREEPI_MODEL_CATALOG`; `route` is the
 * exact string a mission, chat or team setting stores and sends. Nothing else
 * is listed under this provider, and a model is only runnable while the CLI
 * bridge is connected.
 */
export const FREEPI_COMPOSER_MODELS = [
  { model: 'particle', route: 'freepi:particle', display_name: 'Particle-1' },
  { model: 'deepseek-v4.1-flash', route: 'freepi:deepseek-v4.1-flash', display_name: 'DeepSeek V4.1 Flash' },
  { model: 'glm-5.3-flash', route: 'freepi:glm-5.3-flash', display_name: 'GLM 5.3 Flash' },
] as const;

/**
 * Capability matrix, per surface. HTTP capabilities stay false until an
 * official API exists; claiming them would misrepresent the service.
 */
export const FREEPI_CAPABILITIES = {
  chat_api: false,
  streaming: false,
  tool_calling: false,
  structured_output: false,
  cli_chat: true,
  cli_tool_use: true,
} as const;

/**
 * Seam for a future official API. The CLI integration never implements this;
 * a real HTTP transport would replace `null` when the API ships.
 */
export type FreepiApiTransport = {
  baseUrl: string;
  listModels(): Promise<string[]>;
  chat(body: unknown): Promise<unknown>;
} | null;

export const FREEPI_API_TRANSPORT: FreepiApiTransport = null;

export function freepiProviderSummary() {
  return {
    id: FREEPI_PROVIDER_ID,
    display_name: 'FreePi',
    classification: 'core',
    lifecycle: 'active',
    integration: FREEPI_INTEGRATION,
    http_capable: false,
    capabilities: { ...FREEPI_CAPABILITIES },
    models: [...FREEPI_MODEL_CATALOG],
    model_source: 'official free-pi CLI /model listing',
    api_transport_ready: FREEPI_API_TRANSPORT !== null,
    account_sync: {
      status_source: 'local CLI session (free-pi-cli)',
      usage_source: 'local CLI /usage command',
      live_over_http: false,
    },
  };
}
