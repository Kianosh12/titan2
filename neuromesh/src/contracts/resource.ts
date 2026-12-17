import type { IssueList } from '../validation.js';
import { check, expectArray, expectEnum, expectNonNegativeNumber, expectRecord, expectString, finish } from '../validation.js';
import { isVersion } from '../version.js';
import type { ResourceId } from '../ids.js';
import { assertIdOf } from '../ids.js';
import type { Extensions } from './common.js';

export const RESOURCE_KINDS = ['tool', 'model', 'compute', 'storage', 'external_service', 'budget'] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

export const AVAILABILITY_STATES = ['available', 'degraded', 'unavailable', 'unknown'] as const;
export type AvailabilityState = (typeof AVAILABILITY_STATES)[number];

export const CAPACITY_UNITS = ['tokens', 'calls', 'ms', 'bytes', 'instances', 'credits'] as const;
export type CapacityUnit = (typeof CAPACITY_UNITS)[number];

export interface ResourceCapacity {
  units: number;
  unit: CapacityUnit;
}

export interface ResourceQuota {
  limit: number;
  window_ms?: number;
  max_concurrency?: number;
}

export interface ResourceAccess {
  scopes: string[];
  requires_approval: boolean;
}

export interface Resource {
  resource_id: ResourceId;
  contract_version: string;
  version: string;
  kind: ResourceKind;
  name: string;
  capacity: ResourceCapacity;
  quota: ResourceQuota;
  access: ResourceAccess;
  availability: AvailabilityState;
  extensions?: Extensions;
}

export function validateResource(value: unknown): Resource {
  const issues: IssueList = [];
  const resource = (expectRecord(issues, value, '$') ? value : {}) as Partial<Resource>;
  try {
    expectString(issues, resource.resource_id, '$.resource_id');
    if (typeof resource.resource_id === 'string') {
      try {
        assertIdOf('resource', resource.resource_id);
      } catch (error) {
        issues.push({ path: '$.resource_id', message: (error as Error).message });
      }
    }
    expectString(issues, resource.version, '$.version');
    expectString(issues, resource.contract_version, '$.contract_version');
    if (typeof resource.version === 'string' && !isVersion(resource.version)) {
      issues.push({ path: '$.version', message: 'must be a semver string' });
    }
    expectEnum(issues, resource.kind, '$.kind', RESOURCE_KINDS);
    expectString(issues, resource.name, '$.name');
    if (expectRecord(issues, resource.capacity, '$.capacity')) {
      expectNonNegativeNumber(issues, resource.capacity.units, '$.capacity.units');
      expectEnum(issues, resource.capacity.unit, '$.capacity.unit', CAPACITY_UNITS);
    }
    if (expectRecord(issues, resource.quota, '$.quota')) {
      expectNonNegativeNumber(issues, resource.quota.limit, '$.quota.limit');
      if (resource.capacity && typeof resource.capacity.units === 'number' && typeof resource.quota.limit === 'number') {
        check(
          issues,
          resource.quota.limit <= resource.capacity.units,
          '$.quota.limit',
          'quota limit cannot exceed capacity units',
        );
      }
      if (resource.quota.window_ms !== undefined) expectNonNegativeNumber(issues, resource.quota.window_ms, '$.quota.window_ms');
      if (resource.quota.max_concurrency !== undefined) expectNonNegativeNumber(issues, resource.quota.max_concurrency, '$.quota.max_concurrency');
    }
    if (expectRecord(issues, resource.access, '$.access')) {
      expectArray(issues, resource.access.scopes, '$.access.scopes', { minLength: 1 });
      check(issues, typeof resource.access.requires_approval === 'boolean', '$.access.requires_approval', 'must be a boolean');
    }
    expectEnum(issues, resource.availability, '$.availability', AVAILABILITY_STATES);
  } finally {
    finish('Resource', issues);
  }
  return resource as Resource;
}

export function resourceAvailable(resource: Resource): boolean {
  return resource.availability === 'available' || resource.availability === 'degraded';
}
