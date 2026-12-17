#!/usr/bin/env node
// Records the SHA-256 of every protected workspace file before NeuroMesh work begins.
// The output is the evidence baseline used by tests/baseline.test.ts.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workspaceRoot = resolve(pkgRoot, '..');
const config = JSON.parse(readFileSync(join(pkgRoot, 'isolation.config.json'), 'utf8'));

const excludeDirs = new Set(config.excludeDirNames);
const files = {};

function walk(absPath) {
  const st = statSync(absPath, { throwIfNoEntry: false });
  if (!st) return;
  if (st.isDirectory()) {
    if (excludeDirs.has(absPath.split('/').pop())) return;
    for (const entry of readdirSync(absPath).sort()) walk(join(absPath, entry));
    return;
  }
  if (!st.isFile()) return;
  const rel = relative(workspaceRoot, absPath).split('\\').join('/');
  const buf = readFileSync(absPath);
  files[rel] = { sha256: createHash('sha256').update(buf).digest('hex'), bytes: buf.length };
}

for (const protectedPath of config.protectedPaths) {
  walk(resolve(workspaceRoot, protectedPath));
}

function gitHead(cwd) {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

const baseline = {
  captured_at: process.env.NEUROMESH_BASELINE_STAMP ?? 'recorded-by-tools/record-baseline.mjs',
  workspace_root: '.',
  git: {
    workspace: gitHead(workspaceRoot),
    freellmapi: gitHead(resolve(workspaceRoot, 'freellmapi')),
  },
  protected_paths: config.protectedPaths,
  file_count: Object.keys(files).length,
  files,
};

const outPath = join(pkgRoot, config.baselineFile);
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(baseline, null, 2) + '\n');
console.log(`baseline: ${Object.keys(files).length} protected files -> ${relative(pkgRoot, outPath)}`);
console.log(`workspace HEAD ${baseline.git.workspace} / freellmapi HEAD ${baseline.git.freellmapi}`);
