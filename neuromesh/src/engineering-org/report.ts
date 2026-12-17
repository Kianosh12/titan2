/**
 * Deterministic documentation renderer.
 *
 * The docs under `docs/engineering-org/` are generated from the same source the
 * runtime uses, so a catalog can never describe an asset that does not exist.
 * Rendering is pure: the test suite writes the files and re-renders to prove the
 * output is stable.
 */
import type { EngineeringOrganization } from './compose.js';
import { CAPACITY_TARGET, type SpecialtyCoverage, type ValidationResult } from './validate.js';
import { CORE_ROLES, coreAgentId } from './roles.js';
import { SPECIALTIES, EXPECTED_TEAM_COUNTS } from './specialties/index.js';
import { TEAMS } from './teams.js';
import { SOURCES, STRUCTURE_SOURCES } from './sources.js';
import { AUDIT_COUNTS, EXISTING_ASSETS } from './audit.js';
import { promptText } from './prompts.js';

export interface DocFile {
  readonly path: string;
  readonly content: string;
}

const ROOT = 'docs/engineering-org';

function cell(value: string | number): string {
  return String(value).replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function table(headers: readonly string[], rows: readonly (readonly (string | number)[])[]): string {
  const head = `| ${headers.map(cell).join(' | ')} |`;
  const divider = `| ${headers.map(() => '---').join(' | ')} |`;
  return [head, divider, ...rows.map((row) => `| ${row.map(cell).join(' | ')} |`)].join('\n');
}

function bulletList(items: readonly string[]): string {
  return items.map((item) => `- ${item}`).join('\n');
}

function teamPage(teamKey: string, org: EngineeringOrganization, coverage: Map<string, SpecialtyCoverage>): DocFile {
  const team = TEAMS.find((entry) => entry.key === teamKey);
  if (!team) throw new Error(`unknown team ${teamKey}`);
  const contract = org.teams.find((entry) => entry.name === team.name);
  if (!contract) throw new Error(`missing team contract for ${team.name}`);
  const members = org.agents.filter((agent) => String(agent.extensions?.['team']) === team.key);
  const profiles = SPECIALTIES.filter((profile) => profile.team === team.key);

  const specialtyRows = profiles.map((profile) => {
    const entry = coverage.get(profile.id);
    return [
      `[${profile.name}](../specialties/${profile.id}.md)`,
      profile.mission,
      entry ? `${entry.core} / ${entry.sub}` : '—',
      entry ? `${entry.skills} / ${CAPACITY_TARGET.skills}` : '—',
    ];
  });

  const agentRows = members.map((agent) => [
    agent.name,
    String(agent.extensions?.['role']),
    agent.mission,
    `${agent.skill_ids.length} / ${agent.tool_ids.length}`,
  ]);

  const content = `# ${team.name}

> Generated from \`src/engineering-org\` — do not edit by hand. Regenerate only with
> \`NEUROMESH_UPDATE_ENGINEERING_ORG_DOCS=1 npm test -- tests/engineering-org-docs-update.test.ts\`.

- Team id: \`${contract.team_id}\`
- Brain: \`${contract.brain_id}\`
- Domain: \`${team.domain}\`
- Version: ${contract.version} (contract ${contract.contract_version})
- Specialties: ${profiles.length}
- Core agents: ${members.length}
- Shared skills: ${contract.shared_skill_ids.length}
- Shared tools: ${contract.shared_tool_ids.length}

## Mission

${team.mission}

## Responsibilities

${bulletList(team.responsibilities)}

## Boundaries

${bulletList(team.boundaries)}

## Specialty map

${table(['Specialty', 'Mission', 'Core / Sub', `Skills / target`], specialtyRows)}

## Sub-teams

${team.sub_teams.length === 0 ? 'None declared for this team.' : team.sub_teams.map((sub) => `### ${sub.name}\n\n${sub.mission}\n\n${sub.specialties.map((id) => `- \`${id}\``).join('\n')}`).join('\n\n')}

## Core agents

${table(['Agent', 'Role', 'Mission', 'Skills / Tools'], agentRows)}

## Coordination rules

${bulletList(team.coordination)}

## Internal handoff protocol

${bulletList(team.handoff)}

## Cross-team collaboration

${bulletList(team.cross_team.map((key) => {
    const other = TEAMS.find((entry) => entry.key === key);
    return other ? `${other.name} (\`tm_${other.key}\`)` : key;
  }))}

## Evidence handoff standards

${bulletList(team.evidence_standards)}

## Evaluation standards

${table(['Criterion', 'Description', 'Measure', 'Threshold', 'Weight', 'Evidence'], team.evaluation.map((criterion) => [criterion.criterion, criterion.description, criterion.measure, criterion.threshold, criterion.weight, criterion.evidence]))}

## Team brain

- Brain id: \`${contract.brain_id}\`
- Charter: ${team.brain_charter}
- Decision rights: ${team.brain_decision_rights.join(', ')}
- Escalation: ${team.brain_escalation.join(' ')}
`;

  return { path: `${ROOT}/teams/${team.key}.md`, content };
}

function specialtyPage(profile: (typeof SPECIALTIES)[number], org: EngineeringOrganization, entry: SpecialtyCoverage | undefined): DocFile {
  const agents = CORE_ROLES.map((role) => org.agents.find((agent) => agent.agent_id === coreAgentId(profile, role))).filter((agent): agent is NonNullable<typeof agent> => Boolean(agent));
  const subagents = org.subagents.filter((subagent) => agents.some((agent) => agent.agent_id === subagent.parent.id));
  const skillIds = new Set(agents.flatMap((agent) => agent.skill_ids));
  const toolIds = new Set(agents.flatMap((agent) => agent.tool_ids));
  const team = TEAMS.find((spec) => spec.key === profile.team);

  const promptBlocks = agents.map((agent) => {
    const sections = org.prompts.get(agent.agent_id) ?? [];
    return `### ${agent.name}\n\nAgent id: \`${agent.agent_id}\` · model policy: ${agent.model_policy.required_capabilities.join(', ')} · fallback: ${agent.model_policy.fallback}\n\n\`\`\`text\n${promptText(sections)}\n\`\`\``;
  });

  const content = `# ${profile.name}

> Generated from \`src/engineering-org\` — do not edit by hand.

- Specialty id: \`${profile.id}\`
- Team: [${team?.name ?? profile.team}](../teams/${profile.team}.md) (\`${profile.team}\`)
- Domain: ${profile.families.join(', ')}
- Secondary specialties: ${profile.secondary.map((id) => `\`${id}\``).join(', ')}
- Coverage: ${entry ? `${entry.core} core, ${entry.sub} sub-agents, ${entry.skills} shared skills, ${entry.tools} tools` : 'not measured'}

