/**
 * Storm Connect — connection-method discovery (Phase 7).
 *
 * Answers one question for a service: *how can this account actually be
 * connected, right now, in this codebase?* Every option states its evidence —
 * implemented in code or not, runnable in this environment or not, what it
 * needs from the provider, which capabilities it covers and where it stops.
 *
 * Providers are plugins keyed by connector id. The default provider derives
 * options from the live connector; a service can register a richer provider
 * without touching the core. An option is never advertised as ready unless the
 * connector implements it.
 */

import { ConnectError } from './contracts';
import type { ConnectorAuthMethod } from './contracts';
import type { ConnectorRegistry, ConnectorSummary } from './registry';
import type { ConnectionIntent } from './intent';
import { resolveConnectionIntent, type IntentInput } from './intent';

export type ConnectionMethodKind = 'oauth2' | 'api_token' | 'ssh' | 'browser_session' | 'none';

export interface ConnectionMethodOption {
  /** Stable id the user selects, e.g. `api_token` or `oauth2`. */
  id: ConnectionMethodKind;
  label: string;
  description: string;
  /** The connector implements this method in this repository. */
  implemented: boolean;
  /** It can be executed in this environment with no further code. */
  runnable_now: boolean;
  requires_credential: boolean;
  /** The provider side must be configured first (OAuth app, host key, ...). */
  requires_provider_setup: boolean;
  prerequisites: string[];
  /** Vault field names the form collects — names only, never values. */
  credential_fields: string[];
  /** Declared capability ids this method can reach. */
  capabilities: string[];
  limitations: string[];
  requires_user_action: boolean;
  security: 'high' | 'medium' | 'low';
  score: number;
  recommended: boolean;
  /** Set when the method can be listed but never selected. */
  unavailable_reason: string | null;
}

export interface MethodDiscovery {
  object: 'connection_discovery';
  intent: ConnectionIntent | null;
  connector_id: string | null;
  connector_label: string | null;
  needs_clarification: boolean;
  question: string | null;
  candidates: { connector_id: string; label: string }[];
  methods: ConnectionMethodOption[];
  recommended_method: ConnectionMethodKind | null;
  /**
   * The capability ids this connector really exposes. An agent that asks to
   * connect for "projects.list" must read the id here; guessing costs a
   * rejected request.
   */
  capabilities: { id: string; description: string; access: string }[];
  /** Where the method facts came from, so the UI can say what it checked. */
  sources: string[];
  generated_at: string;
}

export interface MethodProviderContext {
  connector: ConnectorSummary;
  /** Capability ids the user/agent needs; empty means "all declared". */
  required_capabilities: string[];
  /** True when a bridge module runner is configured (browser/CLI execution). */
  has_module_runner: boolean;
}

export type MethodProvider = (ctx: MethodProviderContext) => ConnectionMethodOption[];

const providers = new Map<string, MethodProvider>();

/** Registers (or replaces) the method provider for one connector id. */
export function registerMethodProvider(connectorId: string, provider: MethodProvider): void {
  const id = connectorId.trim().toLowerCase();
  if (!id) throw new ConnectError('invalid_request', 'connector id is required', 400);
  providers.set(id, provider);
}

export function methodProviderFor(connectorId: string): MethodProvider | null {
  return providers.get(connectorId.trim().toLowerCase()) ?? null;
}

const CREDENTIAL_FIELDS: Record<ConnectorAuthMethod, string[]> = {
  api_token: ['token'],
  oauth2: ['access_token'],
  ssh: ['private_key'],
  browser_session: [],
  none: [],
  generic: ['token'],
};

function capabilitiesFor(connector: ConnectorSummary, required: string[]): { covered: string[]; missing: string[] } {
  const declared = connector.capabilities.map((c) => c.id);
  const covered = required.length === 0 ? declared : declared.filter((id) => required.includes(id));
  const missing = required.filter((id) => !declared.includes(id));
  return { covered, missing };
}

function scoreMethod(option: Omit<ConnectionMethodOption, 'score' | 'recommended'>): number {
  if (!option.implemented) return 0;
  const security = option.security === 'high' ? 3 : option.security === 'medium' ? 2 : 1;
  let score = security * 2;
  if (!option.requires_credential) score += 1;
  if (!option.requires_provider_setup) score += 2;
  if (option.runnable_now) score += 2;
  score += Math.min(option.capabilities.length, 10) / 10;
  if (option.limitations.length > 0) score -= 1;
  return Math.round(score * 100) / 100;
}

/**
 * The default provider: one option for the auth method the connector declares,
 * plus the standard alternatives marked *not implemented* so the panel shows
 * what the service could support without ever offering it as ready.
 */
