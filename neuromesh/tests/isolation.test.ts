import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..');
const workspaceRoot = resolve(pkgRoot, '..');
const srcDir = join(pkgRoot, 'src');

function walkTs(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) files.push(...walkTs(full));
    else if (entry.endsWith('.ts')) files.push(full);
  }
  return files;
}

const sourceFiles = walkTs(srcDir);
const IMPORT_PATTERN = /(?:from\s+|import\(\s*)['"]([^'"]+)['"]/g;

function importsOf(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  return [...text.matchAll(IMPORT_PATTERN)].map((match) => match[1]!);
}

describe('isolation', () => {
  it('package declares no runtime dependencies', () => {
    const pkg = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8')) as {
      name: string;
      private?: boolean;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(pkg.name).toBe('@neuromesh/core');
    expect(pkg.private).toBe(true);
    expect(pkg.dependencies ?? {}).toEqual({});
    const dev = Object.keys(pkg.devDependencies ?? {}).sort();
    expect(dev).toEqual(['@types/node', 'typescript', 'vitest']);
  });

  it('default Vite config selects agent-ui; neuromesh runs its own', () => {
    const rootConfig = readFileSync(join(workspaceRoot, 'vite.config.ts'), 'utf8');
    expect(rootConfig).toContain("root: 'agent-ui'");
    const ownConfig = readFileSync(join(pkgRoot, 'vitest.config.ts'), 'utf8');
    expect(ownConfig).toContain('defineConfig');
    expect(ownConfig).toContain("include: ['tests/**/*.test.ts']");
  });

  it('workspace manifests and configs do not reference neuromesh', () => {
    for (const file of ['package.json', 'vite.config.ts']) {
      const text = readFileSync(join(workspaceRoot, file), 'utf8');
      expect(text.toLowerCase()).not.toContain('neuromesh');
    }
  });

  it('every source import stays inside src and uses only relative modules', () => {
    const violations: string[] = [];
    for (const file of sourceFiles) {
      for (const specifier of importsOf(file)) {
        if (!specifier.startsWith('.')) {
          violations.push(`${relative(workspaceRoot, file)}: bare import "${specifier}"`);
          continue;
        }
        const target = resolve(dirname(file), specifier);
        if (!target.startsWith(srcDir + sep)) {
          violations.push(`${relative(workspaceRoot, file)}: import escapes src ("${specifier}")`);
        }
      }
    }
    expect(sourceFiles.length).toBeGreaterThan(20);
    expect(violations).toEqual([]);
  });

  it('no source file references the protected projects or UI frameworks', () => {
    const forbidden = ['agent-ui', 'freellmapi', 'react', 'vite', 'cloudflare', 'wrangler'];
    const violations: string[] = [];
    for (const file of sourceFiles) {
      if (file.endsWith('acceptance.ts')) continue;
      const text = readFileSync(file, 'utf8').toLowerCase();
      for (const token of forbidden) {
        if (text.includes(token)) violations.push(`${relative(workspaceRoot, file)}: contains "${token}"`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('no node builtin is imported by source (runtime-neutral contracts)', () => {
    const violations = sourceFiles.flatMap((file) =>
      importsOf(file)
        .filter((specifier) => specifier.startsWith('node:') || ['fs', 'path', 'crypto', 'http'].includes(specifier))
        .map((specifier) => `${relative(workspaceRoot, file)}: ${specifier}`),
    );
    expect(violations).toEqual([]);
  });
});