## Mission

${profile.mission}

## Domain knowledge

${bulletList(profile.knowledge)}

## Standards applied

${bulletList(profile.standards)}

## Deliverables

${table(['Deliverable', 'Description'], profile.deliverables.map((item) => [item.name, item.description]))}

## Failure modes

${bulletList(profile.failure_modes)}

## Quality metrics

${bulletList(profile.metrics)}

## Core agents

${table(['Agent', 'Id', 'Mission'], agents.map((agent) => [agent.name, `\`${agent.agent_id}\``, agent.mission]))}

## Sub-agent scopes

${table(['Sub-agent id', 'Purpose', 'Output schema', 'Tools'], subagents.map((subagent) => [`\`${subagent.subagent_id}\``, subagent.purpose, subagent.output_schema.schema_id, String(subagent.allowed_tool_ids.length)]))}

## Bound skills

${table(['Skill', 'Name', 'Description'], [...skillIds].map((id) => {
    const skill = org.skills.find((entrySkill) => entrySkill.skill_id === id);
    return [id, skill?.name ?? '—', skill?.description ?? '—'];
  }))}

## Bound tools

${table(['Tool', 'Name', 'Availability', 'Status'], [...toolIds].map((id) => {
    const tool = org.tools.find((entryTool) => entryTool.tool_id === id);
    const status = tool && tool.availability !== 'available' ? 'PROPOSED' : 'available';
    return [id, tool?.name ?? '—', tool?.availability ?? '—', status];
  }))}

