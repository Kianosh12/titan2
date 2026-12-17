/**
 * Phase 5 mission understanding.
 *
 * The brief keeps explicit user requirements and inferred assumptions apart.
 * Nothing here invents a value: an unknown stays unknown, an uncertainty keeps
 * its information gain as null unless the caller supplies a justified estimate.
 */
import type { FiniteScope } from '../contracts/scope-relations.js';
import type { QualityDimension } from '../intelligence/contracts.js';
import type { PlanNodeKind, ResourceBudget, RiskLevel } from './contracts.js';
import { HierarchyError } from '../hierarchy/errors.js';

export const UNDERSTANDING_CONTRACT_VERSION = '1.0.0' as const;

export const REQUIREMENT_SOURCES = ['explicit', 'inferred'] as const;
export type RequirementSource = (typeof REQUIREMENT_SOURCES)[number];

export const HIERARCHY_LEVELS = ['mission', 'team', 'specialist', 'subtask', 'verification'] as const;
export type HierarchyLevel = (typeof HIERARCHY_LEVELS)[number];

export interface RequirementItem {
  requirement_id: string;
  statement: string;
  source: RequirementSource;
  confidence: number;
  evidence_ids: string[];
}

export interface UncertaintyItem {
  uncertainty_id: string;
  statement: string;
  /** 0..1 or null when no calibrated value exists. Never fabricated. */
  information_gain: number | null;
  affects: 'plan' | 'model' | 'outcome';
  resolved_by: string | null;
}

export interface MissionScopeNode {
  level: HierarchyLevel;
  statement: string;
  parent: HierarchyLevel | null;
}

export interface MissionBrief {
  contract_version: string;
  brief_id: string;
  mission_id: string;
  objective: string;
  scope: FiniteScope;
  outcomes: RequirementItem[];
  constraints: RequirementItem[];
  acceptance_criteria: RequirementItem[];
  capability_needs: RequirementItem[];
  deliverables: RequirementItem[];
  assumptions: RequirementItem[];
  uncertainties: UncertaintyItem[];
  dependencies: string[];
  hierarchy: MissionScopeNode[];
  resource_limits: ResourceBudget;
  risk: RiskLevel;
  complexity: { score: number; basis: string };
  missing_information: string[];
  evidence_ids: string[];
}

export interface MissionBriefInput {
  brief_id: string;
  mission_id: string;
  objective: string;
  scope: FiniteScope;
  explicit: {
    outcomes: string[];
    constraints?: string[];
    acceptance_criteria?: string[];
    capabilities?: QualityDimension[];
    deliverables?: string[];
    dependencies?: string[];
  };
  assumptions?: { statement: string; confidence: number }[];
  uncertainties?: { statement: string; information_gain?: number | null; affects?: UncertaintyItem['affects']; resolved_by?: string | null }[];
  resource_limits?: Partial<ResourceBudget>;
  evidence_ids?: string[];
  risk?: RiskLevel;
}

let counter = 0;

/**
 * Requirement identity is content-derived, not a process-local counter: the
 * same mission reprocessed with the same requirement keeps its id, while two
 * distinct requirements (different kind, statement or occurrence) never share
 * one. Uncertainty ids stay per-build; nothing persists them across processes.
 */
const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

