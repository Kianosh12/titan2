---
id: learned-check-npx-vitest-run-tests-mesh-sequence-r
name: "Working check: npx vitest run tests/mesh-sequence-race.test.ts tests/mesh-c"
description: `npx vitest run tests/mesh-sequence-race.test.ts tests/mesh-collaboration.test.ts --reporter=dot` is the check that passed in this repository; use it to verify changes.
kind: works
key: works|npx vitest run tests/mesh-sequence-race.test.ts tests/mesh-collaboration.test.ts --reporter=dot
triggers: ["test", "tests", "verify", "check", "lint", "build", "analyze"]
paths: ["*.ts", "*.html", "package.json"]
always: false
created: 2026-12-12
updated: 2026-12-12
evidence: ["4386102c-a98b-4869-95ae-751cd97e2b3b", "b4263d92-8182-46c0-9183-3111ba9926d3"]
saved: 1
status: retired
enabled: false
retired: 2026-12-12
retired_reason: "Retired on 2026-12-12: the cap of 10 learned skills was reached and this one was the weakest (2 evidence runs, 1 steps saved in replay); replaced by learned-folder-freellmapi-cloudflare."
---
`npx vitest run tests/mesh-sequence-race.test.ts tests/mesh-collaboration.test.ts --reporter=dot` passed in 2 earlier runs in this repository (4386102c-a98b-4869-95ae-, b4263d92-8182-46c0-9183-). Use it to verify changes.
- Before it passed, these did not work here: `npx vitest run tests/mesh-sequence-race.test.ts --reporter=dot`, `node scripts/check-test-types.mjs`, `npx vitest run --config vitest.live.config.ts tests/neuromesh-stage4-live.live.ts`. Start with the command above instead.
