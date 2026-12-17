// @vitest-environment jsdom
/**
 * Phase 5 — inline connection request card.
 *
 * The card is one public component for every connector. These tests drive it
 * through the real client surface: the live status comes from the backend
 * (refresh-safe), a connected request resumes the parked run with its own id,
 * and a refusal resumes that same run so the agent is told, without a grant.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { ConnectionRequestCard, type ConnectionRequestCardData } from "./ConnectionRequestCard";
import type { ConnectionRequestView } from "../api/connections";

const request: ConnectionRequestCardData = {
  id: "crq_1",
  connector_id: "github",
  connector_label: "GitHub",
  agent_id: "backend_engineer",
  reason: "برای بررسی Pull Requestها به مخزن نیاز دارد",
  permissions: ["read"],
  status: "pending",
  resume_run_id: "run-42",
};

function view(overrides: Partial<ConnectionRequestView> = {}): ConnectionRequestView {
  return {
    object: "connection_request",
    id: "crq_1",
    connector_id: "github",
    connector_label: "GitHub",
    agent_id: "backend_engineer",
    run_id: "run-42",
    mission_id: "mission-1",
    task_id: "t1",
    reason: request.reason,
    permissions: ["read"],
    status: "pending",
    connection_id: null,
    requested_at: "2026-12-01T10:00:00Z",
    resolved_at: null,
    resolved_by: null,
    resume_run_id: "run-42",
    request_id: "crq_1",
    service: "github",
    provider: "GitHub",
    required_capabilities: ["read"],
    authorization: { method: "api_token", authorization_url: null, fields: ["token"] },
    created_at: "2026-12-01T10:00:00Z",
    ...overrides,
  };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export function discoveryPayload(overrides: Record<string, unknown> = {}) {
  const methods = [
    {
      id: "api_token",
      label: "API Token",
      description: "توکن دسترسی از پنل سرویس",
      implemented: true,
      runnable_now: true,
      requires_credential: true,
      requires_provider_setup: false,
      prerequisites: ["ساخت توکن"],
      credential_fields: ["token"],
      capabilities: ["read"],
      limitations: [],
      requires_user_action: true,
      security: "high" as const,
      score: 9,
      recommended: true,
      unavailable_reason: null,
    },
    {
      id: "oauth2",
      label: "OAuth 2.0",
      description: "مجوزدهی رسمی سرویس",
      implemented: false,
      runnable_now: false,
      requires_credential: true,
      requires_provider_setup: true,
      prerequisites: ["ثبت OAuth App"],
      credential_fields: ["access_token"],
      capabilities: ["read"],
      limitations: ["مسیر OAuth در این پروژه پیاده‌سازی نشده است."],
      requires_user_action: true,
      security: "high" as const,
      score: 0,
      recommended: false,
      unavailable_reason: "oauth_not_implemented",
    },
  ];
  return {
    object: "connection_discovery",
    intent: null,
    connector_id: "github",
    connector_label: "GitHub",
    needs_clarification: false,
    question: null,
    candidates: [],
    methods,
    recommended_method: "api_token",
    sources: ["connector_registry"],
    generated_at: "2026-12-04T00:00:00Z",
    request_id: "crq_1",
    status: "pending",
    ...overrides,
  };
}

/** Routes the card's two reads: the request status and its discovery. */
function routedFetch(statusView: () => Response = () => json(view())) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/discovery/select")) {
      return json({
        object: "connection_method_selection",
        request_id: "crq_1",
        connector_id: "github",
        connector_label: "GitHub",
        method: "api_token",
        implemented: true,
        runnable_now: true,
        credential_fields: ["token"],
        capabilities: ["read"],
        authorization: { method: "api_token", authorization_url: null, fields: ["token"] },
        selected_at: "2026-12-04T00:00:00Z",
      });
    }
    if (url.includes("/discovery")) return json(discoveryPayload());
    if (url.includes("/deny")) return json(view({ status: "denied", resolved_by: "owner-1" }));
    if (url.includes("/v1/connect/connectors")) {
      return json({
        object: "list",
        data: [
          {
            id: "github",
            label: "GitHub",
            description: "GitHub",
            auth: "api_token",
            capabilities: [{ id: "read", description: "read" }],
            supports: { refresh: true, health: true, revoke: true },
          },
        ],
      });
    }
    return statusView();
  });
}