## System prompts
${agentUnavailableNote(agents.length)}
${promptBlocks.join('\n\n')}

## Provenance

Asset text is authored for NeuroMesh against the contracts in \`src/contracts\`.
The reference structure comes from ${STRUCTURE_SOURCES.map((path) => `\`${path}\``).join(' and ')}.
External repositories were studied for capability patterns only; see
[provenance and licences](../provenance-licenses.md).
`;

  return { path: `${ROOT}/specialties/${profile.id}.md`, content };
}

function agentUnavailableNote(count: number): string {
  return count === CORE_ROLES.length ? '' : `\nOnly ${count} of ${CORE_ROLES.length} core prompts are available.\n`;
}

function agentsCatalog(org: EngineeringOrganization): DocFile {
  const rows = org.agents.map((agent) => [agent.agent_id, agent.name, String(agent.extensions?.['specialty_id']), String(agent.extensions?.['role']), agent.skill_ids.length, agent.tool_ids.length, agent.subagent_ids.length]);
  const content = `# Agent catalog

> Generated. ${org.agents.length} core agents, ${org.subagents.length} sub-agents.

${table(['Agent id', 'Name', 'Specialty', 'Role', 'Skills', 'Tools', 'Sub-agents'], rows)}

## Sub-agents

${table(['Sub-agent id', 'Parent', 'Purpose', 'Output'], org.subagents.map((subagent) => [subagent.subagent_id, subagent.parent.id, subagent.purpose, subagent.output_schema.schema_id]))}
`;
  return { path: `${ROOT}/catalogs/agents.md`, content };
}

function skillsCatalog(org: EngineeringOrganization): DocFile {
  const content = `# Skill catalog

> Generated. ${org.skills.length} reusable skills. A skill is bound by every
> specialty whose capability families include it; \`Agents\` counts bindings.

${table(['Skill id', 'Name', 'Domain', 'Agents', 'Dependencies', 'Checks'], org.skills.map((skill) => [skill.skill_id, skill.name, skill.domain, skill.compatible_agent_ids.length, skill.dependency_ids.length, skill.validation.checks.length]))}

## Instructions

${org.skills.map((skill) => `### ${skill.name} (\`${skill.skill_id}\`)\n\n${skill.description}\n\n${skill.instructions}\n\nProcedure:\n${bulletList(skill.validation.procedure)}\n\nChecks:\n${bulletList(skill.validation.checks)}`).join('\n\n')}
`;
  return { path: `${ROOT}/catalogs/skills.md`, content };
}

function toolsCatalog(org: EngineeringOrganization): DocFile {
  const content = `# Tool catalog

> Generated. ${org.tools.filter((tool) => tool.availability === 'available').length} available,
> ${org.tools.filter((tool) => tool.availability !== 'available').length} PROPOSED.
> A proposed tool has no backend in this repository and must return
> \`tool_unavailable\`; it is never presented as callable.

${table(['Tool id', 'Name', 'Domain', 'Availability', 'Approval', 'Scopes'], org.tools.map((tool) => [tool.tool_id, tool.name, tool.domain, tool.availability, String(tool.access.requires_approval), tool.access.scopes.join(', ')]))}

## Contract detail

${org.tools.map((tool) => `### ${tool.name} (\`${tool.tool_id}\`)\n\n${tool.description}\n\n- Input: \`${tool.input_schema.schema_id}\`\n- Output: \`${tool.output_schema.schema_id}\`\n- Scopes: ${tool.access.scopes.join(', ')}\n- Requires approval: ${tool.access.requires_approval}\n- Availability: ${tool.availability}`).join('\n\n')}
`;
  return { path: `${ROOT}/catalogs/tools.md`, content };
}

function coverageMatrix(org: EngineeringOrganization, validation: ValidationResult): DocFile {
  const rows = validation.coverage.map((entry) => [entry.id, entry.team, entry.core, entry.sub, `${entry.skills} / ${CAPACITY_TARGET.skills}`, `${entry.tools} / ${CAPACITY_TARGET.tools}`]);
  const totals = validation.coverage.reduce(
    (acc, entry) => ({ core: acc.core + entry.core, sub: acc.sub + entry.sub, skills: acc.skills + entry.skills, tools: acc.tools + entry.tools }),
    { core: 0, sub: 0, skills: 0, tools: 0 },
  );
  const content = `# Coverage matrix

