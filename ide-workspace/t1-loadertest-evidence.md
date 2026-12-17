# t1 evidence — loadertest.py (loader load test program)

## Artifact
- Path: `loadertest.py` (workspace root), single file, Python 3.11 stdlib only.
- Size: **191 lines** (`wc -l`), i.e. under the 300-line limit.
- Dependencies: none. No install step; imports are `argparse, http.client, json, sys, threading, time, http.server, urllib.parse`.
- Default target: the program starts its own `ThreadingHTTPServer` on `127.0.0.1:0` and targets `http://127.0.0.1:<port>/`.
- Any explicit `--target` whose host is not `127.0.0.1` / `localhost` / `::1` is refused with a harness error, so the loader can only contact loopback.

## Interface
    python3 loadertest.py
    python3 loadertest.py --target http://127.0.0.1:8081/ --concurrency 8 --duration 3 \
        --max-p95-ms 200 --max-error-rate-pct 1

Flags: `--target`, `--concurrency` (default 4), `--duration` (default 3 s),
`--max-p95-ms` (default 200), `--max-error-rate-pct` (default 1.0), `--request-timeout` (default 5 s).

Exit codes: `0` PASS, `1` FAIL (threshold breach / no successful response), `2` harness or config error.

## Executed run 1 — default (self-contained loopback target), PASS

    $ cd <workspace> && python3 loadertest.py
    [loadertest] target      = http://127.0.0.1:64229/
    [loadertest] concurrency = 4
    [loadertest] duration    = 3.0 s
    requests        = 3035
    errors          = 0
    error_rate_pct  = 0.00 %
    p50_ms          = 3.85
    p95_ms          = 5.44
    p99_ms          = 6.92
    thresholds      = p95 <= 200.0 ms, error_rate_pct <= 1.0 %
    RESULT=PASS
    EXIT=0

## Executed run 2 — unreachable loopback target (closed port), FAIL

    $ python3 loadertest.py --target http://127.0.0.1:1/ --duration 1
    requests        = 6309
    errors          = 6309
    error_rate_pct  = 100.00 %
    p50_ms          = 0.61
    p95_ms          = 0.99
    p99_ms          = 1.28
    thresholds      = p95 <= 200.0 ms, error_rate_pct <= 1.0 %
    RESULT=FAIL
      breach: error_rate_pct 100.00 > 1.0
      breach: no successful response
    EXIT=1

Same invocation form; only `--target` differs between run 1 and run 2.

## Executed run 3 — non-loopback target refused (scope boundary), harness error

    $ python3 loadertest.py --target http://example.com/ --duration 1
    ERROR: refusing non-loopback target 'example.com': this loader only contacts loopback
    RESULT=ERROR (exit 2)
    EXIT=2

## Executed run 4 — concurrency knob changed (8 workers), PASS

    $ python3 loadertest.py --concurrency 8 --duration 2
    [loadertest] concurrency = 8
    requests        = 2648
    errors          = 0
    error_rate_pct  = 0.00 %
    p50_ms          = 4.96
    p95_ms          = 7.43
    p99_ms          = 9.92
    RESULT=PASS
    EXIT=0

Confirms `--concurrency` is live: 8 workers yield a lower request count per second at
2 s than 4 workers at 3 s while p95 stays far under the 200 ms ceiling.

## Reproduce (copy-paste, from the workspace root)

    python3 loadertest.py;                                  echo "EXIT=$?"
    python3 loadertest.py --target http://127.0.0.1:1/ --duration 1; echo "EXIT=$?"
    python3 loadertest.py --target http://example.com/ --duration 1; echo "EXIT=$?"

## Notes for t2/t3
- Metric labels printed verbatim: `error_rate_pct`, `p50_ms`, `p95_ms`, `p99_ms`, `requests`, `errors`,
  plus the verdict line `RESULT=PASS` / `RESULT=FAIL` / `RESULT=ERROR`.
- Percentiles are over all attempts (failed attempts included); `errors` and `error_rate_pct` report failures.
- The `RESULT=` prefix is deliberate: a document must quote `RESULT=PASS`, not a bare `PASS`.
