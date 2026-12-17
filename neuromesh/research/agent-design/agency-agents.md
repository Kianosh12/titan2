# Agent design extracted from agency-agents

Source: https://github.com/msitarzewski/agency-agents, MIT, inspected 2026-12-05 (GitHub API plus a
sparse clone of `engineering/`, `divisions.json`, `tools.json`, `LICENSE`). The catalogue is large and
popular, but popularity is not evidence of agent quality; only its file structure was reused.

## Patterns kept

1. **Frontmatter identity.** `name`, `description`, `color`, `emoji`, `vibe` give each agent a stable
   label and a human-facing summary. NeuroMesh keeps `name`, `domain`, `specialty` and `mission` as
   typed fields instead of free frontmatter, because registries must validate them.
2. **Identity + mission split.** A short role statement followed by a concrete mission; this survives
   as `specialties` and `mission` and is rendered in layer 5.
3. **Critical rules.** Each upstream file states what the agent must not do. NeuroMesh makes this a
   mandatory `boundaries` array — an agent without limits is rejected by the validator.
4. **Process and deliverables.** Upstream files describe steps and expected outputs. NeuroMesh turns
   them into `process` steps with a named product and `outputs` with schema references.
5. **Success metrics.** Upstream metrics became typed evaluation criteria with a measure, threshold,
   weight and required evidence level, so "done" is checkable rather than rhetorical.

## Patterns rejected

- **Prompt prose as the contract.** Free text cannot be validated, versioned or diffed safely.
- **Self-declared capability.** No agent claims a capability; the capability ladder is evidence-driven.
- **One giant catalogue.** Phase 1 registers four agents; a real roster needs per-skill review.

## Licence and attribution

MIT permits reuse with the copyright and permission notice; `NOTICE` carries it. Adaptation means
structure only: specialist names such as "Code Reviewer" are generic role names, and every sentence of
instructions in `src/specialists/` is original to NeuroMesh. The upstream repository's own examples
were not copied.

## Limitations

- The upstream catalogue mixes advice, opinions and unverified claims; none was imported as fact.
- Division taxonomy (`divisions.json`, `tools.json`) was inspected but not adopted: NeuroMesh domains
  are its own small vocabulary.
- No evaluation of upstream agents was performed, so "adapted from" does not imply quality transfer.
