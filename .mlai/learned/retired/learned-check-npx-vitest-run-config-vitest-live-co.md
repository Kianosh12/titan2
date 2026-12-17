---
id: learned-check-npx-vitest-run-config-vitest-live-co
name: "Working check: npx vitest run --config vitest.live.config.ts tests/connect-"
description: `npx vitest run --config vitest.live.config.ts tests/connect-live-github.live.ts --reporter=verbose` is the check that passed in this repository; use it to verify changes.
kind: works
key: works|npx vitest run --config vitest.live.config.ts tests/connect-live-github.live.ts --reporter=verbose
triggers: ["test", "tests", "verify", "check", "lint", "build", "analyze"]
paths: ["*.ts", "*.mjs", "*.json", "package.json"]
always: false
created: 2026-12-12
updated: 2026-12-12
evidence: ["355a916b-8086-49ab-b5d6-762341a6f02a", "57b2cdff-294c-408b-990a-bb9573727c09", "349a1103-624b-46ae-b248-8eca4e74978a"]
saved: 1
status: retired
enabled: false
retired: 2026-12-12
retired_reason: "Retired on 2026-12-12: the cap of 10 learned skills was reached and this one was the weakest (3 evidence runs, 1 steps saved in replay); replaced by learned-check-npx-vitest-run-reporter-dot."
---
`npx vitest run --config vitest.live.config.ts tests/connect-live-github.live.ts --reporter=verbose` passed in 3 earlier runs in this repository (355a916b-8086-49ab-b5d6-, 57b2cdff-294c-408b-990a-, 349a1103-624b-46ae-b248-). Use it to verify changes.
- Before it passed, these did not work here: `npx vitest run --config vitest.live.config.ts tests/connect-live-github.live.ts --reporter=dot`, `npx vitest run tests/phase3b-connect-intelligence.test.ts --reporter=verbose`, `node /tmp/drift.mjs`. Start with the command above instead.
