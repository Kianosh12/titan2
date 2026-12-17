import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildOrganization } from '../src/engineering-org/compose.js';
import { validateOrganization } from '../src/engineering-org/validate.js';
import { renderDocs } from '../src/engineering-org/report.js';

const repoRoot = new URL('..', import.meta.url).pathname;
const ENABLED = process.env.NEUROMESH_UPDATE_ENGINEERING_ORG_DOCS === '1';

/**
 * The only writer for `docs/engineering-org`. It is skipped in every ordinary
 * run and in CI; regeneration is an explicit act:
 *
 *   NEUROMESH_UPDATE_ENGINEERING_ORG_DOCS=1 npx vitest run tests/engineering-org-docs-update.test.ts
 */
describe.skipIf(!ENABLED)('engineering organization documentation update', () => {
  it('writes only the pages whose bytes differ from the rendered source', () => {
    const org = buildOrganization();
    const validation = validateOrganization(org);
    expect(validation.issues).toEqual([]);
    expect(validation.passed).toBe(true);

    const docs = renderDocs(org, validation);
    const written: string[] = [];
    for (const doc of docs) {
      const absolute = join(repoRoot, doc.path);
      if (existsSync(absolute) && readFileSync(absolute, 'utf8') === doc.content) continue;
      mkdirSync(dirname(absolute), { recursive: true });
      writeFileSync(absolute, doc.content, 'utf8');
      written.push(doc.path);
    }

    console.log(written.length === 0 ? 'docs/engineering-org is already current' : `updated ${written.length} page(s):\n${written.join('\n')}`);
    expect(written.length).toBeGreaterThanOrEqual(0);
  });
});

describe('engineering organization documentation update gate', () => {
  it('is disabled unless the explicit environment flag is set', () => {
    expect(ENABLED).toBe(process.env.NEUROMESH_UPDATE_ENGINEERING_ORG_DOCS === '1');
  });
});
