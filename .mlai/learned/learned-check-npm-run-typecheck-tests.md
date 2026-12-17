---
id: learned-check-npm-run-typecheck-tests
name: "Working check: npm run typecheck:tests"
description: "`npm run typecheck:tests` is the check that passed in this repository; use it to verify changes."
kind: works
key: "works|npm run typecheck:tests"
triggers: ["test", "tests", "verify", "check", "lint", "build", "analyze"]
paths: ["*.ts", "*.json", "package.json"]
always: false
created: 2026-12-12
updated: 2026-12-13
evidence: ["d2b0b5b3-2610-4747-a755-f8c06e17d16a", "3777fa2d-efa7-4846-96df-bab07fe8874d", "df4cf324-67fc-4290-acfb-a943dfb822bc", "b114fb3c-c423-4ae5-9413-35f1ca5e1f94", "4329e3d3-2afe-4a92-a992-8c1687388882"]
saved: 16
status: active
enabled: true
---
`npm run typecheck:tests` passed in 5 earlier runs in this repository (d2b0b5b3-2610-4747-a755-, 3777fa2d-efa7-4846-96df-, df4cf324-67fc-4290-acfb-, b114fb3c-c423-4ae5-9413- and 1 more). Use it to verify changes.
- Before it passed, these did not work here: `node tools/content-manifest.mjs build`, `npx vitest run --reporter=dot`, `npx vitest run tests/team-tool-budget.test.ts --reporter=dot`. Start with the command above instead.
