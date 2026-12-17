/**
 * Storm Connect — dynamic capability discovery (Phase 3B).
 *
 * Turns a live source into capabilities the registry can hold: an OpenAPI 3.x
 * or Swagger 2.0 document, an MCP server's tool list, or a provider's docs
 * page. Everything here is provider-agnostic — no vendor name appears in this
 * file, and a new provider needs a spec, not core changes.
 *
 * Honesty rules (enforced here, not by convention):
 *   - a capability found in a document is at most `documented`; nothing parsed
 *     here may claim `tested` or `verified`;
 *   - a capability that disappears from its source becomes `unavailable` and
 *     keeps its row, so the loss is visible rather than silently forgotten;
 *   - every row carries the evidence string of where it came from.
 */

import type {
  CapabilityRiskLevel,
  CapabilitySource,
  CapabilityVerificationStatus,
  ConnectorAccess,
} from './contracts';

export interface DiscoveredCapability {
  provider_id: string;
  capability_id: string;
  operation: string;
  description: string;
  access: ConnectorAccess;
  input_schema?: Record<string, unknown>;
  output_schema?: Record<string, unknown>;
  required_scopes?: string[];
  risk_level: CapabilityRiskLevel;
  verification_status: CapabilityVerificationStatus;
  source: CapabilitySource;
  source_evidence: string;
  availability: 'available' | 'unavailable' | 'unknown';
  /** Connector capability that actually performs this action. */
  adapter_capability?: string;
}

type Json = Record<string, unknown>;

const METHODS = ['get', 'head', 'post', 'put', 'patch', 'delete', 'options'] as const;
type HttpMethod = (typeof METHODS)[number];

const MAX_REF_DEPTH = 6;
const MAX_CAPABILITIES = 500;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function riskFor(method: string): { access: ConnectorAccess; risk: CapabilityRiskLevel } {
  switch (method) {
    case 'get':
    case 'head':
    case 'options':
      return { access: 'read', risk: 'low' };
    case 'post':
      return { access: 'write', risk: 'medium' };
    case 'put':
    case 'patch':
      return { access: 'write', risk: 'medium' };
    case 'delete':
      return { access: 'restricted', risk: 'high' };
    default:
      return { access: 'write', risk: 'medium' };
  }
}

/** Resolves local `$ref`s (`#/components/schemas/X`, `#/definitions/X`). */
function deref(spec: Json, node: unknown, depth = 0): unknown {
  if (!isRecord(node) || depth > MAX_REF_DEPTH) return node;
  const ref = asString(node.$ref);
  if (!ref || !ref.startsWith('#/')) {
    if (!isRecord(node.properties)) return node;
    const properties: Json = {};
    for (const [key, sub] of Object.entries(node.properties)) properties[key] = deref(spec, sub, depth + 1);
    const items = node.items === undefined ? undefined : deref(spec, node.items, depth + 1);
    return { ...node, properties, ...(items === undefined ? {} : { items }) };
  }
  const parts = ref.slice(2).split('/').map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
  let current: unknown = spec;
  for (const part of parts) {
    if (!isRecord(current)) return node;
    current = current[part];
  }
  return deref(spec, current, depth + 1);
}

function safeId(raw: string): string {
  return raw
    .trim()
    .replace(/[^A-Za-z0-9_.:-]+/g, '_')
    .slice(0, 120);
}

interface ParameterInfo {
  name: string;
  in: string;
  required: boolean;
  schema: Json;
}

function readParameters(spec: Json, raw: unknown): ParameterInfo[] {
  if (!Array.isArray(raw)) return [];
  const out: ParameterInfo[] = [];
  for (const item of raw) {
    const param = deref(spec, item);
    if (!isRecord(param)) continue;
    const name = asString(param.name);
    const where = asString(param.in);
    if (!name || !where) continue;
    const schema = isRecord(deref(spec, param.schema)) ? (deref(spec, param.schema) as Json) : {};
    out.push({ name, in: where, required: param.required === true, schema });
  }
  return out;
}

