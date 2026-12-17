# Prompt layering, evaluation and adaptation

## Why ten layers

A single prompt string mixes policy, role, task and tool rules, so a later writer can silently
contradict an earlier one. Ten named layers make the precedence explicit:

| # | Layer | Trust | Protected |
|---|---|---|---|
| 1 | global_constitution | trusted | yes |
| 2 | cognitive_runtime | trusted | yes |
| 3 | unit_policy | trusted | no |
| 4 | team_instructions | semi_trusted | no |
| 5 | agent_identity | trusted | no |
| 6 | task_instructions | untrusted | no |
| 7 | skill_instructions | semi_trusted | no |
| 8 | tool_policy | trusted | no |
| 9 | output_contract | trusted | no |
| 10 | evaluation_criteria | trusted | no |

Trust is a property of the layer, not of the caller. Task text is untrusted by definition, so it can
never be promoted to policy by placing it earlier. Directives resolve by trust, then precedence, and
untrusted directives may only set `context.*`. Untrusted content is wrapped and line-prefixed so it
cannot forge a heading or close its own block.

## Budget behaviour

Protected layers are never truncated. If the budget is too small even for them, rendering fails with
`PromptBudgetError`; otherwise the lowest-precedence unprotected layers are dropped whole and listed in
`omitted_layers`. Whole-layer eviction is deliberate: half a rule is worse than no rule.

## Evaluation and reward

Criteria carry a measure (`binary`, `score`, `ratio`), a threshold, a weight and a required evidence
level. `evaluate()` is a pure function over scores; it does not call a model. Reward signals are
separate and bounded to [-1, 1], with components and evidence ids, because a scalar alone cannot be
audited.

## Adaptation

`AdaptationProposal` is a record, not an action: it needs a rationale, evidence, a risk level and a
proposed change that includes a rollback plan when policy demands one. `NeuroplasticityPolicy` can
disable adaptation, restrict kinds and risk, and require a brain or human approval gate.
`ADAPTATION_APPLY_SUPPORTED` is `false`; there is no apply function to call. This is the main safety
decision of Phase 1: an agent may propose a change to its own prompt, but the foundation cannot carry
it out.

## Open questions

- Whether the fingerprint should become a cryptographic digest once prompts are stored or shared.
- How a reward signal becomes a training or selection signal without rewarding gaming.
- Whether approval gates should be events on the mesh bus or a separate workflow.
