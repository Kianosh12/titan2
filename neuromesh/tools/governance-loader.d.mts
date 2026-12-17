import type { Approval, Retirement, Unresolved, Policy, EvalInput } from './governance-evaluator.mjs';

export interface IsolationConfig {
  protectedPaths: string[];
  excludeDirNames: string[];
  baselineFile: string;
  baselineHistory?: string[];
  manifestFile?: string;
}

export interface SnapshotFile {
  sha256: string;
  bytes: number;
}

export interface SnapshotDoc {
  snapshot_version: number;
  captured_at: string;
  file_count: number;
  protected_paths: string[];
  files: Record<string, SnapshotFile>;
  git: Record<string, unknown>;
  content_unchanged_from: { path: string; sha256: string; note?: string };
}

export interface GovernanceRecord {
  governance_version: number;
  purpose?: string;
  policy: Policy & { unresolvedReviewNote?: string };
  immutable_originals: Record<string, string>;
  immutable_history: {
    path: string;
    constant: string;
    status: string;
    replacement: string;
    decided_at?: string;
    decision?: string;
    reason?: string;
  }[];
  snapshot: {
    path: string;
    sha256: string;
    entries?: number;
    captured_at?: string;
    reviewed_basis: string;
    history: { path: string; sha256: string; status: string }[];
  };
  content_manifest: { path: string; tool: string; algorithm?: string };
  reviewed_changes: unknown[];
  retractions: unknown[];
  contracts: unknown[];
  restorations: { path: string; sha256: string; stale_sections: string[] }[];
  approvals: {
    id: string;
    title?: string;
    basis?: string;
    approver?: string;
    date?: string;
    reason?: string;
    evidence?: string[];
    files: Record<string, string>;
    from?: Record<string, string | null>;
    transferred_files?: Record<string, { stage1_approved_sha256: string; successor: string; transferred_at: string; reason: string }>;
  }[];
  ownership_transfers: {
    path: string;
    stage1_approved_sha256: string;
    from_group: string;
    owner_group: string;
    category: string;
    reason: string;
    approver: string;
    decision: string;
    date: string;
    evidence: string[];
  }[];
  retirements: Retirement[];
  unresolved: Unresolved[];
  generated_evidence_policy?: unknown;
  generated_evidence?: Record<string, unknown>;
}

export declare const PKG_ROOT: string;
export declare const WORKSPACE_ROOT: string;
export declare function sha256File(absPath: string): string;
export declare function scanProtectedTree(
  root: string | undefined,
  config: IsolationConfig,
): { disk: Map<string, string>; bytes: Map<string, number> };

export interface LoadedGovernance {
  config: IsolationConfig;
  governance: GovernanceRecord;
  snapshotDoc: SnapshotDoc;
  snapshotPath: string;
  snapshotSha256: string;
  disk: Map<string, string>;
  bytes: Map<string, number>;
  approvals: Approval[];
  retirements: Retirement[];
  unresolved: Unresolved[];
  repins: { path: string; from: string; to: string; reason?: string }[];
  inputs: EvalInput;
}

export declare function loadGovernance(root?: string, pkgRoot?: string): LoadedGovernance;
