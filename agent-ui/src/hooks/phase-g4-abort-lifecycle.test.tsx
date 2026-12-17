// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, act, cleanup, waitFor } from "@testing-library/react";
import { useMissionWorkspace } from "./useMissionWorkspace";

const T0 = "2026-11-28T04:00:00.000Z";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function snapshotBody(missionId: string) {
  return {
    object: "mission",
    mission_id: missionId,
    objective: "یک API بساز",
    status: "running",
    revision: 1,
    created_at: T0,
    updated_at: T0,
    current_versions: { brief: 1, specification: 1, plan: 1 },
    runtime: null,
    brief: null,
    specification: null,
    plan: null,
    tasks: [],
    evidence: [],
    counts: { tasks: 0, attempts: 0, evidence: 0, events: 0 },
  };
}

function eventPage(missionId: string) {
  return { object: "list", mission_id: missionId, data: [], has_more: false, next_cursor: null };
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

/**
 * Answers the two G1 read routes after a short delay, recording the signal each
 * request was made with so the test can see whether it was aborted.
 */
function stubSlowServer(delayMs = 40) {
  const calls: { url: string; signal: AbortSignal | null }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, signal: init?.signal ?? null });
      const missionId = decodeURIComponent(url.match(/\/v1\/missions\/([^/?]+)/)?.[1] ?? "");
      const body = url.includes("/events") ? eventPage(missionId) : snapshotBody(missionId);
      return new Promise<Response>((resolve) => setTimeout(() => resolve(jsonResponse(body)), delayMs));
    }),
  );
  return { calls, missionCalls: () => calls.filter((c) => c.url.includes("/v1/missions")) };
}

const tick = (ms = 20) => act(async () => {
  await new Promise((resolve) => setTimeout(resolve, ms));
});

describe("Phase G4 — in-flight request lifecycle", () => {
  it("aborts the previous mission's requests the moment the mission changes", async () => {
    const server = stubSlowServer();
    const { rerender } = renderHook(
      ({ id }: { id: string }) => useMissionWorkspace({ missionId: id, followStream: false }),
      { initialProps: { id: "m-1" } },
    );
    await waitFor(() => expect(server.missionCalls().length).toBeGreaterThan(0));
    const first = server.missionCalls()[0];
    expect(first.url).toContain("m-1");
    expect(first.signal?.aborted).toBe(false);

    rerender({ id: "m-2" });

    expect(first.signal?.aborted).toBe(true);
    await waitFor(() => expect(server.missionCalls().some((c) => c.url.includes("m-2"))).toBe(true));
    expect(server.missionCalls().find((c) => c.url.includes("m-2"))?.signal?.aborted).toBe(false);
  });

  it("aborts the in-flight request on a real unmount", async () => {
    const server = stubSlowServer(200);
    const { unmount } = renderHook(() => useMissionWorkspace({ missionId: "m-1", followStream: false }));
    await waitFor(() => expect(server.missionCalls().length).toBeGreaterThan(0));
    const pending = server.missionCalls()[0];
    expect(pending.signal?.aborted).toBe(false);

    unmount();
    await tick();

    expect(pending.signal?.aborted).toBe(true);
  });

  it("deletes nothing at unmount time and aborts one tick later (StrictMode-safe)", async () => {
    const server = stubSlowServer(200);
    const { unmount } = renderHook(() => useMissionWorkspace({ missionId: "m-1", followStream: false }));
    await waitFor(() => expect(server.missionCalls().length).toBeGreaterThan(0));
    const pending = server.missionCalls()[0];

    unmount();

    // A cleanup that cancelled synchronously would already be aborted here, and
    // React runs that same cleanup before re-running an effect in StrictMode.
    expect(pending.signal?.aborted).toBe(false);
    await tick();
    expect(pending.signal?.aborted).toBe(true);
  });
});
