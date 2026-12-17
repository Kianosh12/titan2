import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACCEPTANCE_CRITERIA } from '../src/acceptance.js';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..');

function testNamesIn(file: string): string[] {
  const text = readFileSync(join(pkgRoot, file), 'utf8');
  return [...text.matchAll(/(?:it|test)\(\s*'([^']+)'/g)].map((match) => match[1]!);
}

describe('acceptance matrix', () => {
  it('every criterion has verification and unique id', () => {
    const ids = ACCEPTANCE_CRITERIA.map((criterion) => criterion.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThanOrEqual(14);
    for (const criterion of ACCEPTANCE_CRITERIA) {
      expect(criterion.requirement.length).toBeGreaterThan(10);
      if (criterion.verification.kind === 'documented') {
        expect(criterion.verification.rationale.length).toBeGreaterThan(30);
      } else {
        expect(criterion.verification.refs.length).toBeGreaterThan(0);
      }
    }
    const documented = ACCEPTANCE_CRITERIA.filter((criterion) => criterion.verification.kind === 'documented').map(
      (criterion) => criterion.id,
    );
    expect(documented).toEqual(expect.arrayContaining(['AC-12', 'AC-14']));
  });

  it('test references point at real test cases', () => {
    const cache = new Map<string, string[]>();
    const missing: string[] = [];
    for (const criterion of ACCEPTANCE_CRITERIA) {
      if (criterion.verification.kind !== 'test') continue;
      for (const ref of criterion.verification.refs) {
        const [file, name] = ref.split('::');
        expect(file).toBeTruthy();
        expect(name).toBeTruthy();
        if (!cache.has(file!)) cache.set(file!, testNamesIn(file!));
        if (!cache.get(file!)!.includes(name!)) missing.push(`${criterion.id}: ${ref}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
