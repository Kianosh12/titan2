import type { IssueList } from '../validation.js';
import {
  expectNonNegativeNumber,
  expectPositiveInteger,
  expectRecord,
  expectString,
  expectIsoTimestamp,
} from '../validation.js';
import { isVersion } from '../version.js';

export const SCHEMA_DIALECTS = ['json-schema', 'custom'] as const;
export type SchemaDialect = (typeof SCHEMA_DIALECTS)[number];

export interface SchemaRef {
  schema_id: string;
  version: string;
  dialect: SchemaDialect;
}

export const SOURCE_KINDS = ['repository', 'documentation', 'paper', 'internal-note'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export interface SourceRef {
  kind: SourceKind;
  title: string;
  url?: string;
  license?: string;
  retrieved_at?: string;
}

export const PROVENANCE_ORIGINS = ['authored', 'adapted', 'generated', 'imported'] as const;
export type ProvenanceOrigin = (typeof PROVENANCE_ORIGINS)[number];

export interface LicenseRef {
  id: string;
  url?: string;
  notice?: string;
}

export interface Provenance {
  origin: ProvenanceOrigin;
  sources: SourceRef[];
  license?: LicenseRef;
  notes?: string;
}

/** Extension slots are deliberate: later phases add behaviour without changing Phase 1 shapes. */
export type Extensions = Readonly<Record<string, unknown>>;

export interface ResourceBudget {
  max_tokens: number;
  max_cost_units: number;
  max_wall_ms: number;
  max_tool_calls: number;
  max_agents: number;
  max_retries: number;
}

export const ZERO_BUDGET: ResourceBudget = {
  max_tokens: 0,
  max_cost_units: 0,
  max_wall_ms: 0,
  max_tool_calls: 0,
  max_agents: 0,
  max_retries: 0,
};

export function validateSchemaRef(issues: IssueList, value: unknown, path: string): void {
  if (!expectRecord(issues, value, path)) return;
  const ref = value as Partial<SchemaRef>;
  expectString(issues, ref.schema_id, `${path}.schema_id`);
  expectString(issues, ref.version, `${path}.version`);
  if (typeof ref.version === 'string' && !isVersion(ref.version)) {
    issues.push({ path: `${path}.version`, message: 'must be a semver string' });
  }
  if (ref.dialect !== 'json-schema' && ref.dialect !== 'custom') {
    issues.push({ path: `${path}.dialect`, message: 'must be "json-schema" or "custom"' });
  }
}

export function validateSourceRef(issues: IssueList, value: unknown, path: string): void {
  if (!expectRecord(issues, value, path)) return;
  const ref = value as Partial<SourceRef>;
  if (!ref.kind || !SOURCE_KINDS.includes(ref.kind)) {
    issues.push({ path: `${path}.kind`, message: `must be one of: ${SOURCE_KINDS.join(', ')}` });
  }
  expectString(issues, ref.title, `${path}.title`);
  if (ref.url !== undefined) expectString(issues, ref.url, `${path}.url`);
  if (ref.license !== undefined) expectString(issues, ref.license, `${path}.license`);
  if (ref.retrieved_at !== undefined) expectIsoTimestamp(issues, ref.retrieved_at, `${path}.retrieved_at`);
}

export function validateProvenance(issues: IssueList, value: unknown, path: string): void {
  if (!expectRecord(issues, value, path)) return;
  const provenance = value as Partial<Provenance>;
  if (!provenance.origin || !PROVENANCE_ORIGINS.includes(provenance.origin)) {
    issues.push({ path: `${path}.origin`, message: `must be one of: ${PROVENANCE_ORIGINS.join(', ')}` });
  }
  if (Array.isArray(provenance.sources)) {
    provenance.sources.forEach((source, index) => validateSourceRef(issues, source, `${path}.sources[${index}]`));
    if (provenance.origin === 'adapted' && provenance.sources.length === 0) {
      issues.push({ path: `${path}.sources`, message: 'an adapted definition must name at least one source' });
    }
  } else {
    issues.push({ path: `${path}.sources`, message: 'must be an array (empty is allowed for authored work)' });
  }
  if (provenance.license !== undefined && expectRecord(issues, provenance.license, `${path}.license`)) {
    const license = provenance.license as Partial<LicenseRef>;
    expectString(issues, license.id, `${path}.license.id`);
  }
}

export function validateBudget(issues: IssueList, value: unknown, path: string): void {
  if (!expectRecord(issues, value, path)) return;
  const budget = value as Partial<ResourceBudget>;
  for (const key of ['max_tokens', 'max_cost_units', 'max_wall_ms', 'max_tool_calls'] as const) {
    expectNonNegativeNumber(issues, budget[key], `${path}.${key}`);
  }
  expectPositiveInteger(issues, budget.max_agents, `${path}.max_agents`);
  expectNonNegativeNumber(issues, budget.max_retries, `${path}.max_retries`);
}

export function isWithinBudget(used: ResourceBudget, limit: ResourceBudget): boolean {
  return (
    used.max_tokens <= limit.max_tokens &&
    used.max_cost_units <= limit.max_cost_units &&
    used.max_wall_ms <= limit.max_wall_ms &&
    used.max_tool_calls <= limit.max_tool_calls &&
    used.max_agents <= limit.max_agents &&
    used.max_retries <= limit.max_retries
  );
}
