# auth-service

A dependency-light authentication service for the mission: registration, login,
logout, server-side sessions, throttling and baseline security headers. No
runtime dependencies (`dependencies: {}`), Node >= 22, storage is a JSON document
on disk, and the UI pages are served by the same process so the app is reachable
over `http://` for browser verification.

```
npm start                 # http://127.0.0.1:4173  (PORT / HOST env overrides)
npm test                  # 34 tests, node:test + node:assert
```

The server binds loopback only and prints the URLs it serves:

```
auth-service listening on http://127.0.0.1:4173
  login      http://127.0.0.1:4173/login
  register   http://127.0.0.1:4173/register
```

If the port is taken, set `PORT`; the process exits with a clear message instead
of silently moving.

---

## Contract

| Method | Path            | Success                         | Failures |
| ------ | --------------- | ------------------------------- | -------- |
| GET    | `/`             | `302` → `/login`                | – |
| GET    | `/login`        | `200` `text/html`               | – |
| GET    | `/register`     | `200` `text/html`               | – |
| GET    | `/account`      | `200` `text/html` (session)     | `302` → `/login` |
| GET    | `/api/session`  | `200 {"authenticated":false}` or `200 {"authenticated":true,"email":"..."}` | – |
| POST   | `/api/register` | `201 {"ok":true}`               | `400 validation_error`, `409 account_exists`, `413 payload_too_large`, `400 invalid_json` |
| POST   | `/api/login`    | `200 {"ok":true}` + `Set-Cookie`| `400 validation_error`, `401 invalid_credentials`, `429 rate_limited` |
| POST   | `/api/logout`   | `204` (idempotent)              | – |
| GET    | `/assets/*`     | `200` static                    | `404 not_found` |
| *      | anything else   | –                               | `404 {"error":"not_found"}` |

`HEAD` is answered exactly like `GET` without a body, so health probes see `200`.

### Error shapes (closed set)

```jsonc
// 400 - field-level, safe to render next to the input
{ "error": "validation_error", "fields": { "email": "…", "password": "…" } }

// 401 - the ONLY credential failure, identical for unknown subject and wrong password
{ "error": "invalid_credentials", "message": "ایمیل یا رمز عبور نادرست است." }

// 409 - registration conflict (see residual risks)
{ "error": "account_exists" }

// 429 - throttled; Retry-After header carries the same number of seconds
{ "error": "rate_limited", "retry_after": 900 }

// 400 / 413 / 500
{ "error": "invalid_json" } | { "error": "payload_too_large" } | { "error": "internal_error" }
```

Internal errors never include a stack trace, a file path or a library message.

---

## Security decisions

### Password hashing - scrypt, N=2^15, r=8, p=1, 64-byte key, 16-byte salt

Argon2id needs a native addon; this service is deliberately dependency-free (an
empty dependency tree is a smaller supply-chain surface and compiles nothing in
the sandbox). scrypt is an OWASP-recommended memory-hard KDF, and these
parameters cost **128·N·r = 32 MiB** and tens of milliseconds per verification -
the same order of work as Argon2id at `m=32MiB, t=3`.

Stored format is self-describing so parameters can be raised later and old
hashes still verify:

```
scrypt$<N>$<r>$<p>$<base64 salt>$<base64 derived key>
```

Salts are 128-bit random per user, so identical passwords produce unrelated
hashes (asserted in `tests/password.test.mjs`). Verification is
`crypto.timingSafeEqual`. The plaintext password is never written to the store,
never logged, and never echoed in an error body.

### Enumeration resistance on login

* The failure status (`401`) and the body (byte-identical JSON, same
  `Content-Type` / `Content-Length` / `Cache-Control`) are the same for
  "no such account" and "wrong password" — asserted in
  `tests/enumeration.test.mjs`.
* The unknown-subject path calls `verifyDummy()`, which performs a **real**
  scrypt verification against a throwaway hash, so it does not return early and
  costs the same as a real check. `kdfStats.dummyVerifications` is incremented
  and asserted, which is the observable proof that the work happened.
* Login validates presence and identifier format only: the password *policy* is
  never applied (or revealed) at login, so a stale weak password still fails as
  a normal credential failure.

### Throttling - two dimensions, two budgets

| Key | Budget | Purpose |
| --- | ------ | ------- |
| `id:<normalized email>` | **5 failures / 15 min** | stop a targeted attack on one account |
| `ip:<client address>` | **25 failures / 15 min** | stop a spray across many accounts without locking out a shared NAT |

* The threshold is documented here and in `src/throttle.mjs`
  (`THROTTLE_DEFAULTS`). The 5th failure is still `401`; the 6th returns `429`
  with `Retry-After` (900s at the start of a window).
* Keys use the **normalized** identifier, so `VARIANT@Example.com` and
  ` variant@example.com ` share one counter — case/whitespace variants cannot
  reset it (asserted).
* The client address comes from the socket only. `X-Forwarded-For` is **not**
  trusted unless the deployment sets `AUTH_TRUST_PROXY=1`, precisely so a
  spoofed header cannot mint a fresh bucket (asserted).
