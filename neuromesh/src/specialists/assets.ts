import type { SchemaRef } from '../contracts/common.js';
import type { ModelContract } from '../contracts/model.js';
import type { Resource } from '../contracts/resource.js';
import type { ToolContract } from '../contracts/tool.js';
import { CONTRACT_VERSION } from '../version.js';

export function schema(schemaId: string, version = '1.0.0'): SchemaRef {
  return { schema_id: schemaId, version, dialect: 'json-schema' };
}

export function namespaceProvenance(names: string, license = 'MIT') {
  return {
    origin: 'adapted' as const,
    sources: [
      {
        kind: 'repository' as const,
        title: 'msitarzewski/agency-agents — agent definition structure',
        url: 'https://github.com/msitarzewski/agency-agents',
        license,
        retrieved_at: '2026-12-05T00:00:00Z',
      },
    ],
    license: { id: license, url: 'https://github.com/msitarzewski/agency-agents/blob/main/LICENSE' },
    notes: `Adapted structure (frontmatter, mission, rules, process, deliverables, metrics) for ${names}; ` +
      'specialist text is original to NeuroMesh.',
  };
}

export const TOOLS: ToolContract[] = [
  {
    tool_id: 'tol_repository-search' as never,
    contract_version: CONTRACT_VERSION,
    version: '1.0.0',
    name: 'Repository search',
    description: 'Read-only text and symbol search across the active workspace.',
    domain: 'workspace',
    capability_ids: ['cap_inspection' as never],
    input_schema: schema('tol.repository-search.input'),
    output_schema: schema('tol.repository-search.output'),
    access: { scopes: ['workspace:read'], requires_approval: false },
    availability: 'available',
    provenance: namespaceProvenance('repository search'),
  },
  {
    tool_id: 'tol_file-reader' as never,
    contract_version: CONTRACT_VERSION,
    version: '1.0.0',
    name: 'File reader',
    description: 'Read-only file access bounded to the workspace root.',
    domain: 'workspace',
    capability_ids: ['cap_inspection' as never],
    input_schema: schema('tol.file-reader.input'),
    output_schema: schema('tol.file-reader.output'),
    access: { scopes: ['workspace:read'], requires_approval: false },
    availability: 'available',
    provenance: namespaceProvenance('file reader'),
  },
  {
    tool_id: 'tol_test-runner' as never,
    contract_version: CONTRACT_VERSION,
    version: '1.0.0',
    name: 'Test runner',
    description: 'Runs the project test command and captures exit status plus output as evidence.',
    domain: 'verification',
    capability_ids: ['cap_verification' as never],
    input_schema: schema('tol.test-runner.input'),
    output_schema: schema('tol.test-runner.output'),
    access: { scopes: ['workspace:execute'], requires_approval: false },
    availability: 'available',
    provenance: namespaceProvenance('test runner'),
  },
  {
    tool_id: 'tol_diff-reader' as never,
    contract_version: CONTRACT_VERSION,
    version: '1.0.0',
    name: 'Diff reader',
    description: 'Shows the reviewed change set with file and line locations.',
    domain: 'review',
    capability_ids: ['cap_inspection' as never],
    input_schema: schema('tol.diff-reader.input'),
    output_schema: schema('tol.diff-reader.output'),
    access: { scopes: ['workspace:read'], requires_approval: false },
    availability: 'available',
    provenance: namespaceProvenance('diff reader'),
  },
];

export const MODELS: ModelContract[] = [
  {
    model_id: 'mdl_reasoning-standard' as never,
    contract_version: CONTRACT_VERSION,
    version: '1.0.0',
    name: 'Neutral reasoning model (standard)',
    capabilities: {
      context_window: 200000,
      analysis_levels: ['standard', 'deep'],
      tool_calls: true,
      streaming: true,
      structured_output: true,
    },
    availability: 'available',
    routing: { preferred_model_ids: [], fallback: 'escalate', constraints: ['no provider-specific parameters'] },
    configuration: {},
    provenance: { origin: 'authored', sources: [] },
  },
  {
    model_id: 'mdl_reasoning-fast' as never,
    contract_version: CONTRACT_VERSION,
    version: '1.0.0',
    name: 'Neutral reasoning model (fast)',
    capabilities: {
      context_window: 64000,
      analysis_levels: ['standard'],
      tool_calls: true,
      streaming: true,
      structured_output: true,
    },
    availability: 'available',
    routing: { preferred_model_ids: ['mdl_reasoning-standard' as never], fallback: 'degrade', constraints: [] },
    configuration: {},
    provenance: { origin: 'authored', sources: [] },
  },
];

export const RESOURCES: Resource[] = [
  {
    resource_id: 'res_model-reasoning-standard' as never,
    contract_version: CONTRACT_VERSION,
    version: '1.0.0',
    kind: 'model',
    name: 'Standard reasoning capacity',
    capacity: { units: 1_000_000, unit: 'tokens' },
    quota: { limit: 200_000, window_ms: 60_000 },
    access: { scopes: ['agent'], requires_approval: false },
    availability: 'available',
  },
  {
    resource_id: 'res_compute-workspace' as never,
    contract_version: CONTRACT_VERSION,
    version: '1.0.0',
    kind: 'compute',
    name: 'Workspace execution capacity',
    capacity: { units: 600_000, unit: 'ms' },
    quota: { limit: 120_000, window_ms: 300_000, max_concurrency: 2 },
    access: { scopes: ['workspace:execute'], requires_approval: false },
    availability: 'available',
  },
  {
    resource_id: 'res_storage-workspace' as never,
    contract_version: CONTRACT_VERSION,
    version: '1.0.0',
    kind: 'storage',
    name: 'Workspace storage',
    capacity: { units: 10_737_418_240, unit: 'bytes' },
    quota: { limit: 1_073_741_824, window_ms: 0 },
    access: { scopes: ['workspace:write'], requires_approval: false },
    availability: 'available',
  },
];
