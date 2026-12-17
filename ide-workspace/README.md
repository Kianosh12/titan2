# loadertest.py — usage

A single-file load test for a **loader** (load generator sense): it drives concurrent HTTP
requests at a loopback target for a fixed duration, reports latency percentiles and error
rate, and prints a PASS/FAIL verdict that is also its exit code.

- File: `loadertest.py` (workspace root, 191 lines, Python 3.11 stdlib only)
- No install step, no third-party packages, no external network access.

> Note on names: this document describes `loadertest.py`. A separate file `loader_test.py`
> also exists in the workspace and tests something else (a dynamic/module loader via
> `ctypes`). They are not the same program.

## Run it

One command, from the workspace root:

```bash
python3 loadertest.py
```

With no arguments the program starts its own HTTP target on `127.0.0.1` (an ephemeral port)
and load-tests that, so it runs with nothing else set up.

### Options

| Flag | Default | Meaning |
|---|---|---|
| `--target URL` | *(none — a local target is started)* | Loopback URL to load. Host must be `127.0.0.1`, `localhost` or `::1`; anything else is refused. |
| `--concurrency N` | `4` | Number of parallel worker threads. |
| `--duration S` | `3.0` | Seconds of load. |
| `--max-p95-ms MS` | `200.0` | p95 latency ceiling. Exceeding it means FAIL. |
| `--max-error-rate-pct PCT` | `1.0` | Error-rate ceiling in percent. Exceeding it means FAIL. |
| `--request-timeout S` | `5.0` | Per-request timeout in seconds. |

Example against your own loopback server:

```bash
python3 loadertest.py --target http://127.0.0.1:8081/ --concurrency 8 --duration 5
```

## Reading the output

Real passing run (`python3 loadertest.py`, exit code 0):

```
[loadertest] target      = http://127.0.0.1:49091/
[loadertest] concurrency = 4
[loadertest] duration    = 3.0 s
requests        = 2372
errors          = 0
error_rate_pct  = 0.00 %
p50_ms          = 4.49
p95_ms          = 8.19
p99_ms          = 16.87
thresholds      = p95 <= 200.0 ms, error_rate_pct <= 1.0 %
RESULT=PASS
```

### Header lines

| Line | Meaning |
|---|---|
| `[loadertest] target` | The URL actually under load. If you passed no `--target`, this is the local target the program started (the port changes every run). |
| `[loadertest] concurrency` | Worker threads used. |
| `[loadertest] duration` | Seconds of load. |

### Measurement fields

| Field | Meaning |
|---|---|
| `requests` | Total request attempts completed during the run. |
| `errors` | Attempts that failed. A request counts as an error unless it returned HTTP 200 **and** its body contains `"ok"`. |
| `error_rate_pct` | `errors / requests × 100`, in percent. |
| `p50_ms` | Median latency in milliseconds — half of all attempts were faster than this. |
| `p95_ms` | 95th percentile latency in ms — 95% of attempts were faster; this is the field the pass/fail gate uses. |
| `p99_ms` | 99th percentile latency in ms — the tail, most sensitive to stalls. |
| `thresholds` | The ceilings this run was judged against (from `--max-p95-ms` and `--max-error-rate-pct`). |

Percentiles are computed over **all** attempts, including failed ones, so a fast-failing
target still shows small latency numbers — read them together with `error_rate_pct`.

### Verdict

The last line is the verdict, prefixed `RESULT=`:

- `RESULT=PASS` — `p95_ms` and `error_rate_pct` are within their ceilings and at least one request succeeded.
- `RESULT=FAIL` — at least one gate was breached; each reason is printed below it as a `breach:` line.
- `RESULT=ERROR` — the harness could not run the test (bad flag, bad target). No measurement was taken.

## Exit codes

| Exit code | Printed verdict | Meaning |
|---|---|---|
| `0` | `RESULT=PASS` | All thresholds met and at least one request succeeded. |
| `1` | `RESULT=FAIL` | A threshold was breached, or no request succeeded. |
| `2` | `RESULT=ERROR (exit 2)` | Harness/config problem: invalid flag (`--concurrency 0`, `--duration 0`), target without `http://`/`https://`, or a non-loopback host. No measurement is taken. |

Use the exit code in scripts: `0` means green, anything else means investigate.

## Failure case: unreachable target

Point the same command at a closed loopback port — the only change is `--target`:

```bash
python3 loadertest.py --target http://127.0.0.1:1/ --duration 1
```

Real output (exit code 1):

```
[loadertest] target      = http://127.0.0.1:1/
[loadertest] concurrency = 4
[loadertest] duration    = 1.0 s
requests        = 6511
errors          = 6511
error_rate_pct  = 100.00 %
p50_ms          = 0.59
p95_ms          = 0.92
p99_ms          = 1.12
thresholds      = p95 <= 200.0 ms, error_rate_pct <= 1.0 %
RESULT=FAIL
  breach: error_rate_pct 100.00 > 1.0
  breach: no successful response
```

What to read from it: `error_rate_pct` is `100.00 %` because every connection was refused, so
the error-rate gate trips and the run fails. The latency numbers are tiny precisely because
nothing was served — low latency never means success on its own here.

## Harness error case: non-loopback target

```bash
python3 loadertest.py --target http://example.com/ --duration 1
```

Real output (exit code 2):

```
ERROR: refusing non-loopback target 'example.com': this loader only contacts loopback
RESULT=ERROR (exit 2)
```

The program deliberately will not send load to anything but loopback; a non-loopback host is a
configuration error, not a test failure, so it exits `2` instead of `1`.
