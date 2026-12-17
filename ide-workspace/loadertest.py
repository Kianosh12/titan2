#!/usr/bin/env python3
"""loadertest.py - minimal, stdlib-only loader load test with a PASS/FAIL verdict.

Usage (no arguments - fully self-contained, loopback only):
    python3 loadertest.py

Usage (explicit target and knobs; target must be loopback):
    python3 loadertest.py --target http://127.0.0.1:8081/ \
        --concurrency 8 --duration 3 --max-p95-ms 200 --max-error-rate-pct 1

Exit codes:
    0  PASS     thresholds met
    1  FAIL     threshold breached (or zero successful requests)
    2  ERROR    harness/config problem (bad target, missing server, non-loopback)
"""

import argparse
import http.client
import json
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}
MARKER = b'"ok"'


class _Handler(BaseHTTPRequestHandler):
    """Tiny deterministic JSON endpoint used when no target is supplied."""

    def do_GET(self):  # noqa: N802 (stdlib naming)
        body = json.dumps({"ok": True, "path": self.path}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass  # keep stdout clean for the report


def start_local_target():
    server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    server.daemon_threads = True
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, "http://127.0.0.1:%d/" % server.server_address[1]


def percentile(sorted_values, p):
    if not sorted_values:
        return 0.0
    k = (len(sorted_values) - 1) * (p / 100.0)
    lo = int(k)
    hi = min(lo + 1, len(sorted_values) - 1)
    return sorted_values[lo] + (sorted_values[hi] - sorted_values[lo]) * (k - lo)


def worker(host, port, path, latencies, oks, stop, request_timeout):
    while not stop.is_set():
        t0 = time.perf_counter()
        ok = False
        conn = None
        try:
            conn = http.client.HTTPConnection(host, port, timeout=request_timeout)
            conn.request("GET", path)
            resp = conn.getresponse()
            body = resp.read()
            ok = resp.status == 200 and MARKER in body
        except Exception:
            ok = False
        finally:
            if conn is not None:
                try:
                    conn.close()
                except Exception:
                    pass
        latencies.append((time.perf_counter() - t0) * 1000.0)
        if ok:
            oks.append(1)


def parse_args(argv):
    ap = argparse.ArgumentParser(description="Minimal loader load test (stdlib only).")
    ap.add_argument("--target", default=None,
                    help="loopback URL to load; omitted => a local target is started")
    ap.add_argument("--concurrency", type=int, default=4, help="parallel workers (default 4)")
    ap.add_argument("--duration", type=float, default=3.0, help="seconds of load (default 3)")
    ap.add_argument("--max-p95-ms", type=float, default=200.0,
                    help="p95 latency ceiling in ms (default 200)")
    ap.add_argument("--max-error-rate-pct", type=float, default=1.0,
                    help="error-rate ceiling in percent (default 1.0)")
    ap.add_argument("--request-timeout", type=float, default=5.0,
                    help="per-request timeout in seconds (default 5)")
    return ap.parse_args(argv)


def harness_error(msg):
    print("ERROR: %s" % msg)
    print("RESULT=ERROR (exit 2)")
    return 2


def main(argv):
    args = parse_args(argv)
    if args.concurrency < 1:
        return harness_error("--concurrency must be >= 1")
    if args.duration <= 0:
        return harness_error("--duration must be > 0")

    server = None
    target = args.target
    if target is None:
        server, target = start_local_target()
    elif not target.startswith(("http://", "https://")):
        return harness_error("--target must start with http:// or https://")

    parts = urlsplit(target)
    host = parts.hostname or ""
    if host not in LOOPBACK_HOSTS:
        return harness_error(
            "refusing non-loopback target %r: this loader only contacts loopback" % host)
    port = parts.port or (443 if parts.scheme == "https" else 80)
    path = parts.path or "/"
    if parts.query:
        path = path + "?" + parts.query

    print("[loadertest] target      = %s" % target)
    print("[loadertest] concurrency = %d" % args.concurrency)
    print("[loadertest] duration    = %.1f s" % args.duration)

    latencies, oks = [], []
    stop = threading.Event()
    threads = [
        threading.Thread(target=worker, daemon=True,
                         args=(host, port, path, latencies, oks, stop, args.request_timeout))
        for _ in range(args.concurrency)
    ]
    for t in threads:
        t.start()
    time.sleep(args.duration)
    stop.set()
    for t in threads:
        t.join(timeout=args.request_timeout + 2)

    if server is not None:
        server.shutdown()
        server.server_close()

    total = len(latencies)
    errors = total - len(oks)
    if total == 0:
        return harness_error("no requests completed within the duration")

    ordered = sorted(latencies)
    p50 = percentile(ordered, 50)
    p95 = percentile(ordered, 95)
    p99 = percentile(ordered, 99)
    error_rate_pct = (errors / total) * 100.0

    print("requests        = %d" % total)
    print("errors          = %d" % errors)
    print("error_rate_pct  = %.2f %%" % error_rate_pct)
    print("p50_ms          = %.2f" % p50)
    print("p95_ms          = %.2f" % p95)
    print("p99_ms          = %.2f" % p99)
    print("thresholds      = p95 <= %.1f ms, error_rate_pct <= %.1f %%"
          % (args.max_p95_ms, args.max_error_rate_pct))

    breaches = []
    if p95 > args.max_p95_ms:
        breaches.append("p95_ms %.2f > %.1f" % (p95, args.max_p95_ms))
    if error_rate_pct > args.max_error_rate_pct:
        breaches.append("error_rate_pct %.2f > %.1f" % (error_rate_pct, args.max_error_rate_pct))
    if len(oks) == 0:
        breaches.append("no successful response")

    if breaches:
        print("RESULT=FAIL")
        for why in breaches:
            print("  breach: %s" % why)
        return 1
    print("RESULT=PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
