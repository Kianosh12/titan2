# NeuroMesh — Phase 1 foundation

A modular cognitive runtime defined as contracts plus small, pure mechanisms: brains, agents, units,
teams, skills, sub-agents, tools, models, resources, evidence, memory, evaluation and adaptation.
Phase 1 is a foundation only: nothing here calls a model, plans a mission or renders a UI.

## Status

- Own package, config and tests; imports stay inside `src/`; no framework, node builtin or protected
  project is referenced from source.
- 14 test files / 70 tests, plus `tsc --noEmit`, both green on 2026-12-05.
- 883 protected workspace files are pinned by SHA-256 in `.baseline/workspace-baseline.json`; the
  baseline test fails if any of them changes.

## Quick start

```bash
cd neuromesh
npm install
npm run typecheck
npm test
```

## Layout

```
src/contracts/     validated data shapes (mission, brain, agent, unit, team, skill, sub-agent,
                   tool, model, capability, resource, evidence, events, memory, evaluation,
                   adaptation)
src/prompt/        ten layers, fragment registry, deterministic renderer
src/registries/    validate-on-write, version-gated stores
src/organization/  hierarchy queries, capability inheritance, ownership checks
src/lifecycle/     mission and agent transition tables with bounded retries
src/persistence/   repository interfaces and in-memory adapters
src/observability/ bounded event bus
src/specialists/   four reference specialists (backend, security, review, writing)
research/          sources, architecture rationale, decisions and limitations
docs/acceptance.md criterion-to-test matrix
```

## Rules that hold

- Exactly one central brain; team brains inherit a subset of decision rights and domains.
- Prompt trust is fixed per layer; untrusted task text cannot override policy.
- Constitution and runtime layers are never truncated for budget.
- `verified` evidence needs an artefact with a SHA-256; `failed` satisfies nothing.
- Registries reject duplicate versions and incompatible major versions.
- Adaptation is a proposal; there is no apply mechanism in Phase 1.

## Not in Phase 1

Scheduler, planner, brain runtime, model routing, live delegation, persistence providers, UI/bridge
integration, adaptation execution. See `research/architecture-decisions.md` for the reasoning.
