// @vitest-environment jsdom
/**
 * Services watchdog panel tests — global fetch is stubbed with payloads in the
 * real API shape, and assertions check only what the server data renders.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ServicesPanel } from "./ServicesPanel";
import type { WatchdogStatus } from "../api/watchdog";

const statusPayload: WatchdogStatus = {
  object: "watchdog",
  generated_at: "2026-11-30T20:00:00.000Z",
  interval_ms: 15000,
  workspace_root: "/tmp/freepi-workspace",
  host: "termux",
  services: [
    {
      name: "worker",
      label: "Worker",
      status: "ready",
      ok: true,
      detail: "http 200",
      restarts: 2,
      failures: 0,
      last_restart_at: "2026-11-30T19:00:00.000Z",
      last_error: null,
      next_attempt_at: null,
      checked_at: "2026-11-30T19:59:45.000Z",
    },
    {
      name: "cli",
      label: "FreePi CLI",
      status: "restarting",
      ok: false,
      detail: "starting",
      restarts: 4,
      failures: 1,
      last_restart_at: null,
      last_error: "probe timed out",
      next_attempt_at: "2026-11-30T20:00:10.000Z",
      checked_at: "2026-11-30T19:59:50.000Z",
    },
    {
      name: "bridge",
      label: "Bridge",
      status: "failed",
      ok: false,
      detail: "connection refused",
      restarts: 3,
      failures: 5,
      last_restart_at: "2026-11-30T18:30:00.000Z",
      last_error: "bridge not connected",
      next_attempt_at: null,
      checked_at: "2026-11-30T19:59:55.000Z",
    },
  ],
  log: [
    {
      ts: "2026-11-30T19:59:45.000Z",
      level: "info",
      service: "worker",
      event: "probe",
      message: "worker answered http 200",
    },
    {
      ts: "2026-11-30T19:55:00.000Z",
      level: "error",
      service: "bridge",
      event: "restart",
      message: "restarting bridge after failure",
    },
  ],
};

function ok(payload: unknown) {
  return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
}

function fail(message: string, status = 503, type = "configuration_error") {
  return new Response(JSON.stringify({ error: { message, type } }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function cardsList(): HTMLElement {
  const el = document.querySelector<HTMLElement>(".svc-cards");
  if (!el) throw new Error("services list not rendered");
  return el;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ServicesPanel", () => {
  it("renders the three services with Persian labels and status chips from the API response", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ok(statusPayload)));
    render(<ServicesPanel open onClose={() => {}} />);

    await screen.findByText("http 200");
    const cards = within(cardsList());
    expect(cards.getByText("ورکر")).toBeTruthy();
    expect(cards.getByText("FreePi CLI")).toBeTruthy();
    expect(cards.getByText("پل اتصال")).toBeTruthy();

    expect(cards.getByText("آماده")).toBeTruthy();
    expect(cards.getByText("در حال بازیابی")).toBeTruthy();
    expect(cards.getByText("ناموفق")).toBeTruthy();

    expect(cards.getByText("bridge not connected")).toBeTruthy();
    expect(screen.getByText(/restarting bridge after failure/)).toBeTruthy();
  });

  it("renders the empty-log state when the API returns no events", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ok({ ...statusPayload, log: [] })));
    render(<ServicesPanel open onClose={() => {}} />);

    expect(await screen.findByText("رویدادی ثبت نشده")).toBeTruthy();
  });

  it("shows the server error on 503 and refetches after «تلاش دوباره»", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls += 1;
        return calls === 1 ? fail("watchdog not reachable") : ok(statusPayload);
      }),
    );
    render(<ServicesPanel open onClose={() => {}} />);

    expect(await screen.findByText("watchdog not reachable")).toBeTruthy();
    fireEvent.click(screen.getByText("تلاش دوباره"));

    await screen.findByText("http 200");
    expect(within(cardsList()).getByText("ورکر")).toBeTruthy();
    expect(calls).toBeGreaterThanOrEqual(2);
  });
});
