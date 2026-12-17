import type { IssueList } from '../validation.js';
import { check, expectArray, expectIsoTimestamp, expectRecord, expectString, finish } from '../validation.js';
import { isVersion } from '../version.js';
import type { BrainId, DecisionId, EvidenceId, MissionId } from '../ids.js';
import { assertIdOf } from '../ids.js';
import type { DecisionRight } from './brain.js';
import { DECISION_RIGHTS } from './brain.js';
import type { Provenance } from './common.js';
import { validateProvenance } from './common.js';

export const BRAIN_DECISION_TYPES = [
  'planning',
  'decomposition',
  'delegation',
  'assignment',
  'execution_authorization',
  'evidence_acceptance',
  'escalation',
  'arbitration',
  'evaluation',
] as const;
export type BrainDecisionType = (typeof BRAIN_DECISION_TYPES)[number];

export const DECISION_REFERENCE_KINDS = ['mission', 'event', 'evidence', 'artifact', 'message', 'memory'] as const;
export type DecisionReferenceKind = (typeof DECISION_REFERENCE_KINDS)[number];

/** An auditable rationale, not a reasoning transcript. */
export const MAX_RATIONALE_CHARS = 2000;
export const MAX_ALTERNATIVES = 8;

/** Field names that would smuggle a raw reasoning trace into a stored decision. */
export const RAW_REASONING_KEYS: readonly string[] = [
  'chain_of_thought',
  'chain-of-thought',
  'cot',
  'raw_reasoning',
  'reasoning_trace',
  'internal_monologue',
  'scratchpad',
  'thoughts',
] as const;

const DECISION_ID = /^dec_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ARTIFACT_REF = /^[a-z]{2,5}_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface DecisionScope {
  domains: string[];
  mission_ids: MissionId[];
  unit_ids: string[];
  team_ids: string[];
}

export interface DecisionReference {
  kind: DecisionReferenceKind;
  id: string;
}

export interface DecisionAuthorityContext {
  right: DecisionRight;
  /** Name of the authority area the caller enforced; validated by the authority layer. */
  area: string;
  grant_id?: string;
  arbitration_id?: string;
}

export interface BrainDecision {
  decision_id: DecisionId;
  mission_id: MissionId;
  brain_id: BrainId;
  decision_type: BrainDecisionType;
  authority_context: DecisionAuthorityContext;
  scope: DecisionScope;
  input_references: DecisionReference[];
  evidence_references: EvidenceId[];
  rationale_summary: string;
  selected_action: string;
  alternatives: string[];
  confidence: number;
  created_at: string;
  version: string;
  provenance: Provenance;
}

export interface BrainDecisionContext {
  known_evidence_ids?: readonly string[];
  known_input_ids?: readonly string[];
  max_rationale_chars?: number;
}

/** Bounded, deterministic scan for reasoning-transcript fields. */
export function findRawReasoningFields(value: unknown, maxDepth = 4): string[] {
  const found: string[] = [];
  const walk = (node: unknown, path: string, depth: number): void => {
    if (depth > maxDepth || node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach((entry, index) => walk(entry, `${path}[${index}]`, depth + 1));
      return;
    }
    for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      if (RAW_REASONING_KEYS.includes(key.toLowerCase())) found.push(`${path}.${key}`);
      walk(child, `${path}.${key}`, depth + 1);
    }
  };
  walk(value, '$', 0);
  return found;
}

function idPatternFor(kind: DecisionReferenceKind): RegExp | null {
  switch (kind) {
    case 'mission':
      return /^msn_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
    case 'event':
      return /^evt_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
    case 'evidence':
      return /^evd_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
    case 'memory':
      return /^mem_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
    default:
      return ARTIFACT_REF;
  }
}

