# Basles login — backend mock

## Run

```bash
cd missions/msn_ad5de78b-c7da-4bbb-a514-d526b85279e4
node server.mjs            # default http://127.0.0.1:8787
# or
PORT=8791 node server.mjs   # if 8787 is already in use
```

Optional demo credential overrides: `BASLES_DEMO_IDENTIFIER`, `BASLES_DEMO_PASSWORD`.
Defaults for the local mock only: `demo@basles.ir` / `Basles@123`.

The server also serves `index.html` at `GET /` so both the UI and the API run on one origin.

## Contract — `POST /api/auth/login`

Request: `Content-Type: application/json`, body `{"identifier": string, "password": string}`.

| Case | Status | Body |
| --- | --- | --- |
| Valid credentials | 200 | `{"ok":true,"user":{"identifier":"demo@basles.ir"}}` |
| Wrong identifier or wrong password | 401 | `{"ok":false,"error":"invalid_credentials","message":"شناسه کاربری یا رمز عبور نادرست است."}` |
| Missing/blank field, wrong types, malformed JSON | 400 | `{"ok":false,"error":"invalid_request", ...}` |
| Body larger than 4 KB | 413 | `{"ok":false,"error":"payload_too_large"}` |
| Non-POST method on path | 405 | `{"ok":false,"error":"method_not_allowed"}` |

Validation is server-side. Unknown user and wrong password return the same 401 body. Password comparison uses scrypt-derived hash + timing-safe comparison; the password is never logged.
