---
id: learned-check-npx-vitest-run-tests-continuation-co
name: "Working check: npx vitest run tests/continuation-contract.test.ts --reporte"
description: `npx vitest run tests/continuation-contract.test.ts --reporter=dot` is the check that passed in this repository; use it to verify changes.
kind: works
key: works|npx vitest run tests/continuation-contract.test.ts --reporter=dot
triggers: ["test", "tests", "verify", "check", "lint", "build", "analyze"]
paths: ["*.json", "*.ts", "*.html", "package.json"]
always: false
created: 2026-12-11
updated: 2026-12-11
evidence: ["337bb9c6-fbff-4c3a-b963-7c2a5eac6f74", "d304503e-460b-457a-9dcc-c1f0455c658c"]
saved: 2
status: retired
enabled: false
retired: 2026-12-12
retired_reason: "Retired on 2026-12-12: the cap of 10 learned skills was reached and this one was the weakest (2 evidence runs, 2 steps saved in replay); replaced by learned-check-npx-vitest-run-tests-baseline-govern."
---
`npx vitest run tests/continuation-contract.test.ts --reporter=dot` passed in 2 earlier runs in this repository (337bb9c6-fbff-4c3a-b963-, d304503e-460b-457a-9dcc-). Use it to verify changes.
- Before it passed, these did not work here: `node --test tests/`, `npx vitest run tests/continuation-contract.test.ts --reporter=verbose`, `npx vitest run tests/baseline.test.ts tests/baseline-governance.test.ts tests/governance-six-state.test.ts`. Start with the command above instead.
