/**
 * Baseline governance gate (Stage 1 closure, section F).
 *
 * The six-state model is evaluated by neuromesh/tools/governance-evaluator.mjs,
 * the same module the design fixtures exercise. This file is the real gate: it
 * runs the evaluator over the actual snapshot, protected tree and decisions, and
 * independently re-counts the drift so a bug in the evaluator cannot hide a
 * path that nobody accounted for.
 *
 * History rules kept from the original guard:
 * - immutable originals are compared to their constants, never to the snapshot;
 *   a constant may only move through a recorded re-pin plus immutable_history;
 * - a reviewed change is never rewritten: its recorded hash must still be
 *   reachable from disk, an approval or a retirement record;
 * - the snapshot is pinned by hash and is not the current tree.
 */
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRetirementRecord, evaluateAll } from '../tools/governance-evaluator.mjs';
import { loadGovernance } from '../tools/governance-loader.mjs';
import { buildOrganization } from '../src/engineering-org/compose.js';
import { EXPECTED_SPECIALTY_COUNT, EXPECTED_TEAM_COUNTS, SPECIALTIES } from '../src/engineering-org/specialties/index.js';
import { TEAMS } from '../src/engineering-org/teams.js';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..');
const workspaceRoot = resolve(pkgRoot, '..');

const loaded = loadGovernance();
const { governance, config, snapshotDoc } = loaded;
const verdict = evaluateAll(loaded.inputs);

const excludeDirs = new Set(config.excludeDirNames);

function sha256(absPath: string): string {
  return createHash('sha256').update(readFileSync(absPath)).digest('hex');
}

function hashTree(absPath: string, into: Record<string, string>): void {
  const st = statSync(absPath, { throwIfNoEntry: false });
  if (!st) return;
  if (st.isDirectory()) {
    if (excludeDirs.has(absPath.split('/').pop()!)) return;
    for (const entry of readdirSync(absPath).sort()) hashTree(join(absPath, entry), into);
    return;
  }
  if (!st.isFile()) return;
  into[relative(workspaceRoot, absPath).split('\\').join('/')] = sha256(absPath);
}

describe('immutable originals and their history', () => {
  it('compares every immutable original against its constant on disk', () => {
    expect(Object.keys(governance.immutable_originals).length).toBeGreaterThanOrEqual(4);
    for (const [path, constant] of Object.entries(governance.immutable_originals)) {
      expect(sha256(resolve(workspaceRoot, path)), path).toBe(constant);
    }
  });

  it('records the superseded bridge-hub constant instead of rebuilding its bytes', () => {
    const history = governance.immutable_history[0]!;
    expect(history.path).toBe('freellmapi/cloudflare/src/bridge-hub.ts');
    expect(history.status).toBe('superseded_bytes_unavailable');
    expect(history.constant).toBe('3a9ecbe516f2f6e062daeecfb92346171d3433fba0fb4cd167676328731c5e6f');
    expect(history.replacement).toBe(governance.immutable_originals[history.path]!);
    expect(history.replacement).not.toBe(history.constant);
    expect(loaded.disk.get(history.path)).toBe(history.replacement);
  });
});

describe('snapshot pin and re-baseline discipline', () => {
  it('pins the snapshot by hash and keeps the previous capture byte-identical', () => {
    expect(governance.snapshot.path).toBe(config.baselineFile);
    expect(sha256(resolve(pkgRoot, governance.snapshot.path))).toBe(governance.snapshot.sha256);
    expect(Object.keys(snapshotDoc.files)).toHaveLength(governance.snapshot.entries!);
    expect(statSync(resolve(pkgRoot, governance.snapshot.reviewed_basis), { throwIfNoEntry: false })?.isFile()).toBe(true);
    const history = governance.snapshot.history[0]!;
    expect(sha256(resolve(pkgRoot, history.path))).toBe(history.sha256);
    expect(snapshotDoc.content_unchanged_from.sha256).toBe(history.sha256);
    expect(snapshotDoc.content_unchanged_from.path).toBe(history.path);
  });

  it('carries the reviewed state, not the current tree (no blind re-baseline)', () => {
    const approvedDiffering = loaded.approvals.filter((a) => a.from && snapshotDoc.files[a.path]?.sha256 !== loaded.disk.get(a.path));
    expect(approvedDiffering.length).toBeGreaterThan(0);
    // If the snapshot had been re-recorded from disk, every approval would look redundant.
    for (const approval of approvedDiffering) {
      expect(snapshotDoc.files[approval.path]?.sha256).toBe(approval.from);
    }
  });
});

