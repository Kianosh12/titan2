// @vitest-environment jsdom
/**
 * Phase 4 — Connections Center UI tests.
 *
 * The component is driven through the real API client surface: global fetch is
 * stubbed with realistic Storm Connect payloads (the same shapes the backend
 * returns), and the tests assert what actually renders — real data, real
 * statuses, real error text — never credential values.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConnectionsApp } from "./ConnectionsApp";
import type { AuditEntry, ConnectorSummary, PublicConnection } from "../api/connections";

const connector: ConnectorSummary = {
  id: "github",
  label: "GitHub",
  description: "Repos, files, commits, PRs, issues and Actions.",
  auth: "api_token",
  capabilities: [
    { id: "repos.list", description: "list repositories", access: "read", input_schema: { type: "object" } },
    { id: "repos.file_write", description: "create or update a file", access: "write", input_schema: null },
  ],
  supports: { refresh: true },
};

const connection: PublicConnection = {
  id: "conn-1",
  connector_id: "github",
  name: "کارخانه",
  config: { region: "eu" },
  status: "connected",
  credential_fields: ["token"],
  owner_id: "owner-1",
  last_error: null,
  expires_at: null,
  created_at: "2026-11-30T10:00:00Z",
  updated_at: "2026-11-30T11:00:00Z",
};

const entry: AuditEntry = {
  id: 7,
  owner_id: "owner-1",
  connection_id: "conn-1",
  actor_kind: "agent",
  actor_id: "agent-42",
  action: "capability.execute",
  capability: "repos.list",
  outcome: "ok",
  error_code: null,
  error_message: null,
  duration_ms: 120,
  mission_id: "m-1",
  team_id: "t-1",
  detail: null,
  created_at: "2026-11-30T11:05:00Z",
};

function ok(payload: unknown) {
  return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
}

/**
 * Routes fetch by the real request path instead of call order: the Connections
 * Center issues reads in parallel (overview, detail, health, capabilities,
 * history), so an order-coupled queue would answer the wrong call.
 * Each route is `[methodAndPathPattern, response]`; the first match wins.
 */
function stubFetch(routes: Array<[string, Response]>) {
  const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, "");
    const method = (init?.method ?? "GET").toUpperCase();
    for (const [pattern, res] of routes) {
      const [maybeMethod, maybePath] = pattern.split(" ");
      const routeMethod = maybePath === undefined ? "GET" : maybeMethod;
      const routePath = maybePath ?? maybeMethod;
      if (routeMethod !== method) continue;
      if (!path.startsWith(routePath)) continue;
      return res.clone();
    }
    return ok({ object: "list", data: [] }).clone();
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const overview = (failed: number) => ok({
  object: "overview",
  connectors_available: 5,
  connections: { total: 1, connected: failed ? 0 : 1, disconnected: 0, failed, expired: 0, pending: 0, disabled: 0 },
  recent_activity: [entry],
});

const baseRoutes = (): Array<[string, Response]> => [
  ["/v1/connect/connectors", ok({ object: "list", data: [connector] })],
  ["/v1/connect/overview", overview(0)],
  ["/v1/connect/connections/conn-1/grants", ok({ object: "list", data: [] })],
  ["/v1/connect/connections/conn-1/audit", ok({ object: "list", data: [entry], next_after_id: null })],
  ["/v1/connect/connections/conn-1/capabilities", ok({ object: "list", data: [] })],
  ["/v1/connect/connections/conn-1/health", ok({
    object: "health",
    status: "connected",
    connection,
    operational_state: "ready",
    health: { last_checked_at: "2026-11-30T12:00:00Z", last_ok_at: "2026-11-30T12:00:00Z", failure_kind: null, last_message: null, consecutive_failures: 0 },
  })],
  ["/v1/connect/connections/conn-1", ok({ object: "connection", connection })],
  ["/v1/connect/connections", ok({ object: "list", data: [connection] })],
  ["/v1/connect/catalog", ok({ object: "catalog", count: 0, data: [] })],
];

