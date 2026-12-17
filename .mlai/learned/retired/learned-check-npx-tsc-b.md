---
id: learned-check-npx-tsc-b
name: "Working check: npx tsc -b"
description: `npx tsc -b` is the check that passed in this repository; use it to verify changes.
kind: works
key: works|npx tsc -b
triggers: ["test", "tests", "verify", "check", "lint", "build", "analyze"]
paths: ["*.json", "package.json"]
always: false
created: 2026-12-09
updated: 2026-12-09
evidence: ["5499c22b-b90c-42a9-9c5e-96f85792d6db", "c4e4b55e-77e2-415c-ac5f-cb73df41e8d4"]
saved: 0
status: retired
enabled: false
retired: 2026-12-10
retired_reason: "Retired on 2026-12-10: the cap of 10 learned skills was reached and this one was the weakest (2 evidence runs, 0 steps saved in replay); replaced by learned-check-node-tools-content-manifest-mjs-buil."
---
`npx tsc -b` passed in 2 earlier runs in this repository (5499c22b-b90c-42a9-9c5e-, c4e4b55e-77e2-415c-ac5f-). Use it to verify changes.
- Before it passed, these did not work here: `npx tsc --noEmit -p tsconfig.json`. Start with the command above instead.