export const defaultMethodProvider: MethodProvider = (ctx) => {
  const { connector, required_capabilities } = ctx;
  const { covered, missing } = capabilitiesFor(connector, required_capabilities);
  const capabilityNote =
    missing.length > 0 ? [`این اتصال قابلیت‌های درخواستی را پوشش نمی‌دهد: ${missing.join(', ')}`] : [];
  const auth = connector.auth;
  const credentialFields = (method: string) =>
    connector.credential_fields && connector.credential_fields.length > 0
      ? [...connector.credential_fields]
      : [method];
  const refreshable = connector.supports.refresh;
  const options: ConnectionMethodOption[] = [];

  if (auth === 'api_token' || auth === 'generic') {
    options.push(
      finalize({
        id: 'api_token',
        label: 'API Token',
        description: 'یک توکن دسترسی از پنل سرویس بسازید؛ توکن رمزنگاری‌شده در Vault ذخیره می‌شود و فقط در Gateway استفاده می‌شود.',
        implemented: true,
        runnable_now: true,
        requires_credential: true,
        requires_provider_setup: false,
        prerequisites: ['ساخت توکن در پنل سرویس با حداقل دسترسی لازم'],
        credential_fields: credentialFields('token'),
        capabilities: covered,
        limitations: [...(refreshable ? [] : ['تمدید خودکار نشست ندارد؛ با انقضای توکن باید توکن تازه ثبت شود.']), ...capabilityNote],
        requires_user_action: true,
        security: 'high',
        unavailable_reason: null,
      }),
    );
    options.push(
      finalize({
        id: 'oauth2',
        label: 'OAuth 2.0',
        description: 'مجوزدهی رسمی سرویس با Redirect و Callback؛ توکن دسترسی و Refresh Token مدیریت می‌شود.',
        implemented: false,
        runnable_now: false,
        requires_credential: true,
        requires_provider_setup: true,
        prerequisites: ['ثبت OAuth App در سرویس', 'Client ID/Secret در Vault', 'Callback URL تنظیم‌شده'],
        credential_fields: credentialFields('access_token'),
        capabilities: covered,
        limitations: ['مسیر OAuth در این پروژه برای این Connector پیاده‌سازی نشده است.'],
        requires_user_action: true,
        security: 'high',
        unavailable_reason: 'oauth_not_implemented: این Connector فقط توکن می‌پذیرد و جریان OAuth برای آن نوشته نشده است.',
      }),
    );
  }

  if (auth === 'ssh') {
    options.push(
      finalize({
        id: 'ssh',
        label: 'SSH Key',
        description: 'اتصال با کلید خصوصی SSH؛ کلید در Vault می‌ماند و دستورها از طریق Bridge اجرا می‌شوند.',
        implemented: true,
        runnable_now: ctx.has_module_runner,
        requires_credential: true,
        requires_provider_setup: false,
        prerequisites: ['کلید خصوصی متناظر با کلید عمومی روی سرور', 'دسترسی شبکه از این محیط به میزبان'],
        credential_fields: CREDENTIAL_FIELDS.ssh,
        capabilities: covered,
        limitations: [
          ...(ctx.has_module_runner ? [] : ['Bridge برای اجرای دستور در این محیط متصل نیست؛ ساخت اتصال ممکن است ولی اجرا نه.']),
          ...capabilityNote,
        ],
        requires_user_action: true,
        security: 'high',
        unavailable_reason: null,
      }),
    );
  }

  if (auth === 'browser_session') {
    options.push(
      finalize({
        id: 'browser_session',
        label: 'Browser Login',
        description: 'ورود مرورگری از طریق Bridge؛ نشست بدون افشای Cookie به Agent نگه داشته می‌شود.',
        implemented: true,
        runnable_now: ctx.has_module_runner,
        requires_credential: false,
        requires_provider_setup: false,
        prerequisites: ['Bridge فعال برای اجرای مرورگر'],
        credential_fields: [],
        capabilities: covered,
        limitations: [
          ...(ctx.has_module_runner ? [] : ['Bridge در دسترس نیست؛ نشست مرورگر نمی‌تواند ساخته شود.']),
          'نشست مرورگر کوتاه‌عمر است و نیاز به ورود مجدد دارد.',
          ...capabilityNote,
        ],
        requires_user_action: true,
        security: 'medium',
        unavailable_reason: null,
      }),
    );
  }

  if (auth === 'none') {
    options.push(
      finalize({
        id: 'none',
        label: 'بدون اعتبارنامه',
        description: 'این Connector با تنظیمات محلی/عمومی کار می‌کند و اعتبارنامه‌ای نگه نمی‌دارد.',
        implemented: true,
        runnable_now: true,
        requires_credential: false,
        requires_provider_setup: false,
        prerequisites: [],
        credential_fields: [],
        capabilities: covered,
        limitations: capabilityNote,
        requires_user_action: false,
        security: 'medium',
        unavailable_reason: null,
      }),
    );
  }

  if (options.length === 0) {
    options.push(
      finalize({
        id: 'api_token',
        label: 'روش ناشناخته',
        description: `Connector روش احراز هویت «${auth}» را اعلام کرده که در این پروژه پیاده‌سازی نشده است.`,
        implemented: false,
        runnable_now: false,
        requires_credential: true,
        requires_provider_setup: true,
        prerequisites: ['پیاده‌سازی Adapter متناظر'],
        credential_fields: CREDENTIAL_FIELDS[auth] ?? [],
        capabilities: covered,
        limitations: ['روش احراز هویت این Connector در کد پشتیبانی نمی‌شود.'],
        requires_user_action: true,
        security: 'low',
        unavailable_reason: `auth_method_unsupported: '${auth}' در Adapterهای این پروژه وجود ندارد.`,
      }),
    );
  }

  return options;
};

