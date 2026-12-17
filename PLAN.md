# PLAN: Promote FreePi to a CORE, FIRST-CLASS, ACTIVE provider

## Goal and users
FreePi becomes a first-class entry in the FreeLLMAPI provider catalog (backend + UI),
classified CORE / lifecycle ACTIVE, operational through its supported integration
(official free-pi CLI, interactive session on the user's machine). No unsupported
capability is presented as available: FreePi has no documented public model API, so no
HTTP endpoint, no stored API key, and no chat routing over HTTP for its models. The
integration is designed so an official model API can be connected later by adding one
endpoint mapping, with zero architectural change.

## Scope
- In: provider catalog metadata, `/v1/providers` + `/v1/providers/:id` API, honest
  capability reporting, orchestration selection path for FreePi models (with precise
  CLI-only error over HTTP), UI provider list alongside the primary providers,
  CLI-only model catalog with real ids from the official `/model` listing.
- Out: any proxy/adapter that hides the CLI nature of FreePi (ToS-violating),
  new UI features beyond the provider display, changes to existing providers.

## Architecture
- `cloudflare/src/providers.ts` — single source of truth: `PROVIDER_CATALOG`
  (classification, lifecycle, integration) next to the existing
  `PLATFORM_ENDPOINTS` (FreePi deliberately absent → no HTTP key/route possible).
- `cloudflare/src/providers/freepi.ts` — FreePi identity: real model ids from the
  official CLI `/model` listing, `integration: 'cli'`, capabilities declared per
  surface (http: false; cli: true), and a `FreepiApiTransport` seam so a future
  official API maps in via `endpointFor` + a catalog update only.
- `cloudflare/src/worker.ts` — `GET /v1/providers`, `GET /v1/providers/freepi`
  (service identity, account/usage sync status via CLI, capabilities).
- `agent-ui` — provider status section fed by `/v1/providers`; FreePi shown with
  CORE/ACTIVE badge and CLI integration note.

## Risks and assumptions
- Assumed: "ACTIVE" = enabled and operational through the CLI integration (per the
  user's own definition), not HTTP-callable.
- Risk: model list drifts; it is metadata with a source note, never routed over HTTP.

## Phase 1: Core provider registration and honest capability exposure
- [x] PROVIDER_CATALOG with FreePi = core/active/cli; all existing platforms preserved
- [x] /v1/providers and /v1/providers/freepi endpoints
- [x] Orchestration selection path: freepi models resolve to a precise CLI-only error
- [x] UI provider list showing FreePi alongside primary providers
- [x] Tests + typecheck green

Acceptance: /v1/providers lists FreePi among primary providers with classification
core, lifecycle active, integration cli; the UI shows it; requesting a FreePi model
through HTTP orchestration returns an explicit "CLI-only" error, not a fake answer.
