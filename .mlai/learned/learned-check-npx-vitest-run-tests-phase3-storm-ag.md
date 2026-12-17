---
id: learned-check-npx-vitest-run-tests-phase3-storm-ag
name: "Working check: npx vitest run tests/phase3-storm-agents.test.ts --reporter="
description: `npx vitest run tests/phase3-storm-agents.test.ts --reporter=dot` is the check that passed in this repository; use it to verify changes.
kind: works
key: works|npx vitest run tests/phase3-storm-agents.test.ts --reporter=dot
triggers: ["test", "tests", "verify", "check", "lint", "build", "analyze"]
paths: ["*.ts", "*.json", "*.yaml", "package.json"]
always: false
created: 2026-12-12
updated: 2026-12-12
evidence: ["68459f88-8e2b-484a-8232-408551102e82", "355a916b-8086-49ab-b5d6-762341a6f02a", "57b2cdff-294c-408b-990a-bb9573727c09"]
saved: 4
status: active
enabled: true
---
`npx vitest run tests/phase3-storm-agents.test.ts --reporter=dot` passed in 3 earlier runs in this repository (68459f88-8e2b-484a-8232-, 355a916b-8086-49ab-b5d6-, 57b2cdff-294c-408b-990a-). Use it to verify changes.
- Before it passed, these did not work here: `npx playwright install chromium`, `npx vitest run tests/neuromesh-engines.test.ts --reporter=dot`, `npx vitest run tests/autonomous-execution-policy.test.ts --reporter=dot`. Start with the command above instead.