function readJsonSchema(spec: Json, raw: unknown): Json | undefined {
  const node = deref(spec, raw);
  return isRecord(node) ? node : undefined;
}

function operationArguments(spec: Json, pathItem: Json, operation: Json): Record<string, unknown> {
  const parameters = [...readParameters(spec, pathItem.parameters), ...readParameters(spec, operation.parameters)];
  const properties: Json = {};
  const required: string[] = [];
  let hasBody = false;
  for (const param of parameters) {
    // Swagger 2.0 spells the request body as a parameter with in: 'body'.
    if (param.in === 'body') {
      properties.body = param.schema;
      hasBody = true;
      if (param.required && !required.includes('body')) required.push('body');
      continue;
    }
    const bucket = param.in === 'path' ? 'path_params' : param.in === 'query' ? 'query' : param.in === 'header' ? 'headers' : null;
    if (!bucket) continue;
    const group = isRecord(properties[bucket]) ? (properties[bucket] as Json) : { type: 'object', properties: {} };
    const childProps = isRecord(group.properties) ? (group.properties as Json) : {};
    childProps[param.name] = param.schema;
    properties[bucket] = { ...group, properties: childProps };
    if (param.required) {
      if (!required.includes(bucket)) required.push(bucket);
      const groupRequired = Array.isArray(group.required) ? (group.required as string[]) : [];
      properties[bucket] = { ...(properties[bucket] as Json), required: [...groupRequired, param.name] };
    }
  }
  const bodySchema =
    readJsonSchema(spec, isRecord(operation.requestBody) ? (operation.requestBody as Json).schema : undefined) ??
    readJsonSchema(
      spec,
      isRecord(operation.requestBody) &&
        isRecord((operation.requestBody as Json).content) &&
        isRecord(((operation.requestBody as Json).content as Json)['application/json'])
        ? (((operation.requestBody as Json).content as Json)['application/json'] as Json).schema
        : undefined,
    ) ??
    readJsonSchema(spec, operation['x-request-body']);
  if (bodySchema) {
    hasBody = true;
    properties.body = bodySchema;
  }
  if (operation.__swaggerBody === true) hasBody = true;
  const schema: Json = { type: 'object', properties };
  if (required.length > 0) schema.required = required;
  if (hasBody && !required.includes('body') && (operation.requestBody as Json | undefined)?.required === true) {
    schema.required = [...required, 'body'];
  }
  return schema;
}

function successResponseSchema(spec: Json, responses: unknown): Json | undefined {
  if (!isRecord(responses)) return undefined;
  for (const key of ['200', '201', '202', '2xx', 'default']) {
    const response = deref(spec, (responses as Json)[key]);
    if (!isRecord(response)) continue;
    const content = response.content;
    if (isRecord(content)) {
      for (const mime of ['application/json', 'application/*+json']) {
        const entry = content[mime];
        if (isRecord(entry)) {
          const schema = readJsonSchema(spec, entry.schema);
          if (schema) return schema;
        }
      }
      const first = Object.values(content)[0];
      if (isRecord(first)) {
        const schema = readJsonSchema(spec, first.schema);
        if (schema) return schema;
      }
    }
    // Swagger 2.0 keeps the schema on the response itself.
    const legacy = readJsonSchema(spec, response.schema);
    if (legacy) return legacy;
  }
  return undefined;
}

function securityScopes(spec: Json, raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const scopes = new Set<string>();
  for (const requirement of raw) {
    if (!isRecord(requirement)) continue;
    for (const [name, values] of Object.entries(requirement)) {
      scopes.add(name);
      if (Array.isArray(values)) for (const value of values) if (typeof value === 'string') scopes.add(value);
    }
  }
  return [...scopes];
}

export interface OpenApiParseOptions {
  provider_id: string;
  /** Where the document came from — stored as the capability's evidence. */
  source_evidence: string;
  /** Prefix for generated ids; defaults to `openapi`. */
  id_prefix?: string;
}

/**
 * Connector capability that performs a discovered action. Discovered ids are
 * namespaced (`openapi.<operationId>`, `http.<name>`), so the executor needs
 * this mapping to run one through the connector's generic adapter.
 * `null` means the connector has no adapter for that action and execution must
 * stay refused instead of guessing.
 */
