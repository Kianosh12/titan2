/**
 * Loads the real governance inputs (snapshot, protected tree, decisions) into
 * the shapes governance-evaluator.mjs consumes. Read-only: it never writes.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const WORKSPACE_ROOT = resolve(PKG_ROOT, '..');

export function sha256File(absPath) {
  return createHash('sha256').update(readFileSync(absPath)).digest('hex');
}

export function scanProtectedTree(root = WORKSPACE_ROOT, config) {
  const excludeDirs = new Set(config.excludeDirNames);
  const disk = new Map();
  const bytes = new Map();

  function walk(absPath) {
    const st = statSync(absPath, { throwIfNoEntry: false });
    if (!st) return;
    if (st.isDirectory()) {
      if (excludeDirs.has(absPath.split('/').pop())) return;
      for (const entry of readdirSync(absPath).sort()) walk(join(absPath, entry));
      return;
    }
    if (!st.isFile()) return;
    const rel = relative(root, absPath).split('\\').join('/');
    const buf = readFileSync(absPath);
    disk.set(rel, createHash('sha256').update(buf).digest('hex'));
    bytes.set(rel, buf.length);
  }

  for (const protectedPath of config.protectedPaths) walk(resolve(root, protectedPath));
  return { disk, bytes };
}

export function loadGovernance(root = WORKSPACE_ROOT, pkgRoot = PKG_ROOT) {
  const config = JSON.parse(readFileSync(join(pkgRoot, 'isolation.config.json'), 'utf8'));
  const governance = JSON.parse(readFileSync(join(pkgRoot, '.baseline', 'governance.json'), 'utf8'));
  const snapshotPath = join(pkgRoot, config.baselineFile);
  const snapshotDoc = JSON.parse(readFileSync(snapshotPath, 'utf8'));
  const { disk, bytes } = scanProtectedTree(root, config);

  const approvals = [];
  for (const group of governance.approvals ?? []) {
    for (const [path, hash] of Object.entries(group.files ?? {})) {
      approvals.push({
        path,
        from: group.from?.[path] ?? snapshotDoc.files[path]?.sha256 ?? '',
        to: hash,
        reviewer: group.approver,
        date: group.date,
        reason: group.reason,
        approval_id: group.id,
        evidence: group.evidence ?? [],
      });
    }
  }

  const inputs = {
    disk,
    snapshot: new Map(Object.entries(snapshotDoc.files ?? {}).map(([p, v]) => [p, v.sha256])),
    approvals,
    retirements: governance.retirements ?? [],
    repins: governance.repins ?? [],
    unresolved: governance.unresolved ?? [],
    immutablePaths: new Set(Object.keys(governance.immutable_originals?.constants ?? {})),
    policy: governance.policy ?? {},
  };

  return {
    config,
    governance,
    snapshotDoc,
    snapshotPath,
    snapshotSha256: sha256File(snapshotPath),
    disk,
    bytes,
    approvals,
    retirements: inputs.retirements,
    unresolved: inputs.unresolved,
    repins: inputs.repins,
    inputs,
  };
}
