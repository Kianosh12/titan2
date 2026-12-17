/**
 * Six-state governance evaluator (Stage 1 closure).
 *
 * This is the single evaluator used by both the fixture tests
 * (tests/governance-six-state.test.ts) and the real repository gate
 * (tests/baseline-governance.test.ts). The fixture argument shapes
 * (disk/snapshot/reviewed/approvals/retirements/immutablePaths/repins) are
 * preserved so the earlier design tests keep testing the shipping code.
 *
 * States:
 *   ACTIVE_VERIFIED          unchanged against the snapshot
 *   ACTIVE_MODIFIED_APPROVED changed with a complete, hash-matching approval
 *   RETIRED                  absent with a complete retirement record
 *   MISSING_UNEXPLAINED      absent with no or an incomplete retirement record
 *   MODIFIED_UNEXPLAINED     changed with no or a mismatched approval
 *   ADDED_PENDING_REVIEW     new file with no approval
 *
 * A path the owner has explicitly parked as UNRESOLVED_REVIEW keeps the
 * accurate state (MISSING_UNEXPLAINED) and gains disposition UNRESOLVED_REVIEW;
 * policy.unresolvedReview decides whether it blocks ("fail") or is reported
 * separately as pending ("pending").
 */

export const STATE = Object.freeze({
  ACTIVE_VERIFIED: 'ACTIVE_VERIFIED',
  ACTIVE_MODIFIED_APPROVED: 'ACTIVE_MODIFIED_APPROVED',
  RETIRED: 'RETIRED',
  MISSING_UNEXPLAINED: 'MISSING_UNEXPLAINED',
  MODIFIED_UNEXPLAINED: 'MODIFIED_UNEXPLAINED',
  ADDED_PENDING_REVIEW: 'ADDED_PENDING_REVIEW',
});

export const DISPOSITION = Object.freeze({
  UNRESOLVED_REVIEW: 'UNRESOLVED_REVIEW',
});

const DEFAULT_POLICY = Object.freeze({
  addedPending: 'fail',
  unresolvedReview: 'fail',
  requireRetirementEvidence: false,
});

