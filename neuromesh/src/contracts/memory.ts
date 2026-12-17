import type { IssueList } from '../validation.js';
import { check, expectEnum, expectIsoTimestamp, expectRecord, expectString, finish } from '../validation.js';
import type { EvidenceId, MemoryId } from '../ids.js';
import { assertIdOf } from '../ids.js';
import type { Provenance } from './common.js';
import { validateProvenance } from './common.js';

export const MEMORY_KINDS = ['working', 'episodic', 'semantic', 'procedural'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

export const MEMORY_SCOPES = ['agent', 'team', 'central', 'mission'] as const;
export type MemoryScope = (typeof MEMORY_SCOPES)[number];

export interface MemoryContent {
  format: 'text' | 'json';
  value: unknown;
}

export interface MemoryRetention {
  policy: 'session' | 'mission' | 'persistent';
  ttl_ms?: number;
}

export interface MemoryRecord {
  memory_id: MemoryId;
  contract_version: string;
  kind: MemoryKind;
  scope: MemoryScope;
  owner_id: string;
  content: MemoryContent;
  provenance: Provenance;
  created_at: string;
  retention: MemoryRetention;
  confidence?: number;
}

export interface MemoryQuery {
  kinds?: MemoryKind[];
  scope?: MemoryScope;
  owner_id?: string;
  text?: string;
  limit?: number;
}

/** Storage is injected; Phase 1 defines the boundary and one in-memory adapter. */
export interface MemoryStore {
  write(record: MemoryRecord): void;
  read(memory_id: MemoryId): MemoryRecord | undefined;
  query(query: MemoryQuery): MemoryRecord[];
  forget(memory_id: MemoryId): boolean;
}

export const KNOWLEDGE_NODE_KINDS = ['concept', 'entity', 'procedure', 'fact'] as const;
export type KnowledgeNodeKind = (typeof KNOWLEDGE_NODE_KINDS)[number];

export interface KnowledgeNode {
  node_id: string;
  kind: KnowledgeNodeKind;
  label: string;
  attributes: Record<string, string | number | boolean>;
  evidence_ids: EvidenceId[];
  provenance: Provenance;
}

export interface KnowledgeEdge {
  from: string;
  to: string;
  relation: 'supports' | 'contradicts' | 'depends_on' | 'part_of' | 'derived_from';
  weight: number;
}

export interface KnowledgeGraph {
  upsert(node: KnowledgeNode): void;
  link(edge: KnowledgeEdge): void;
  neighbors(node_id: string, relation?: KnowledgeEdge['relation']): KnowledgeNode[];
  query(label: string, limit?: number): KnowledgeNode[];
}

export function validateMemoryRecord(value: unknown): MemoryRecord {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<MemoryRecord>;
  try {
    expectString(issues, record.memory_id, '$.memory_id');
    if (typeof record.memory_id === 'string') {
      try {
        assertIdOf('memory', record.memory_id);
      } catch (error) {
        issues.push({ path: '$.memory_id', message: (error as Error).message });
      }
    }
    expectString(issues, record.contract_version, '$.contract_version');
    expectEnum(issues, record.kind, '$.kind', MEMORY_KINDS);
    expectEnum(issues, record.scope, '$.scope', MEMORY_SCOPES);
    expectString(issues, record.owner_id, '$.owner_id');
    if (expectRecord(issues, record.content, '$.content')) {
      expectEnum(issues, record.content.format, '$.content.format', ['text', 'json']);
      if (record.content.format === 'text' && typeof record.content.value !== 'string') {
        issues.push({ path: '$.content.value', message: 'text memory requires a string value' });
      }
    }
    validateProvenance(issues, record.provenance, '$.provenance');
    expectIsoTimestamp(issues, record.created_at, '$.created_at');
    if (expectRecord(issues, record.retention, '$.retention')) {
      expectEnum(issues, record.retention.policy, '$.retention.policy', ['session', 'mission', 'persistent']);
      if (record.retention.ttl_ms !== undefined) {
        check(
          issues,
          Number.isFinite(record.retention.ttl_ms) && record.retention.ttl_ms > 0,
          '$.retention.ttl_ms',
          'must be a positive number',
        );
      }
    }
    if (record.confidence !== undefined) {
      check(
        issues,
        typeof record.confidence === 'number' && record.confidence >= 0 && record.confidence <= 1,
        '$.confidence',
        'must be a number in [0, 1]',
      );
    }
  } finally {
    finish('MemoryRecord', issues);
  }
  return record as MemoryRecord;
}

export function validateKnowledgeNode(value: unknown): KnowledgeNode {
  const issues: IssueList = [];
  const node = (expectRecord(issues, value, '$') ? value : {}) as Partial<KnowledgeNode>;
  try {
    expectString(issues, node.node_id, '$.node_id');
    expectEnum(issues, node.kind, '$.kind', KNOWLEDGE_NODE_KINDS);
    expectString(issues, node.label, '$.label');
    expectRecord(issues, node.attributes, '$.attributes');
    if (!Array.isArray(node.evidence_ids)) {
      issues.push({ path: '$.evidence_ids', message: 'must be an array' });
    }
    validateProvenance(issues, node.provenance, '$.provenance');
  } finally {
    finish('KnowledgeNode', issues);
  }
  return node as KnowledgeNode;
}
