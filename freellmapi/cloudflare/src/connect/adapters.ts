/**
 * Storm Connect — the adapter runtime (Phase 3B).
 *
 * A connector knows one provider. An adapter knows how to *operate* a
 * connector through the standard nine-method contract, and says out loud which
 * of those it supports — an adapter that cannot refresh credentials reports
 * `refreshCredentials: false` instead of pretending or throwing a vague error.
 *
 * Two rules keep provider logic out of the core:
 *   - the base `ConnectorAdapter` only delegates; it holds no vendor knowledge;
 *   - a provider that needs something extra (a spec URL, an MCP tool list)
 *     supplies it through the constructor, not through an `if (provider === …)`
 *     branch in the engine.
 */

import {
  ConnectError,
  type AuthResult,
  type Connector,
  type ConnectorCapability,
  type ConnectorContext,
  type StatusResult,
  type TestResult,
} from './contracts';
import { parseMcpTools, parseOpenApiSpec, type DiscoveredCapability, type McpToolLike } from './discovery';
import { classifyConnectError, type ClassifiedFailure } from './recovery';

export type AdapterMethod =
  | 'initialize'
  | 'validateConnection'
  | 'discoverCapabilities'
  | 'execute'
  | 'validateOutput'
  | 'healthCheck'
  | 'refreshCredentials'
  | 'classifyError'
  | 'dispose';

export interface AdapterSupport {
  initialize: boolean;
  validateConnection: boolean;
  discoverCapabilities: boolean;
  execute: boolean;
  validateOutput: boolean;
  healthCheck: boolean;
  refreshCredentials: boolean;
  classifyError: boolean;
  dispose: boolean;
}

export class AdapterUnsupportedError extends ConnectError {
  constructor(adapter: string, method: AdapterMethod) {
    super('connector_error', `adapter '${adapter}' does not support ${method}`, 501);
    this.name = 'AdapterUnsupportedError';
  }
}

export interface AdapterContext extends ConnectorContext {
  /** Mission/run scope: an adapter never keeps state across missions. */
  mission_id?: string;
}

export interface ValidationOutcome {
  ok: boolean;
  reason?: string;
  details?: Record<string, unknown>;
}

export interface HealthProbe {
  status: 'ok' | 'degraded' | 'down';
  checked_at: string;
  detail?: string;
}

export interface StormAdapter {
  readonly id: string;
  readonly label: string;
  readonly support: AdapterSupport;
  initialize(ctx: AdapterContext): Promise<AuthResult>;
  validateConnection(ctx: AdapterContext): Promise<ValidationOutcome>;
  discoverCapabilities(ctx: AdapterContext): Promise<DiscoveredCapability[]>;
  execute(capability: string, args: Record<string, unknown>, ctx: AdapterContext): Promise<unknown>;
  validateOutput(capability: string, output: unknown): ValidationOutcome;
  healthCheck(ctx: AdapterContext): Promise<HealthProbe>;
  refreshCredentials(ctx: AdapterContext): Promise<AuthResult>;
  classifyError(error: unknown, options?: { timedOut?: boolean; aborted?: boolean }): ClassifiedFailure;
  dispose(): Promise<void>;
}

function declaredCapability(connectorId: string, capability: ConnectorCapability): DiscoveredCapability {
  return {
    provider_id: connectorId,
    capability_id: capability.id,
    operation: capability.action ?? capability.id,
    description: capability.description,
    access: capability.access,
    input_schema: capability.input_schema,
    output_schema: capability.output_schema,
    required_scopes: capability.required_scopes,
    risk_level: capability.risk_level ?? 'low',
    verification_status: capability.verification_status ?? 'documented',
    source: capability.source ?? 'declared',
    source_evidence: `declared by connector '${connectorId}'`,
    availability: capability.availability ?? 'unknown',
    adapter_capability: capability.id,
  };
}

function matches(schema: Record<string, unknown> | undefined, value: unknown): boolean {
  if (!schema || typeof schema.type !== 'string') return true;
  const type = schema.type;
  if (type === 'object') {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const properties = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
    const record = value as Record<string, unknown>;
    const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
    for (const key of required) if (!(key in record)) return false;
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(record)) if (!(key in properties)) return false;
    }
    return Object.entries(properties).every(([key, sub]) => !(key in record) || matches(sub, record[key]));
  }
  if (type === 'array') {
    if (!Array.isArray(value)) return false;
    const items = schema.items as Record<string, unknown> | undefined;
    return !items || value.every((entry) => matches(items, entry));
  }
  if (type === 'string') return typeof value === 'string';
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'null') return value === null;
  return true;
}

/**
 * Standard adapter over any connector that implements the base contract.
 * Methods the connector does not implement are reported as unsupported.
 */
export class ConnectorAdapter {
  support: AdapterSupport;

  constructor(protected readonly connector: Connector) {
    this.support = {
      initialize: typeof connector.connect === 'function',
      validateConnection: true,
      discoverCapabilities: true,
      execute: true,
      validateOutput: true,
      healthCheck: typeof connector.getStatus === 'function',
      refreshCredentials: typeof connector.refresh === 'function',
      classifyError: true,
      dispose: typeof connector.disconnect === 'function',
    };
  }

