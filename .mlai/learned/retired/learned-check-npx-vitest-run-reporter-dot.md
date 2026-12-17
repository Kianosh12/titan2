---
id: learned-check-npx-vitest-run-reporter-dot
name: "Working check: npx vitest run --reporter=dot"
description: `npx vitest run --reporter=dot` is the check that passed in this repository; use it to verify changes.
kind: works
key: works|npx vitest run --reporter=dot
triggers: ["test", "tests", "verify", "check", "lint", "build", "analyze"]
paths: ["*.ts", "*.json", "*.mjs", "package.json"]
always: false
created: 2026-12-12
updated: 2026-12-13
evidence: ["cb0ddbac-0c43-4e54-b769-39f7ee1a1395", "7565e49b-8459-4054-99a7-83595cd4ed31"]
saved: 1
status: retired
enabled: false
retired: 2026-12-13
retired_reason: "Retired on 2026-12-13: the cap of 10 learned skills was reached and this one was the weakest (2 evidence runs, 1 steps saved in replay); replaced by learned-folder-freellmapi-cloudflare."
---
`npx vitest run --reporter=dot` passed in 2 earlier runs in this repository (cb0ddbac-0c43-4e54-b769-, 7565e49b-8459-4054-99a7-). Use it to verify changes.
- Before it passed, these did not work here: `npm run typecheck`, `npx vitest run tests/neuromesh-start-failure.test.ts --reporter=dot`, `npx vitest run tests/neuromesh-criterion-evidence.test.ts --reporter=dot`. Start with the command above instead.
