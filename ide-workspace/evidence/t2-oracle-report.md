# T2 verification report — does the loader harness oracle discriminate?

Verdict: **needs_correction**
Gate status: blocked on t1 rework (2 open defects); t2 verdict stands as recorded below.
Verifier: qa_engineer (t2)
Artefact under test (pinned): `loader_test.py`
- sha256 at Phase 1: `9ba601339d7e64ba0d615435677edb7dbf46a48db48b0a88b77e0a971a3559c3` (161 lines, mtime 2026-12-15T08:17)
- sha256 at verdict time: `853dcd7046392e0132497cd2ec4a6b39c575fff5510f5c4a0ae4ac35fc02eab6` (163 lines, mtime 2026-12-15T08:18:20)
- The artefact drifted mid-verification; Phase 1 and both mutants were rebuilt against the current file and produced byte-identical output and exit codes.

## Phase 1 — unmodified run
    $ python3 loader_test.py
    TARGET: STUB loader (label: STUB) - these findings concern the STUB only, not the user's real loader
    ASSUMPTIONS: asserted expected values are mission-declared assumptions, not a user-supplied loader contract
    CHK-VALID-RECORDS: PASS valid input loaded 2 records
    CHK-EMPTY-INPUT: PASS empty input loaded 0 records
    CHK-MALFORMED-ROW: PASS malformed input raised LoadError: missing field 'amount' in row {'id': '2', 'name': 'beta', 'amount': ''}
    CHK-DUPLICATE-ID: PASS duplicate id raised LoadError: duplicate id '1'
    OVERALL: PASS 4/4 checks passed
    EXIT_CODE=0

Structure checks: `grep -cE '^(CHK-[A-Z-]+): (PASS|FAIL) '` -> **4** check lines (spec requires exactly 3 case lines).
`grep -c 'LOADER SEAM'` -> **0**; `grep -c 'CDLL|dlopen|dlsym'` -> **0**.
Line-shape audit: total=7, check-lines=4, summary-lines=1, preamble-lines=2.
No case line carries an explicit expected-outcome field; the only "expect" string in stdout is in the ASSUMPTIONS preamble (line 2).

## Phase 2 — loader stubbed to always fail
No marked substitution block exists, so the mutation was applied to the single loader entry point `load_records` (deviation disclosed, not smoothed over).

    $ python3 variant_always_fail.py
    TARGET: STUB loader (label: STUB) - these findings concern the STUB only, not the user's real loader
    ASSUMPTIONS: asserted expected values are mission-declared assumptions, not a user-supplied loader contract
    CHK-VALID-RECORDS: FAIL unexpected error LoadError: stub loader always fails
    CHK-EMPTY-INPUT: FAIL unexpected error LoadError: stub loader always fails
    CHK-MALFORMED-ROW: PASS malformed input raised LoadError: stub loader always fails
    CHK-DUPLICATE-ID: PASS duplicate id raised LoadError: stub loader always fails
    OVERALL: FAIL 2/4 checks failed
    EXIT_CODE=1

Oracle flipped on the happy path: YES (PASS -> FAIL, exit 0 -> 1).
Oracle flipped on the negative paths: NO — an always-failing loader still PASSes both negative checks.

## Phase 3 — variant whose loader accepts corrupted input
    $ python3 variant_accepts_corrupt.py
    TARGET: STUB loader (label: STUB) - these findings concern the STUB only, not the user's real loader
    ASSUMPTIONS: asserted expected values are mission-declared assumptions, not a user-supplied loader contract
    CHK-VALID-RECORDS: PASS valid input loaded 2 records
    CHK-EMPTY-INPUT: PASS empty input loaded 0 records
    CHK-MALFORMED-ROW: FAIL expected LoadError, observed ValueError: invalid literal for int() with base 10: ''
    CHK-DUPLICATE-ID: FAIL expected LoadError, observed no exception (loaded [{'id': '1', 'name': 'alpha', 'amount': 10}, {'id': '1', 'name': 'beta', 'amount': 20}])
    OVERALL: FAIL 2/4 checks failed
    EXIT_CODE=1

