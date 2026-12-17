---
id: learned-check-npx-vitest-run-tests-baseline-test-t
name: "Working check: npx vitest run tests/baseline.test.ts tests/baseline-governa"
description: `npx vitest run tests/baseline.test.ts tests/baseline-governance.test.ts tests/governance-six-state.test.ts` is the check that passed in this repository; use it to verify changes.
kind: works
key: works|npx vitest run tests/baseline.test.ts tests/baseline-governance.test.ts tests/governance-six-state.test.ts
triggers: ["test", "tests", "verify", "check", "lint", "build", "analyze"]
paths: ["*.md", "*.json", "*.ts", "package.json"]
always: false
created: 2026-12-10
updated: 2026-12-10
evidence: ["5dc42b39-3b38-402c-b87f-b80fd13dd609", "54d38d47-74ea-41ef-9b38-efdeb03d9987"]
saved: 1
status: retired
enabled: false
retired: 2026-12-10
retired_reason: "Retired on 2026-12-10: the cap of 10 learned skills was reached and this one was the weakest (2 evidence runs, 1 steps saved in replay); replaced by learned-check-npx-vitest-run-tests-neuromesh-adapt."
---
`npx vitest run tests/baseline.test.ts tests/baseline-governance.test.ts tests/governance-six-state.test.ts` passed in 2 earlier runs in this repository (5dc42b39-3b38-402c-b87f-, 54d38d47-74ea-41ef-9b38-). Use it to verify changes.
- Before it passed, these did not work here: `npx vitest run`, `npx vitest run tests/baseline.test.ts`, `npx vitest run tests/baseline-governance.test.ts tests/governance-six-state.test.ts`. Start with the command above instead.