export function adapterCapabilityFor(capabilityId: string, access: ConnectorAccess): string | null {
  if (capabilityId.startsWith('openapi.')) return access === 'read' ? 'openapi.read' : 'openapi.write';
  if (capabilityId.startsWith('http.')) return access === 'read' ? 'http.read' : 'http.request';
  return null;
}

/** `openapi.getZen` → `getZen`, the operation id the adapter looks up. */
export function operationIdFor(capabilityId: string): string {
  const dot = capabilityId.indexOf('.');
  return dot === -1 ? capabilityId : capabilityId.slice(dot + 1);
}

/**
 * Parses an OpenAPI 3.x or Swagger 2.0 document into capabilities. Every entry
 * is `documented` — a document is not an execution.
 */
export function parseOpenApiSpec(raw: unknown, options: OpenApiParseOptions): DiscoveredCapability[] {
  if (!isRecord(raw)) return [];
  const spec = raw as Json;
  const paths = spec.paths;
  if (!isRecord(paths)) return [];
  const prefix = options.id_prefix ?? 'openapi';
  const evidence = options.source_evidence;
  const globalSecurity = spec.security;
  const out: DiscoveredCapability[] = [];

  for (const [path, rawPathItem] of Object.entries(paths)) {
    const pathItem = deref(spec, rawPathItem);
    if (!isRecord(pathItem)) continue;
    for (const method of METHODS) {
      const rawOperation = (pathItem as Json)[method];
      if (!isRecord(rawOperation)) continue;
      const operation = rawOperation as Json;
      if (operation.deprecated === true) continue;
      const operationId =
        asString(operation.operationId) ?? `${method.toUpperCase()} ${path}`;
      const capabilityId = safeId(`${prefix}.${asString(operation.operationId) ?? `${method}.${path}`}`);
      const { access, risk } = riskFor(method);
      const description =
        asString(operation.summary) ?? asString(operation.description) ?? `${method.toUpperCase()} ${path}`;
      out.push({
        provider_id: options.provider_id,
        capability_id: capabilityId,
        operation: `${method.toUpperCase()} ${path}`,
        description: description.slice(0, 300),
        access,
        input_schema: operationArguments(spec, pathItem as Json, operation),
        output_schema: successResponseSchema(spec, operation.responses),
        required_scopes: securityScopes(spec, operation.security ?? globalSecurity),
        risk_level: risk,
        verification_status: 'documented',
        source: 'openapi',
        source_evidence: evidence,
        availability: 'unknown',
        adapter_capability: access === 'read' ? 'openapi.read' : 'openapi.write',
      });
      if (out.length >= MAX_CAPABILITIES) return out;
      void operationId;
    }
  }
  return out;
}

export interface McpToolLike {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
}

/** MCP server tool list -> capabilities. Still documented until executed. */
export function parseMcpTools(
  tools: readonly McpToolLike[],
  options: { provider_id: string; source_evidence: string; id_prefix?: string },
): DiscoveredCapability[] {
  const prefix = options.id_prefix ?? 'mcp';
  return tools.slice(0, MAX_CAPABILITIES).map((tool) => {
    const name = safeId(tool.name);
    const destructive = /delete|remove|destroy|drop|transfer|revoke|purge/i.test(tool.name);
    const mutating = destructive || /create|update|write|set|send|post|put|patch|run|execute/i.test(tool.name);
    return {
      provider_id: options.provider_id,
      capability_id: safeId(`${prefix}.${name}`),
      operation: `mcp:${tool.name}`,
      description: (tool.description ?? `MCP tool ${tool.name}`).slice(0, 300),
      access: destructive ? 'restricted' : mutating ? 'write' : 'read',
      input_schema: tool.inputSchema,
      output_schema: tool.outputSchema,
      required_scopes: [],
      risk_level: destructive ? 'high' : mutating ? 'medium' : 'low',
      verification_status: 'documented',
      source: 'documented',
      source_evidence: options.source_evidence,
      availability: 'unknown',
      adapter_capability: 'mcp.tool',
    } satisfies DiscoveredCapability;
  });
}

