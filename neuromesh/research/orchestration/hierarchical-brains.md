# Hierarchical brains: central authority and local autonomy

## Problem

A cognitive runtime needs both a single place for global policy and enough local freedom that teams do
not queue on one decision-maker. The brief requires Brain contracts to support central and team brains
with hierarchical governance, ownership, delegation and independent local decisions.

## Model chosen

- **One central brain** owns global policy, cross-team arbitration and the reference catalogue.
- **Team brains** name exactly one parent and are validated to hold a subset of the parent's decision
  rights and domains. They may declare `autonomous` or `bounded` autonomy, but every autonomy level
  must state escalation rules; there is no "fully free" option.
- **Delegation** is a grant with grantee, scopes, maximum depth and maximum agents, revocable by
  default. A grant is data; Phase 1 does not execute it.
- **Ownership** is explicit (`owned_agent_ids`, unit/team scope). The graph rejects an agent claimed by
  two brains, which is the failure mode that makes "who decided this?" unanswerable.

## Why not the alternatives

- **Flat peer network.** Cheapest to build, but conflict resolution becomes an emergent property; the
  brief explicitly asks for governance.
- **Single central brain.** Simple, but every team decision becomes a central bottleneck and local
  context is lost.
- **Market/auction allocation.** Interesting for Phase 2 scheduling, but it presupposes budgets and
  evidence that Phase 1 only defines.

## Relationship to prior work

AutoGen (arXiv:2308.08155) shows conversational multi-agent patterns; MetaGPT (arXiv:2308.00352) shows
role specialisation with standard artefacts. Neither defines authority, ownership or escalation, which
is why they are references for shape, not implementations. CoALA (arXiv:2309.02427) supplies the memory
and action-space vocabulary used by the memory/knowledge contracts.

## Gaps left for Phase 2

1. Runtime delegation: issuing, revoking and auditing a grant at execution time.
2. Arbitration: how `central_decides` and `peer_negotiation` actually resolve a conflict.
3. Cross-brain evidence: a team brain's decisions are not yet attributable to a mission record.
4. Autonomy enforcement: `bounded` is declared, not enforced against a live budget.
