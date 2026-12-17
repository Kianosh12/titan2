import type { IssueList } from '../validation.js';
import { expectArray, expectIsoTimestamp, expectNonNegativeNumber, expectRecord, expectString, finish } from '../validation.js';
import { isVersion } from '../version.js';
import type { MissionId } from '../ids.js';
import { assertIdOf } from '../ids.js';
import type { BrainId, TeamId, UnitId } from '../ids.js';
import type { ResourceBudget, Extensions } from './common.js';
import { validateBudget } from './common.js';
import type { EvaluationCriterion } from './evaluation.js';
import { validateCriteria } from './evaluation.js';

/**
 * Phase 1 defines the mission vocabulary only. Who plans or executes a mission is
 * a later-phase concern; the foundation guarantees stable states, budgets and
 * evidence requirements.
 */
export const MISSION_STATES = [
  'created',
  'initializing',
  'ready',
  'running',
  'waiting',
  'paused',
  'completed',
  'failed',
  'cancelled',
] as const;
export type MissionState = (typeof MISSION_STATES)[number];

export const MISSION_PRIORITIES = ['low', 'normal', 'high', 'critical'] as const;
export type MissionPriority = (typeof MISSION_PRIORITIES)[number];

export interface MissionOwnership {
  brain_id: BrainId;
  unit_id?: UnitId;
  team_id?: TeamId;
}

export interface MissionDefinition {
  mission_id: MissionId;
  contract_version: string;
  version: string;
  title: string;
  objective: string;
  constraints: string[];
  ownership: MissionOwnership;
  priority: MissionPriority;
  budget: ResourceBudget;
  criteria: EvaluationCriterion[];
  deadline?: string;
  extensions?: Extensions;
}

export interface MissionTransition {
  from: MissionState;
  to: MissionState;
  at: string;
  reason: string;
}

export interface MissionRecord {
  mission_id: MissionId;
  state: MissionState;
  attempts: number;
  transitions: MissionTransition[];
  resumed_from?: MissionState;
}

export function validateMissionDefinition(value: unknown): MissionDefinition {
  const issues: IssueList = [];
  const mission = (expectRecord(issues, value, '$') ? value : {}) as Partial<MissionDefinition>;
  try {
    expectString(issues, mission.mission_id, '$.mission_id');
    if (typeof mission.mission_id === 'string') {
      try {
        assertIdOf('mission', mission.mission_id);
      } catch (error) {
        issues.push({ path: '$.mission_id', message: (error as Error).message });
      }
    }
    expectString(issues, mission.contract_version, '$.contract_version');
    expectString(issues, mission.version, '$.version');
    if (typeof mission.version === 'string' && !isVersion(mission.version)) {
      issues.push({ path: '$.version', message: 'must be a semver string' });
    }
    expectString(issues, mission.title, '$.title');
    expectString(issues, mission.objective, '$.objective', { minLength: 16 });
    expectArray(issues, mission.constraints, '$.constraints', { minLength: 1 });
    if (expectRecord(issues, mission.ownership, '$.ownership')) {
      const ownership = mission.ownership as Partial<MissionOwnership>;
      expectString(issues, ownership.brain_id, '$.ownership.brain_id');
    }
    if (!mission.priority || !MISSION_PRIORITIES.includes(mission.priority)) {
      issues.push({ path: '$.priority', message: `must be one of: ${MISSION_PRIORITIES.join(', ')}` });
    }
    validateBudget(issues, mission.budget, '$.budget');
    validateCriteria(issues, mission.criteria, '$.criteria', 1);
    if (mission.deadline !== undefined) expectIsoTimestamp(issues, mission.deadline, '$.deadline');
  } finally {
    finish('MissionDefinition', issues);
  }
  return mission as MissionDefinition;
}
