# t1 verification record

Project: `auth-service/` (workspace `missions/msn_8d0379ec-3f01-4874-b4d3-b652e634086b`)
Preview server: `http://127.0.0.1:8000/` (framework node, script `dev`)

## Acceptance evidence

| Criterion | Probe | Observed |
|---|---|---|
| Dev server prints http URL; login 200, registration titled | `dev_server_start` cwd=`auth-service`; `browser_navigate /login`; `GET /register` | `url: http://127.0.0.1:8000/`; `http_status: 200`, `title: "ورود به حساب"`; `/register` `200`, title «ساخت حساب جدید» |
| register 200/201 → login 200; wrong password 4xx; logout 200/204 | POST /api/register, /api/login, /api/login(wrong), /api/logout | `201`, `200`, `401`, `204` |
| Two accounts/same password → different hashes; no plaintext anywhere | store dump + search | `scrypt$32768$8$1$…`; `plaintext in store: false`; `plaintext in logs: 0`; test asserts differing hashes and verify(original)=true / verify(modified)=false |
| Malformed/empty/over-length → 400 per field, no record; normalized duplicate → conflict | POST /api/register (3 payloads) | `{"error":"validation_error","fields":{email,password}} | 400`; `{"fields":{"password":"password must be at most 128 characters"}} | 400`; `{"error":"account_exists"} | 409` |
| Unknown vs registered identifier identical; unknown branch still KDFs | POST /api/login twice + `kdfStats` | `{wrong:401, ghost:401, identical:true}`; `dummyVerifications === 1`, `verifications === 0` on unknown path |
| Threshold → 4xx then 429 + Retry-After; case/whitespace no reset | 6 failed logins, then mixed-case variants | `attempt 1..5 -> 401`, `attempt 6 -> 429 retry-after=899`; variants and spoofed `X-Forwarded-For` still reach 429 |
| HttpOnly/SameSite cookie, no token in body/URL, rotation, replay dead after logout | Set-Cookie capture; two logins; logout then replay | `sid=…; Path=/; HttpOnly; SameSite=Lax; Max-Age=1800`; rotated token differs; old token → `{"authenticated":false}`; logout `204`; replay → `{"authenticated":false}` |
| CSP+frame-ancestors, nosniff, Referrer-Policy, no version disclosure | header dump on /login | `content-security-policy` with `frame-ancestors`, `x-content-type-options: nosniff`, `referrer-policy: no-referrer`, `server: null`, `x-powered-by: null` |
| `test_run` exit 0, non-zero tests | `test_run` kind=custom `["npm","test"]` cwd=`auth-service` | `passed: true`, `exit_code: 0`, 35 tests, 35 pass, 0 fail |

## Defect found and fixed during verification
`browser_navigate` reported `console_errors: ["Failed to load resource: 404"]` on a 200 page.
`browser_eval` localised it: `[{base.css:200},{app.js:200},{favicon.ico:404}]` (`dir=rtl`, `css_sheets=1`).

Fix: `GET /favicon.ico` now returns `204` with the baseline headers; regression test added.
Re-verified after restart: `/login=200`, `/favicon.ico=204`, suite green, and the browser round trip
`register 201 → login 200 → /account 200 («خوش آمدید») → logout 204 → replay {"authenticated":false}`.

## Security parameters
- KDF: scrypt N=2^15, r=8, p=1, keylen=64, 16-byte per-user salt, stored `scrypt$N$r$p$salt$hash` (32 MiB/verify).
- Throttle: identifier 5 failures / 15 min, client 25 / 15 min; `Retry-After` on 429; socket address only.
- Session: opaque 256-bit token, idle 30 min, absolute 8 h, rotated on login, revoked server-side on logout.
