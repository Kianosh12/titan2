---
id: learned-check-npm-run-build
name: "Working check: npm run build"
description: `npm run build` is the check that passed in this repository; use it to verify changes.
kind: works
key: works|npm run build
triggers: ["test", "tests", "verify", "check", "lint", "build", "analyze"]
paths: ["*.json", "*.ts", "*.md", "package.json"]
always: false
created: 2026-12-11
updated: 2026-12-11
evidence: ["05571f4b-f4c1-402b-8baf-2650eec21806", "87de40c2-c18d-4a4d-98aa-bbaec5a4a08d"]
saved: 4
status: active
enabled: true
---
`npm run build` passed in 2 earlier runs in this repository (05571f4b-f4c1-402b-8baf-, 87de40c2-c18d-4a4d-98aa-). Use it to verify changes.
- Before it passed, these did not work here: `npx vitest run src/components/neuromesh/neuromesh-ui.test.tsx`, `npm run typecheck:tests`, `npx vitest run tests/baseline.test.ts tests/baseline-governance.test.ts`. Start with the command above instead.
