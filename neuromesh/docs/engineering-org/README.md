# NeuroMesh Engineering Unit

The unit as contracts: **10 teams**, **119 specialties**, three core roles and ten
sub-agent scopes per specialty, a shared catalog of reusable skills and tools.

- Core agents: 357
- Sub-agents: 1190
- Skills: 36 (reusable, each bound by several agents)
- Tools: 36 (4 executable here, the rest PROPOSED)
- Coverage: 119 / 119 specialties
- Mean structural quality score: 97.6 / 100

## Read in this order

1. [Final report](final-report.md) — decision, evidence and limits.
2. [Existing asset audit](existing-assets-audit.md) — KEEP / IMPROVE / REBUILD / MISSING.
3. [Coverage matrix](coverage-matrix.md), [gap analysis](gap-analysis.md) and [collaboration protocols](collaboration-protocols.md).
4. Teams: [Network Engineering](teams/network.md) · [Operating Systems Engineering](teams/os.md) · [AI Engineering](teams/ai.md) · [Backend & Distributed Systems](teams/backend.md) · [Frontend & UI Engineering](teams/frontend.md) · [Software Security Engineering](teams/security.md) · [Deployment Engineering](teams/deployment.md) · [Test Engineering](teams/test.md) · [Software Quality Engineering](teams/quality.md) · [Architecture Engineering](teams/architecture.md) · [Agent Connector Engineering](teams/connector.md)
5. Catalogs: [agents](catalogs/agents.md) · [skills](catalogs/skills.md) · [tools](catalogs/tools.md)
6. [Quality assessment](quality-assessment.md) and [provenance](provenance-licenses.md).
7. Machine-readable index: [catalog.json](catalog.json).

## Source of truth

Everything here is rendered from `src/engineering-org` and validated with the
repository's own contract validators. Regenerate only through the explicit
update command:

```bash
NEUROMESH_UPDATE_ENGINEERING_ORG_DOCS=1 npm test -- tests/engineering-org-docs-update.test.ts
```

`tests/engineering-org-docs.test.ts` is read-only: it re-renders every page in
memory and fails on any page whose bytes on disk differ from the source, so a
page cannot drift from the source and no ordinary test run rewrites one.