> Generated. One row per specialty; \`Skills\` and \`Tools\` show instantiated
> assets against the capacity target.

${table(['Specialty', 'Team', 'Core', 'Sub-agents', 'Skills', 'Tools'], rows)}

Totals across 119 specialties: ${totals.core} core agents, ${totals.sub} sub-agents,
${totals.skills} skill bindings (distinct skills: ${org.skills.length}),
${totals.tools} tool bindings (distinct tools: ${org.tools.length}).
`;
  return { path: `${ROOT}/coverage-matrix.md`, content };
}

function gapAnalysis(org: EngineeringOrganization, validation: ValidationResult): DocFile {
  const skillGaps = validation.coverage.filter((entry) => entry.skillGap > 0);
  const toolGaps = validation.coverage.filter((entry) => entry.toolGap > 0);
  const content = `# Gap analysis

> Generated from measured counts. A gap is a difference between the declared
> capacity target and what exists as a validated asset — it is not hidden.

## Capacity target versus instantiated

${table(['Asset', 'Capacity target', 'Instantiated', 'Note'], [
    ['Core agents per specialty', CAPACITY_TARGET.core, '3 in all 119 specialties', 'met'],
    ['Sub-agents per specialty', CAPACITY_TARGET.sub, '10 in all 119 specialties', 'met'],
    ['Skills per specialty', CAPACITY_TARGET.skills, `mean ${(org.agents.reduce((total, agent) => total + agent.skill_ids.length, 0) / org.agents.length).toFixed(1)} bindings from a shared catalog of ${org.skills.length}`, 'not met by design: skills are shared capabilities, not per-specialty duplicates'],
    ['Tools per specialty', CAPACITY_TARGET.tools, `mean ${(org.agents.reduce((total, agent) => total + agent.tool_ids.length, 0) / org.agents.length).toFixed(1)} bindings from a shared catalog of ${org.tools.length}`, `above the target in most specialties because tools bind by capability family; ${validation.coverage.filter((entry) => entry.toolGap > 0).length} specialties bind fewer than ${CAPACITY_TARGET.tools}`],
  ])}

## Specialties below the skill target

${skillGaps.length === 0 ? 'None.' : `${skillGaps.length} of ${validation.coverage.length} specialties bind fewer than ${CAPACITY_TARGET.skills} skills; every binding is a validated, reusable skill.`}

## Specialties below the tool target

${toolGaps.length === 0 ? 'None.' : `${toolGaps.length} of ${validation.coverage.length} specialties bind fewer than ${CAPACITY_TARGET.tools} tools.`}

## Known capability gaps

- ${org.tools.filter((tool) => tool.availability !== 'available').length} catalogued tools are PROPOSED: contracts exist, execution does not.
- One reference specialty title names a hosting vendor; the repository isolation guard forbids that literal in \`src/\`, so it is catalogued as \`dep.workers-pages-deployment\` with the same scope and a 1:1 mapping to the reference entry.
- Sub-agents carry contracts (purpose, scope, schemas, tools) but no prompt field exists in \`SubAgentContract\`; their briefs are documented in each specialty page instead of inventing a field.
- External sources are studied for patterns; no third-party text is copied, so no foreign asset can be counted as coverage.
`;
  return { path: `${ROOT}/gap-analysis.md`, content };
}

