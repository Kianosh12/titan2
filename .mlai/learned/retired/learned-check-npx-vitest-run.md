---
id: learned-check-npx-vitest-run
name: "Working check: npx vitest run"
description: `npx vitest run` is the check that passed in this repository; use it to verify changes.
kind: works
key: works|npx vitest run
triggers: ["test", "tests", "verify", "check", "lint", "build", "analyze"]
paths: ["*.json", "*.ts", "*.md", "package.json"]
always: false
created: 2026-12-10
updated: 2026-12-11
evidence: ["a789dd77-4368-4cbc-972b-07a6a6b8f4da", "0d7a978e-beda-4ad8-aa3d-0c969fe309a0", "05571f4b-f4c1-402b-8baf-2650eec21806", "87de40c2-c18d-4a4d-98aa-bbaec5a4a08d"]
saved: 0
status: retired
enabled: false
retired: 2026-12-11
retired_reason: "Retired on 2026-12-11: the cap of 10 learned skills was reached and this one was the weakest (4 evidence runs, 0 steps saved in replay); replaced by learned-check-npx-vitest-run-tests-continuation-co."
---
`npx vitest run` passed in 4 earlier runs in this repository (a789dd77-4368-4cbc-972b-, 0d7a978e-beda-4ad8-aa3d-, 05571f4b-f4c1-402b-8baf-, 87de40c2-c18d-4a4d-98aa-). Use it to verify changes.
- Before it passed, these did not work here: `npx vitest run src/components/neuromesh/neuromesh-ui.test.tsx`, `npx vitest run tests/baseline.test.ts tests/baseline-governance.test.ts`, `npx vitest run tests/baseline.test.ts tests/baseline-governance.test.ts --reporter=verbose`. Start with the command above instead.
