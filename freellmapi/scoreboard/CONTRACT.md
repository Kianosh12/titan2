# Score API contract — scoreboard/backend.mjs (Stage 2 mesh end-to-end)

Written before implementation.

Module: `scoreboard/backend.mjs`
- exports `getScore()` -> `{ home: <int>, away: <int>, updatedAt: "<ISO-8601>" }`
- when run directly (`node backend.mjs`) it starts an HTTP server on
  `127.0.0.1:8788` (override with `PORT`).

## Endpoint

| Route | Method | Success |
| --- | --- | --- |
| `/api/score` | `GET` | `200 application/json` -> `{"score":{"home":<int>,"away":<int>},"updatedAt":"<ISO-8601>"}` |
| `/scoreboard/frontend.html` (also `/`) | `GET` | `200 text/html` (frontend page) |
| `/CONTRACT.md` | `GET` | `200 text/markdown` |

### Optional query setters

`GET /api/score?home=<int>&away=<int>` sets the in-memory score before replying.
Both values must be non-negative integers (`0..9999`); this exists so the live check
can change the value and prove the frontend renders whatever the API returns.

## Failure modes (explicit 4xx, never a silent 200)

| Case | Status | Body |
| --- | --- | --- |
| Method other than `GET` on `/api/score` | `405` + `Allow: GET, OPTIONS` | `{"error":{"code":"METHOD_NOT_ALLOWED","message":"..."}}` |
| Method other than `GET` on a static route | `405` + `Allow: GET, OPTIONS` | same envelope |
| Unknown path | `404` | `{"error":{"code":"NOT_FOUND","message":"..."}}` |
| Malformed query value (e.g. `?home=x`, `?away=-1`) | `400` | `{"error":{"code":"INVALID_QUERY","message":"..."}}` |

`OPTIONS /api/score` -> `204` (CORS preflight).

## State / persistence

Score is held **only in process memory** and resets to `home=0, away=0` on every restart.
No database, no file persistence, no schema or migration.

## Out of scope

No auth, no rate limiting, no game physics, no automatic scoring, no deployment.
