---
id: learned-check-npx-vitest-run-tests-baseline-govern
name: "Working check: npx vitest run tests/baseline-governance.test.ts tests/gover"
description: `npx vitest run tests/baseline-governance.test.ts tests/governance-six-state.test.ts --reporter=dot` is the check that passed in this repository; use it to verify changes.
kind: works
key: works|npx vitest run tests/baseline-governance.test.ts tests/governance-six-state.test.ts --reporter=dot
triggers: ["test", "tests", "verify", "check", "lint", "build", "analyze"]
paths: ["*.json", "*.ts", "*.yaml", "package.json"]
always: false
created: 2026-12-12
updated: 2026-12-13
evidence: ["032fe1d0-b879-49ec-af9a-d9eebf7429d4", "d2b0b5b3-2610-4747-a755-f8c06e17d16a", "3777fa2d-efa7-4846-96df-bab07fe8874d", "2e5086a0-4578-4f44-976c-31419371b5b6", "df4cf324-67fc-4290-acfb-a943dfb822bc", "cb0ddbac-0c43-4e54-b769-39f7ee1a1395"]
saved: 2
status: active
enabled: true
---
`npx vitest run tests/baseline-governance.test.ts tests/governance-six-state.test.ts --reporter=dot` passed in 6 earlier runs in this repository (032fe1d0-b879-49ec-af9a-, d2b0b5b3-2610-4747-a755-, 3777fa2d-efa7-4846-96df-, 2e5086a0-4578-4f44-976c- and 2 more). Use it to verify changes.
- Before it passed, these did not work here: `npx vitest run tests/baseline-governance.test.ts --reporter=dot`, `npx vitest run tests/neuromesh-budget-ledger.test.ts --reporter=dot`, `npx vitest run --config vitest.live.config.ts tests/neuromesh-session-isolation-live.test.ts --reporter=dot`. Start with the command above instead.