describe('reviewed history is never rewritten', () => {
  it('keeps every reviewed change and never loses the path it recorded', () => {
    const changes = governance.reviewed_changes as { id: string; reviewed_at: string; files: Record<string, string> }[];
    // Pinned so history cannot be shortened to make the gate green.
    expect(changes.map((c) => c.id)).toEqual([
      'd4-phase-1-shared-dependency-validator',
      'd4-phase-2b-planner-metadata',
      'phase7.2-execution-identity-and-cancellation',
      'r12-model-identity-policy',
      'r12-execution-continuity',
      'slice1-2-node-runtime',
      'validation-debt-test-helpers',
      'slice3-6-ui-failover',
      'artifact-integrity-and-sizing-gate',
      'bridge-hub-isolate-and-inflight',
      'drawer-to-composer-menus',
      'artifact-storage-checksum',
      'unified-review-gate-2026-12-08',
      'review-gate-invalid-answers-2026-12-08',
    ]);

    const retired = new Set(loaded.retirements.map((r) => r.path));
    const parked = new Set(loaded.unresolved.map((u) => u.path));
    const vanished: string[] = [];
    for (const change of changes) {
      for (const path of Object.keys(change.files)) {
        if (loaded.disk.has(path) || retired.has(path) || parked.has(path)) continue;
        vanished.push(`${change.id}:${path}`);
      }
    }
    expect(vanished).toEqual([]);
  });

  it('keeps every review recorded after the snapshot capture reachable', () => {
    const changes = governance.reviewed_changes as { id: string; reviewed_at: string; files: Record<string, string> }[];
    const capturedAt = String(snapshotDoc.captured_at).slice(0, 10);
    const reachable = new Set([
      ...[...loaded.disk.entries()].map(([p, h]) => `${p}@${h}`),
      ...loaded.approvals.map((a) => `${a.path}@${a.to}`),
      ...loaded.retirements.map((r) => `${r.path}@${r.original_sha256}`),
    ]);
    const lost: string[] = [];
    for (const change of changes) {
      if (change.reviewed_at <= capturedAt) continue;
      for (const [path, hash] of Object.entries(change.files)) {
        if (!reachable.has(`${path}@${hash}`)) lost.push(`${change.id}:${path}`);
      }
    }
    expect(lost).toEqual([]);
  });
});

