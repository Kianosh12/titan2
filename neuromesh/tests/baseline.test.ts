/**
 * Content baseline and integrity (Stage 1 closure, section E).
 *
 * The workspace lives in one git repository whose single commit predates every
 * file the team owns, and `freellmapi/` has no repository of its own. Two "HEAD
 * pins" therefore described nothing: a `git rev-parse HEAD` run inside
 * `freellmapi/` walked up and returned the *workspace* commit, which was then
 * compared as if it were freellmapi's own.
 *
 * Content integrity now comes from the content manifest: sorted normalized
 * paths, a SHA-256 and a byte count per file, and one aggregate hash. Git HEAD
 * is recorded as metadata and is never a pass/fail signal.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildManifest, serializeManifest, verifyManifest } from '../tools/content-manifest.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..');
const workspaceRoot = resolve(pkgRoot, '..');

const config = JSON.parse(readFileSync(join(pkgRoot, 'isolation.config.json'), 'utf8')) as {
  protectedPaths: string[];
  baselineFile: string;
  manifestFile: string;
};

const snapshot = JSON.parse(readFileSync(join(pkgRoot, config.baselineFile), 'utf8')) as {
  file_count: number;
  protected_paths: string[];
  git: {
    informational_only: boolean;
    workspace: { head: string | null; own_repository: boolean; resolves_to: string | null };
    freellmapi: { head: string | null; own_repository: boolean; resolves_to: string | null };
  };
  files: Record<string, { sha256: string; bytes: number }>;
};

const manifestPath = join(pkgRoot, config.manifestFile);

describe('content manifest', () => {
  it('verifies against the working tree with a reproducible aggregate', () => {
    const verdict = verifyManifest(workspaceRoot, { outPath: manifestPath });
    expect({
      ok: verdict.ok,
      added: verdict.added.slice(0, 10),
      removed: verdict.removed.slice(0, 10),
      changed: verdict.changed.slice(0, 10),
    }).toEqual({ ok: true, added: [], removed: [], changed: [] });
    expect(verdict.rebuilt_aggregate).toBe(verdict.recorded_aggregate);
  });

  it('is byte-identical when built twice', () => {
    const a = serializeManifest(buildManifest(workspaceRoot, { outPath: manifestPath }));
    const b = serializeManifest(buildManifest(workspaceRoot, { outPath: manifestPath }));
    expect(a).toBe(b);
  }, 15_000);

  it('orders paths by UTF-8 bytes and records size and hash per file', () => {
    const manifest = buildManifest(workspaceRoot, { outPath: manifestPath });
    const paths = manifest.files.map((f) => f.path);
    const sorted = [...paths].sort((x, y) => Buffer.compare(Buffer.from(x, 'utf8'), Buffer.from(y, 'utf8')));
    expect(paths).toEqual(sorted);
    for (const entry of manifest.files) {
      expect(entry.sha256, entry.path).toMatch(/^[0-9a-f]{64}$/);
      expect(entry.bytes, entry.path).toBeGreaterThanOrEqual(0);
    }
    expect(manifest.files.reduce((n, f) => n + f.bytes, 0)).toBe(manifest.total_bytes);
  });

  it('never hashes itself and documents every exclusion', () => {
    const manifest = buildManifest(workspaceRoot, { outPath: manifestPath });
    const self = manifest.exclusions.find((e) => e.path.endsWith('content-manifest.json'));
    expect(self?.reason).toMatch(/must not hash itself/);
    expect(manifest.files.some((f) => f.path.endsWith('content-manifest.json'))).toBe(false);
    for (const name of ['node_modules', '.git', 'dist', '.wrangler']) {
      expect(manifest.exclusions.find((e) => e.path === name)?.reason, name).toBeTruthy();
    }
  });

  it('records symlinks as skipped instead of following them', () => {
    const manifest = buildManifest(workspaceRoot, { outPath: manifestPath });
    for (const skipped of manifest.skipped_symlinks_or_special) {
      expect(skipped.reason).toBe('symlinks are never followed');
      expect(manifest.files.some((f) => f.path === skipped.path)).toBe(false);
    }
  });
});

describe('snapshot and Git boundary', () => {
  it('baseline covers the protected paths declared in isolation.config.json', () => {
    expect(snapshot.protected_paths).toEqual(config.protectedPaths);
    expect(Object.keys(snapshot.files).length).toBe(snapshot.file_count);
    expect(snapshot.file_count).toBeGreaterThan(800);
  });

  it('records Git HEAD as metadata only, and never reports a parent commit as freellmapi own head', () => {
    expect(snapshot.git.informational_only).toBe(true);
    expect(snapshot.git.workspace.own_repository).toBe(true);
    expect(snapshot.git.workspace.head).toMatch(/^[0-9a-f]{40}$/);
    // freellmapi/ has no .git: the previous guard compared the workspace commit
    // against a recorded freellmapi commit and failed forever.
    expect(snapshot.git.freellmapi.own_repository).toBe(false);
    expect(snapshot.git.freellmapi.head).toBeNull();
    expect(snapshot.git.freellmapi.resolves_to).toBe('.');
  });
});
