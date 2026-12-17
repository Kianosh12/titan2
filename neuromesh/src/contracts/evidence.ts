import type { IssueList } from '../validation.js';
import {
  expectArray,
  expectEnum,
  expectIsoTimestamp,
  expectRecord,
  expectString,
  finish,
} from '../validation.js';
import type { EvidenceId } from '../ids.js';
import { assertIdOf } from '../ids.js';
import type { Provenance } from './common.js';
import { validateProvenance } from './common.js';

export const EVIDENCE_LEVELS = ['claimed', 'executed', 'verified', 'failed'] as const;
export type EvidenceLevel = (typeof EVIDENCE_LEVELS)[number];

export const EVIDENCE_KINDS = [
  'test_run',
  'command_output',
  'artifact',
  'review',
  'attestation',
  'source_inspection',
] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export interface EvidenceProducer {
  kind: 'agent' | 'team' | 'brain' | 'runtime' | 'human';
  id: string;
}

export interface EvidenceArtifact {
  uri: string;
  sha256?: string;
  bytes?: number;
}

export interface Evidence {
  evidence_id: EvidenceId;
  version: string;
  kind: EvidenceKind;
  level: EvidenceLevel;
  subject: string;
  summary: string;
  produced_by: EvidenceProducer;
  artifact?: EvidenceArtifact;
  criterion_ids: string[];
  captured_at: string;
  provenance: Provenance;
}

const LEVEL_RANK: Record<EvidenceLevel, number> = { claimed: 0, executed: 1, verified: 2, failed: -1 };

/** "verified" is the only level that satisfies a verified requirement; failed satisfies nothing. */
export function evidenceAtLeast(level: EvidenceLevel, required: EvidenceLevel): boolean {
  if (level === 'failed') return false;
  return LEVEL_RANK[level] >= LEVEL_RANK[required];
}

const SHA256_HEX = /^[a-f0-9]{64}$/;

/** General artifact-integrity rule: any verified artefact must carry a full lowercase SHA-256. */
export function isSha256Hex(value: string): boolean {
  return SHA256_HEX.test(value);
}

export function validateEvidence(value: unknown): Evidence {
  const issues: IssueList = [];
  const evidence = (expectRecord(issues, value, '$') ? value : {}) as Partial<Evidence>;
  try {
    expectString(issues, evidence.evidence_id, '$.evidence_id');
    if (typeof evidence.evidence_id === 'string') {
      try {
        assertIdOf('evidence', evidence.evidence_id);
      } catch (error) {
        issues.push({ path: '$.evidence_id', message: (error as Error).message });
      }
    }
    expectString(issues, evidence.version, '$.version');
    expectEnum(issues, evidence.kind, '$.kind', EVIDENCE_KINDS);
    expectEnum(issues, evidence.level, '$.level', EVIDENCE_LEVELS);
    expectString(issues, evidence.subject, '$.subject');
    expectString(issues, evidence.summary, '$.summary', { minLength: 8 });
    if (expectRecord(issues, evidence.produced_by, '$.produced_by')) {
      expectEnum(issues, evidence.produced_by.kind, '$.produced_by.kind', ['agent', 'team', 'brain', 'runtime', 'human']);
      expectString(issues, evidence.produced_by.id, '$.produced_by.id');
    }
    if (evidence.artifact !== undefined && expectRecord(issues, evidence.artifact, '$.artifact')) {
      expectString(issues, evidence.artifact.uri, '$.artifact.uri');
      if (evidence.artifact.sha256 !== undefined && !isSha256Hex(evidence.artifact.sha256)) {
        issues.push({ path: '$.artifact.sha256', message: 'must be a lowercase hex SHA-256 (64 characters)' });
      }
      if (evidence.level === 'verified' && !evidence.artifact.sha256) {
        issues.push({ path: '$.artifact.sha256', message: 'a verified evidence artifact requires a SHA-256' });
      }
    } else if (evidence.level === 'verified') {
      issues.push({ path: '$.artifact', message: 'verified evidence requires an artifact' });
    }
    expectArray(issues, evidence.criterion_ids, '$.criterion_ids');
    expectIsoTimestamp(issues, evidence.captured_at, '$.captured_at');
    validateProvenance(issues, evidence.provenance, '$.provenance');
  } finally {
    finish('Evidence', issues);
  }
  return evidence as Evidence;
}
