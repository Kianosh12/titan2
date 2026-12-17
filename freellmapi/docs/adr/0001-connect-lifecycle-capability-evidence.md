# ADR 0001 — Storm Connect lifecycle and capability evidence (Phase 3A)

Status: accepted, 2026-12-03
Scope: `cloudflare/src/connect` (Coupler / `connector_engineer` foundations)

## Context

`connect_connections.status` had five persisted values (`pending | connected | expired | disabled | error`) with no transition guard, and `ConnectorCapability` was a static declaration (`id, description, access, args`). The Phase 3 brief needs operational states (discovering, auth_required, testing, degraded, recovering, ready) and a verification story that cannot be faked from documentation.

## Decision

1. **One persisted status.** `status` remains the only stored lifecycle value and `ConnectionStore.updateStatus` is the only writer, enforcing a transition table: failures and `disabled` are reachable from any state; `disabled` leaves only through `pending`; self-transitions are idempotent. Operational states are derived at read time from status + `connect_health_state`, never stored.
2. **Evidence, not claims.** Capabilities follow `discovered < documented < configured < tested < verified`, plus `unavailable`. Static declarations are capped at `documented` and the registry rejects `tested`/`verified` declared statically. `tested` requires a real gateway execution; `verified` additionally requires the output to match the declared `output_schema`; a provider 404 marks `unavailable`.
3. **Health as first-class evidence.** Every test/health/execute outcome writes `connect_health_state` (classified failure kind, retryability, consecutive failures). Only transient failures (`network`, `rate_limit`) are retried, capped at 3 attempts.
4. **Proactive expiry only from provider metadata.** A connector must opt in with `expiry_metadata: 'provider'`; otherwise expiry stays reactive (401/403).
5. **Additive schema.** `0006_connect_lifecycle_capabilities.sql` adds companion tables with `IF NOT EXISTS`; no existing table is altered (SQLite has no `ADD COLUMN IF NOT EXISTS`).

## Consequences

- Existing consumers keep the same five statuses; new fields on the capability contract are optional.
- A disabled connection returns 409 on a direct `connected` write instead of silently reconnecting; the declared path is enable → pending → validate.
- Capability badges cannot overstate: no verified badge without a schema-matching real call.
- Health and capability rows are per connection and removed with it; reads are owner-scoped.

## Alternatives considered

- **Persist an operational state column** — rejected: a second source of truth that drifts from `status`.
- **Trust OpenAPI/docs as verified** — rejected by the brief and by the false-claim risk.
- **Alter `connect_connections`** — rejected: SQLite cannot re-apply `ADD COLUMN` safely; companion tables are additive and idempotent.
