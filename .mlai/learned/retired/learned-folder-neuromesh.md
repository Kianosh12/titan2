---
id: learned-folder-neuromesh
name: Checks for neuromesh/
description: After changes under neuromesh/, `node tools/content-manifest.mjs build` is the check that passed here.
kind: folder
key: folder|neuromesh|node tools/content-manifest.mjs build
triggers: []
paths: ["neuromesh/*"]
always: false
created: 2026-12-10
updated: 2026-12-11
evidence: ["fca68143-8229-4492-9d60-e042948eb43c", "44ef57d9-8b1e-4808-849f-969b644c57ab"]
saved: 2
status: retired
enabled: false
retired: 2026-12-12
retired_reason: "Retired on 2026-12-12: the cap of 10 learned skills was reached and this one was the weakest (2 evidence runs, 2 steps saved in replay); replaced by learned-check-npx-vitest-run-tests-phase3-storm-ag."
---
After changes under `neuromesh/`, `node tools/content-manifest.mjs build` passed in 2 earlier runs (fca68143-8229-4492-9d60-, 44ef57d9-8b1e-4808-849f-). Use it to check work in this folder before wider suites.
