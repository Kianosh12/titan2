// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { useMissionWorkspace } from "./useMissionWorkspace";
import type { MissionStreamEvent } from "./mission-workspace";

const T0 = "2026-11-28T04:00:00.000Z";

function snapshotBody(revision = 1) {
  return {
    object: "mission",
    mission_id: "m-1",
    objective: "یک API بساز",
    status: "running",
    revision,
    created_at: T0,
    updated_at: "2026-11-28T04:00:10.000Z",
    current_versions: { brief: 1, specification: 1, plan: 1 },
    runtime: {
      mission_id: "m-1",
      run_id: "r-1",
      lifecycle_status: "running",
      legacy_status: null,
      objective: "یک API بساز",
      degraded: false,
      degraded_reason: null,
      pause_reason: null,
      failure_reason: null,
      recovery: null,
      verification: null,
      progress: null,
      history: [{ from: "created", to: "running", reason: "plan validated", at: "2026-11-28T04:00:05.000Z" }],
      revision: 3,
      started_at: "2026-11-28T04:00:05.000Z",
      paused_at: null,
      finished_at: null,
      created_at: T0,
      updated_at: "2026-11-28T04:00:10.000Z",
    },
    brief: null,
    specification: null,
    plan: null,
    tasks: [
      {
        plan_version: 1,
        task_id: "t-1",
        agent_id: "backend",
        assigned_agent: "backend",
        status: "pending",
        attempts: 0,
        tools_used: [],
        content_chars: 0,
        execution_status: null,
        error: null,
        result: null,
        started_at: null,
        finished_at: null,
        updated_at: "2026-11-28T04:00:05.000Z",
        attempt_details: [],
      },
    ],
    evidence: [],
    counts: { tasks: 1, attempts: 0, evidence: 0, events: 1 },
  };
}

function eventPage(rows: unknown[]) {
  return { object: "list", mission_id: "m-1", data: rows, has_more: false, next_cursor: null };
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const storedRow = {
  id: 3,
  event_id: "ev-3",
  run_id: "r-1",
  seq: 3,
  type: "task_completed",
  task_id: "t-1",
  agent_id: "backend",
  plan_version: 1,
  timestamp: "2026-11-28T04:00:30.000Z",
  created_at: "2026-11-28T04:00:30.000Z",
  data: { agent_id: "backend" },
};

function stubApi(options: { snapshotStatus?: number } = {}) {
  const calls: string[] = [];
  const fetchSpy = vi.fn(async (url: string) => {
    calls.push(String(url));
    if (String(url).includes("/events")) return jsonResponse(eventPage([storedRow]));
    if (options.snapshotStatus && options.snapshotStatus !== 200) {
      return jsonResponse({ error: { message: "Invalid API key", type: "authentication_error" } }, options.snapshotStatus);
    }
    return jsonResponse(snapshotBody());
  });
  vi.stubGlobal("fetch", fetchSpy);
  return { calls, fetchSpy };
}

describe("useMissionWorkspace", () => {
  it("loads the real snapshot and the event log over the G1 routes", async () => {
    const { calls } = stubApi();
    const { result } = renderHook(() => useMissionWorkspace({ missionId: "m-1" }));

    await waitFor(() => expect(result.current.loading).toBe(false));
    await waitFor(() => expect(result.current.workspace.status).toBe("running"));

    expect(calls[0]).toContain("/v1/missions/m-1");
    expect(calls.some((url) => url.includes("/v1/missions/m-1/events"))).toBe(true);
    expect(result.current.workspace.tasks[0]).toMatchObject({ task_id: "t-1", status: "completed" });
    expect(result.current.workspace.events.map((e) => e.id)).toEqual([3]);
    expect(result.current.connected).toBe(true);
  });

  it("merges live stream events and re-syncs from the API after a drop", async () => {
    const { calls } = stubApi();
    let push: ((event: MissionStreamEvent) => void) | null = null;
    let fail: ((error: unknown) => void) | null = null;
    const subscribe = vi.fn((onEvent: (e: MissionStreamEvent) => void, onError: (e: unknown) => void) => {
      push = onEvent;
      fail = onError;
      return () => {};
    });

    const { result } = renderHook(() =>
      useMissionWorkspace({ missionId: "m-1", subscribe, reconnectDelayMs: 10 }),
    );
    await waitFor(() => expect(result.current.workspace.events).toHaveLength(1));

    act(() => {
      push!({ type: "task_started", event_id: "ev-4", run_id: "r-1", seq: 4, task_id: "t-1", timestamp: "2026-11-28T04:00:40.000Z", data: {} });
    });
    // Newer live event, so the earlier stored "completed" row cannot win.
    expect(result.current.workspace.tasks[0]!.status).toBe("running");
    expect(result.current.workspace.events).toHaveLength(2);

    const eventCallsBefore = calls.filter((url) => url.includes("/events")).length;
    act(() => fail!(new Error("stream closed")));
    expect(result.current.connected).toBe(false);

    await waitFor(() => expect(result.current.connected).toBe(true));
    expect(calls.filter((url) => url.includes("/events")).length).toBeGreaterThan(eventCallsBefore);
    // Same event ids: nothing duplicated, nothing lost.
    expect(result.current.workspace.events.map((e) => e.event_id)).toEqual(["ev-3", "ev-4"]);
  });

  it("surfaces the backend error body and keeps the workspace empty", async () => {
    stubApi({ snapshotStatus: 401 });
    const { result } = renderHook(() => useMissionWorkspace({ missionId: "m-1" }));
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.error?.message).toBe("Invalid API key");
    expect(result.current.workspace.mission_id).toBeNull();
    expect(result.current.workspace.tasks).toEqual([]);
  });

  it("refresh keeps live events that the API has not stored yet", async () => {
    stubApi();
    let push: ((event: MissionStreamEvent) => void) | null = null;
    const subscribe = (_onEvent: (e: MissionStreamEvent) => void) => {
      push = _onEvent;
      return () => {};
    };
    const { result } = renderHook(() => useMissionWorkspace({ missionId: "m-1", subscribe }));
    await waitFor(() => expect(result.current.workspace.events).toHaveLength(1));

    act(() => {
      push!({ type: "task_progress", event_id: "ev-live", run_id: "r-1", seq: 5, task_id: "t-1", timestamp: "2026-11-28T04:00:50.000Z", data: { percent: 40 } });
    });
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.workspace.events.map((e) => e.event_id)).toEqual(["ev-3", "ev-live"]);
  });
});