/**
 * Last-resort discovery for a provider with docs but no machine-readable spec:
 * `GET /things` style lines. Marked `documented` and `unknown` availability —
 * a docs page proves nothing about the live service.
 */
export function extractDocumentedEndpoints(
  text: string,
  options: { provider_id: string; source_evidence: string; id_prefix?: string },
): DiscoveredCapability[] {
  const prefix = options.id_prefix ?? 'docs';
  const seen = new Set<string>();
  const out: DiscoveredCapability[] = [];
  const pattern = /\b(GET|POST|PUT|PATCH|DELETE|HEAD)\s+(\/[A-Za-z0-9_\-./{}:]+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const methodRaw = match[1];
    const path = match[2];
    if (methodRaw === undefined || path === undefined) continue;
    const method = methodRaw.toLowerCase();
    const key = `${method} ${path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const { access, risk } = riskFor(method);
    out.push({
      provider_id: options.provider_id,
      capability_id: safeId(`${prefix}.${method}.${path}`),
      operation: `${match[1]} ${path}`,
      description: `${match[1]} ${path} (documented)`,
      access,
      required_scopes: [],
      risk_level: risk,
      verification_status: 'documented',
      source: 'documented',
      source_evidence: options.source_evidence,
      availability: 'unknown',
      adapter_capability: access === 'read' ? 'http.read' : 'http.request',
    });
    if (out.length >= MAX_CAPABILITIES) break;
  }
  return out;
}

export interface CapabilityDiff {
  added: DiscoveredCapability[];
  changed: DiscoveredCapability[];
  removed: string[];
  unchanged: string[];
}

/** Compares what a source declares now with what was stored before. */
export function diffCapabilities(
  previous: readonly { capability_id: string; operation: string; input_schema?: Record<string, unknown> | null }[],
  discovered: readonly DiscoveredCapability[],
): CapabilityDiff {
  const before = new Map(previous.map((row) => [row.capability_id, row]));
  const after = new Set(discovered.map((cap) => cap.capability_id));
  const diff: CapabilityDiff = { added: [], changed: [], removed: [], unchanged: [] };
  for (const cap of discovered) {
    const old = before.get(cap.capability_id);
    if (!old) {
      diff.added.push(cap);
      continue;
    }
    const oldSchema = old.input_schema ? JSON.stringify(old.input_schema) : '';
    const newSchema = cap.input_schema ? JSON.stringify(cap.input_schema) : '';
    if (old.operation !== cap.operation || oldSchema !== newSchema) diff.changed.push(cap);
    else diff.unchanged.push(cap.capability_id);
  }
  for (const id of before.keys()) if (!after.has(id)) diff.removed.push(id);
  return diff;
}

/** Minimal D1 surface the discovery service needs. */
export interface DiscoveryDb {
  prepare(sql: string): {
    bind(...args: unknown[]): {
      run(): Promise<unknown>;
      all<T = unknown>(): Promise<{ results?: T[] }>;
      first<T = unknown>(): Promise<T | null>;
    };
  };
}

export interface StoredCapability extends DiscoveredCapability {
  connection_id: string;
  first_seen_at: string;
  last_seen_at: string;
  updated_at: string;
}

interface CapabilityRow {
  connection_id: string;
  owner_id: string;
  provider_id: string;
  capability_id: string;
  operation: string;
  description: string;
  access: string;
  input_schema: string | null;
  output_schema: string | null;
  required_scopes: string | null;
  risk_level: string;
  verification_status: string;
  source: string;
  source_evidence: string | null;
  availability_status: string;
  first_seen_at: string;
  last_seen_at: string;
  updated_at: string;
}

function decode(json: string | null): Record<string, unknown> | undefined {
  if (!json) return undefined;
  try {
    const parsed = JSON.parse(json);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function decodeList(json: string | null): string[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function toCapability(row: CapabilityRow): StoredCapability {
  return {
    provider_id: row.provider_id,
    capability_id: row.capability_id,
    operation: row.operation,
    description: row.description,
    access: row.access as ConnectorAccess,
    input_schema: decode(row.input_schema),
    output_schema: decode(row.output_schema),
    required_scopes: decodeList(row.required_scopes),
    risk_level: row.risk_level as CapabilityRiskLevel,
    verification_status: row.verification_status as CapabilityVerificationStatus,
    source: row.source as CapabilitySource,
    source_evidence: row.source_evidence ?? '',
    availability: row.availability_status as StoredCapability['availability'],
    connection_id: row.connection_id,
    first_seen_at: row.first_seen_at,
    last_seen_at: row.last_seen_at,
    updated_at: row.updated_at,
  };
}

/**
 * Writes discovery results and keeps the registry honest:
 *   - a new capability enters at `documented`, never higher;
 *   - a re-observation never lowers an already-executed status;
 *   - a capability missing from the source becomes `unavailable`.
 */
export class CapabilityDiscoveryService {
  constructor(private readonly db: DiscoveryDb) {}

  async list(ownerId: string, connectionId: string): Promise<StoredCapability[]> {
    const { results } = await this.db
      .prepare(
        'SELECT * FROM connect_discovered_capabilities WHERE owner_id = ? AND connection_id = ? ORDER BY capability_id ASC',
      )
      .bind(ownerId, connectionId)
      .all<CapabilityRow>();
    return (results ?? []).map(toCapability);
  }

  async sync(
    ownerId: string,
    connectionId: string,
    discovered: readonly DiscoveredCapability[],
  ): Promise<{ diff: CapabilityDiff; stored: StoredCapability[] }> {
    const previous = await this.list(ownerId, connectionId);
    const diff = diffCapabilities(previous, discovered);
    const byId = new Map(previous.map((row) => [row.capability_id, row]));
    const RUNGS = ['discovered', 'documented', 'configured', 'tested', 'verified'];

    for (const cap of discovered) {
      const old = byId.get(cap.capability_id);
      const oldRank = old ? RUNGS.indexOf(old.verification_status) : -1;
      const newRank = RUNGS.indexOf(cap.verification_status);
      const status = oldRank > newRank ? old!.verification_status : cap.verification_status;
      await this.db
        .prepare(
          `INSERT INTO connect_discovered_capabilities
             (connection_id, owner_id, provider_id, capability_id, operation, description, access,
              input_schema, output_schema, required_scopes, risk_level, verification_status, source,
              source_evidence, availability_status, last_seen_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'available', datetime('now'), datetime('now'))
           ON CONFLICT(connection_id, capability_id) DO UPDATE SET
             provider_id = excluded.provider_id,
             operation = excluded.operation,
             description = excluded.description,
             access = excluded.access,
             input_schema = excluded.input_schema,
             output_schema = excluded.output_schema,
             required_scopes = excluded.required_scopes,
             risk_level = excluded.risk_level,
             verification_status = excluded.verification_status,
             source = excluded.source,
             source_evidence = excluded.source_evidence,
             availability_status = 'available',
             last_seen_at = datetime('now'),
             updated_at = datetime('now')`,
        )
        .bind(
          connectionId,
          ownerId,
          cap.provider_id,
          cap.capability_id,
          cap.operation,
          cap.description,
          cap.access,
          cap.input_schema ? JSON.stringify(cap.input_schema) : null,
          cap.output_schema ? JSON.stringify(cap.output_schema) : null,
          cap.required_scopes && cap.required_scopes.length > 0 ? JSON.stringify(cap.required_scopes) : null,
          cap.risk_level,
          status,
          cap.source,
          cap.source_evidence,
        )
        .run();
    }

    for (const id of diff.removed) {
      await this.db
        .prepare(
          `UPDATE connect_discovered_capabilities
              SET availability_status = 'unavailable', updated_at = datetime('now')
            WHERE owner_id = ? AND connection_id = ? AND capability_id = ?`,
        )
        .bind(ownerId, connectionId, id)
        .run();
    }

    return { diff, stored: await this.list(ownerId, connectionId) };
  }
}