describe('decisions and their records', () => {
  it('withdraws the isolate claim and proves the file has no isolate path', () => {
    const retraction = governance.retractions[0] as { target: string; outcome: string; evidence: string[] };
    expect(retraction.target).toBe('bridge-hub-isolate-and-inflight');
    expect(retraction.outcome).toBe('withdrawn_unproven');
    expect(retraction.evidence.length).toBeGreaterThan(0);
    const source = readFileSync(join(workspaceRoot, 'freellmapi/cloudflare/src/bridge-hub.ts'), 'utf8');
    expect(source).not.toMatch(/\bisolate\b/i);
    expect(source).toMatch(/inflight/);
    expect(source).toMatch(/query_inflight/);
  });

  it('documents the inflight/cancellation contract separately from the withdrawn claim', () => {
    const contract = governance.contracts[0] as { id: string; doc: string; verified_by: string };
    expect(contract.id).toBe('bridge-hub-inflight');
    expect(statSync(resolve(workspaceRoot, contract.doc), { throwIfNoEntry: false })?.isFile()).toBe(true);
    expect(statSync(resolve(workspaceRoot, contract.verified_by), { throwIfNoEntry: false })?.isFile()).toBe(true);
  });

  it('records complete, hash-matching approvals with a stated basis', () => {
    // 79 before Stage 3 + the 7 files of the stage3-adaptive-execution group
    // - the 3 paths stage1-cognitive-runtime handed to that group (ownership_transfers)
    // + the 4 test-only operational-validation files added to that same group
    // + the live FreePi transport and its criterion-B mission test (6 test-only
    //   operational-validation files in that group)
    // + the attempt-persistence follow-up (mission-store.ts, which the new
    //   numbering lives in, plus the d1-memory fixture and its regression
    //   test) -> 89 + 3 = 92 at the Stage 3 close.
    // Stage 4 (2026-12-10) added the three stage4-persistent-learning files
    // (brain-memory.ts, learning-lifecycle.ts, neuromesh-stage4-learning.test.ts)
    // -> 92 + 3 = 95. Re-pinning four Stage 1 paths and moving two of them
    // between groups does not change the count: every path keeps exactly one row.
    // Stage 5 P1 (2026-12-10) approves two protected-tree files that were never
    // in the snapshot (the Worker organization-version store and its suite)
    // -> 95 + 2 = 97. The Library resolution module and its suite live outside
    // the protected tree and are not approvals. The two re-pinned paths
    // (runner.ts, phase9-migration-consistency.test.ts) keep their existing
    // rows, so the count does not move again.
    // Stage 5 P2 (2026-12-10) approves the five protected-tree files of the
    // evolution control plane (store, evidence reader, plane, its unit suite and
    // its HTTP route suite) -> 97 + 5 = 102. api.ts and
    // phase9-migration-consistency.test.ts are re-pinned under their existing
    // owners, so the count does not move again.
    // Stage 5 P3 (2026-12-10) approves the three protected-tree files of the
    // simulation and validation layer (repository, plane, HTTP suite) ->
    // 102 + 3 = 105. api.ts and phase9-migration-consistency.test.ts are
    // re-pinned under their existing owners, so they add nothing.
    // Stage 5 P4 (2026-12-11) approves the four protected-tree files of the
    // controlled activation layer (activation store, activation plane, cohort
    // router and their HTTP suite) -> 105 + 4 = 109. api.ts, runner.ts,
    // evolution-plane.ts and evolution-store.ts are re-pinned under their
    // existing owners, so they add nothing.
    // Stage 6 (2026-12-11) approves the two protected-tree files of the
    // lifecycle contract (lifecycle.ts and its HTTP suite) -> 109 + 2 = 111.
    // api.ts, runner.ts, store.ts, the Agent Pro files and App.css are
    // re-pinned under their existing owners, so they add nothing.
    // The stalled-mission follow-up (2026-12-11) approves the three
    // protected-tree files it owns (plan-validation.ts, the stalled-mission
    // regression suite and the run-budget approval fixture) -> 111 + 3 = 114.
    // contracts.ts, events.ts, freepi-caller.ts, mission-supervisor.ts,
    // planner.ts, team-orchestrator.ts, api.ts, runner.ts and store.ts are
    // re-pinned under their existing owners as new versions, so they add
    // nothing.
    // The stalled-mission stabilisation pass approves the three channel tests
    // it gave a 60 s budget (contention with the live FreePi turn was measured)
    // -> 114 + 3 = 117; the regression suite was already approved and is only
    // re-pinned.
    // The Stage 6 turn-completion work adds one never-snapshotted file (the
    // chat-route tool-call regression test); bridge.mjs, chat.ts, the bridge
    // turn-boundary suite and the live transport are re-pinned under their
    // existing owners -> 119 + 1 = 120.
    // The Stage 6.1 continuation/context work approves two more never-
    // snapshotted files (the bridge context-usage suite and the
    // continuation-contract suite); bridge.mjs and freepi-caller.ts are
    // re-pinned under their existing owners -> 120 + 2 = 122.
    // Stage 6.2 approves nine never-snapshotted files (mission-scoped CLI
    // sessions and the per-turn token budget) and re-pins thirteen under
    // their existing owners -> 122 + 9 = 131.
    // The capability-alignment follow-up approves eight never-snapshotted files
    // (tool-preflight, the registry predicate, the runtime gate, the native
    // tool boundary, three suites and the migration-readiness suite) and
    // re-pins eleven paths under their existing owners -> 131 + 8 = 139, plus
    // the two Agent Pro suites that changed with the planner/verifier repairs
    // -> 141. The Stage 6.3 remediation (live mission msn_dbf0a504) approves
    // the three snapshot files it changed: the specification parser and the
    // two suites that pin it and the legacy plan repair -> 141 + 3 = 144.
    // The Agent Pro reliability repair (2026-12-11) approves the nine
    // protected-tree files it creates or adopts (the browser tool and its
    // pane-buffer isolation suite, personas, the destination policy, three
    // worker suites, the reviewer verdict contract suite and the page the live
    // mission delivered, plus the tool-registry suite whose pinned count moves
    // with the three verification tools) -> 144 + 10 = 154; its eight re-pinned
    // paths add nothing. The D1/D2 repair adds one suite -> 155; its seven
    // re-pinned paths add nothing. The final runtime repair (2026-12-12) adds
    // the session-scope suite and the bridge prompt-adoption suite
    // -> 155 + 2 = 157; the nine paths it re-pins were already approved.
    // The Stage 4 integration (2026-12-12) edits four approved files in place
    // (still 157 rows) and approves eighteen new or adopted paths -> 175. The
    // discovery/ack pass (2026-12-12) approves five more paths -> 180; the
    // audit suits -> 180; the
    // CLI/egress repair adds three -> 183; the Agent Connector team integration
    // registers the phase5 connect-attribution suite -> 184; the boundary-aware
    // redaction repair approves the shared credential-shape rule, the resource
    // manager that reuses it, and its regression suite -> 187. The dual-entry
    // live suite over the shared connector stack (2026-12-12) joins that same
    // Stage 4 group -> 188. The test-typecheck repair (2026-12-12) approves the
    // preview-ops declaration beside the browser suite and the destination-policy
    // declaration beside its implementation -> 190.
    // The reliability Phase 1 (2026-12-12) re-pins five already-approved files
    // in place (still 190 rows) and approves its two regression suites
    // -> 190 + 2 = 192. The Agent Pro budget mandate (2026-12-12) re-pins nine
    // already-approved files in place (still 192 rows) and approves the budget
    // authority plus its regression suite -> 192 + 2 = 194. Its test-typecheck
    // follow-up approves the two resume fixtures it completed
    // (attempt-deadline-propagation, task-timeout-rootfix) -> 194 + 2 = 196.
    // The Agent Pro budget fail-closed correction (2026-12-12) re-pins
    // twenty-two already-approved files in place (still 196 rows) and approves
    // the five suites it owns for the first time -> 196 + 5 = 201.
    // The pause/resume lifecycle mandate (2026-12-13) re-pins api.ts, runner.ts
    // and store.ts in place (still 201 rows) and approves the three suites it
    // owns for the first time (pause/resume settle, session isolation, store
    // resume) -> 201 + 3 = 204.
    expect(loaded.approvals.length).toBe(204);
    expect(governance.approvals.reduce((n, group) => n + Object.keys(group.files ?? {}).length, 0)).toBe(loaded.approvals.length);
    for (const approval of loaded.approvals) {
      expect(approval.to, `${approval.path} approval hash`).toMatch(/^[0-9a-f]{64}$/);
      expect(loaded.disk.get(approval.path), `${approval.path} on disk`).toBe(approval.to);
      expect(approval.date, `${approval.path} date`).toBeTruthy();
      expect(approval.reviewer, `${approval.path} approver`).toBeTruthy();
      expect(approval.approval_id, `${approval.path} approval id`).toBeTruthy();
    }
    for (const group of governance.approvals) {
      expect(group.basis, `${group.id} basis`).toBeTruthy();
      expect(group.evidence?.length ?? 0, `${group.id} evidence`).toBeGreaterThan(0);
    }
  });

  it('gives every current hash exactly one accountable approval and keeps Stage 1 transferred records', () => {
    const owners = new Map<string, string[]>();
    for (const group of governance.approvals) {
      for (const path of Object.keys(group.files ?? {})) {
        owners.set(path, [...(owners.get(path) ?? []), group.id]);
      }
    }
    expect([...owners].filter(([, ids]) => ids.length > 1).map(([path, ids]) => `${path} <- ${ids.join(',')}`)).toEqual([]);

    const transfers = governance.ownership_transfers as unknown as OwnershipTransfer[];
    expect(transfers).toHaveLength(5);
    const byId = new Map(governance.approvals.map((group) => [group.id, group]));
    for (const transfer of transfers) {
      expect(transfer.category, transfer.path).toBe('ownership_transfer');
      expect(byId.get(transfer.from_group)?.files?.[transfer.path], `${transfer.path} left ${transfer.from_group}`).toBeUndefined();
      expect(byId.get(transfer.owner_group)?.files?.[transfer.path], `${transfer.path} owner hash`).toBe(loaded.disk.get(transfer.path));
      expect(transfer.stage1_approved_sha256, `${transfer.path} Stage 1 hash`).toMatch(/^[0-9a-f]{64}$/);
      expect(transfer.stage1_approved_sha256, `${transfer.path} differs from the current hash`).not.toBe(loaded.disk.get(transfer.path));
      for (const field of [transfer.reason, transfer.approver, transfer.decision, transfer.date]) {
        expect(field, `${transfer.path} record`).toBeTruthy();
      }
      expect(transfer.evidence.length, `${transfer.path} evidence`).toBeGreaterThan(0);
      expect(transfer.approver, `${transfer.path} approver label`).toBe('unknown');
      expect(transfer.authorization?.explicit_file_approval, `${transfer.path} authorization`).toBe(false);
      expect(transfer.authorization?.mission_id, `${transfer.path} mission id`).toBeTruthy();
      if (transfer.owner_group.startsWith('stage3')) {
        expect(transfer.stage3_approved_sha256, `${transfer.path} Stage 3 hash`).toBe(loaded.disk.get(transfer.path));
      } else {
        expect(transfer.stage4_approved_sha256, `${transfer.path} Stage 4 hash`).toBe(loaded.disk.get(transfer.path));
        expect(transfer.reconciled_at, `${transfer.path} reconciliation time`).toBeTruthy();
      }
    }
  });

  it('records complete retirement records with evidence for every retired path', () => {
    expect(loaded.retirements.length).toBe(58);
    for (const retirement of loaded.retirements) {
      const snapshotHash = snapshotDoc.files[retirement.path]?.sha256 ?? null;
      const checked = checkRetirementRecord(retirement, snapshotHash, { requireRetirementEvidence: true });
      expect(checked.problems, retirement.path).toEqual([]);
    }
  });

  it('keeps the three ambiguous files parked with their search evidence', () => {
    expect(loaded.unresolved).toHaveLength(3);
    for (const entry of loaded.unresolved) {
      expect(entry.label).toBe('UNRESOLVED_REVIEW');
      expect(entry.reason).toBeTruthy();
      expect(entry.evidence_searched?.length ?? 0).toBeGreaterThan(0);
      expect(entry.approver).toBeTruthy();
      expect(loaded.retirements.some((r) => r.path === entry.path), `${entry.path} must not be retired`).toBe(false);
    }
  });

  it('restores the two documents at the hash the snapshot recorded, with live code behind them', () => {
    expect(governance.restorations).toHaveLength(2);
    for (const restoration of governance.restorations) {
      expect(loaded.disk.get(restoration.path)).toBe(restoration.sha256);
      expect(snapshotDoc.files[restoration.path]?.sha256).toBe(restoration.sha256);
    }
    expect(statSync(resolve(workspaceRoot, 'freellmapi/bridge/watchdog/index.mjs')).isFile()).toBe(true);
    const watchdog = readFileSync(join(workspaceRoot, 'freellmapi/bridge/watchdog/index.mjs'), 'utf8');
    expect(watchdog).toMatch(/export function selectServices/);
    const missionStream = readFileSync(join(workspaceRoot, 'agent-ui/src/hooks/mission-stream.ts'), 'utf8');
    expect(missionStream).toMatch(/useMissionWorkspace/);
  });
});

