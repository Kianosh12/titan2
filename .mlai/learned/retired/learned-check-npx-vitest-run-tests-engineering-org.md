---
id: learned-check-npx-vitest-run-tests-engineering-org
name: "Working check: npx vitest run tests/engineering-org-docs-update.test.ts --r"
description: `npx vitest run tests/engineering-org-docs-update.test.ts --reporter=dot` is the check that passed in this repository; use it to verify changes.
kind: works
key: works|npx vitest run tests/engineering-org-docs-update.test.ts --reporter=dot
triggers: ["test", "tests", "verify", "check", "lint", "build", "analyze"]
paths: ["*.md", "*.json", "*.ts", "package.json"]
always: false
created: 2026-12-12
updated: 2026-12-12
evidence: ["fe94670e-21d4-4d76-85f2-155d5bdfa3e0", "6020943a-b373-423f-85cd-346cc52df40f"]
saved: 0
status: retired
enabled: false
retired: 2026-12-12
retired_reason: "Retired on 2026-12-12: the cap of 10 learned skills was reached and this one was the weakest (2 evidence runs, 0 steps saved in replay); replaced by learned-check-npx-vitest-run-tests-mesh-sequence-r."
---
`npx vitest run tests/engineering-org-docs-update.test.ts --reporter=dot` passed in 2 earlier runs in this repository (fe94670e-21d4-4d76-85f2-, 6020943a-b373-423f-85cd-). Use it to verify changes.
- Before it passed, these did not work here: `npx vitest run tests/engineering-org.test.ts tests/engineering-org-specialty-integrity.test.ts --reporter=dot`. Start with the command above instead.
