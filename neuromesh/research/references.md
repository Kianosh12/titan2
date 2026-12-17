# Phase 1 reference record

Status: sources below were either inspected directly in this workspace/tooling or are cited by their
published identifiers. Claims marked "not verified" were not re-fetched during Phase 1 and must not be
treated as confirmed facts.

## Design source: agent catalog

- **msitarzewski/agency-agents** — https://github.com/msitarzewski/agency-agents (MIT).
  Verified 2026-12-05 via the GitHub API and a sparse clone: 173,237 stars, default branch `main`,
  20 division directories plus `divisions.json` and `tools.json`. Agent files are Markdown with YAML
  frontmatter (`name`, `description`, `color`, `emoji`, `vibe`) and sections for identity, mission,
  rules, process and deliverables. Only the structure was adapted; specialist text here is original.
  Star count and catalogue copy are promotional and not evidence of quality.
- **LICENSE** — https://github.com/msitarzewski/agency-agents/blob/main/LICENSE (MIT). MIT requires the
  copyright and permission notice to travel with adapted material; see `NOTICE`.

## Cognitive architecture and memory

- Sumers, Yao, Narasimhan, Griffiths (2023/2024). *Cognitive Architectures for Language Agents*.
  arXiv:2309.02427 — https://arxiv.org/abs/2309.02427. Modular memory components, structured action
  space, decision loop. Verified title/identifier via search on 2026-12-05.
- Shinn et al. (2023). *Reflexion: Language Agents with Verbal Reinforcement Learning*.
  arXiv:2303.11366 — https://arxiv.org/abs/2303.11366. Verbal feedback stored in an episodic buffer;
  basis for the episodic memory kind and the reward-signal contract (not its training claims).
- Park et al. (2023). *Generative Agents: Interactive Simulacra of Human Behavior*.
  arXiv:2304.03442 — https://arxiv.org/abs/2304.03442. Observation/reflection/planning loop and
  memory retrieval by recency and importance. Identifier cited from a secondary list; title not
  re-fetched in Phase 1 (not verified).
- Packer et al. (2023). *MemGPT: Towards LLMs as Operating Systems*. arXiv:2310.08560 —
  https://arxiv.org/abs/2310.08560. Tiered memory and eviction; informs retention policy and caps.
  Not re-fetched (not verified).

## Multi-agent orchestration

- Wu et al. (2023). *AutoGen: Enabling Next-Gen LLM Applications via Multi-Agent Conversation*.
  arXiv:2308.08155 — https://arxiv.org/abs/2308.08155. Conversable agents and configurable
  interaction patterns; the team/mesh message vocabulary follows this shape, not its implementation.
- Hong et al. (2023). *MetaGPT: Meta Programming for A Multi-Agent Collaborative Framework*.
  arXiv:2308.00352 — https://arxiv.org/abs/2308.00352. Role specialization with standardised
  artefacts (SOPs); informs the output-contract idea. Not re-fetched (not verified).
- Qian et al. (2023). *Communicative Agents for Software Development* (ChatDev). arXiv:2307.07924 —
  https://arxiv.org/abs/2307.07924. Role-based chat chain for software tasks. Not re-fetched.
- Wang et al. (2023). *A Survey on Large Language Model based Autonomous Agents*. arXiv:2308.11432 —
  https://arxiv.org/abs/2308.11432. Taxonomy of profile/memory/planning/action modules; used as a
  checklist for the module boundaries. Not re-fetched (not verified).

## Agent design guidance

- Anthropic (2024). *Building effective agents*. https://www.anthropic.com/engineering/building-effective-agents
  — recommends simple, composable patterns and explicit stopping conditions over frameworks.
  Not fetched in Phase 1 (not verified).

## What was deliberately not used as evidence

- Marketing pages, star counts and vendor benchmarks.
- Any claim about model capability or cost that the workspace cannot measure.
- The `agency-agents` specialist text itself: adapting structure does not license copying prose, and
  its advice was not evaluated here.