export function validateBrainDecision(value: unknown, context: BrainDecisionContext = {}): BrainDecision {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<BrainDecision>;

  if (typeof record.decision_id === 'string') {
    expectString(issues, record.decision_id, '$.decision_id', { pattern: DECISION_ID });
  } else {
    try {
      assertIdOf('decision', String(record.decision_id));
    } catch (error) {
      issues.push({ path: '$.decision_id', message: (error as Error).message });
    }
  }
  try {
    assertIdOf('mission', String(record.mission_id));
  } catch (error) {
    issues.push({ path: '$.mission_id', message: (error as Error).message });
  }
  try {
    assertIdOf('brain', String(record.brain_id));
  } catch (error) {
    issues.push({ path: '$.brain_id', message: (error as Error).message });
  }
  check(
    issues,
    typeof record.decision_type === 'string' && (BRAIN_DECISION_TYPES as readonly string[]).includes(record.decision_type),
    '$.decision_type',
    `must be one of: ${BRAIN_DECISION_TYPES.join(', ')}`,
  );

  if (expectRecord(issues, record.authority_context, '$.authority_context')) {
    const authority = record.authority_context as Partial<DecisionAuthorityContext>;
    check(
      issues,
      typeof authority.right === 'string' && (DECISION_RIGHTS as readonly string[]).includes(authority.right),
      '$.authority_context.right',
      `must be one of: ${DECISION_RIGHTS.join(', ')}`,
    );
    expectString(issues, authority.area, '$.authority_context.area');
    if (authority.grant_id !== undefined) expectString(issues, authority.grant_id, '$.authority_context.grant_id');
    if (authority.arbitration_id !== undefined) {
      expectString(issues, authority.arbitration_id, '$.authority_context.arbitration_id');
    }
  }

  if (expectRecord(issues, record.scope, '$.scope')) {
    const scope = record.scope as Partial<DecisionScope>;
    if (expectArray(issues, scope.domains, '$.scope.domains')) {
      scope.domains!.forEach((domain, index) => expectString(issues, domain, `$.scope.domains[${index}]`));
    }
    for (const key of ['mission_ids', 'unit_ids', 'team_ids'] as const) {
      if (expectArray(issues, scope[key], `$.scope.${key}`)) {
        (scope[key] as unknown[]).forEach((entry, index) => expectString(issues, entry, `$.scope.${key}[${index}]`));
      }
    }
  }

  if (expectArray(issues, record.input_references, '$.input_references')) {
    record.input_references!.forEach((reference, index) => {
      const path = `$.input_references[${index}]`;
      if (!expectRecord(issues, reference, path)) return;
      const kind = reference.kind as DecisionReferenceKind;
      check(
        issues,
        typeof kind === 'string' && (DECISION_REFERENCE_KINDS as readonly string[]).includes(kind),
        `${path}.kind`,
        `must be one of: ${DECISION_REFERENCE_KINDS.join(', ')}`,
      );
      expectString(issues, reference.id, `${path}.id`);
      const pattern = idPatternFor(kind);
      if (pattern && typeof reference.id === 'string' && !pattern.test(reference.id)) {
        issues.push({ path: `${path}.id`, message: `must match ${pattern}` });
      }
      if (context.known_input_ids && typeof reference.id === 'string' && !context.known_input_ids.includes(reference.id)) {
        issues.push({ path: `${path}.id`, message: `unknown input reference "${reference.id}"` });
      }
    });
  }

  if (expectArray(issues, record.evidence_references, '$.evidence_references')) {
    record.evidence_references!.forEach((evidence, index) => {
      const path = `$.evidence_references[${index}]`;
      expectString(issues, evidence, path);
      if (typeof evidence !== 'string') return;
      if (!/^evd_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(evidence)) {
        issues.push({ path, message: 'must be an evidence id' });
      } else if (context.known_evidence_ids && !context.known_evidence_ids.includes(evidence)) {
        issues.push({ path, message: `unknown evidence reference "${evidence}"` });
      }
    });
  }

  expectString(issues, record.rationale_summary, '$.rationale_summary', { minLength: 12 });
  const maxRationale = context.max_rationale_chars ?? MAX_RATIONALE_CHARS;
  if (typeof record.rationale_summary === 'string' && record.rationale_summary.length > maxRationale) {
    issues.push({
      path: '$.rationale_summary',
      message: `must be a summary of at most ${maxRationale} characters, not a reasoning transcript`,
    });
  }
  expectString(issues, record.selected_action, '$.selected_action', { minLength: 3 });
  if (expectArray(issues, record.alternatives, '$.alternatives')) {
    if (record.alternatives!.length > MAX_ALTERNATIVES) {
      issues.push({ path: '$.alternatives', message: `must list at most ${MAX_ALTERNATIVES} alternatives` });
    }
    record.alternatives!.forEach((alternative, index) => expectString(issues, alternative, `$.alternatives[${index}]`));
  }
  check(
    issues,
    typeof record.confidence === 'number' && Number.isFinite(record.confidence) && record.confidence >= 0 && record.confidence <= 1,
    '$.confidence',
    'must be a number between 0 and 1',
  );
  expectIsoTimestamp(issues, record.created_at, '$.created_at');
  expectString(issues, record.version, '$.version');
  if (typeof record.version === 'string' && !isVersion(record.version)) {
    issues.push({ path: '$.version', message: 'must be a semver string' });
  }
  validateProvenance(issues, record.provenance, '$.provenance');
  for (const path of findRawReasoningFields(value)) {
    issues.push({ path, message: 'raw reasoning traces are not persisted; record an auditable summary instead' });
  }
  finish('brain decision', issues);
  return value as BrainDecision;
}
