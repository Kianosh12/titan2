import type { IssueList } from '../validation.js';
import { check, expectArray, expectEnum, expectPositiveInteger, expectRecord, expectString, finish } from '../validation.js';
import { isVersion } from '../version.js';
import type { ModelId } from '../ids.js';
import { assertIdOf } from '../ids.js';
import type { Provenance, Extensions } from './common.js';
import { validateProvenance } from './common.js';

export const MODEL_AVAILABILITY = ['available', 'degraded', 'unavailable', 'unknown'] as const;
export type ModelAvailability = (typeof MODEL_AVAILABILITY)[number];

export interface ModelCapabilities {
  context_window: number;
  analysis_levels: string[];
  tool_calls: boolean;
  streaming: boolean;
  structured_output: boolean;
}

export interface ModelRouting {
  preferred_model_ids: ModelId[];
  fallback: 'fail' | 'degrade' | 'escalate';
  max_cost_units_per_call?: number;
  constraints: string[];
}

export interface ModelContract {
  model_id: ModelId;
  contract_version: string;
  version: string;
  name: string;
  /** NeuroMesh refers to models by neutral id; provider details stay in configuration. */
  provider_label?: string;
  capabilities: ModelCapabilities;
  availability: ModelAvailability;
  routing: ModelRouting;
  configuration: Record<string, string>;
  provenance: Provenance;
  extensions?: Extensions;
}

export function validateModel(value: unknown): ModelContract {
  const issues: IssueList = [];
  const model = (expectRecord(issues, value, '$') ? value : {}) as Partial<ModelContract>;
  try {
    expectString(issues, model.model_id, '$.model_id');
    if (typeof model.model_id === 'string') {
      try {
        assertIdOf('model', model.model_id);
      } catch (error) {
        issues.push({ path: '$.model_id', message: (error as Error).message });
      }
    }
    expectString(issues, model.contract_version, '$.contract_version');
    expectString(issues, model.version, '$.version');
    if (typeof model.version === 'string' && !isVersion(model.version)) {
      issues.push({ path: '$.version', message: 'must be a semver string' });
    }
    expectString(issues, model.name, '$.name');
    if (model.provider_label !== undefined) expectString(issues, model.provider_label, '$.provider_label');
    if (expectRecord(issues, model.capabilities, '$.capabilities')) {
      const capabilities = model.capabilities;
      expectPositiveInteger(issues, capabilities.context_window, '$.capabilities.context_window');
      expectArray(issues, capabilities.analysis_levels, '$.capabilities.analysis_levels', { minLength: 1 });
      for (const flag of ['tool_calls', 'streaming', 'structured_output'] as const) {
        check(issues, typeof capabilities[flag] === 'boolean', `$.capabilities.${flag}`, 'must be a boolean');
      }
    }
    expectEnum(issues, model.availability, '$.availability', MODEL_AVAILABILITY);
    if (expectRecord(issues, model.routing, '$.routing')) {
      const routing = model.routing;
      expectArray(issues, routing.preferred_model_ids, '$.routing.preferred_model_ids');
      expectEnum(issues, routing.fallback, '$.routing.fallback', ['fail', 'degrade', 'escalate']);
      expectArray(issues, routing.constraints, '$.routing.constraints');
    }
    if (expectRecord(issues, model.configuration, '$.configuration')) {
      for (const [key, value] of Object.entries(model.configuration)) {
        if (typeof value !== 'string') issues.push({ path: `$.configuration.${key}`, message: 'must be a string' });
      }
    }
    validateProvenance(issues, model.provenance, '$.provenance');
  } finally {
    finish('ModelContract', issues);
  }
  return model as ModelContract;
}