Oracle flipped on the corrupted-input path: YES.

## Defect D1 (high) — delivered file is not the reported deliverable
t1 claimed: 101 lines, one `LOADER SEAM (replace me)` block at lines 25-43, `ctypes.CDLL` / `getattr` at lines 31-32, cases case-1/2/3 over libc.so.6+malloc, corrupted ELF, zero-length .so.
Observed: 163 lines; 0 seam markers; 0 dlopen/dlsym call sites; a CSV **data**-loader stub (`class LoadError`, `load_records(payload)`, `csv.DictReader`) with four CHK-* checks.
Consequence: the mission's user-space dynamic/module loader reading is not represented at all, and Phase 2's "change ONLY the marked substitution block" was impossible as written.

## Defect D2 (medium) — negative oracle accepts the wrong rejection reason
Reproduced by injecting a loader that raises `LoadError("completely unrelated reason")` and calling the delivered checks directly:

    CHK-MALFORMED-ROW with a wrong-reason loader -> malformed input raised LoadError: completely unrelated reason
    CHK-DUPLICATE-ID with a wrong-reason loader -> duplicate id raised LoadError: completely unrelated reason

Both negative checks PASS. They assert only that some `LoadError` was raised, not that the specified reason was detected.

## Acceptance criteria
| criterion | result | evidence |
|---|---|---|
| AC1 unmodified run exits 0, exactly 3 case lines with name/expected/observed + summary | **FAIL** | exit 0 confirmed; 4 CHK-* lines not 3; no per-line expected-outcome field |
| AC2 always-fail stub -> happy path FAIL, exit non-zero | **PASS** | CHK-VALID-RECORDS: FAIL; EXIT_CODE=1 |
| AC3 corrupted-input accepted -> corrupted case FAIL | **PASS** | CHK-MALFORMED-ROW: FAIL; CHK-DUPLICATE-ID: FAIL; EXIT_CODE=1 |
| AC4 no install or network fetch | **PASS** | imports csv/io/sys only; no pip/urllib/requests/socket/subprocess; every command was python3 on local files; pytest verified absent, not installed |
| AC5 real output quoted, blocks declared | **PASS** | all stdout above is verbatim; mutation-point deviation and runtime-tool boundary declared |

Summary: 4 criteria pass, 1 fails, plus 2 reproduced defects (D1 high, D2 medium).
Defect index: D1 = delivered file is a CSV data-loader stub with no LOADER SEAM block and no dlopen/dlsym; D2 = negative checks accept any LoadError, so a wrong-reason rejection scores PASS.
Recommended gate outcome: reject t1's completion claim; re-open implementation before t3 writes RUN.md.\nAccountable specialist per defect: D1 -> software_engineer (t1, deliverable does not match the specification); D2 -> software_engineer (t1, oracle too permissive on negative cases); verification re-run owner -> qa_engineer (t2) against the pinned sha256.

## Execution boundary
Runtime `terminal_exec` rejects `bash` and `python3` ("Binary ... is not allowed in terminal_exec"); `test_run` rejects `python3` for kind=custom. No Python test entry point exists for `kind=tests` (no pytest.ini / pyproject.toml / conftest.py, no test_*.py, pytest not installed — installing it would violate AC4). All three phases were executed in the workspace shell against `/tmp/freepi-workspace` and are labelled shell-executed, not runtime-tool-verified. Runtime `read_file` agreed with the shell's view of the file content.

## Required corrections
1. Deliver the specified program: dynamic/module loader reading, header naming reading/platform/language, exactly one marked substitution block, exactly three labelled cases (valid, corrupted, named boundary edge), PASS/FAIL with observed value, non-zero exit on any miss.
2. Make the negative checks assert the specified rejection reason (message or reason code), not merely that some LoadError was raised.
3. Pin the artefact by sha256 in the completion report and re-run against that hash.

## Re-verification trigger (blocking)
Re-run all three phases with `python3 loader_test.py` against the corrected `loader_test.py`; PASS requires exactly 3 case lines with an expected and an observed value each, plus a summary line, and both mutant runs must flip the expected case to FAIL with exit 1.
