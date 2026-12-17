import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { buildOrganization } from '../src/engineering-org/compose.js';
import { validateOrganization } from '../src/engineering-org/validate.js';
import { renderDocs } from '../src/engineering-org/report.js';
import { SPECIALTIES } from '../src/engineering-org/specialties/index.js';
import { TEAMS } from '../src/engineering-org/teams.js';

const repoRoot = new URL('..', import.meta.url).pathname;
const org = buildOrganization();
const validation = validateOrganization(org);
const docs = renderDocs(org, validation);

/** Generated directories; a file here that the renderer does not emit is stale. */
const GENERATED_DIRECTORIES = ['docs/engineering-org/specialties', 'docs/engineering-org/teams', 'docs/engineering-org/catalogs'];

/**
 * The first line where the bytes on disk and the rendered page differ, with two
 * lines of context on each side, so a drifted page names its own defect instead
 * of only reporting that two long strings are unequal.
 */
function describeDrift(disk: string, rendered: string): string {
  const diskLines = disk.split('\n');
  const renderedLines = rendered.split('\n');
  const length = Math.max(diskLines.length, renderedLines.length);
  let at = -1;
  for (let index = 0; index < length; index += 1) {
    if ((diskLines[index] ?? '') !== (renderedLines[index] ?? '')) {
      at = index;
      break;
    }
  }
  if (at === -1) return 'identical bytes';

  const from = Math.max(0, at - 2);
  const to = Math.min(length, at + 3);
  const render = (lines: string[]) =>
    lines
      .slice(from, to)
      .map((line, offset) => `${at === from + offset ? '>' : ' '} ${from + offset + 1}: ${line}`)
      .join('\n');

  return `first difference at line ${at + 1}\n--- disk ---\n${render(diskLines)}\n--- rendered ---\n${render(renderedLines)}`;
}

describe('engineering organization documentation', () => {
  it('renders an index, one page per team, one page per specialty and the catalogs', () => {
    expect(docs.some((doc) => doc.path === 'docs/engineering-org/README.md')).toBe(true);
    expect(docs.filter((doc) => doc.path.startsWith('docs/engineering-org/teams/'))).toHaveLength(TEAMS.length);
    expect(docs.filter((doc) => doc.path.startsWith('docs/engineering-org/specialties/'))).toHaveLength(SPECIALTIES.length);
    expect(docs.some((doc) => doc.path === 'docs/engineering-org/coverage-matrix.md')).toBe(true);
    expect(docs.some((doc) => doc.path === 'docs/engineering-org/gap-analysis.md')).toBe(true);
    expect(docs.some((doc) => doc.path === 'docs/engineering-org/final-report.md')).toBe(true);
    expect(docs.some((doc) => doc.path === 'docs/engineering-org/catalog.json')).toBe(true);
  });

  it('matches the pages on disk without writing them', () => {
    for (const doc of docs) {
      const absolute = join(repoRoot, doc.path);
      expect(existsSync(absolute), `${doc.path} is missing; regenerate with NEUROMESH_UPDATE_ENGINEERING_ORG_DOCS=1`).toBe(true);
      const disk = readFileSync(absolute, 'utf8');
      expect(describeDrift(disk, doc.content), doc.path).toBe('identical bytes');
    }
  });

  it('has no stale page in a generated directory', () => {
    const rendered = new Set(docs.map((doc) => doc.path));
    const stale: string[] = [];
    for (const directory of GENERATED_DIRECTORIES) {
      for (const entry of readdirSync(join(repoRoot, directory))) {
        const path = `${directory}/${entry}`;
        if (!rendered.has(path)) stale.push(path);
      }
    }
    expect(stale).toEqual([]);
  });

  it('does not touch the pages on disk when it re-renders', () => {
    const before = docs.map((doc) => {
      const stats = statSync(join(repoRoot, doc.path));
      return `${doc.path}:${stats.size}:${stats.mtimeMs}`;
    });

    const again = renderDocs(org, validateOrganization(org));
    expect(again.map((doc) => `${doc.path}:${doc.content}`)).toEqual(docs.map((doc) => `${doc.path}:${doc.content}`));

    const after = docs.map((doc) => {
      const stats = statSync(join(repoRoot, doc.path));
      return `${doc.path}:${stats.size}:${stats.mtimeMs}`;
    });
    expect(after).toEqual(before);
  });

  it('reports the measured numbers, not placeholder text', () => {
    const readme = docs.find((doc) => doc.path === 'docs/engineering-org/README.md');
    expect(readme?.content).toContain(`Core agents: ${validation.counts.agents}`);
    expect(readme?.content).toContain(`Coverage: ${SPECIALTIES.length} / ${SPECIALTIES.length} specialties`);
    const finalReport = docs.find((doc) => doc.path === 'docs/engineering-org/final-report.md');
    expect(finalReport?.content).toContain(validation.passed ? '**ACCEPT**' : '**NOT ACCEPTED**');
    const json = docs.find((doc) => doc.path === 'docs/engineering-org/catalog.json');
    const parsed = JSON.parse(json?.content ?? '{}') as { counts?: { specialties?: number } };
    expect(parsed.counts?.specialties).toBe(SPECIALTIES.length);
  });

  it('is stable: a second render produces identical bytes', () => {
    const again = renderDocs(org, validateOrganization(org));
    expect(again.map((doc) => `${doc.path}:${doc.content}`)).toEqual(docs.map((doc) => `${doc.path}:${doc.content}`));
  });
});
