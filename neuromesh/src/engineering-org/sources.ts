/**
 * Provenance registry for the engineering organization.
 *
 * Nothing in this module is copied from an external repository. The external
 * entries record the repositories whose *capability patterns* were studied in
 * the Open-Source Agent Discovery research (`research/open-source-agent-discovery`),
 * together with the licence each repository declares. NeuroMesh assets are
 * independently authored against its own contracts, so the licence obligation is
 * attribution of the studied pattern, not redistribution of foreign files.
 */
import type { SourceEntry } from './types.js';

export const SOURCES: readonly SourceEntry[] = [
  {
    id: 'src-agency-agents',
    title: 'msitarzewski/agency-agents',
    url: 'https://github.com/msitarzewski/agency-agents',
    license: 'MIT',
    note: 'Studied for role-splitting patterns (specialist personas with explicit deliverable contracts).',
  },
  {
    id: 'src-wshobson-agents',
    title: 'wshobson/agents',
    url: 'https://github.com/wshobson/agents',
    license: 'MIT',
    note: 'Studied for plugin-scoped agent + skill packaging and accessibility review checklists.',
  },
  {
    id: 'src-voltagent-subagents',
    title: 'VoltAgent/awesome-codex-subagents',
    url: 'https://github.com/VoltAgent/awesome-codex-subagents',
    license: 'MIT',
    note: 'Studied for sub-agent decomposition boundaries and read-only reviewer roles.',
  },
  {
    id: 'src-mattpocock-skills',
    title: 'mattpocock/skills',
    url: 'https://github.com/mattpocock/skills',
    license: 'MIT',
    note: 'Studied for SKILL.md structure: trigger, procedure, validation, failure handling.',
  },
  {
    id: 'src-obra-superpowers',
    title: 'obra/superpowers',
    url: 'https://github.com/obra/superpowers',
    license: 'MIT',
    note: 'Studied for evidence-gated verification loops before declaring work complete.',
  },
  {
    id: 'src-addyosmani-skills',
    title: 'addyosmani/agent-skills',
    url: 'https://github.com/addyosmani/agent-skills',
    license: 'MIT',
    note: 'Studied for web performance and accessibility verification procedures.',
  },
  {
    id: 'src-anthropic-skills',
    title: 'anthropics/skills',
    url: 'https://github.com/anthropics/skills',
    license: 'not verified',
    note: 'Metadata tier only in the research run; no body was read, so no pattern is attributed.',
  },
  {
    id: 'src-hashicorp-skills',
    title: 'hashicorp/agent-skills',
    url: 'https://github.com/hashicorp/agent-skills',
    license: 'MPL-2.0',
    note: 'Studied at catalogue level only; MPL file-level copyleft means no file reuse.',
  },
];

const BY_ID = new Map(SOURCES.map((source) => [source.id, source]));

export function sourceEntry(id: string): SourceEntry {
  const entry = BY_ID.get(id);
  if (!entry) throw new Error(`unknown source id: ${id}`);
  return entry;
}

/** Research artifacts that describe the 11-team / 119-specialty reference structure. */
export const STRUCTURE_SOURCES: readonly string[] = [
  'neuromesh/research/open-source-agent-discovery/02-team-agent-catalog.md',
  'neuromesh/research/open-source-agent-discovery/05-coverage-and-gap-analysis.md',
];
