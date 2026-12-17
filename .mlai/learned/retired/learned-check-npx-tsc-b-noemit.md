---
id: learned-check-npx-tsc-b-noemit
name: "Working check: npx tsc -b --noEmit"
description: `npx tsc -b --noEmit` is the check that passed in this repository; use it to verify changes.
kind: works
key: works|npx tsc -b --noEmit
triggers: ["test", "tests", "verify", "check", "lint", "build", "analyze"]
paths: ["*.ts", "*.json", "*.mjs", "package.json"]
always: false
created: 2026-12-11
updated: 2026-12-11
evidence: ["39e20edb-2c5f-42d1-be9c-0efe006f8529", "793b89bb-378c-4bf2-a2f5-a332a0e101c2"]
saved: 1
status: retired
enabled: false
retired: 2026-12-11
retired_reason: "Retired on 2026-12-11: the cap of 10 learned skills was reached and this one was the weakest (2 evidence runs, 1 steps saved in replay); replaced by learned-check-node-test-tests."
---
`npx tsc -b --noEmit` passed in 2 earlier runs in this repository (39e20edb-2c5f-42d1-be9c-, 793b89bb-378c-4bf2-a2f5-). Use it to verify changes.
- Before it passed, these did not work here: `npx vitest run tests/baseline.test.ts tests/baseline-governance.test.ts tests/governance-six-state.test.ts`. Start with the command above instead.