  get id(): string {
    return this.connector.id;
  }

  get label(): string {
    return this.connector.label;
  }

  async initialize(ctx: AdapterContext): Promise<AuthResult> {
    if (!this.support.initialize || !this.connector.connect) throw new AdapterUnsupportedError(this.id, 'initialize');
    return this.connector.connect(ctx);
  }

  async validateConnection(ctx: AdapterContext): Promise<ValidationOutcome> {
    const result: TestResult = await this.connector.testConnection(ctx);
    return { ok: result.ok, reason: result.message, details: result.details };
  }

  async discoverCapabilities(_ctx?: AdapterContext): Promise<DiscoveredCapability[]> {
    return this.connector.getCapabilities().map((capability) => declaredCapability(this.id, capability));
  }

  async execute(capability: string, args: Record<string, unknown>, ctx: AdapterContext): Promise<unknown> {
    return this.connector.execute(capability, args, ctx);
  }

  validateOutput(capability: string, output: unknown): ValidationOutcome {
    const declared = this.connector.getCapabilities().find((entry) => entry.id === capability);
    if (!declared?.output_schema) return { ok: true };
    return matches(declared.output_schema, output)
      ? { ok: true }
      : { ok: false, reason: `output does not match the declared schema of '${capability}'` };
  }

  async healthCheck(ctx: AdapterContext): Promise<HealthProbe> {
    if (!this.support.healthCheck || !this.connector.getStatus) {
      return { status: 'degraded', checked_at: new Date().toISOString(), detail: 'connector exposes no status probe' };
    }
    const status: StatusResult = await this.connector.getStatus(ctx);
    return {
      status: status.status === 'connected' ? 'ok' : status.status === 'expired' || status.status === 'error' ? 'down' : 'degraded',
      checked_at: new Date().toISOString(),
      detail: status.message ?? status.status,
    };
  }

  async refreshCredentials(ctx: AdapterContext): Promise<AuthResult> {
    if (!this.support.refreshCredentials || !this.connector.refresh) {
      throw new AdapterUnsupportedError(this.id, 'refreshCredentials');
    }
    return this.connector.refresh(ctx);
  }

  classifyError(error: unknown, options?: { timedOut?: boolean; aborted?: boolean }): ClassifiedFailure {
    return classifyConnectError(error, options);
  }

  async dispose(): Promise<void> {
    // Stateless adapters hold nothing; session connectors clean up in their own
    // context-scoped disconnect, which needs credentials the adapter must not keep.
  }
}

// The standard adapter implements `ConnectorAdapter` above structurally; no
// extra contract type is needed.

export type SpecLoader = (ctx: AdapterContext) => Promise<unknown>;

/**
 * Adapter for "any REST API with an OpenAPI/Swagger document". Discovery comes
 * from the document; execution still goes through the connector's own
 * `openapi.read` / `openapi.write` capabilities, so nothing here re-implements
 * HTTP, auth or sandboxing.
 */
export class OpenApiSpecAdapter extends ConnectorAdapter {
  constructor(
    connector: Connector,
    private readonly loadSpec: SpecLoader,
    private readonly options: { id_prefix?: string } = {},
  ) {
    super(connector);
    this.support.discoverCapabilities = true;
  }

  override async discoverCapabilities(ctx: AdapterContext): Promise<DiscoveredCapability[]> {
    const document = await this.loadSpec(ctx);
    const parsed = parseOpenApiSpec(document, {
      provider_id: this.id,
      source_evidence: `openapi document loaded for connection '${ctx.connection_id}'`,
      id_prefix: this.options.id_prefix,
    });
    return parsed.length > 0 ? parsed : super.discoverCapabilities(ctx);
  }
}

/** Adapter for an MCP server: tools come from `tools/list`. */
export class McpToolAdapter extends ConnectorAdapter {
  constructor(
    connector: Connector,
    private readonly listTools: (ctx: AdapterContext) => Promise<McpToolLike[]>,
  ) {
    super(connector);
    this.support.discoverCapabilities = true;
  }

  override async discoverCapabilities(ctx: AdapterContext): Promise<DiscoveredCapability[]> {
    const tools = await this.listTools(ctx);
    const parsed = parseMcpTools(tools, {
      provider_id: this.id,
      source_evidence: `mcp tools/list for connection '${ctx.connection_id}'`,
    });
    return parsed.length > 0 ? parsed : super.discoverCapabilities(ctx);
  }
}

/** Provider-agnostic adapter lookup. Adding a provider = registering a factory. */
export class AdapterRegistry {
  private readonly factories = new Map<string, (connector: Connector) => StormAdapter>();

  register(connectorId: string, factory: (connector: Connector) => StormAdapter): void {
    this.factories.set(connectorId, factory);
  }

  has(connectorId: string): boolean {
    return this.factories.has(connectorId);
  }

  resolve(connector: Connector): StormAdapter {
    const factory = this.factories.get(connector.id);
    return factory ? factory(connector) : new ConnectorAdapter(connector);
  }

  support(adapter: StormAdapter, method: AdapterMethod): boolean {
    return adapter.support[method];
  }
}
