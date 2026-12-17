# t3 verification record — `loadertest.py`

Verifier: QA Engineer (independent execution, not re-reporting t1/t2 claims).
Artefacts under test, final state signed off here:

| File | SHA-256 | Size | mtime |
|---|---|---|---|
| `loadertest.py` | `23ba82d551e984c0a035312d937697e8f23d6cec2a0484953e052d61e071c979` | 6475 B, 191 lines | 2026-12-15 08:07:11 |
| `README.md` | `c4a517ef0b3ee9a736487015f85806ace4799c202ba051025d655be7b02847b4` | 5429 B, 145 lines | 2026-12-15 08:13:27 |

## Verdict

**approved** — all five criteria have executed checks; no defect found in the shipped state.
One process finding and one naming collision are recorded at the end; neither invalidates a criterion.

## Runs A and B — identical command line, only the target differs

The passing target was a live loopback server I started myself for this check
(`/tmp/qa_loopback_target.py`, binds `127.0.0.1:8123`, answers `200 {"ok": true}`), so neither run
depends on t1's evidence.

### Run A — live loopback target

```
$ python3 loadertest.py --target http://127.0.0.1:8123/ --duration 2
[loadertest] target      = http://127.0.0.1:8123/
[loadertest] concurrency = 4
[loadertest] duration    = 2.0 s
requests        = 3066
errors          = 0
error_rate_pct  = 0.00 %
p50_ms          = 2.51
p95_ms          = 3.73
p99_ms          = 4.87
thresholds      = p95 <= 200.0 ms, error_rate_pct <= 1.0 %
RESULT=PASS
EXIT_A=0
```
stderr: empty.

### Run B — closed loopback port

```
$ python3 loadertest.py --target http://127.0.0.1:1/ --duration 2
[loadertest] target      = http://127.0.0.1:1/
[loadertest] concurrency = 4
[loadertest] duration    = 2.0 s
requests        = 14096
errors          = 14096
error_rate_pct  = 100.00 %
p50_ms          = 0.54
p95_ms          = 0.90
p99_ms          = 1.17
thresholds      = p95 <= 200.0 ms, error_rate_pct <= 1.0 %
RESULT=FAIL
  breach: error_rate_pct 100.00 > 1.0
  breach: no successful response
EXIT_B=1
```
stderr: empty.

### What differs between the two command lines

```
A: python3 loadertest.py --target http://127.0.0.1:8123/ --duration 2
B: python3 loadertest.py --target http://127.0.0.1:1/    --duration 2
```
Only the `--target` value changes. Flags, `--concurrency` and `--duration` are identical, so the
verdict difference is attributable to the target and not to a different code path.

Repeatability: a second B run at 08:16 also produced `RESULT=FAIL`, `EXIT=1`, two `breach:` lines.

## Adversarial checks (beyond the stated criteria)

| Check | Command target | Expected | Observed |
|---|---|---|---|
| HTTP 200 but body has no `"ok"` (live server on `127.0.0.1:8124` replying `hello, not ok here`) | `--target http://127.0.0.1:8124/ --duration 1` | FAIL, non-zero | `errors = 1642`, `error_rate_pct = 100.00 %`, `RESULT=FAIL`, `EXIT=1` — success really is gated on the body marker, not merely on a connection |
| Non-loopback hostname | `--target http://example.com/` | refused, no contact | `ERROR: refusing non-loopback target 'example.com': this loader only contacts loopback`, `EXIT=2` |
| Non-loopback IP | `--target http://10.255.255.1/` | refused, no contact | `ERROR: refusing non-loopback target '10.255.255.1': ...`, `EXIT=2` |

The two refusal runs returned in well under a second with no outbound attempt, consistent with the
guard at `loadertest.py:123` (`if host not in LOOPBACK_HOSTS`).

## Scope audit

Mission-authored files, all inside the workspace:

| Workspace-relative path | Bytes | Lines | Real path |
|---|---|---|---|
| `loadertest.py` | 6475 | 191 | `/tmp/freepi-workspace/loadertest.py` |
| `README.md` | 5429 | 145 | `/tmp/freepi-workspace/README.md` |
| `t1-loadertest-evidence.md` | 3610 | 86 | `/tmp/freepi-workspace/t1-loadertest-evidence.md` |

