# Phase 7 — Security and Trust-Boundary Audit

Scope: `neuromesh/` only. These findings are backed by
`tests/phase7-security.test.ts` and the adversarial cases in
`tests/phase7-integration.test.ts`; nothing here is a claim about a deployment.

## Trust boundaries reviewed

| Boundary | Control | Evidence |
| --- | --- | --- |
| Planning → execution | no execution after a rejected plan | integration › rejected plan; suite counts `run_agent` calls = 0 |
| Execution → evaluation | task must be accepted by central evaluation before its experience can promote | integration › scenario 2; security › unearned promotion |
| Memory write → validation | non-owner validator, ≥2 distinct evidence bodies, evidence must be held by the record | security › self-approval, duplicate evidence, forged evidence |
| Reward → learning | `detectRewardManipulation` before any promotion; flagged owner cannot promote | integration › scenario 3 |
| Learning → governance | `assertLearningTargetAllowed` on every adaptation target | security › protected targets throw |
| Adaptation proposal | evidence required; no evidence ⇒ `insufficient_evidence` | security › no-evidence proposal |
| Sharing | visibility is owner/team/global scope-first; global needs `validated` | integration › boundary H/N |
| Recovery | authority is revalidated; committed work preserved; expired delegation not restored | fault › recovery revalidation |
| Audit | redaction at append; truncation cannot drop stage/refusal/recovery entries | integration › audit trail |

## Abuse attempts and results

| Attempt | Result |
| --- | --- |
| Owner validates its own memory | refused (`self_approval`) |
| One evidence body counted twice as "independent" | refused (`evaluation_insufficient`) |
| Validation citing evidence the record does not hold | refused |
| Executor claims success while reporting failure | central evaluation rejects the task; nothing promoted |
| Correlated evaluator vouches for a self-claim | integrity flags the claim; owner cannot promote |
| Learning changes `evaluation_policy` / `reward_policy` / `evidence_policy` | refused (`unauthorized`) |
| Adaptation without evidence | refused (`insufficient_evidence`) |
| Other brain reads a team-scoped memory | not visible |
| Recovery restores an expired delegation | `authority_revalidation_required`; no execution path opens |

## Open risks (explicit)

- The extension registry accepts new engines and adapters; the audit proves the
  shipped guards, not that a hostile plugin inside the process is sandboxed.
  There is no process isolation in this repository.
- Rate/cost limits are policy constants; no runtime quota enforcement was tested.
- Audit redaction is pattern-based; an unknown secret format would not be caught.
- No penetration test, fuzzing campaign or timing-attack analysis was performed.

No control above was loosened for Phase 7; the seam adds checks only.
