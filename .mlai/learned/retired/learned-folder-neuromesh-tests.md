---
id: learned-folder-neuromesh-tests
name: Checks for neuromesh/tests/
description: After changes under neuromesh/tests/, `npx vitest run tests/baseline-governance.test.ts tests/governance-six-state.test.ts --reporter=dot` is the check that passed here.
kind: folder
key: folder|neuromesh/tests|npx vitest run tests/baseline-governance.test.ts tests/governance-six-state.test.ts --reporter=dot
triggers: []
paths: ["neuromesh/tests/*"]
always: false
created: 2026-12-13
updated: 2026-12-13
evidence: ["3777fa2d-efa7-4846-96df-bab07fe8874d", "cb0ddbac-0c43-4e54-b769-39f7ee1a1395"]
saved: 1
status: retired
enabled: false
retired: 2026-12-13
retired_reason: "Retired on 2026-12-13: the cap of 10 learned skills was reached and this one was the weakest (2 evidence runs, 1 steps saved in replay); replaced by learned-check-npm-test."
---
After changes under `neuromesh/tests/`, `npx vitest run tests/baseline-governance.test.ts tests/governance-six-state.test.ts --reporter=dot` passed in 2 earlier runs (3777fa2d-efa7-4846-96df-, cb0ddbac-0c43-4e54-b769-). Use it to check work in this folder before wider suites.