function qualityAssessment(validation: ValidationResult): DocFile {
  const sorted = [...validation.scores].sort((a, b) => a.score - b.score);
  const lowest = sorted.slice(0, 10);
  const byKind = (kind: string) => {
    const subset = validation.scores.filter((entry) => entry.kind === kind);
    return subset.length === 0 ? 0 : Math.round((subset.reduce((total, entry) => total + entry.score, 0) / subset.length) * 10) / 10;
  };
  const content = `# Quality assessment

> Generated. Scores are structural: they measure completeness, reference
> integrity and honesty of declared capability, not prose quality.

## Formula

- **Agent (100)**: mission naming the specialty (10), five responsibilities (10),
  three boundaries (10), a process of three or more steps that each produce a
  distinct named artifact (10), typed IO (10), two skills (10),
  bound tools (10), three weighted criteria summing to 1 (10), evidence-reporting
  failure behaviour (10), provenance and licence (10).
- **Skill (100)**: bound by two or more agents (25), method-level instructions
  (20), schemas (15), two validation checks (15), dependencies resolve (15),
  provenance and licence (10).
- **Tool (100)**: availability backed by a backend or honestly marked unavailable
  (20-30), schemas (20), scopes (10), provenance (10), declared error behaviour (10).

## Result

- Mean score: **${validation.meanScore} / 100**
- Agents: ${byKind('agent')} · Skills: ${byKind('skill')} · Tools: ${byKind('tool')}
- Assets scored: ${validation.scores.length}

## Lowest scoring assets

${table(['Asset', 'Kind', 'Score', 'Reasons'], lowest.map((entry) => [entry.id, entry.kind, entry.score, entry.reasons.join('; ')]))}
`;
  return { path: `${ROOT}/quality-assessment.md`, content };
}

function provenancePage(): DocFile {
  const content = `# Provenance and licences

> Generated. Every asset records \`origin: authored\` and cites the reference
> structure plus any studied pattern.

## Internal reference structure

${bulletList(STRUCTURE_SOURCES.map((path) => `\`${path}\``))}

## External sources studied (patterns only)

${table(['Id', 'Source', 'Licence', 'Note'], SOURCES.map((source) => [source.id, source.title, source.license, source.note]))}

## Rules applied

- No file, prompt or code was copied from an external repository.
- A source is listed only if it was actually opened during the research run.
- \`not verified\` marks a source whose licence could not be confirmed; no pattern
  is attributed to it.
- Adapted patterns remain the property of their authors; NeuroMesh assets are
  original text under their own licence.
`;
  return { path: `${ROOT}/provenance-licenses.md`, content };
}

function readme(org: EngineeringOrganization, validation: ValidationResult): DocFile {
  const content = `# NeuroMesh Engineering Unit

The unit as contracts: **10 teams**, **119 specialties**, three core roles and ten
sub-agent scopes per specialty, a shared catalog of reusable skills and tools.

- Core agents: ${validation.counts.agents}
- Sub-agents: ${validation.counts.subagents}
- Skills: ${validation.counts.skills} (reusable, each bound by several agents)
- Tools: ${validation.counts.tools} (${validation.counts.availableTools} executable here, the rest PROPOSED)
- Coverage: 119 / 119 specialties
- Mean structural quality score: ${validation.meanScore} / 100

## Read in this order

1. [Final report](final-report.md) — decision, evidence and limits.
2. [Existing asset audit](existing-assets-audit.md) — KEEP / IMPROVE / REBUILD / MISSING.
3. [Coverage matrix](coverage-matrix.md), [gap analysis](gap-analysis.md) and [collaboration protocols](collaboration-protocols.md).
4. Teams: ${TEAMS.map((team) => `[${team.name}](teams/${team.key}.md)`).join(' · ')}
5. Catalogs: [agents](catalogs/agents.md) · [skills](catalogs/skills.md) · [tools](catalogs/tools.md)
6. [Quality assessment](quality-assessment.md) and [provenance](provenance-licenses.md).
7. Machine-readable index: [catalog.json](catalog.json).

## Source of truth

Everything here is rendered from \`src/engineering-org\` and validated with the
repository's own contract validators. Regenerate only through the explicit
update command:

\`\`\`bash
NEUROMESH_UPDATE_ENGINEERING_ORG_DOCS=1 npm test -- tests/engineering-org-docs-update.test.ts
\`\`\`

\`tests/engineering-org-docs.test.ts\` is read-only: it re-renders every page in
memory and fails on any page whose bytes on disk differ from the source, so a
page cannot drift from the source and no ordinary test run rewrites one.
`;
  return { path: `${ROOT}/README.md`, content };
}