describe("ConnectionRequestCard", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", routedFetch());
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("renders the service, the agent, the reason and the permissions", async () => {
    render(<ConnectionRequestCard request={request} onConnected={() => {}} onDenied={() => {}} />);
    expect(screen.getByText("GitHub")).toBeTruthy();
    expect(screen.getByText(/مهندس بک‌اند/)).toBeTruthy();
    expect(screen.getByText(request.reason)).toBeTruthy();
    expect(screen.getByText("read")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("انتخاب روش اتصال")).toBeTruthy());
  });

  it("restores a connected status from the backend after a refresh", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(view({ status: "connected", connection_id: "conn-9" }))));
    const onConnected = vi.fn();
    render(<ConnectionRequestCard request={request} onConnected={onConnected} onDenied={() => {}} />);
    await waitFor(() => expect(screen.getByText("متصل شد")).toBeTruthy());
    expect(screen.getByTestId("connection-request-card").className).toContain("crc-connected");
    // Mount alone never starts a run; the resume belongs to the click path.
    expect(onConnected).not.toHaveBeenCalled();
  });

  it("reports a denial with the same run id so the agent can be told", async () => {
    const onDenied = vi.fn();
    const onConnected = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/deny")) return json(view({ status: "denied", resolved_by: "owner-1" }));
        return json(view());
      }),
    );
    render(<ConnectionRequestCard request={request} onConnected={onConnected} onDenied={onDenied} />);
    fireEvent.click(screen.getByText("رد کردن"));
    await waitFor(() => expect(onDenied).toHaveBeenCalledTimes(1));
    // The refusal resumes the SAME run (never the connect path) and issues no grant.
    expect(onDenied.mock.calls[0][0]).toBe("run-42");
    expect(onConnected).not.toHaveBeenCalled();
    expect(screen.getByText("رد شد")).toBeTruthy();
  });

  it("shows the discovered methods with their real support status and never starts auth first", async () => {
    render(<ConnectionRequestCard request={request} onConnected={() => {}} onDenied={() => {}} />);
    expect(await screen.findByText("API Token")).toBeTruthy();
    expect(screen.getByText(/OAuth 2.0/)).toBeTruthy();
    expect(screen.getByText("آماده اجرا")).toBeTruthy();
    expect(screen.getByText("پشتیبانی نمی‌شود")).toBeTruthy();
    expect(screen.getByText(/مسیر OAuth در این پروژه پیاده‌سازی نشده است/)).toBeTruthy();
    // No auth UI before the user picks a method.
    expect(screen.queryByPlaceholderText(/token/i)).toBeNull();
    expect(screen.getByTestId("connection-request-card").getAttribute("data-state")).toBe("awaiting_method_selection");
  });

  it("selects the implemented method, records it and opens the secure input", async () => {
    const fetchMock = routedFetch();
    vi.stubGlobal("fetch", fetchMock);
    render(<ConnectionRequestCard request={request} onConnected={() => {}} onDenied={() => {}} />);
    await screen.findByText("API Token");
    fireEvent.click(screen.getAllByText("انتخاب این روش")[0]);
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/v1/connect/discovery/select"))).toBe(true),
    );
    await waitFor(() => expect(screen.getByTestId("connection-request-card").getAttribute("data-state")).toBe("connection_in_progress"));
    // The choice survives a reload of the same request.
    expect(window.localStorage.getItem("storm:connect:method:crq_1")).toBe("api_token");
    window.localStorage.clear();
  });

  it("refuses an unsupported method with its recorded limitation", async () => {
    render(<ConnectionRequestCard request={request} onConnected={() => {}} onDenied={() => {}} />);
    await screen.findByText("API Token");
    const oauthButton = screen.getAllByText("انتخاب این روش")[1] as HTMLButtonElement;
    expect(oauthButton.disabled).toBe(true);
    fireEvent.click(oauthButton);
    expect(screen.queryByText(/authorization_url/)).toBeNull();
  });

  it("derives the interactive state from the real status, never a fake success", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(view({ status: "expired" }))));
    render(<ConnectionRequestCard request={request} onConnected={() => {}} onDenied={() => {}} />);
    const card = screen.getByTestId("connection-request-card");
    await waitFor(() => expect(card.getAttribute("data-state")).toBe("connection_failed"));
    expect(card.className).not.toContain("crc-connected");
    expect(screen.getByText("اتصال ناموفق")).toBeTruthy();
  });
});
