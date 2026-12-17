---
id: learned-check-npm-test
name: "Working check: npm test"
description: `npm test` is the check that passed in this repository; use it to verify changes.
kind: works
key: works|npm test
triggers: ["test", "tests", "verify", "check", "lint", "build", "analyze"]
paths: ["*.ts", "*.mjs", "package.json"]
always: false
created: 2026-12-13
updated: 2026-12-13
evidence: ["19fc30cb-3956-46e2-ab8b-d7e8b2b7b5a3", "e20172fe-44ac-40e8-bbaf-2d0f3ba47e3a", "be681bf3-8c9d-4f28-978c-897354228748", "7565e49b-8459-4054-99a7-83595cd4ed31"]
saved: 10
status: active
enabled: true
---
`npm test` passed in 4 earlier runs in this repository (19fc30cb-3956-46e2-ab8b-, e20172fe-44ac-40e8-bbaf-, be681bf3-8c9d-4f28-978c-, 7565e49b-8459-4054-99a7-). Use it to verify changes.
- Before it passed, these did not work here: `node --test tests/prompt-acceptance-shared-session.test.mjs`, `npm run typecheck`, `npx vitest run tests/neuromesh-start-failure.test.ts --reporter=dot`. Start with the command above instead.
