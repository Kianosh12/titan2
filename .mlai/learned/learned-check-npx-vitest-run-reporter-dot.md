---
id: learned-check-npx-vitest-run-reporter-dot
name: "Working check: npx vitest run --reporter=dot"
description: `npx vitest run --reporter=dot` is the check that passed in this repository; use it to verify changes.
kind: works
key: works|npx vitest run --reporter=dot
triggers: ["test", "tests", "verify", "check", "lint", "build", "analyze"]
paths: ["*.ts", "*.tsx", "*.css", "package.json"]
always: false
created: 2026-12-15
updated: 2026-12-17
evidence: ["5da11c2d-4f0e-494e-8a39-206d462aa64e", "3855aa75-3aaa-4e35-94e9-d5f1e4676c0e", "ba3157d7-8d4a-4124-ba16-daee0dceca71", "46e63dd0-a976-4b77-9561-076f2ed00be8", "9aaffc31-1dca-4a2f-ace7-568004daedb8", "7d17fac2-4e95-40a3-b5e6-8fafd63d9b35", "feabd671-36a5-4dfe-9d02-1372929e6fbd", "519ed855-1538-46da-90be-4a850f3fe78f", "dc7051fc-06b8-44eb-bccc-90ee02dc43b2", "81d90dbc-10a3-4f95-816b-0e12e2dae8c5", "d10a2814-ee5e-4e1c-b922-25cbda6d6e97", "42bdafdd-fc37-4daa-9538-e57b9ee5644c"]
saved: 9
status: active
enabled: true
---
`npx vitest run --reporter=dot` passed in 11 earlier runs in this repository (3855aa75-3aaa-4e35-94e9-, ba3157d7-8d4a-4124-ba16-, 46e63dd0-a976-4b77-9561-, 9aaffc31-1dca-4a2f-ace7- and 7 more). Use it to verify changes.
- Before it passed, these did not work here: `npx vitest run tests/infrastructure/freepi-model-provider.test.ts tests/phase3-unit.test.ts --reporter=dot`, `npx vitest run tests/tool-boundary.test.ts --reporter=dot`, `npx tsc --noEmit`. Start with the command above instead.