describe('the gate over the real tree', () => {
  it('accounts for every drifted path independently of the evaluator', () => {
    const current: Record<string, string> = {};
    for (const protectedPath of config.protectedPaths) hashTree(resolve(workspaceRoot, protectedPath), current);

    const approved = new Map(loaded.approvals.map((a) => [a.path, a.to]));
    const retired = new Set(loaded.retirements.map((r) => r.path));
    const parked = new Set(loaded.unresolved.map((u) => u.path));

    const unaccounted: string[] = [];
    for (const [file, hash] of Object.entries(current)) {
      const snapshotHash = snapshotDoc.files[file]?.sha256;
      if (snapshotHash === hash) continue;
      if (approved.get(file) === hash) continue;
      unaccounted.push(`${file} (${snapshotHash ? 'modified' : 'added'})`);
    }
    for (const file of Object.keys(snapshotDoc.files)) {
      if (file in current) continue;
      if (retired.has(file) || parked.has(file)) continue;
      unaccounted.push(`${file} (missing)`);
    }
    expect(unaccounted).toEqual([]);
  });

  it('has no unexplained drift, no stale approval, and exactly the three parked paths pending', () => {
    expect(verdict.failures.map((f) => `${f.path}:${f.state}`)).toEqual([]);
    expect(verdict.warnings).toEqual([]);
    expect(verdict.ok).toBe(true);
    expect(verdict.pending.map((p) => p.path).sort()).toEqual(loaded.unresolved.map((u) => u.path).sort());
  });

  it('classifies the D1 evidence files as generated test output, outside the baseline', () => {
    expect(governance.generated_evidence_policy).toBeTruthy();
    const entries = Object.values(governance.generated_evidence ?? {}) as {
      path: string;
      generator: string;
      classification: string;
      volatile_fields: string[];
    }[];
    expect(entries.length).toBe(4);
    for (const entry of entries) {
      expect(entry.classification).toBe('generated_test_output');
      expect(snapshotDoc.files[entry.path], `${entry.path} in snapshot`).toBeUndefined();
      const generator = readFileSync(resolve(workspaceRoot, entry.generator), 'utf8');
      expect(generator).toContain(entry.path.split('/').pop()!);
      expect(generator).toContain('writeFileSync(');
      const payload = JSON.parse(readFileSync(resolve(workspaceRoot, entry.path), 'utf8')) as Record<string, unknown>;
      for (const field of entry.volatile_fields) expect(payload[field], `${entry.path} ${field}`).toBeTypeOf('string');
    }
  });
});

