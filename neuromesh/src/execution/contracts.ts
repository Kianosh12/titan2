/**
 * Adaptive execution contracts (Stage 3).
 *
 * An execution graph is versioned and revisable. Every node carries its own
 * task version, so a re-queued task can never accept the result of the run it
 * replaced, and every revision is a declared, evidence-linked commit with
 * provenance. The trigger and rejection vocabularies are the accepted M2.5
 * replanning ones (extended, never duplicated) so a mission has one language
 * for "why did the plan change".
 */
import type { ReplanRejectionCode, ReplanTrigger, RevisionPolicy } from '../intelligence/replanning.js';
import { DEFAULT_REVISION_POLICY, REPLAN_TRIGGERS } from '../intelligence/replanning.js';

export const EXECUTION_CONTRACT_VERSION = '1.0.0' as const;

export const EXECUTION_NODE_STATUSES = [
  'pending',
  'running',
  'completed',
  'failed',
  'blocked',
  'cancelled',
] as const;
export type ExecutionNodeStatus = (typeof EXECUTION_NODE_STATUSES)[number];

/** Statuses that represent finished work whose evidence must survive a revision. */
export const TERMINAL_NODE_STATUSES: readonly ExecutionNodeStatus[] = ['completed', 'failed', 'blocked', 'cancelled'];

export interface ExecutionNode {
  node_id: string;
  agent_id: string;
  objective: string;
  depends_on: string[];
  /** Bumped on every change to this node's definition; results are matched to it. */
  task_version: number;
  /** Capabilities the task needs; a mismatch triggers a capability revision. */
  required_capabilities: string[];
  required_tools: string[];
  attempt: number;
}

export interface ExecutionGraph {
  contract_version: typeof EXECUTION_CONTRACT_VERSION;
  mission_id: string;
  graph_version: number;
  parent_version: number | null;
  nodes: ExecutionNode[];
  created_at: string;
}

export interface NodeObservation {
  node_id: string;
  status: ExecutionNodeStatus;
  /** The version the result belongs to; a mismatch is a stale result. */
  task_version: number;
  error: string | null;
  evidence_ids: string[];
  observed_at: string;
  /** Capabilities the execution found missing, when it reported any. */
  missing_capabilities: string[];
}

/** The trigger vocabulary: M2.5's triggers plus execution-only observations. */
export const EXECUTION_ONLY_TRIGGERS = [
  'observation',
  'capability_mismatch',
  'ambiguous_outcome',
  'review_correction',
] as const;

export const EXECUTION_TRIGGERS = [...REPLAN_TRIGGERS, ...EXECUTION_ONLY_TRIGGERS] as const;
export type ExecutionTrigger = ReplanTrigger | (typeof EXECUTION_ONLY_TRIGGERS)[number];

export type GraphChangeKind = 'add' | 'remove' | 'modify' | 'reassign';

export interface GraphChange {
  kind: GraphChangeKind;
  /** The node after the change (`remove` carries the node being removed). */
  node: ExecutionNode;
}

export interface RevisionProposal {
  mission_id: string;
  /** The graph version the proposal was computed against. */
  expected_graph_version: number;
  trigger: ExecutionTrigger;
  reason: string;
  evidence_ids: string[];
  changes: GraphChange[];
  observed_at: string;
}

export const EXECUTION_ONLY_REJECTION_CODES = [
  'stale_version',
  'evidence_missing',
  'unknown_node',
  'dangling_dependency',
  'cycle_detected',
  'duplicate_node',
  'node_limit',
  'evidence_regression',
] as const;

export const REVISION_REJECTION_CODES = [
  ...new Set<ReplanRejectionCode | (typeof EXECUTION_ONLY_REJECTION_CODES)[number]>([
    'revision_limit',
    'switch_limit',
    'replan_loop',
    'invalid_evidence',
    'invalid_step',
    'no_change',
    'undeclared_change',
    'completed_task_modified',
    'authority_expansion',
    ...EXECUTION_ONLY_REJECTION_CODES,
  ]),
] as const;
export type RevisionRejectionCode = (typeof REVISION_REJECTION_CODES)[number];

export interface RevisionRejection {
  status: 'rejected';
  code: RevisionRejectionCode;
  issues: string[];
}

export interface RevisionRecord {
  contract_version: typeof EXECUTION_CONTRACT_VERSION;
  revision_id: string;
  mission_id: string;
  graph_version: number;
  parent_version: number;
  trigger: ExecutionTrigger;
  reason: string;
  evidence_ids: string[];
  added: string[];
  removed: string[];
  modified: string[];
  reassigned: string[];
  /** Completed nodes whose result and evidence were carried through. */
  preserved_completed: string[];
  signature: string;
  created_at: string;
}

export interface RevisionAccepted {
  status: 'accepted';
  graph: ExecutionGraph;
  record: RevisionRecord;
}

export type RevisionOutcome = RevisionAccepted | RevisionRejection;

export interface ExecutionRevisionPolicy extends RevisionPolicy {
  max_nodes: number;
}

export const DEFAULT_EXECUTION_REVISION_POLICY: Readonly<ExecutionRevisionPolicy> = Object.freeze({
  ...DEFAULT_REVISION_POLICY,
  max_nodes: 64,
});

export interface StaleResult {
  status: 'stale';
  node_id: string;
  expected_task_version: number;
  received_task_version: number;
}

export interface AcceptedResult {
  status: 'accepted';
  node: ExecutionNode;
  observation: NodeObservation;
}

export type SettleOutcome = AcceptedResult | StaleResult;
