/**
 * Branded identifiers. Every cross-contract reference is a branded string so a
 * SkillId can never be assigned where an AgentId is expected, without runtime
 * dependency on a particular storage layer.
 */
declare const brand: unique symbol;
type Branded<B extends string> = string & { readonly [brand]: B };

export type MissionId = Branded<'MissionId'>;
export type BrainId = Branded<'BrainId'>;
export type AgentId = Branded<'AgentId'>;
export type UnitId = Branded<'UnitId'>;
export type TeamId = Branded<'TeamId'>;
export type SkillId = Branded<'SkillId'>;
export type SubAgentId = Branded<'SubAgentId'>;
export type ToolId = Branded<'ToolId'>;
export type ModelId = Branded<'ModelId'>;
export type CapabilityId = Branded<'CapabilityId'>;
export type ResourceId = Branded<'ResourceId'>;
export type EvidenceId = Branded<'EvidenceId'>;
export type EventId = Branded<'EventId'>;
export type MemoryId = Branded<'MemoryId'>;
export type EvaluationId = Branded<'EvaluationId'>;
export type AdaptationId = Branded<'AdaptationId'>;
export type DecisionId = Branded<'DecisionId'>;

export const ID_PREFIXES = {
  mission: 'msn',
  brain: 'brn',
  agent: 'agt',
  unit: 'unt',
  team: 'tm',
  skill: 'skl',
  subagent: 'sub',
  tool: 'tol',
  model: 'mdl',
  capability: 'cap',
  resource: 'res',
  evidence: 'evd',
  event: 'evt',
  memory: 'mem',
  evaluation: 'eva',
  adaptation: 'adp',
  decision: 'dec',
} as const;

export type IdKind = keyof typeof ID_PREFIXES;

const ID_PATTERN = /^([a-z]{2,5})_([A-Za-z0-9][A-Za-z0-9._-]{0,127})$/;

export function makeId<K extends IdKind>(kind: K, slug: string): string {
  const prefix = ID_PREFIXES[kind];
  const cleaned = slug
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!cleaned) throw new Error(`makeId(${kind}): slug must contain at least one alphanumeric character`);
  return `${prefix}_${cleaned}`;
}

export function isIdOf(kind: IdKind, value: string): boolean {
  const match = ID_PATTERN.exec(value);
  return match !== null && match[1] === ID_PREFIXES[kind];
}

export function assertIdOf(kind: IdKind, value: string): void {
  if (!isIdOf(kind, value)) {
    throw new Error(`expected ${kind} id with prefix "${ID_PREFIXES[kind]}_", received "${value}"`);
  }
}

/** Random identifier for runtime-created instances. Uses Web Crypto, available in Node and Workers. */
export function newId(kind: IdKind): string {
  return `${ID_PREFIXES[kind]}_${crypto.randomUUID()}`;
}
