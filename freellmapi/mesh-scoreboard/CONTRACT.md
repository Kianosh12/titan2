# Score API contract — mesh-scoreboard (Stage 2 live check)

Server: dependency-free Node (`node:http`), binds `127.0.0.1`, port `8791`
(`PORT` env var overrides).

## Endpoint: `/api/score`

### `GET /api/score`
Reads the current score.

- `200` `application/json`
- Body: `{"score":{"home":<int>,"away":<int>},"period":<int>,"updatedAt":"<ISO-8601>"}`

### `POST /api/score`
Increments one side. Body is required JSON.

- Body: `{"player":"home"|"away","delta":<integer 1..99>}`
- `200` `application/json`, same body shape as `GET`

## Error responses (explicit 4xx, never 200)

| Case | Status | Code |
| --- | --- | --- |
| Method not `GET`/`POST` on `/api/score` | `405` + `Allow: GET, POST` | `METHOD_NOT_ALLOWED` |
| Body is not valid JSON / not an object | `400` | `INVALID_JSON` |
| `player` missing or not `home`/`away` | `400` | `INVALID_PLAYER` |
| `delta` missing, non-integer, or outside 1..99 | `400` | `INVALID_DELTA` |
| Unknown/extra body keys | `400` | `UNKNOWN_FIELD` |
| Body larger than 4096 bytes | `413` | `BODY_TOO_LARGE` |
| Unknown path (e.g. `/api/nope`) | `404` | `NOT_FOUND` |

Error body: `{"error":{"code":"<CODE>","message":"<human readable>"}}`

## Static routes (frontend delivery, same origin)

- `GET /` or `GET /index.html` -> `200 text/html` (the scoreboard page)
- `GET /CONTRACT.md` -> `200 text/markdown` (this contract)

## State / persistence

Score lives **only in process memory**. Any restart (or crash) resets it to
`home=0, away=0`. No database, no file persistence, no schema/migration by design.

## Out of scope (per mission)

No auth, no rate limiting, no game physics, no automatic scoring, no deployment.
