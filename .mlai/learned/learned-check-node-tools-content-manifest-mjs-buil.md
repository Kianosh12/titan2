---
id: learned-check-node-tools-content-manifest-mjs-buil
name: "Working check: node tools/content-manifest.mjs build"
description: `node tools/content-manifest.mjs build` is the check that passed in this repository; use it to verify changes.
kind: works
key: works|node tools/content-manifest.mjs build
triggers: ["test", "tests", "verify", "check", "lint", "build", "analyze"]
paths: ["*.ts", "*.md", "*.json"]
always: false
created: 2026-12-10
updated: 2026-12-12
evidence: ["754bf542-a436-45d3-acf4-eaf7436828df", "fe94670e-21d4-4d76-85f2-155d5bdfa3e0", "6964ec70-e4ae-4463-a84d-3e4e4b3fc889", "5ad9ae53-c386-4132-baa5-37b524b012e0", "9bcb26d9-1ad9-43df-a511-9abb29ca3a01", "dba01fff-bed7-40bd-a199-1230f5a54744", "d2b0b5b3-2610-4747-a755-f8c06e17d16a"]
saved: 26
status: active
enabled: true
---
`node tools/content-manifest.mjs build` passed in 7 earlier runs in this repository (754bf542-a436-45d3-acf4-, fe94670e-21d4-4d76-85f2-, 6964ec70-e4ae-4463-a84d-, 5ad9ae53-c386-4132-baa5- and 3 more). Use it to verify changes.
- Before it passed, these did not work here: `npx vitest run tests/engineering-org.test.ts tests/engineering-org-specialty-integrity.test.ts --reporter=dot`, `npx vitest run tests/engineering-org-docs.test.ts --reporter=dot`, `npx vitest run --reporter=dot`. Start with the command above instead.
