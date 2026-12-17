import type { IssueList } from '../validation.js';
import { expectArray, expectEnum, expectRecord, expectString, finish } from '../validation.js';
import { isVersion } from '../version.js';
import type { CapabilityId, EvidenceId } from '../ids.js';
import { assertIdOf } from '../ids.js';
import type { Extensions } from './common.js';

/**
 * Capability maturity is evidence-driven, not declarative: a definition may be
 * at most "documented" until something real executes it. Phase 1 does not
 * promote capabilities; it only defines the ladder and validates it.
 */
export const CAPABILITY_LEVELS = [
  'unavailable',
  'discovered',
  'documented',
  'configured',
  'tested',
  'verified',
] as const;
export type CapabilityLevel = (typeof CAPABILITY_LEVELS)[number];

const RANK: Record<Exclude<CapabilityLevel, 'unavailable'>, number> = {
  discovered: 0,
  documented: 1,
  configured: 2,
  tested: 3,
  verified: 4,
};

export function capabilityAtLeast(level: CapabilityLevel, required: CapabilityLevel): boolean {
  if (level === 'unavailable' || required === 'unavailable') return level === required;
  return RANK[level] >= RANK[required];
}

export function validatedLevel(level: CapabilityLevel): CapabilityLevel {
  return level;
}

export interface Capability {
  capability_id: CapabilityId;
  version: string;
  name: string;
  domain: string;
  level: CapabilityLevel;
  evidence_ids: EvidenceId[];
  constraints: string[];
  extensions?: Extensions;
}

export function validateCapability(value: unknown): Capability {
  const issues: IssueList = [];
  const capability = (expectRecord(issues, value, '$') ? value : {}) as Partial<Capability>;
  try {
    expectString(issues, capability.capability_id, '$.capability_id');
    if (typeof capability.capability_id === 'string') {
      try {
        assertIdOf('capability', capability.capability_id);
      } catch (error) {
        issues.push({ path: '$.capability_id', message: (error as Error).message });
      }
    }
    expectString(issues, capability.version, '$.version');
    if (typeof capability.version === 'string' && !isVersion(capability.version)) {
      issues.push({ path: '$.version', message: 'must be a semver string' });
    }
    expectString(issues, capability.name, '$.name');
    expectString(issues, capability.domain, '$.domain');
    expectEnum(issues, capability.level, '$.level', CAPABILITY_LEVELS);
    if (expectArray(issues, capability.evidence_ids, '$.evidence_ids')) {
      capability.evidence_ids!.forEach((id, index) => {
        expectString(issues, id, `$.evidence_ids[${index}]`);
        if (typeof id === 'string') {
          try {
            assertIdOf('evidence', id);
          } catch (error) {
            issues.push({ path: `$.evidence_ids[${index}]`, message: (error as Error).message });
          }
        }
      });
      if ((capability.level === 'tested' || capability.level === 'verified') && capability.evidence_ids!.length === 0) {
        issues.push({ path: '$.evidence_ids', message: `level "${capability.level}" requires at least one evidence id` });
      }
    }
    expectArray(issues, capability.constraints, '$.constraints');
  } finally {
    finish('Capability', issues);
  }
  return capability as Capability;
}
