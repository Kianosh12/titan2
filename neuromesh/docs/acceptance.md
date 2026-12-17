# Phase 1 acceptance matrix

Source of truth: `src/acceptance.ts`. `tests/acceptance.test.ts` enforces unique ids, a verification
for every criterion, and that every test reference names a real test case.

| ID | Requirement | Verified by |
|---|---|---|
| AC-01 | Independent package, own config, own tests | `tests/isolation.test.ts`: package dependencies, default Vite root, own Vitest root |
| AC-02 | No protected workspace file modified | `tests/baseline.test.ts`: 883 file hashes + both git HEADs |
| AC-03 | Central/team brains, hierarchy, autonomy, delegation | `tests/brain-governance.test.ts`: rights, scope, parent, cycle |
| AC-04 | Agent, Unit, Team, Skill contracts and references | `tests/contracts.test.ts`: mandatory layers, roles, dependencies, brain id |
| AC-05 | Capability, resource, evidence, event, memory, adaptation contracts | `tests/contracts.test.ts`: artefact hash, evidence requirement, policy gate, event shape, memory retention |
| AC-06 | Ten layers, deterministic renderer, override prevention | `tests/prompt-composition.test.ts`, `tests/prompt-precedence.test.ts` |
| AC-07 | Registries reject duplicates/incompatible majors; skill order; sub-agent limits | `tests/registries.test.ts` |
| AC-08 | Organization graph queries and validation | `tests/organization.test.ts`: membership, inheritance, ownership, cycles |
| AC-09 | Lifecycle states, transitions, bounded retries | `tests/lifecycle.test.ts` |
| AC-10 | Persistence, memory and transport interfaces with adapters | `tests/persistence.test.ts`, `tests/events.test.ts` |
| AC-11 | Three or more representative specialists with provenance | `tests/specialists.test.ts` (four agents, MIT attribution, prompt render) |
| AC-12 | Research directory records sources, patterns, licensing, limits, decisions | Documented: `research/references.md`, `research/architecture/foundation.md`, `research/architecture-decisions.md`, `research/agent-design/agency-agents.md`, `research/orchestration/hierarchical-brains.md`, `research/evaluation/prompt-evaluation.md`, `NOTICE` |
| AC-13 | Every criterion has explicit verification | `tests/acceptance.test.ts` |
| AC-14 | Typecheck and full suite pass on the final tree | Documented: `npm run typecheck` and `npm test` in `neuromesh/`; results quoted in the final report |

## Residual limitations

- AC-12 and AC-14 are documented rather than executable: a document cannot prove its own completeness,
  and a test run cannot test itself. Both are re-checked by the final report.
- The baseline detects changes to tracked protected files; new untracked files inside those directories
  are also detected, but a deletion outside the declared protected paths is out of scope.
- No UI or preview exists for this module, so browser checks do not apply.