* A successful login clears the identifier counter but not the client counter.
* A throttled window blocks even the correct password, so the limit is not a
  free oracle.

### Sessions

* Opaque 256-bit random token (`crypto.randomBytes(32)`, base64url). Nothing
  about the user is encoded in it; it is not a JWT.
* Cookie: `sid=…; Path=/; HttpOnly; SameSite=Lax; Max-Age=1800`, plus `Secure`
  when the request arrived over TLS (directly or via a trusted proxy header).
* Server-side lifetime: idle 30 min, absolute 8 h. Expiry is enforced by the
  store, so an expired cookie is a login redirect, not a stale grant.
* **Rotation:** every login deletes the token the browser presented and mints a
  new one, so a fixated pre-login token can never become authenticated
  (asserted in `tests/session.test.mjs`).
* **Logout** revokes the record server-side and clears the cookie; replaying the
  old cookie yields `{"authenticated":false}` and `/account` redirects to
  `/login` (asserted).
* Sessions are in-process memory: restarting the process logs everyone out. That
  is a deliberate, single-instance trade-off, not an oversight.

### Baseline headers (on every response, including the JSON API)

```
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self';
  img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none';
  base-uri 'none'; form-action 'self'; frame-ancestors 'none'
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
X-Frame-Options: DENY
Cross-Origin-Opener-Policy: same-origin
Cache-Control: no-store
```

No `Server` version and no `X-Powered-By` header is emitted (Node does not add
one and nothing here sets one). `Cache-Control: no-store` keeps credential
responses out of any cache.

### Input handling

* Bodies are capped at 16 KiB and must be JSON objects (`413` /
  `400 invalid_json`).
* The identifier is `NFKC → trim → lowercase` before uniqueness or throttling,
  and the store enforces uniqueness on that canonical key, so no code path can
  create a duplicate account.
* Uniqueness is enforced in the store, not the HTTP layer, so the API cannot be
  raced into a duplicate.
* Registration uniqueness conflict is `409`; see residual risks.

---

## Residual risks (explicit, not fixed here)

1. **Registration enumerates accounts** via `409 account_exists`. The
   specification explicitly requires a defined conflict status, so it is
   implemented; the mitigation (always `202` + email verification) is out of
   scope because email verification is a non-goal.
2. **No email verification, password reset or MFA.** Both are mission non-goals.
3. **Sessions and throttle counters live in process memory.** A restart clears
   them and the design assumes one instance; multi-instance deployment would
   need a shared store (out of scope).
4. **`Secure` is only set over TLS.** Locally the app is served on plain HTTP
   for browser verification, so the flag is correctly absent there; a real
   deployment must terminate TLS (or set `AUTH_TRUST_PROXY=1` behind a trusted
   proxy) before relying on it.
5. **`X-Forwarded-For` is ignored by default.** Behind a real proxy that does not
   set `AUTH_TRUST_PROXY=1`, all clients share one `ip:` bucket; the per-account
   bucket still applies.
6. **No CSRF token.** `SameSite=Lax` plus `POST`-only mutations is the current
   control; login CSRF and a per-request token are tracked by the security
   review, not implemented here.

---

## Runtime verification

Playbook and the executed results for this workspace (dev server URL, page routes, contract statuses,
headers, session rotation, and the favicon 404 defect found and fixed) are recorded in `VERIFICATION.md`.

## Tests

`npm test` runs 35 tests with `node:test` against a real server on an ephemeral
port and an isolated temporary data directory:

| File | Covers |
| ---- | ------ |
| `tests/password.test.mjs` | hash format, per-user salt, verify original/modified, unknown-subject KDF work |
| `tests/validation.test.mjs` | normalization, field-level 400s, over-length/short password, duplicate conflict, store and log contain no plaintext, invalid JSON |
| `tests/api-contract.test.mjs` | page routes `200` + title, register/login/logout statuses, headers on pages and API, no version disclosure, JSON 404 |
| `tests/enumeration.test.mjs` | identical status/body/headers, dummy-hash call counted, counter reset on success, no policy leakage |
| `tests/throttle.test.mjs` | 5×401 then 429 + `Retry-After`, locked-out correct password, case/whitespace variants share a counter, spoofed `X-Forwarded-For` does not, one locked account does not lock another |
| `tests/session.test.mjs` | cookie flags and scope, token absent from body, rotation kills the old token, logout replay, fixation, expiry, `/account` requires a session |

Layout:

```
auth-service/
  src/password.mjs   memory-hard hashing + dummy verification
  src/validate.mjs   normalization + field validation
  src/store.mjs      JSON store with normalized unique key and write queue
  src/throttle.mjs   two-dimension failed-attempt throttling
  src/sessions.mjs   opaque session store, rotation, cookie serialization
  src/app.mjs        routes, contract, headers, failure handling
  src/server.mjs     entry point (loopback bind, prints URLs)
  pages/             login.html, register.html (semantic, RTL, labelled)
  public/            base.css, app.js (progressive enhancement, CSP-clean)
  tests/             34 tests
  data/users.json    created at runtime; hashes only
```