interface VersionRecord {
  id: string;
  sha256: string;
  owner_group: string;
  approved_under: string;
  approved_at: string;
  basis_sha256: string | null;
  changed_under?: string;
  owner_basis?: string;
  supersedes: string | null;
  superseded_by: string | null;
  status: 'current' | 'superseded';
}

interface PathVersions {
  path: string;
  current: string;
  versions: VersionRecord[];
}

interface OwnershipTransfer {
  transfer_id: string;
  path: string;
  category: string;
  from_group: string;
  owner_group: string;
  reason: string;
  decision: string;
  date: string;
  evidence: string[];
  stage1_approved_sha256: string;
  stage1_basis_sha256: string | null;
  stage3_approved_sha256?: string;
  stage4_approved_sha256?: string;
  approver: string;
  approver_recorded_before_reconciliation?: string;
  authorization?: { explicit_file_approval: boolean; mission_id: string; timestamp: string };
  reconciled_at?: string;
}

interface LedgerRecord {
  id?: string;
  path?: string;
  approver: string;
  authorization?: { explicit_file_approval: boolean; mission_id: string; timestamp: string };
}

const sha256Of = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
const versionRecords = (governance as unknown as { approval_versions: PathVersions[] }).approval_versions;
const reconciliation = (governance as unknown as {
  reconciliation: {
    performed_at: string;
    before_snapshot: { path: string; sha256: string; captured_at: string };
    changes: string[];
    non_goals: string[];
  };
}).reconciliation;