function nonEmpty(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function hashOf(record) {
  return record?.original_sha256 ?? record?.hash ?? null;
}

/**
 * A retirement record is complete when it names the original hash, a reason,
 * a successor or an explicit statement that there is none, the approver, the
 * date, and (when the policy demands it) at least one evidence reference.
 */
export function checkRetirementRecord(record, snapshotHash, policy) {
  const problems = [];
  if (!record) return { complete: false, problems: ['no retirement record'] };
  const hash = hashOf(record);
  if (!nonEmpty(hash)) problems.push('original hash missing');
  else if (snapshotHash && hash !== snapshotHash) problems.push('original hash does not match the snapshot');
  if (!nonEmpty(record.reason)) problems.push('reason missing');
  if (!nonEmpty(record.successor) && !nonEmpty(record.successor_note)) problems.push('successor or successor_note missing');
  if (!nonEmpty(record.approver)) problems.push('approver missing');
  if (!nonEmpty(record.date)) problems.push('date missing');
  const evidence = Array.isArray(record.evidence) ? record.evidence.filter(nonEmpty) : nonEmpty(record.evidence) ? [record.evidence] : [];
  if (policy.requireRetirementEvidence && evidence.length === 0) problems.push('evidence/reference missing');
  return { complete: problems.length === 0, problems };
}

function approvalFor(approvals, path) {
  return approvals.filter((a) => a.path === path);
}

export function evaluateAll(input) {
  const policy = { ...DEFAULT_POLICY, ...(input.policy ?? {}) };
  const disk = input.disk ?? new Map();
  const snapshot = input.snapshot ?? new Map();
  const approvals = input.approvals ?? [];
  const retirements = input.retirements ?? [];
  const repins = input.repins ?? [];
  const immutablePaths = input.immutablePaths ?? new Set();
  const unresolved = new Map((input.unresolved ?? []).map((u) => [u.path, u]));

  const paths = [...new Set([...disk.keys(), ...snapshot.keys(), ...retirements.map((r) => r.path), ...unresolved.keys()])].sort();

  const results = [];
  const failures = [];
  const pending = [];
  const warnings = [];

  for (const path of paths) {
    const onDisk = disk.get(path) ?? null;
    const inSnapshot = snapshot.get(path) ?? null;
    const immutable = immutablePaths.has(path);
    const record = retirements.find((r) => r.path === path) ?? null;
    const row = { path, state: null, disposition: null, passing: false, detail: '' };

    if (onDisk === null) {
      const checked = checkRetirementRecord(record, inSnapshot, policy);
      if (immutable) {
        row.state = STATE.MISSING_UNEXPLAINED;
        row.detail = 'immutable original is missing and can never be retired';
      } else if (checked.complete) {
        row.state = STATE.RETIRED;
        row.passing = true;
        row.detail = `retired (${record.reason})`;
      } else {
        row.state = STATE.MISSING_UNEXPLAINED;
        row.detail = checked.problems.length === 1 && checked.problems[0] === 'no retirement record'
          ? 'deleted with no retirement record'
          : `retirement record incomplete: ${checked.problems.join(', ')}`;
        const parked = unresolved.get(path);
        if (parked && policy.unresolvedReview === 'pending') {
          row.disposition = DISPOSITION.UNRESOLVED_REVIEW;
          row.pending = true;
          row.detail += `; parked as ${DISPOSITION.UNRESOLVED_REVIEW}`;
        }
      }
    } else if (inSnapshot === null) {
      const approved = approvalFor(approvals, path).find((a) => a.to === onDisk);
      if (approved) {
        row.state = STATE.ACTIVE_MODIFIED_APPROVED;
        row.passing = true;
        row.detail = `added under approval ${approved.approval_id ?? approved.reviewer ?? ''}`.trim();
      } else {
        row.state = STATE.ADDED_PENDING_REVIEW;
        row.detail = 'new file with no approval record';
      }
    } else if (onDisk === inSnapshot) {
      row.state = STATE.ACTIVE_VERIFIED;
      row.passing = true;
    } else {
      const approved = approvalFor(approvals, path).find((a) => a.from === inSnapshot && a.to === onDisk);
      const repinned = repins.find((r) => r.path === path && r.from === inSnapshot && r.to === onDisk);
      if (!approved) {
        row.state = STATE.MODIFIED_UNEXPLAINED;
        row.detail = 'changed with no approval record for this hash';
      } else if (immutable && !repinned) {
        row.state = STATE.MODIFIED_UNEXPLAINED;
        row.detail = 'immutable original changed with no re-pin record';
      } else {
        row.state = STATE.ACTIVE_MODIFIED_APPROVED;
        row.passing = true;
        row.detail = repinned ? `re-pinned (${repinned.reason})` : `approved (${approved.reason ?? ''})`.trim();
      }
    }

    if (!row.passing && row.state === STATE.ADDED_PENDING_REVIEW && policy.addedPending === 'warn') {
      row.pending = true;
      row.detail += '; policy addedPending=warn (reported, not blocking)';
    }

    results.push(row);
    if (!row.passing) (row.pending ? pending : failures).push(row);
  }

  for (const approval of approvals) {
    const row = results.find((r) => r.path === approval.path);
    if (row && row.state === STATE.ACTIVE_MODIFIED_APPROVED) continue;
    warnings.push({ path: approval.path, detail: 'stale approval: recorded hash does not match disk state' });
  }

  const counts = {
    [STATE.ACTIVE_VERIFIED]: 0,
    [STATE.ACTIVE_MODIFIED_APPROVED]: 0,
    [STATE.RETIRED]: 0,
    [STATE.MISSING_UNEXPLAINED]: 0,
    [STATE.MODIFIED_UNEXPLAINED]: 0,
    [STATE.ADDED_PENDING_REVIEW]: 0,
  };
  for (const row of results) counts[row.state] += 1;

  return { results, failures, pending, warnings, counts, ok: failures.length === 0, policy };
}