function stableHash(value: string): string {
  let hash = FNV_OFFSET;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function nextUncertaintyId(): string {
  counter += 1;
  return `unc_${counter}`;
}

type RequirementKind = 'outcome' | 'constraint' | 'acceptance' | 'capability' | 'deliverable' | 'assumption';

function requirementFactory(missionId: string) {
  const occurrences = new Map<string, number>();
  return (
    kind: RequirementKind,
    statement: string,
    source: RequirementSource,
    confidence: number,
    evidence_ids: string[] = [],
  ): RequirementItem => {
    const key = `${kind}\u0000${statement.trim()}`;
    const occurrence = occurrences.get(key) ?? 0;
    occurrences.set(key, occurrence + 1);
    const requirement_id = `req_${stableHash(`${missionId}\u0000${key}\u0000${occurrence}`)}`;
    return { requirement_id, statement, source, confidence, evidence_ids: [...evidence_ids] };
  };
}

export function buildMissionBrief(input: MissionBriefInput): MissionBrief {
  if (typeof input.objective !== 'string' || input.objective.trim().length === 0) throw new HierarchyError('invalid_contract', 'objective is required');
  const requirement = requirementFactory(input.mission_id);
  const outcomes = (input.explicit.outcomes.length > 0 ? input.explicit.outcomes : [input.objective]).map((statement) => requirement('outcome', statement, 'explicit', 1));
  const constraints = (input.explicit.constraints ?? []).map((statement) => requirement('constraint', statement, 'explicit', 1));
  const acceptance = (input.explicit.acceptance_criteria ?? []).map((statement) => requirement('acceptance', statement, 'explicit', 1));
  const capabilities = [...new Set(input.explicit.capabilities ?? [])];
  const capabilityNeeds = capabilities.map((capability) => requirement('capability', `requires ${capability}`, 'explicit', 1));
  const deliverables = (input.explicit.deliverables ?? []).map((statement) => requirement('deliverable', statement, 'explicit', 1));
  const assumptions = (input.assumptions ?? []).map((assumption) => {
    if (assumption.confidence > 1 || assumption.confidence < 0) throw new HierarchyError('invalid_contract', 'assumption confidence must be 0..1');
    return requirement('assumption', assumption.statement, 'inferred', assumption.confidence);
  });
  const uncertainties: UncertaintyItem[] = (input.uncertainties ?? []).map((uncertainty) => {
    const gain = uncertainty.information_gain ?? null;
    if (gain !== null && (gain > 1 || gain < 0)) throw new HierarchyError('invalid_contract', 'information gain must be 0..1 or null');
    return {
      uncertainty_id: nextUncertaintyId(),
      statement: uncertainty.statement,
      information_gain: gain,
      affects: uncertainty.affects ?? 'outcome',
      resolved_by: uncertainty.resolved_by ?? null,
    };
  });
  const missing: string[] = [];
  if (capabilities.length === 0) missing.push('required capabilities were not declared');
  if (acceptance.length === 0) missing.push('no acceptance criteria were declared');
  if (deliverables.length === 0) missing.push('no deliverables were declared');
  const risk = input.risk ?? deriveRisk(uncertainties, constraints.length);
  const complexityBasis = {
    outcomes: outcomes.length,
    capabilities: capabilities.length,
    uncertainties: uncertainties.length,
    dependencies: (input.explicit.dependencies ?? []).length,
  };
  const rawComplexity =
    0.25 * Math.min(1, outcomes.length / 3) +
    0.2 * Math.min(1, capabilities.length / 4) +
    0.25 * Math.min(1, uncertainties.length / 3) +
    0.15 * Math.min(1, complexityBasis.dependencies / 4) +
    0.15 * (risk === 'high' ? 1 : risk === 'medium' ? 0.5 : 0);
  return {
    contract_version: UNDERSTANDING_CONTRACT_VERSION,
    brief_id: input.brief_id,
    mission_id: input.mission_id,
    objective: input.objective,
    scope: {
      domains: [...input.scope.domains],
      mission_ids: [...(input.scope.mission_ids ?? [])],
      unit_ids: [...(input.scope.unit_ids ?? [])],
      team_ids: [...(input.scope.team_ids ?? [])],
    },
    outcomes,
    constraints,
    acceptance_criteria: acceptance,
    capability_needs: capabilityNeeds,
    deliverables,
    assumptions,
    uncertainties,
    dependencies: [...(input.explicit.dependencies ?? [])],
    hierarchy: hierarchyFor(input.objective, outcomes.length, capabilities.length > 0),
    resource_limits: {
      max_nodes: input.resource_limits?.max_nodes ?? 24,
      max_parallel: input.resource_limits?.max_parallel ?? 4,
      max_models: input.resource_limits?.max_models ?? 3,
      max_tokens: input.resource_limits?.max_tokens ?? null,
    },
    risk,
    complexity: { score: Math.round(Math.min(1, rawComplexity) * 100) / 100, basis: JSON.stringify(complexityBasis) },
    missing_information: missing,
    evidence_ids: [...(input.evidence_ids ?? [])],
  };
}

function deriveRisk(uncertainties: UncertaintyItem[], constraintCount: number): RiskLevel {
  const unresolved = uncertainties.filter((uncertainty) => uncertainty.resolved_by === null).length;
  if (unresolved >= 2 || constraintCount >= 3) return 'high';
  if (unresolved === 1 || constraintCount > 0) return 'medium';
  return 'low';
}

function hierarchyFor(objective: string, outcomes: number, hasCapabilities: boolean): MissionScopeNode[] {
  const hierarchy: MissionScopeNode[] = [{ level: 'mission', statement: objective, parent: null }];
  if (outcomes > 1) hierarchy.push({ level: 'team', statement: `${outcomes} outcome streams`, parent: 'mission' });
  if (hasCapabilities) hierarchy.push({ level: 'specialist', statement: 'capability-bound specialist work', parent: outcomes > 1 ? 'team' : 'mission' });
  hierarchy.push({ level: 'subtask', statement: 'dependency-ordered execution', parent: hasCapabilities ? 'specialist' : outcomes > 1 ? 'team' : 'mission' });
  hierarchy.push({ level: 'verification', statement: 'outcome verification before acceptance', parent: 'subtask' });
  return hierarchy;
}

export function explicitRequirements(brief: MissionBrief): RequirementItem[] {
  return [...brief.outcomes, ...brief.constraints, ...brief.acceptance_criteria, ...brief.capability_needs, ...brief.deliverables].filter(
    (item) => item.source === 'explicit',
  );
}

export function inferredAssumptions(brief: MissionBrief): RequirementItem[] {
  return brief.assumptions.filter((item) => item.source === 'inferred');
}

export interface InformationDecision {
  gather: boolean;
  reason: string;
  target_uncertainty_ids: string[];
  threshold: number;
}

/**
 * Decides whether more information is preferable to acting now. Only calibrated
 * gains count; uncertainties without a gain never trigger a detour on their own.
 */
export function decideInformationGathering(
  brief: MissionBrief,
  policy: { min_information_gain: number; max_unresolved_for_execution: number } = { min_information_gain: 0.5, max_unresolved_for_execution: 1 },
): InformationDecision {
  const unresolved = brief.uncertainties.filter((uncertainty) => uncertainty.resolved_by === null);
  const calibrated = unresolved.filter((uncertainty) => typeof uncertainty.information_gain === 'number');
  const targets = calibrated
    .filter((uncertainty) => (uncertainty.information_gain as number) >= policy.min_information_gain && uncertainty.affects !== 'model')
    .map((uncertainty) => uncertainty.uncertainty_id)
    .sort();
  if (targets.length > 0) {
    return { gather: true, reason: `calibrated information gain >= ${policy.min_information_gain}`, target_uncertainty_ids: targets, threshold: policy.min_information_gain };
  }
  if (unresolved.length > policy.max_unresolved_for_execution) {
    return {
      gather: false,
      reason: `${unresolved.length} unresolved uncertainties have no calibrated gain; executing with explicit uncertainty`,
      target_uncertainty_ids: unresolved.map((uncertainty) => uncertainty.uncertainty_id).sort(),
      threshold: policy.min_information_gain,
    };
  }
  return { gather: false, reason: 'uncertainty does not justify a detour', target_uncertainty_ids: [], threshold: policy.min_information_gain };
}

export function levelFor(kind: PlanNodeKind): HierarchyLevel {
  return kind;
}
