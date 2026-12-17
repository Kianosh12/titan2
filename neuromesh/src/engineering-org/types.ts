/**
 * Typed source-of-truth for the NeuroMesh engineering organization: 11 teams,
 * 119 specialties, their core agents, sub-agents, skills and tools.
 *
 * These shapes are deliberately *catalog* shapes, not contract shapes. They are
 * projected onto the real Phase 1 contracts (AgentDefinition, SubAgentContract,
 * SkillDefinition, ToolContract, Team, OrganizationalUnit, BrainContract) in
 * compose.ts, so nothing here can drift from what the runtime validates.
 */
import type { AvailabilityState } from '../contracts/resource.js';
import type { EvidenceLevel } from '../contracts/evidence.js';
import type { MeasureKind } from '../contracts/evaluation.js';

export const TEAM_KEYS = [
  'network',
  'os',
  'ai',
  'backend',
  'frontend',
  'security',
  'deployment',
  'test',
  'quality',
  'architecture',
  'connector',
] as const;
export type TeamKey = (typeof TEAM_KEYS)[number];

/** Capability families group reusable skills and tools; a specialty selects families. */
export const SKILL_FAMILIES = [
  'discovery',
  'design',
  'risk',
  'analysis',
  'implementation',
  'change',
  'verification',
  'security',
  'performance',
  'reliability',
  'accessibility',
  'automation',
  'documentation',
  'governance',
] as const;
export type SkillFamily = (typeof SKILL_FAMILIES)[number];

export interface Deliverable {
  readonly name: string;
  readonly description: string;
}

export interface SpecialtyProfile {
  /** Stable catalog key, e.g. `net.architecture-design`. Never reused across teams. */
  readonly id: string;
  readonly team: TeamKey;
  readonly name: string;
  /** One-sentence professional mission: what this specialty is accountable for. */
  readonly mission: string;
  /** Domain knowledge the agent must reason with (4-6 items). */
  readonly knowledge: readonly string[];
  /** Normative standards the work is judged against (3-5 items). */
  readonly standards: readonly string[];
  /** Primary deliverables this specialty owns (3-4 items). */
  readonly deliverables: readonly Deliverable[];
  /** Failure modes the agent must watch for (3-4 items). */
  readonly failure_modes: readonly string[];
  /** Measurable quality metrics (3-4 items). */
  readonly metrics: readonly string[];
  /** Related specialties this one hands off to or receives from. */
  readonly secondary: readonly string[];
  /** Capability families; skills and tools are bound from these. */
  readonly families: readonly SkillFamily[];
}

export interface SubTeamSpec {
  readonly key: string;
  readonly name: string;
  readonly mission: string;
  /** Specialty catalog ids grouped under this sub-team. */
  readonly specialties: readonly string[];
}

export interface TeamEvaluation {
  readonly criterion: string;
  readonly description: string;
  readonly measure: MeasureKind;
  readonly threshold: number;
  readonly weight: number;
  readonly evidence: EvidenceLevel;
}

export interface TeamSpec {
  readonly key: TeamKey;
  readonly name: string;
  readonly domain: string;
  readonly mission: string;
  readonly responsibilities: readonly string[];
  readonly boundaries: readonly string[];
  readonly sub_teams: readonly SubTeamSpec[];
  readonly coordination: readonly string[];
  readonly handoff: readonly string[];
  readonly cross_team: readonly string[];
  readonly evidence_standards: readonly string[];
  readonly evaluation: readonly TeamEvaluation[];
  readonly brain_charter: string;
  readonly brain_decision_rights: readonly string[];
  readonly brain_escalation: readonly string[];
}

export interface CoreRoleSpec {
  readonly key: 'lead' | 'builder' | 'verifier';
  readonly name: string;
  /** Suffix used in agent ids: `agt_<team>-<specialty>.<role>`. */
  readonly label: string;
  readonly rank: number;
}

export interface SubAgentScope {
  readonly key: string;
  /** Verb phrase that starts the purpose sentence. */
  readonly action: string;
  /** What this scope is allowed to touch. */
  readonly focus: string;
  readonly output: string;
}

export interface SkillSpec {
  readonly key: string;
  readonly name: string;
  readonly family: SkillFamily;
  readonly domain: string;
  readonly description: string;
  readonly instructions: string;
  readonly dependencies: readonly string[];
  readonly tool_keys: readonly string[];
  readonly input: { readonly name: string; readonly fields: readonly string[] };
  readonly output: { readonly name: string; readonly fields: readonly string[] };
  readonly procedure: readonly string[];
  readonly checks: readonly string[];
  readonly sources: readonly string[];
}

export interface ToolSpec {
  readonly key: string;
  readonly name: string;
  readonly domain: string;
  readonly description: string;
  readonly families: readonly SkillFamily[];
  readonly input: { readonly name: string; readonly fields: readonly string[] };
  readonly output: { readonly name: string; readonly fields: readonly string[] };
  readonly scopes: readonly string[];
  readonly requires_approval: boolean;
  readonly availability: AvailabilityState;
  /** `available` only when a callable backend exists in this repository. */
  readonly status: 'available' | 'proposed' | 'not_implemented';
  readonly execution: string;
  readonly errors: readonly string[];
  readonly dependencies: readonly string[];
  readonly sources: readonly string[];
}

export interface SourceEntry {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly license: string;
  readonly note: string;
}
