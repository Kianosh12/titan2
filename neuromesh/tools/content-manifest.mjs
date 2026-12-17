#!/usr/bin/env node
/**
 * Deterministic content manifest (Stage 1 closure, section E).
 *
 * The workspace lives in one git repository whose HEAD predates every file the
 * team owns, and `freellmapi/` has no repository of its own, so two "HEAD pins"
 * could never describe content. This manifest is the content authority instead:
 * sorted normalized relative paths, SHA-256 and byte size per file, and one
 * aggregate hash over the ordered (path, hash) records.
 *
 * Rules enforced here:
 * - paths are relative to the workspace root, posix-normalized, never `..`
 * - ordering is by UTF-8 bytes of the path, not locale or JS UTF-16 order
 * - symlinks are recorded as skipped and never followed
 * - anything resolving outside the root is rejected, not skipped
 * - the manifest never includes itself
 * - generated test output and machine-local agent records are excluded with a
 *   stated reason: a file a suite rewrites on every run cannot be hash-pinned
 *   (governance `generated_evidence_policy`), and `.mlai/learned` is kept out of
 *   version control by its own `.gitignore`
 * - building twice over the same tree yields byte-identical JSON
 *
 * Usage:
 *   node tools/content-manifest.mjs build  [outPath]
 *   node tools/content-manifest.mjs verify [outPath]
 */
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_ROOT = resolve(pkgRoot, '..');
export const DEFAULT_MANIFEST = join(pkgRoot, '.baseline', 'content-manifest.json');

export const EXCLUDED_DIRS = Object.freeze([
  ['node_modules', 'installed dependencies, not project content'],
  ['.git', 'version-control metadata, explicitly not a content signal'],
  ['dist', 'build output derived from sources'],
  ['.wrangler', 'local Worker dev state written at runtime'],
  ['coverage', 'test coverage output'],
  ['.turbo', 'build cache'],
  ['.cache', 'tool cache'],
  ['.next', 'framework build output'],
  ['build', 'build output'],
  ['tmp', 'scratch output'],
]);

/**
 * Path-prefix exclusions, relative to the workspace root. Each entry must carry
 * the reason it is not content; the reason is recorded in the manifest.
 */
export const EXCLUDED_PATHS = Object.freeze([
  [
    '.mlai/learned',
    'machine-local agent learning records kept out of version control by their own .gitignore and rewritten by every agent run, so they are run state, not project content',
  ],
  [
    '.mlai/browser',
    'browser-check state: the visual check rewrites its baseline screenshots and comparison images on every run, so they are generated test evidence and are never hash-pinned (same rule as governance generated_evidence_policy)',
  ],
]);

/**
 * Directories that hold generated test evidence, read from the governance
 * record so there is one source of truth for what a suite rewrites.
 */
export function generatedEvidenceDirs() {
  const dirs = new Map();
  let record;
  try {
    record = JSON.parse(readFileSync(join(pkgRoot, '.baseline', 'governance.json'), 'utf8'));
  } catch {
    return dirs;
  }
  const policy = typeof record.generated_evidence_policy === 'string' ? record.generated_evidence_policy : '';
  for (const entry of Object.values(record.generated_evidence ?? {})) {
    const path = entry && typeof entry.path === 'string' ? entry.path : null;
    if (!path || !path.includes('/')) continue;
    const dir = path.split('/').slice(0, -1).join('/');
    const generator = typeof entry.generator === 'string' ? entry.generator : 'a test run';
    const reason = `generated test output: ${generator} rewrites ${path} on every run, so it is never hash-pinned (governance generated_evidence_policy${policy ? '' : ' missing'})`;
    dirs.set(dir, reason);
  }
  return dirs;
}

const PATH_SEP = '/';

function toPosix(p) {
  return p.split(sep).join(PATH_SEP);
}

function assertInsideRoot(root, absPath) {
  const relPath = relative(root, absPath);
  if (relPath.startsWith('..') || isAbsolute(relPath)) {
    throw new Error(`refusing path outside root: ${absPath}`);
  }
  return toPosix(relPath);
}

