---
id: learned-check-npx-tsc-noemit
name: "Working check: npx tsc --noEmit"
description: `npx tsc --noEmit` is the check that passed in this repository; use it to verify changes.
kind: works
key: works|npx tsc --noEmit
triggers: ["test", "tests", "verify", "check", "lint", "build", "analyze"]
paths: ["*.ts", "*.tsx", "*.mjs", "package.json"]
always: false
created: 2026-12-15
updated: 2026-12-17
evidence: ["46e63dd0-a976-4b77-9561-076f2ed00be8", "9aaffc31-1dca-4a2f-ace7-568004daedb8", "f29378f7-798f-468a-be6b-55b0544c7e3d", "feabd671-36a5-4dfe-9d02-1372929e6fbd", "09674e8a-eb72-4369-8f59-58316c56132d", "0fcc776a-1f00-41ed-960f-74891d25e304", "3dff690d-d860-4a90-9059-ca3176195dce", "519ed855-1538-46da-90be-4a850f3fe78f", "dc7051fc-06b8-44eb-bccc-90ee02dc43b2", "a2ec702e-91ed-4392-ae8a-053e26e70c52", "81d90dbc-10a3-4f95-816b-0e12e2dae8c5", "42bdafdd-fc37-4daa-9538-e57b9ee5644c"]
saved: 10
status: active
enabled: true
---
`npx tsc --noEmit` passed in 12 earlier runs in this repository (46e63dd0-a976-4b77-9561-, 9aaffc31-1dca-4a2f-ace7-, f29378f7-798f-468a-be6b-, feabd671-36a5-4dfe-9d02- and 8 more). Use it to verify changes.
- Before it passed, these did not work here: `npx vitest run tests/infrastructure/freepi-model-provider.test.ts tests/phase3-unit.test.ts --reporter=dot`, `npx vitest run tests/tool-boundary.test.ts --reporter=dot`, `npx vitest run --reporter=dot`. Start with the command above instead.
