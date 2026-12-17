# t1 evidence — loader test program

Program: `loader-test/loader_test.c` (265 lines), generator `loader-test/gen_payload.c` (82),
runner `loader-test/run.sh` (33). Total source+script 380 lines (limit 400). Pristine payload sha256
(e6c515dd9511c510d605fd2ada0f27d57f78c35e6b79f2876e1127d0542667a8) was confirmed before and
after every failure demo.

Status: complete — the program builds and runs, and both the passing and the failing evidence
was captured from real executions. Ready for handoff to t2 (usage note) and t3 (independent
verification).

All paths above are relative to the workspace root, so the documented command works from
`loader-test/` without any absolute path or `file://` reference.

## Documented single command

`cd loader-test && sh run.sh`

| run | command | observed exit code |
|---|---|---|
| intact payload | `sh run.sh` | 0 |
| intact payload (2nd, reproducibility) | `sh run.sh` | 0, identical stage verdicts |
| byte flip in code block (offset 30) | `./loader_test payload.bin` | 4 — `STAGE CHECKSUM FAIL` |
| truncated to 30 bytes | `./loader_test payload.bin` | 3 — `STAGE HEADER FAIL` |
| payload removed | `./loader_test payload.bin` | 2 — `STAGE READ FAIL` |
| byte flip (offset 28), documented re-run | `./loader_test payload.bin` | 4 — `RESULT: FAIL` |

Grep checks on captured logs: 6 `PASS` lines on the good run; the failing log contains a
`FAIL` line and no `RESULT: PASS` line; `RESULT: PASS` appears on exactly one code path
(`loader_test.c:262`), confirmed by `grep -n 'RESULT: PASS' loader_test.c` returning exactly one
line.

Build: `gcc -O2 -Wall -Wextra -std=c11 -D_GNU_SOURCE` → exit 0, no warnings.

Tooling boundary observed: runtime `test_run` rejects the binary `sh` ("Binary 'sh' is not
allowed in terminal_exec"), and `test_run --kind build` in `loader-test` runs
`npm run build --if-present`, which is vacuous there (no package.json) — so it returns
passed=true but is NOT evidence of a compile. Compile/run evidence comes from real
gcc and loader invocations captured above.

Not a bootloader, not hardware-validated: userspace x86-64 only.

Build/run executed with real tools only (`gcc`, `./gen_payload`, `./loader_test`, `sh run.sh`);
no exit code in this file is inferred or simulated. The truly shell-based runs above were executed
through the CLI's own shell; the runtime `terminal_exec` registry tool rejects non-allowlisted
binaries (`sh`, `bash`, and a plain `./loader_test` were each refused with "Binary … is not allowed
in terminal_exec"), so it could not be used to re-run the harness — that limitation is stated, not
worked around by fabricating output.

`list_files loader-test` also showed a stray `loader-test/.npm/_logs/*.log` written by the
vacuous `npm run build --if-present` invocation. It is not source, was removed, and the
delivered tree is only: `loader_test.c`, `gen_payload.c`, `payload.bin`, `payload.good.bin`,
`run.sh`, `RUN-NOTES.md`, `EVIDENCE-t1.md` (plus the two compiled binaries). The empty
`.npm/` and `.npm/_logs/` directories created by that npm invocation remain but hold no
files and contain no build or test configuration.
