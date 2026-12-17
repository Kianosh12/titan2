---
id: learned-npx-tsc-cannot-run
name: npx tsc cannot run here
description: `npx tsc` cannot run in this repository (the environment cannot run it); run it at most once and report it as not tested.
kind: could-not-run
key: could-not-run|npx tsc|environment
triggers: ["analyze", "build", "check", "lint", "npx", "test", "tests", "tsc", "verify"]
paths: ["*.md", "*.json", "*.ts", "package.json"]
always: false
created: 2026-12-09
updated: 2026-12-11
evidence: ["ab09a510-6e15-4b80-a822-06ed4f0dfa05", "65c5465b-9fe0-4e9f-a2a3-b38c08a6d155", "f376f34c-c99d-4529-a8ba-8f027d8dbae2", "3c27a4d0-e595-44f6-9e5b-e218c528ba8d"]
saved: 1
status: retired
enabled: false
retired: 2026-12-12
retired_reason: "Retired on 2026-12-12: the cap of 10 learned skills was reached and this one was the weakest (4 evidence runs, 1 steps saved in replay); replaced by learned-check-npx-vitest-run-tests-baseline-govern."
---
`npx tsc` could not run in this repository in 4 earlier runs (ab09a510-6e15-4b80-a822-, 65c5465b-9fe0-4e9f-a2a3-, f376f34c-c99d-4529-a8ba-, 3c27a4d0-e595-44f6-9e5b-): the environment cannot run it. A failure from it says nothing about your change.
- Run it at most once per task. If it fails the same way, stop: do not rerun it, and do not try to repair dependencies or the toolchain unless the task asks for that.
- Then finish the change, restore any file the tool rewrote, and say plainly which checks could not run here and why.