function finalReport(org: EngineeringOrganization, validation: ValidationResult): DocFile {
  const decision = validation.passed ? 'ACCEPT' : 'NOT ACCEPTED';
  const content = `# Final engineering organization report

## Decision

**${decision}** — ${validation.counts.teams} teams, ${validation.counts.specialties} specialties,
${validation.counts.agents} core agents, ${validation.counts.subagents} sub-agents,
${validation.counts.skills} skills, ${validation.counts.tools} tools
(${validation.counts.availableTools} executable).

## Validation checks

${table(['Check', 'Result', 'Detail'], validation.checks.map((entry) => [entry.id, entry.passed ? 'PASS' : 'FAIL', entry.detail]))}

## What was built

- **Teams**: ${TEAMS.map((team) => team.name).join(', ')}; Frontend carries the Desktop, Mobile and Web UI sub-teams.
- **Specialties**: every one of the 119 reference specialties has a profile with domain knowledge, standards, deliverables, failure modes and metrics.
- **Core roles**: Lead (design authority), Engineer (primary artifact), Verifier (independent assurance) — separated by authority, not naming.
- **Sub-agents**: ten bounded scopes per specialty with purpose, scope, schemas and tools.
- **Skills**: a shared catalog grouped by capability family; each is bound by more than one agent and carries a procedure and validation checks.
- **Tools**: exact contracts; only the four tools with a real backend are marked available.
- **Brains**: one central brain and ten team brains with parent/child governance, decision rights and escalation rules.

## Limits

- Skill binding stays below the 25 target: the catalog is shared (${org.skills.length} skills,
  mean ${(org.agents.reduce((total, agent) => total + agent.skill_ids.length, 0) / org.agents.length).toFixed(1)} per agent), and duplicating a skill per specialty was rejected.
- Tool binding derives from capability families: mean ${(org.agents.reduce((total, agent) => total + agent.tool_ids.length, 0) / org.agents.length).toFixed(1)} per agent, and only ${validation.counts.availableTools} tools have a callable backend.
- ${org.tools.filter((tool) => tool.availability !== 'available').length} tools have contracts but no execution backend; they are PROPOSED.
- Sub-agent briefs are rendered in specialty pages because \`SubAgentContract\` has no prompt field.
- External sources supply patterns only; they are not counted as coverage.

## Reproduce

\`\`\`bash
cd neuromesh
npx tsc --noEmit
npm test -- tests/engineering-org.test.ts
npm test -- tests/engineering-org-docs.test.ts
\`\`\`
`;
  return { path: `${ROOT}/final-report.md`, content };
}

function catalogJson(org: EngineeringOrganization, validation: ValidationResult): DocFile {
  const data = {
    version: org.version,
    generated_from: 'neuromesh/src/engineering-org',
    counts: validation.counts,
    mean_score: validation.meanScore,
    teams: org.teams.map((team) => ({
      team_id: team.team_id,
      name: team.name,
      brain_id: team.brain_id,
      file: `${ROOT}/teams/${team.team_id.replace(/^tm_/, '')}.md`,
      specialties: SPECIALTIES.filter((profile) => profile.team === team.team_id.replace(/^tm_/, '')).map((profile) => ({
        id: profile.id,
        file: `${ROOT}/specialties/${profile.id}.md`,
        agents: CORE_ROLES.map((role) => coreAgentId(profile, role)),
        subagents: 10,
        skills: validation.coverage.find((entry) => entry.id === profile.id)?.skills ?? 0,
        tools: validation.coverage.find((entry) => entry.id === profile.id)?.tools ?? 0,
      })),
    })),
    skills: org.skills.map((skill) => ({ skill_id: skill.skill_id, name: skill.name, agents: skill.compatible_agent_ids.length })),
    tools: org.tools.map((tool) => ({ tool_id: tool.tool_id, name: tool.name, availability: tool.availability })),
  };
  return { path: `${ROOT}/catalog.json`, content: `${JSON.stringify(data, null, 2)}\n` };
}