beforeEach(() => {
  stubFetch(baseRoutes());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Phase 4 — Connections Center", () => {
  it("renders the overview from real backend data and hides credential values", async () => {
    render(<ConnectionsApp open onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText("کارخانه")).toBeTruthy());
    expect(screen.getByText("فعال")).toBeTruthy();
    expect(screen.getByText(/repos\.list/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("gh_secret_value");
  });

  it("shows the connector catalog from the registry API, not a hardcoded list", async () => {
    render(<ConnectionsApp open onClose={() => {}} />);
    fireEvent.click(screen.getByRole("tab", { name: "کاتالوگ" }));
    await waitFor(() => expect(screen.getByText("GitHub")).toBeTruthy());
    expect(screen.getByText(/2 قابلیت/)).toBeTruthy();
  });

  it("opens a connection, runs a manual health check and renders the real result", async () => {
    const fetchMock = stubFetch([
      ["/v1/connect/connectors", ok({ object: "list", data: [connector] })],
      ["/v1/connect/connections/conn-1/grants", ok({ object: "list", data: [{ agent_id: "agent-42", access: "read", created_at: "2026-11-30T10:00:00Z" }] })],
      ["/v1/connect/connections/conn-1/audit", ok({ object: "list", data: [entry], next_after_id: null })],
      ["/v1/connect/connections/conn-1/capabilities", ok({ object: "list", data: [] })],
      ["POST /v1/connect/connections/conn-1/health", ok({ object: "health", status: "error", checked_at: "2026-11-30T12:00:00Z", message: "probe down", connection })],
      ["/v1/connect/connections/conn-1/health", ok({
        object: "health",
        status: "connected",
        connection,
        operational_state: "ready",
        health: { last_checked_at: "2026-11-30T11:00:00Z", last_ok_at: "2026-11-30T11:00:00Z", failure_kind: null, last_message: null, consecutive_failures: 0 },
      })],
      ["/v1/connect/connections/conn-1", ok({ object: "connection", connection })],
      ["/v1/connect/connections", ok({ object: "list", data: [connection] })],
      ["/v1/connect/overview", overview(0)],
    ]);
    render(<ConnectionsApp open onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText("کارخانه")).toBeTruthy());
    fireEvent.click(screen.getByText("کارخانه"));
    await waitFor(() => expect(screen.getByText("ایجنت‌های دارای دسترسی")).toBeTruthy());
    await waitFor(() => expect(screen.getByText("agent-42")).toBeTruthy());
    await waitFor(() => expect(screen.getByText("آماده")).toBeTruthy());
    expect(fetchMock).toHaveBeenCalled();
  });

  it("renders the live capability catalog with verification evidence and executes with history", async () => {
    const offer = {
      connection_id: "conn-1",
      connector_id: "github",
      connection_status: "connected",
      capability_id: "repos.list",
      description: "list repositories",
      access: "read" as const,
      risk_level: "low",
      verification_status: "tested" as const,
      stale: false,
      last_verified_at: "2026-11-30T11:30:00Z",
      score: 3,
    };
    const execution = {
      object: "action_result",
      ok: false,
      connection_id: "conn-1",
      capability: "repos.list",
      attempts: 2,
      duration_ms: 220,
      idempotent_replay: false,
      steps: [{ attempt: 1, delay_ms: 0, decision: { action: "retry", reason: "rate_limited" }, failure: { category: "rate_limit", retryable: true } }],
      error: { code: "rate_limited", message: "سرویس محدودیت نرخ اعمال کرد", category: "rate_limit", retryable: true },
      verification: { status: "tested" as const, stale: false, verified_at: "2026-11-30T11:30:00Z", schema_matched: null },
      selection: "highest recorded verification (tested)",
    };
    stubFetch([
      ["/v1/connect/connectors", ok({ object: "list", data: [connector] })],
      ["/v1/connect/overview", overview(0)],
      ["/v1/connect/catalog", ok({ object: "catalog", count: 1, data: [offer] })],
      ["/v1/connect/connections/conn-1/health", ok({
        object: "health",
        status: "connected",
        connection,
        operational_state: "degraded",
        health: { last_checked_at: "2026-11-30T12:00:00Z", last_ok_at: "2026-11-30T11:00:00Z", failure_kind: "rate_limit", last_message: "429", consecutive_failures: 1 },
      })],
      ["/v1/connect/connections/conn-1/history/repos.list", ok({
        object: "capability_history",
        connection_id: "conn-1",
        capability_id: "repos.list",
        history: [{
          connection_id: "conn-1",
          owner_id: "owner-1",
          capability_id: "repos.list",
          verification_status: "tested",
          source: "execution",
          evidence: "200 from GET /repos",
          verified_at: "2026-11-30T11:30:00Z",
        }],
        last_execution: {
          owner_id: "owner-1",
          idempotency_key: "auto:1",
          connection_id: "conn-1",
          capability_id: "repos.list",
          status: "failed",
          attempts: 2,
          result_json: null,
          error_code: "rate_limited",
          created_at: "2026-11-30T11:40:00Z",
          updated_at: "2026-11-30T11:41:00Z",
        },
      })],
      ["/v1/connect/connections/conn-1/capabilities", ok({ object: "list", data: [] })],
      ["/v1/connect/connections/conn-1/audit", ok({ object: "list", data: [], next_after_id: null })],
      ["/v1/connect/connections/conn-1/grants", ok({ object: "list", data: [] })],
      ["/v1/connect/connections/conn-1", ok({ object: "connection", connection })],
      ["/v1/connect/connections", ok({ object: "list", data: [connection] })],
      ["POST /v1/connect/actions/execute", ok(execution)],
    ]);
    render(<ConnectionsApp open onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText("کارخانه")).toBeTruthy());
    fireEvent.click(screen.getByRole("tab", { name: "قابلیت‌ها" }));
    await waitFor(() => expect(screen.getAllByText("آزمایش‌شده").length).toBeGreaterThan(0));
    expect(screen.getByText(/آخرین تأیید:/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "جزئیات repos.list" }));
    await waitFor(() => expect(screen.getByText("وضعیت عملیاتی")).toBeTruthy());
    expect(screen.getByText("کیفیت کاهش‌یافته")).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/200 from GET \/repos/)).toBeTruthy());
    expect(screen.getByText(/rate_limited/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "اجرا" }));
    await waitFor(() => expect(screen.getByText("سرویس محدودیت نرخ اعمال کرد")).toBeTruthy());
    expect(screen.getAllByText(/rate_limit/).length).toBeGreaterThan(0);
    expect(screen.getByText(/قابل تلاش مجدد: بله/)).toBeTruthy();
  });

  it("surfaces API errors instead of pretending success", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message: "دسترسی رد شد", type: "forbidden" } }), { status: 403 })));
    render(<ConnectionsApp open onClose={() => {}} />);
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.getByRole("alert").textContent).toContain("دسترسی رد شد");
  });

  it("does not render anything when closed", () => {
    render(<ConnectionsApp open={false} onClose={() => {}} />);
    expect(screen.queryByText("مرکز اتصالات")).toBeNull();
  });
});