function compareUtf8(a, b) {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

export function buildManifest(root = DEFAULT_ROOT, options = {}) {
  const outPath = resolve(options.outPath ?? DEFAULT_MANIFEST);
  const excludedDirs = new Set(EXCLUDED_DIRS.map(([name]) => name));
  const excludedPaths = new Map(EXCLUDED_PATHS);
  for (const [dir, reason] of generatedEvidenceDirs()) if (!excludedPaths.has(dir)) excludedPaths.set(dir, reason);
  const excludedSeen = new Map();
  const files = [];
  const skipped = [];
  let totalBytes = 0;

  const selfRel = toPosix(relative(root, outPath));

  function excludedPrefixOf(relPath) {
    for (const prefix of excludedPaths.keys()) {
      if (relPath === prefix || relPath.startsWith(`${prefix}${PATH_SEP}`)) return prefix;
    }
    return null;
  }

  function walk(dirAbs) {
    for (const entry of readdirSync(dirAbs)) {
      const abs = join(dirAbs, entry);
      const st = lstatSync(abs);
      const rel = assertInsideRoot(root, abs);
      const excludedPrefix = excludedPrefixOf(rel);
      if (excludedPrefix) {
        excludedSeen.set(excludedPrefix, { path: excludedPrefix, kind: 'dir', reason: excludedPaths.get(excludedPrefix) });
        continue;
      }
      if (st.isSymbolicLink()) {
        skipped.push({ path: rel, kind: 'symlink', reason: 'symlinks are never followed' });
        continue;
      }
      if (st.isDirectory()) {
        if (excludedDirs.has(entry)) continue;
        walk(abs);
        continue;
      }
      if (!st.isFile()) {
        skipped.push({ path: rel, kind: 'other', reason: 'not a regular file' });
        continue;
      }
      const relPath = rel;
      if (relPath === selfRel) continue;
      const buf = readFileSync(abs);
      files.push({ path: relPath, sha256: createHash('sha256').update(buf).digest('hex'), bytes: buf.length });
      totalBytes += buf.length;
    }
  }

  walk(root);
  files.sort((a, b) => compareUtf8(a.path, b.path));

  const aggregate = createHash('sha256');
  for (const file of files) aggregate.update(`${file.path}\0${file.sha256}\n`);

  const exclusions = EXCLUDED_DIRS.map(([path, reason]) => ({ path, kind: 'dir', reason }));
  exclusions.push(...[...excludedSeen.values()]);
  exclusions.push({ path: selfRel, kind: 'file', reason: 'the manifest must not hash itself' });
  exclusions.sort((a, b) => compareUtf8(a.path, b.path));
  skipped.sort((a, b) => compareUtf8(a.path, b.path));

  return {
    manifest_version: 1,
    root: '.',
    generated_by: 'neuromesh/tools/content-manifest.mjs',
    algorithm: {
      file_hash: 'sha256',
      ordering: 'utf8-path-bytes',
      aggregate: "sha256 over '<path>\\0<sha256>\\n' records in path order",
    },
    file_count: files.length,
    total_bytes: totalBytes,
    exclusions,
    skipped_symlinks_or_special: skipped,
    aggregate_sha256: aggregate.digest('hex'),
    files,
  };
}

export function serializeManifest(manifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export function verifyManifest(root = DEFAULT_ROOT, options = {}) {
  const outPath = resolve(options.outPath ?? DEFAULT_MANIFEST);
  const recorded = JSON.parse(readFileSync(outPath, 'utf8'));
  const rebuilt = buildManifest(root, { outPath });

  const recordedMap = new Map(recorded.files.map((f) => [f.path, f.sha256]));
  const rebuiltMap = new Map(rebuilt.files.map((f) => [f.path, f.sha256]));
  const added = [...rebuiltMap.keys()].filter((p) => !recordedMap.has(p));
  const removed = [...recordedMap.keys()].filter((p) => !rebuiltMap.has(p));
  const changed = [...rebuiltMap.keys()].filter((p) => recordedMap.has(p) && recordedMap.get(p) !== rebuiltMap.get(p));

  return {
    ok: added.length === 0 && removed.length === 0 && changed.length === 0 && recorded.aggregate_sha256 === rebuilt.aggregate_sha256,
    recorded_aggregate: recorded.aggregate_sha256,
    rebuilt_aggregate: rebuilt.aggregate_sha256,
    file_count: rebuilt.file_count,
    added,
    removed,
    changed,
  };
}

function main(argv) {
  const [command = 'build', outArg] = argv;
  const outPath = outArg ? resolve(outArg) : DEFAULT_MANIFEST;
  if (command === 'build') {
    const manifest = buildManifest(DEFAULT_ROOT, { outPath });
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, serializeManifest(manifest));
    console.log(`manifest: ${manifest.file_count} files, ${manifest.total_bytes} bytes, aggregate ${manifest.aggregate_sha256}`);
    return 0;
  }
  if (command === 'verify') {
    const verdict = verifyManifest(DEFAULT_ROOT, { outPath });
    console.log(JSON.stringify(verdict, null, 2));
    return verdict.ok ? 0 : 1;
  }
  console.error(`unknown command: ${command}`);
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