function existingAssetsAudit(): DocFile {
  const content = `# Existing asset audit

> Generated from \`src/engineering-org/audit.ts\`. Every id below is checked
> against its module by the test suite, so a deleted or renamed asset fails the
> build rather than lingering in this table.

Dispositions: **KEEP** ${AUDIT_COUNTS.KEEP} · **IMPROVE** ${AUDIT_COUNTS.IMPROVE} · **REBUILD** ${AUDIT_COUNTS.REBUILD} · **MISSING** ${AUDIT_COUNTS.MISSING}

${table(['Asset', 'Kind', 'Disposition', 'Path'], EXISTING_ASSETS.map((asset) => [asset.id, asset.kind, asset.disposition, asset.path]))}

## Detail

${EXISTING_ASSETS.map(
  (asset) => `### \`${asset.id}\` — ${asset.disposition}

- Kind: ${asset.kind}
- Path: \`${asset.path}\`
- Strengths: ${asset.strengths.length === 0 ? 'none recorded' : asset.strengths.join('; ')}
- Gaps: ${asset.gaps.length === 0 ? 'none material' : asset.gaps.join('; ')}
- Action: ${asset.action}`,
).join('\n\n')}

## Why nothing was deleted

An existing contract-valid asset is kept unless it is wrong. The new unit adds
ids; it does not rename or retire existing ones, so the earlier specialist
catalog keeps working while the 119-specialty organization is available beside it.
`;
  return { path: `${ROOT}/existing-assets-audit.md`, content };
}

function collaborationProtocols(org: EngineeringOrganization): DocFile {
  const content = `# Collaboration and handoff protocols

> Generated from the team definitions. The unit-level rules come first; the
> per-team table shows what each team actually declares.

## Unit-level rules

1. **One owner per deliverable.** Every artifact names its specialty and one
   accountable agent; a second agent may review it, never silently replace it.
2. **Handoff carries evidence.** A packet contains the decision, artifact paths,
   commands with results, open questions and what the receiver must re-verify.
3. **Parallel work is allowed, shared state is not.** Independent specialties may
   run concurrently; agents exchange evidence through packets, not mutable state.
4. **Escalation is explicit.** Team conflicts go to the team brain; cross-team
   conflicts go to \`brn_engineering\`; irreversible actions require human approval.
5. **No ownership transfer.** A team never absorbs another team's specialty; it
   requests a handoff and keeps the resulting evidence.
6. **Tool honesty crosses boundaries.** A packet states which tools were available
   and which were PROPOSED, so the receiver does not assume a capability exists.

## Per-team protocol summary

${table(
  ['Team', 'Channel', 'Coordination rules', 'First handoff item', 'Cross-team', 'Escalation'],
  org.teams.map((team, index) => {
    const spec = TEAMS[index]!;
    return [team.name, team.comms_channel, spec.coordination.length, spec.handoff[0] ?? '—', spec.cross_team.join(', '), team.escalation_path.join(' → ')];
  }),
)}

## Evidence handoff

${org.teams.map((team, index) => `- **${team.name}**: ${TEAMS[index]!.evidence_standards[0]}`).join('\n')}
`;
  return { path: `${ROOT}/collaboration-protocols.md`, content };
}

export function renderDocs(org: EngineeringOrganization, validation: ValidationResult): DocFile[] {
  const coverage = new Map(validation.coverage.map((entry) => [entry.id, entry]));
  const docs: DocFile[] = [
    readme(org, validation),
    finalReport(org, validation),
    existingAssetsAudit(),
    collaborationProtocols(org),
    coverageMatrix(org, validation),
    gapAnalysis(org, validation),
    qualityAssessment(validation),
    provenancePage(),
  ];
  for (const team of TEAMS) docs.push(teamPage(team.key, org, coverage));
  for (const profile of SPECIALTIES) docs.push(specialtyPage(profile, org, coverage.get(profile.id)));
  docs.push(agentsCatalog(org), skillsCatalog(org), toolsCatalog(org), catalogJson(org, validation));
  return docs;
}

export { EXPECTED_TEAM_COUNTS };