function finalize(option: Omit<ConnectionMethodOption, 'score' | 'recommended'>): ConnectionMethodOption {
  const score = scoreMethod(option);
  return { ...option, score, recommended: false };
}

function applyRecommendation(methods: ConnectionMethodOption[]): ConnectionMethodOption[] {
  const ranked = [...methods].sort((a, b) => b.score - a.score);
  const best = ranked.find((m) => m.implemented && m.runnable_now && m.unavailable_reason === null);
  return methods.map((m) => ({ ...m, recommended: best ? m.id === best.id : false }));
}

export function methodsFor(connector: ConnectorSummary, ctx: { required_capabilities?: string[]; has_module_runner?: boolean } = {}): ConnectionMethodOption[] {
  const provider = methodProviderFor(connector.id) ?? defaultMethodProvider;
  const options = provider({
    connector,
    required_capabilities: ctx.required_capabilities ?? [],
    has_module_runner: ctx.has_module_runner === true,
  });
  return applyRecommendation(options);
}

/** Full discovery: intent resolution first, methods only when resolved. */
export function discoverConnectionMethods(
  input: IntentInput,
  registry: ConnectorRegistry,
  ctx: { has_module_runner?: boolean } = {},
): MethodDiscovery {
  const resolution = resolveConnectionIntent(input, registry);
  const base: MethodDiscovery = {
    object: 'connection_discovery',
    intent: null,
    connector_id: null,
    connector_label: null,
    needs_clarification: resolution.needs_clarification,
    question: resolution.question,
    candidates: resolution.candidates,
    methods: [],
    recommended_method: null,
    capabilities: [],
    sources: ['connector_registry', 'adapter_runtime'],
    generated_at: new Date().toISOString(),
  };
  if (resolution.status !== 'resolved') return base;
  const connector = registry.get(resolution.intent.connector_id);
  if (!connector) return base;
  const summary = registry.list().find((c) => c.id === connector.id)!;
  const methods = methodsFor(summary, {
    required_capabilities: resolution.intent.requested_capabilities,
    has_module_runner: ctx.has_module_runner === true,
  });
  return {
    ...base,
    intent: resolution.intent,
    connector_id: summary.id,
    connector_label: summary.label,
    methods,
    recommended_method: methods.find((m) => m.recommended)?.id ?? null,
    capabilities: connector.getCapabilities().map((c) => ({ id: c.id, description: c.description, access: c.access })),
  };
}

/**
 * Server-side gate for the user's selection. A method that is listed but not
 * implemented is refused with its recorded limitation, so the UI can never
 * start an auth flow the code cannot finish.
 */
export function selectConnectionMethod(
  discovery: MethodDiscovery,
  methodId: string,
): ConnectionMethodOption {
  const option = discovery.methods.find((m) => m.id === methodId);
  if (!option) {
    throw new ConnectError(
      'invalid_request',
      `method '${methodId}' is not among the discovered methods (${discovery.methods.map((m) => m.id).join(', ') || 'none'})`,
      400,
    );
  }
  if (!option.implemented || option.unavailable_reason !== null) {
    throw new ConnectError(
      'method_not_supported',
      option.unavailable_reason ?? `method '${methodId}' is not implemented for connector '${discovery.connector_id}'`,
      409,
    );
  }
  return option;
}
