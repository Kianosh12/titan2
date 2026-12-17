export type GovernanceState =
  | 'ACTIVE_VERIFIED'
  | 'ACTIVE_MODIFIED_APPROVED'
  | 'RETIRED'
  | 'MISSING_UNEXPLAINED'
  | 'MODIFIED_UNEXPLAINED'
  | 'ADDED_PENDING_REVIEW';

export type Disposition = 'UNRESOLVED_REVIEW';

export interface Approval {
  path: string;
  from: string;
  to: string;
  reviewer?: string;
  date?: string;
  reason?: string;
  approval_id?: string;
  evidence?: string[];
}

export interface Repin {
  path: string;
  from: string;
  to: string;
  reason?: string;
  reviewer?: string;
}

export interface Retirement {
  path: string;
  hash?: string;
  original_sha256?: string;
  reason: string;
  successor?: string | null;
  successor_note?: string | null;
  approver: string;
  date: string;
  evidence?: string[] | string;
}

export interface Unresolved {
  path: string;
  label?: string;
  reason?: string;
  evidence_searched?: string[];
  recorded_at?: string;
  approver?: string;
}

export interface Policy {
  addedPending?: 'fail' | 'warn';
  unresolvedReview?: 'fail' | 'pending';
  requireRetirementEvidence?: boolean;
}

export interface EvalInput {
  disk?: Map<string, string>;
  snapshot?: Map<string, string>;
  reviewed?: Map<string, string>;
  approvals?: Approval[];
  retirements?: Retirement[];
  repins?: Repin[];
  unresolved?: Unresolved[];
  immutablePaths?: Set<string>;
  policy?: Policy;
}

export interface GovernanceRow {
  path: string;
  state: GovernanceState;
  disposition: Disposition | null;
  passing: boolean;
  detail: string;
  pending?: boolean;
}

export interface EvalResult {
  results: GovernanceRow[];
  failures: GovernanceRow[];
  pending: GovernanceRow[];
  warnings: { path: string; detail: string }[];
  counts: Record<GovernanceState, number>;
  ok: boolean;
  policy: Required<Policy>;
}

export declare const STATE: Readonly<Record<GovernanceState, GovernanceState>>;
export declare const DISPOSITION: Readonly<Record<'UNRESOLVED_REVIEW', Disposition>>;
export declare function checkRetirementRecord(
  record: Retirement | null | undefined,
  snapshotHash: string | null | undefined,
  policy: Policy,
): { complete: boolean; problems: string[] };
export declare function evaluateAll(input: EvalInput): EvalResult;
