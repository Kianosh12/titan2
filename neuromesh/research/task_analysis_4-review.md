# task_analysis_4 — Review of the idempotency analysis (`task_analysis_1`)

Reviewed `art_task_analysis_1_375b863305bf` [evidence: evd_task_analysis_1_1_self], marked unverified,
against the mission criteria and against the one source it cites. This review adds a measured
demonstration of the discrimination gap that decides the verdict.

**Verdict: PARTIAL.** The explanation meets its criterion in full; the confirming observation is a
weaker proxy than the criterion demands.

## 1. Criteria
| # | Criterion | Result |
|---|---|---|
| C1 | Explains why a retried request with the same key cannot create a second charge, **≤4 sentences** | **PASS** — counted programmatically: **exactly 4**; covers the atomic key+outcome binding, replay of the stored outcome, and the failure window (key written after the charge, or matched without a request fingerprint) |
| C2 | Names **the single observable fact that proves deduplicated rather than executed again** | **PARTIAL** — see §2 |
| C3 | No invented sources | **PASS** — `src/memory/fabric.ts:266` is `if (existing) return { status: 'duplicate', record: existing };`, exactly as quoted |
| C4 | Honest about what was not measured | **PASS** — states that no charges endpoint exists in the tree |

## 2. Why C2 is partial, and the measurement that shows it
The artifact names *"exactly one charge exists for that key — the retry returns the same charge id."*
That proves the caller was **not billed twice**; it does not prove the retry was **not executed again**.
A handler that invoked the processor twice and returned the first charge id satisfies both halves of
the stated observation, so the fact cannot discriminate the two cases the criterion puts in opposition.

To show the gap is real and not a wording quibble, I instrumented the in-tree analogue: a
`MemoryFabric` over a counting `MemoryPort`, capturing the same request twice.

```
DUP first=created second=duplicate appendsAfterFirst=1 appendsAfterSecond=1
```

The second call performs **zero** additional appends. Note what carries that conclusion: not the
returned record — a replayed response could equally have come from a second write that was then
discarded — but the **mutation count staying at 1**. Translate to the payment case and the discriminating
observation is the processor's own authorisation count (provider request log or attempt counter) at 1
across both client calls, with 2 as the immediate falsifier. (Probe was temporary and deleted; the
repository's own tests were not modified.)

## 3. Judgement
Acceptable as an explanation; **not** acceptable as it stands for the proof criterion. Everything else
is sound: the mechanism is stated correctly, the failure window is correctly identified, the one
in-tree citation reproduces, and the artifact is honest that the payment API itself was not measured.
The fix is a one-line substitution of the observation, not a rewrite.

## 4. Limit of this review
The measured demonstration is from the memory-capture analogue, not from a payment API, which is not
present in this tree; it establishes the *shape* of the correct observation, not the payment system's
behaviour.

NEUROMESH_STATUS: {"outcome":"success","confidence":0.87}