describe('ownership versions and reconciliation', () => {
  it('keeps the pre-reconciliation ledger as a byte-identical rollback point', () => {
    const snapshotFile = resolve(pkgRoot, reconciliation.before_snapshot.path);
    expect(statSync(snapshotFile).isFile()).toBe(true);
    expect(sha256Of(snapshotFile)).toBe(reconciliation.before_snapshot.sha256);
    expect(reconciliation.before_snapshot.sha256).not.toBe(sha256Of(resolve(pkgRoot, '.baseline/governance.json')));
    expect(reconciliation.performed_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(reconciliation.changes.length).toBeGreaterThan(0);
    expect(reconciliation.non_goals.length).toBeGreaterThan(0);
  });

  it('gives every versioned path exactly one current version at the approved hash and owner', () => {
    for (const record of versionRecords) {
      const heads = record.versions.filter((version) => version.status === 'current');
      expect(heads, record.path).toHaveLength(1);
      expect(heads[0]!.id, record.path).toBe(record.current);
      const owners = loaded.approvals.filter((approval) => approval.path === record.path);
      expect(owners, `${record.path} approval rows`).toHaveLength(1);
      expect(heads[0]!.sha256, `${record.path} current hash`).toBe(owners[0]!.to);
      expect(heads[0]!.owner_group, `${record.path} owner`).toBe(owners[0]!.approval_id);
      expect(heads[0]!.sha256, `${record.path} on disk`).toBe(loaded.disk.get(record.path));
    }
    expect(versionRecords).toHaveLength(9);
  });

  it('keeps every superseded version, its hash and its chain links', () => {
    for (const record of versionRecords) {
      const superseded = record.versions.filter((version) => version.status === 'superseded');
      expect(superseded.length, `${record.path} history`).toBeGreaterThan(0);
      for (const version of superseded) {
        expect(version.sha256, `${record.path} ${version.id}`).toMatch(/^[0-9a-f]{64}$/);
        expect(version.superseded_by, `${record.path} ${version.id} successor`).toBeTruthy();
        const next = record.versions.find((candidate) => candidate.id === version.superseded_by);
        expect(next, `${record.path} ${version.id} successor record`).toBeTruthy();
        expect(next!.supersedes, `${record.path} ${version.id} back-link`).toBe(version.id);
        expect(next!.basis_sha256, `${record.path} ${version.id} basis`).toBe(version.sha256);
        expect(next!.sha256).not.toBe(version.sha256);
      }
    }
  });

  it('records the Stage 4 versions of the learning seam under Stage 4 ownership', () => {
    const stage4 = governance.approvals.find((group) => group.id === 'stage4-persistent-learning')!;
    const stage4Paths = Object.keys(stage4.files);
    for (const path of [
      'freellmapi/cloudflare/src/neuromesh/learning-bridge.ts',
      'freellmapi/cloudflare/tests/neuromesh-learning-bridge.test.ts',
    ]) {
      expect(stage4Paths, `${path} Stage 4 owner`).toContain(path);
      for (const id of ['stage1-cognitive-runtime', 'stage1-cognitive-tests']) {
        const group = governance.approvals.find((candidate) => candidate.id === id)!;
        expect(group.files?.[path], `${path} still listed in ${id}`).toBeUndefined();
      }
    }
  });

  it('does not transfer the cross-stage migration test or the mission runner', () => {
    const stage4 = governance.approvals.find((group) => group.id === 'stage4-persistent-learning')!;
    const expectations: [string, string][] = [
      ['freellmapi/cloudflare/tests/phase9-migration-consistency.test.ts', 'stage1-cognitive-tests'],
      ['freellmapi/cloudflare/src/neuromesh/runner.ts', 'stage1-cognitive-runtime'],
    ];
    // Stage 5 P1 changed these bytes under its own mandate, Stage 5 P2
    // (migration 0013 in the pinned list) changed phase9 again, Stage 5 P3
    // (migration 0014) changed it a third time under the simulation mandate,
    // Stage 6 (2026-12-11) changed the runner to carry the run id and the
    // derived lifecycle, Stage 6.2 (same day) made it carry the host
    // mission id so a mission turn opens that mission's own CLI conversation,
    // and the Agent Pro repair (same day) made its checks and final report
    // honest about unproven work, so its latest version names that repair.
    // The D1/D2 repair (same day) then read the engine's real `task_results`
    // and required a reviewer verdict for every task-bearing mission, so the
    // runner's v11 named that repair. The final runtime repair (2026-12-12)
    // scoped its turns to the mission's own conversation and carried the
    // selected FreePi model, so its current version names that repair.
    // The reliability Phase 1 (2026-12-12) then carried the envelope task id
    // through parsing and translation, so its v14 named that mandate. The Agent
    // Pro budget mandate (2026-12-12) made the runner send the mission budget,
    // restore the stored ledger and treat a segment boundary as resumable, so
    // its v16 names that mandate. The pause/resume lifecycle mandate
    // (2026-12-13) made its control, watchdog and settle paths compare-and-set,
    // so its v20 names that mandate.
    const mandates: Record<string, string> = {
      'freellmapi/cloudflare/tests/phase9-migration-consistency.test.ts': 'agent-pro-budget-2026-12-12',
      'freellmapi/cloudflare/src/neuromesh/runner.ts': 'neuromesh-pause-resume-2026-12-13',
    };
    for (const [path, owner] of expectations) {
      expect(stage4.files?.[path], `${path} must not move`).toBeUndefined();
      expect(governance.approvals.find((group) => group.id === owner)!.files?.[path]).toBe(loaded.disk.get(path));
      const record = versionRecords.find((candidate) => candidate.path === path)!;
      const head = record.versions.find((version) => version.status === 'current')!;
      expect(head.owner_group, `${path} owner stays ${owner}`).toBe(owner);
      // Stage 5 P1 changed these bytes under its own mandate; ownership did not
      // move, and the Stage 4 approval stays in the record as the prior version.
      expect(head.changed_under, `${path} names the changing mandate`).toBe(mandates[path]);
      expect(head.owner_basis, `${path} ownership basis`).toBeTruthy();
      const previous = record.versions.find((version) => version.id === head.supersedes)!;
      expect(previous.sha256, `${path} prior bytes are the current basis`).toBe(head.basis_sha256);
      const stage4Version = record.versions.find((version) => version.id === 'v2')!;
      expect(stage4Version.changed_under, `${path} keeps its Stage 4 mandate`).toBe('stage4-persistent-learning');
    }
  });

  it('never presents a Stage 3 hash as the Stage 1 approval', () => {
    const transfers = governance.ownership_transfers as unknown as OwnershipTransfer[];
    for (const transfer of transfers) {
      const record = versionRecords.find((candidate) => candidate.path === transfer.path)!;
      const stage1 = record.versions.find((version) => version.owner_group === transfer.from_group)!;
      expect(transfer.stage1_approved_sha256, transfer.path).toBe(stage1.sha256);
      expect(transfer.stage1_approved_sha256).not.toBe(loaded.disk.get(transfer.path));
      if (transfer.stage1_basis_sha256) {
        expect(transfer.stage1_basis_sha256, `${transfer.path} Stage 1 basis`).not.toBe(transfer.stage1_approved_sha256);
      }
      if (transfer.stage3_approved_sha256) {
        expect(transfer.stage3_approved_sha256, `${transfer.path} Stage 3 hash`).toBe(loaded.disk.get(transfer.path));
      }
      if (transfer.stage4_approved_sha256) {
        expect(transfer.stage4_approved_sha256, `${transfer.path} Stage 4 hash`).toBe(loaded.disk.get(transfer.path));
      }
    }
  });

  it('does not accept a user label as approval without explicit per-file evidence', () => {
    const records: LedgerRecord[] = [
      ...(governance.approvals as unknown as LedgerRecord[]),
      ...(governance.ownership_transfers as unknown as LedgerRecord[]),
    ];
    const corrected = records.filter((record) => record.authorization);
    expect(corrected.length).toBeGreaterThan(0);
    for (const record of corrected) {
      const label = record.id ?? record.path!;
      if (record.approver === 'user') {
        expect(record.authorization!.explicit_file_approval, label).toBe(true);
      } else {
        expect(['unknown', 'unavailable'], label).toContain(record.approver);
      }
      expect(record.authorization!.mission_id, label).toBeTruthy();
      expect(record.authorization!.timestamp, label).toBeTruthy();
    }
  });

  it('keeps the engineering organization at its canonical team and specialty counts', () => {
    const org = buildOrganization();
    expect(org.teams).toHaveLength(TEAMS.length);
    expect(org.specialties).toHaveLength(SPECIALTIES.length);
    expect(EXPECTED_SPECIALTY_COUNT).toBe(SPECIALTIES.length);
    expect(Object.keys(EXPECTED_TEAM_COUNTS)).toHaveLength(TEAMS.length);
  });
});