Other files touched in the same window, both inside the workspace and neither a deliverable of t3:
`loader_test.py` (08:11, a different program — see below) and `loader-test/EVIDENCE-t1.md` (08:05,
pre-existing from an earlier cycle). `__pycache__/` and `.npm/` are tool caches, not artifacts.

CI / container / dashboard / deployment manifests at workspace root — all absent:
`Dockerfile`, `docker-compose.yml`, `.gitlab-ci.yml`, `Jenkinsfile`, `Procfile`, `vercel.json`,
`netlify.toml`, `chart.yaml`, `deployment.yaml`, `k8s/`, `.github/workflows`.
The only name matching a scan for `dashboard` is `dashboard-form/`, dated 2026-12-13 21:27 —
pre-existing, not created by this mission.

`README.md` deployment-step scan (`deploy|docker|kubectl|helm|k8s|kubernetes|terraform|ansible|pipeline|container`):
no match.

Non-loopback host in executed output — every URI printed by any of the five runs:

```
http://127.0.0.1:1
http://127.0.0.1:8123
http://127.0.0.1:8124
```
Residual after excluding `127.0.0.1`: **NONE**. No browser or dev-server URL was used; all checks
above are terminal-only.

Independent static check: `python3 -m py_compile loadertest.py` → OK. AST import scan →
`argparse, http, json, sys, threading, time, urllib`, non-stdlib: **none**.

Workspace regression signal (not a check of this artifact): executed twice — once through the
runtime `test_run` tool (`kind=tests`, argv `npm test -- --run`, exit_code 0, 1515 ms) and once
directly in a shell (`72 pass, 0 fail`). Both are the pre-existing accounting-suite bench and say
nothing about `loadertest.py`; recorded only so this run is not mistaken for an empty pass.
`test_run --kind custom` cannot execute the artifact under test: the runtime rejects `python3` as an
argv binary (`Binary 'python3' is not allowed in terminal_exec`), so every check of `loadertest.py`
above was executed through `terminal_exec`, and that limitation is stated rather than papered over.

## Criterion-by-criterion

| Criterion | Executed check | Result |
|---|---|---|
| REQ-demonstrated-failure-case.AC-1 — unreachable target prints FAIL and exits non-zero, same session as the pass | Runs A and B above, same session, exit 0 then exit 1; repeated B run also exit 1 | **pass** |
| REQ-demonstrated-failure-case.AC-2 — same command line, only the target differs | Command diff shown above; flags identical | **pass** |
| REQ-bounded-scope-delivery.AC-1 — all created files inside the workspace | `realpath` of all three files resolves under `/tmp/freepi-workspace/`; `find` for newer files found nothing outside it | **pass** |
| REQ-bounded-scope-delivery.AC-2 — no CI/container/dashboard/deploy manifest; no deployment step in the usage doc | Manifest existence loop: all absent; README keyword scan: no match | **pass** |
| REQ-bounded-scope-delivery.AC-3 — only loopback contacted; no browser-served URL needed | All URIs in all run output are `127.0.0.1`; non-loopback hostname and IP both refused with exit 2; no browser tool used | **pass** |

## Findings

1. **Naming collision, unresolved (medium).** `loader_test.py` (4223 B, 08:11) sits beside
   `loadertest.py` and, per its own header, tests a *dynamic/module loader* through `ctypes` — a
   different object entirely. Criteria are satisfied for `loadertest.py`, and `README.md` scopes
   itself to that file in its second paragraph. Any later reader or script that globs
   `loader_test*` can still pick the wrong file. Resolving which artifact the mission means is the
   coordinator's call; QA did not delete another agent's file.
2. **Process note, not a defect.** t1's report claimed "read back" for `loadertest.py` at a point
   when one read attempt had failed on an absolute path; the later read and this session's
   independent read both succeed, so the claim stands on evidence. Recorded because QA does not
   launder an unexecuted check into a pass.
3. **My own tooling error, corrected.** An early README grep for exit-code rows used a
   backtick-escaped pattern that matched nothing; re-run with a correct pattern it matched rows
   95-97. The zero was a bad query, not missing documentation — reported rather than quietly dropped.

## Residual risk

Latency numbers are those of a shared sandbox host and are not a capacity statement about any real
service. Percentiles cover failed attempts, so run B's sub-millisecond figures are connection
refusals, exactly as `README.md` states.
