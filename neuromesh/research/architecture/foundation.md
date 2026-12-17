# Architecture: Phase 1 foundation

## Purpose and boundary

NeuroMesh is a modular cognitive runtime defined as contracts plus small pure mechanisms. Phase 1
answers "what exists, what may reference what, and what is legal", not "how does it think". No Brain
executes, no model is called, no mission is planned, and no UI exists. Those are Phase 2+.

## Module map

```
src/
  contracts/      data shapes + validators; no I/O, no imports outside src
  prompt/         layer metadata, fragment registry, deterministic renderer
  registries/     validate-on-write stores with version gates
  organization/    hierarchy + capability inheritance queries
  lifecycle/      mission and agent transition tables, retry budget
  persistence/    repository interfaces + in-memory adapters
  observability/  bounded event bus and observability sink
  specialists/    four reference agents, skills, tools, models, resources
```

Dependency direction is one-way: `contracts` and `prompt` depend only on primitives (`ids`, `errors`,
`validation`, `version`); registries depend on contracts; `organization` depends on contracts only;
specialists compose everything; nothing in `src` imports a framework, a node builtin, or either
protected project.

## Invariants

1. **Authority is hierarchical.** Exactly one central brain; team brains name a parent and may not
   hold a decision right or domain their parent lacks (`validateBrainHierarchy`).
2. **Layers cannot be relabelled.** A layer's trust is fixed by `PROMPT_LAYERS`; a caller that tries a
   different trust fails validation, so an untrusted task cannot masquerade as policy.
3. **Policy wins.** Directive resolution is trust first, precedence second; untrusted directives may
   only set `context.*` keys.
4. **Protected text survives.** Constitution and runtime layers are never dropped for budget; if they
   alone exceed the budget the render fails instead of truncating.
5. **Evidence is graded.** `claimed < executed < verified`; `verified` needs an artefact with a
   SHA-256; `failed` satisfies nothing.
6. **Versions fail closed.** Registries accept only the supported major; nothing is migrated silently.
7. **Budgets are explicit.** Missions carry token/cost/time/tool/agent/retry caps; the memory store and
   event bus have hard caps and count what they drop.

## Renderer

Order is `PROMPT_LAYER_KEYS` (1..10). Content is rendered with a fixed heading, source and trust line;
untrusted content is wrapped, line-prefixed and delimiter-neutralised. Identical input produces
identical text and an FNV-1a 64-bit fingerprint. FNV is a content fingerprint, not a signature.

## Persistence and events

Storage is an interface: `DefinitionStore`, `MissionRepository`, `RuntimeStateRepository`,
`VersionHistoryRepository`, `MemoryStore`. Phase 1 ships in-memory adapters that clone on write and
read. `MeshTransport` is the only event boundary; the in-memory bus is bounded and isolates subscriber
failures.

## Known limits

- No scheduler, planner, brain runtime or model routing.
- Brain delegation depth is declared and validated numerically; cross-brain runtime delegation does not
  exist yet.
- The organizational graph indexes only definitions supplied at build time; it has no persistence.
- The fingerprint is not cryptographic; signing prompts needs a later decision.
