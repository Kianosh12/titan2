# probe-stats — CLI Contract Specification

Status: normative. This document defines the behaviour of `probe-stats.mjs`. An
implementation is correct if and only if it satisfies every clause below. No
implementation existed when this contract was written.

## 1. Invocation

```
node probe-stats.mjs <file.jsonl>
```

- Exactly one positional argument is required: the path to a JSONL file.
- The script is a single file, `probe-stats.mjs`, run directly by `node`.
- There is no `--flag`, no subcommand, no stdin mode and no optional argument.

## 2. Dependency rule

- The script may import **only** Node built-in modules, and each specifier must
  carry the `node:` prefix (for example `node:fs`, `node:process`).
- No npm package may be imported or required.
- No `package.json`, `package-lock.json`, `node_modules/` or install step may be
  created or needed; the script must run on a bare Node installation.

## 3. Input format (JSONL)

The input file is line-delimited JSON. Each **non-empty** line is one record:

```
{"status": <number>, "ms": <number>}
```

- `status` is an HTTP-style status code, a finite number.
- `ms` is the probe latency in milliseconds, a finite number.
- Both fields must be present and numeric. Any other fields are ignored.
- Blank lines (whitespace only) are skipped and do not count as records.
- A line that is not valid JSON, or lacks a numeric `status` or `ms`, is an
  **input error**: the script must fail explicitly (non-zero exit, message on
  stderr) rather than silently skipping it.
- An input file with zero records is an input error.

## 4. Metric definitions

Let `n` be the number of records and `xs` the array of `ms` values sorted
**ascending**, `xs[0] .. xs[n-1]`.

### 4.1 Percentiles — nearest-rank, no interpolation

```
index(p) = clamp( ceil(p / 100 * n) - 1 , 0 , n - 1 )
p50 = xs[index(50)]
p95 = xs[index(95)]
```

- The result is always one of the observed `ms` values; no averaging or linear
  interpolation is performed.
- `clamp` keeps the index inside `[0, n-1]`.
- Worked example, `n = 20`, `ms` = 1..20 ascending: `index(50) = ceil(10.0)-1 = 9`
  → `p50 = 10`, and `index(95) = ceil(19.0)-1 = 18` → `p95 = 19`. Note that p95
  is the 19th of 20 values, never the maximum.

### 4.2 Failure rate — fraction, threshold 400

- A record **fails** when `status >= 400`. Status codes below 400 are successes.
- `failure_rate = failed_count / n`, a fraction in `[0, 1]` (not a percentage).
- The value is rounded to at most 4 decimal places. For `n = 20` with 4 failures,
  `failure_rate = 0.2`.

## 5. Output contract

On success the script prints **one line** of JSON to stdout:

```json
{"p50":10,"p95":19,"failure_rate":0.2}
```

- Exactly three keys are emitted, in this order: `p50`, `p95`, `failure_rate`.
- All three values are JSON numbers, never strings.
- No additional keys, no trailing text, no banner lines, no log output on stdout.
  Diagnostics, if any, go to stderr only.

## 6. Exit codes and failure behaviour

| Code | Meaning |
|------|---------|
| 0    | Success: metrics printed to stdout. |
| 1    | Input/usage error: missing or extra arguments, unreadable file, malformed line, no records. A human-readable message goes to stderr and nothing is printed to stdout. |
| 2    | Unexpected internal error. |

Failures must be explicit: the script never prints partial metrics alongside an
error.

## 7. Determinism

For the same input file the script prints byte-identical output on every run and
on every platform: sorting is numeric ascending, ties are irrelevant to
nearest-rank selection, and formatting is fixed by section 5.

## 8. Out of scope

CSV input, multi-file aggregation, persistence, HTTP serving, charts, retention or
time-window logic, and any configuration file are not part of this contract.
