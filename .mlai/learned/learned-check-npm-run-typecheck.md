---
id: learned-check-npm-run-typecheck
name: "Working check: npm run typecheck"
description: `npm run typecheck` is the check that passed in this repository; use it to verify changes.
kind: works
key: works|npm run typecheck
triggers: ["test", "tests", "verify", "check", "lint", "build", "analyze"]
paths: ["*.ts", "*.json", "package.json"]
always: false
created: 2026-12-12
updated: 2026-12-13
evidence: ["df4cf324-67fc-4290-acfb-a943dfb822bc", "d8830e63-5014-4d3f-a918-2fb20c835ce4", "4329e3d3-2afe-4a92-a992-8c1687388882", "72ab17e6-9d21-4640-a946-93c8abce82dd"]
saved: 5
status: active
enabled: true
---
`npm run typecheck` passed in 4 earlier runs in this repository (df4cf324-67fc-4290-acfb-, d8830e63-5014-4d3f-a918-, 4329e3d3-2afe-4a92-a992-, 72ab17e6-9d21-4640-a946-). Use it to verify changes.
- Before it passed, these did not work here: `npx vitest run --config vitest.live.config.ts tests/neuromesh-session-isolation-live.test.ts --reporter=dot`, `npx tsc --noEmit -p tsconfig.tests.json`, `npx vitest run tests/baseline-governance.test.ts tests/governance-six-state.test.ts --reporter=dot`. Start with the command above instead.
