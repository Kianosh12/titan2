// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, act, waitFor, cleanup } from "@testing-library/react";
import { useMissionWorkspace } from "./useMissionWorkspace";
import { useChatEngine } from "./useChatEngine";
import { missionStreamListenerCount, publishMissionStreamEvent } from "./mission-stream";
import type { MissionStreamEvent } from "./mission-workspace";

const T0 = "2026-11-28T04:00:00.000Z";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function snapshotBody(missionId = "m-live", status = "running") {
  return {
    object: "mission",
    mission_id: missionId,
    objective: "یک API بساز",
    status,
    revision: 1,
    created_at: T0,
    updated_at: "2026-11-28T04:00:10.000Z",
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

function eventRow(overrides: Record<string, unknown>) {
  return {
    id: 1,
    event_id: "ev-1",
    run_id: "r-1",
    seq: 1,
    type: "run_started",
    task_id: null,
    agent_id: null,
    plan_version: 1,
    timestamp: T0,
    created_at: T0,
    data: {},
    ...overrides,
  };
}

function eventPage(missionId: string, rows: unknown[]) {
  return { object: "list", mission_id: missionId, data: rows, has_more: false, next_cursor: null };
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

/** The real SSE body the Worker writes for POST /v1/team/run. */
function sseResponse(events: unknown[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const event of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const finalResult = {
  run_id: "r-1",
  status: "completed",
  plan: null,
  task_results: [],
  review: null,
  correction_cycles: 0,
  summary: "تمام شد",
  usage: { prompt_tokens: 1, completion_tokens: 1 },
  events: [],
  error: null,
};

/**
 * One fetch stub for both the mission read routes and the team-run SSE, so the
 * test exercises the real `runTeam` reader and the real `useChatEngine` path.
 */
function stubServer(options: { sse?: unknown[]; storedRows?: Record<string, unknown[]> } = {}) {
  const calls: { url: string; signal?: AbortSignal | null }[] = [];
  const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, signal: init?.signal ?? null });
    if (url.includes("/v1/team/run")) return sseResponse(options.sse ?? []);
    const eventsMatch = url.match(/\/v1\/missions\/([^/?]+)\/events/);
    if (eventsMatch) {
      const missionId = decodeURIComponent(eventsMatch[1]);
      return jsonResponse(eventPage(missionId, options.storedRows?.[missionId] ?? []));
    }
    const snapMatch = url.match(/\/v1\/missions\/([^/?]+)(?:\?|$)/);
    if (snapMatch) {
      const missionId = decodeURIComponent(snapMatch[1]);
      return jsonResponse(snapshotBody(missionId));
    }
    throw new Error(`unexpected request: ${url}`);
  });
  vi.stubGlobal("fetch", fetchSpy);
  return {
    calls,
    fetchSpy,
    missionCalls: () => calls.filter((c) => c.url.includes("/v1/missions")),
    runCalls: () => calls.filter((c) => c.url.includes("/v1/team/run")),
  };
}

describe("useMissionWorkspace on the real team-run SSE", () => {
  it("adopts the mission_id carried by the real SSE and merges its events", async () => {
    const server = stubServer({
      sse: [
        { type: "run_started", run_id: "r-1", seq: 1, event_id: "e-1", data: {} },
        { type: "mission_started", run_id: "r-1", seq: 2, event_id: "e-2", data: { mission_id: "m-live", objective: "یک API بساز" } },
        { type: "task_completed", run_id: "r-1", seq: 3, event_id: "e-3", task_id: "t-1", data: { mission_id: "m-live", task_id: "t-1" } },
        { type: "run_final", run_id: "r-1", seq: 4, event_id: "e-4", data: finalResult },
      ],
      storedRows: { "m-live": [eventRow({ id: 1, event_id: "e-1", type: "run_started" })] },
    });

    const { result } = renderHook(() => ({
      chat: useChatEngine(),
      workspace: useMissionWorkspace({ missionId: null }),
    }));

    act(() => result.current.chat.send("یک API بساز", true, "m-1"));

    await waitFor(() => expect(result.current.workspace.missionId).toBe("m-live"));
    await waitFor(() => expect(result.current.workspace.workspace.events.length).toBeGreaterThanOrEqual(3));

    const ids = result.current.workspace.workspace.events.map((e) => e.event_id);
    expect(ids).toContain("e-2");
    expect(ids).toContain("e-3");
    // exactly one stream: the hook never opens its own team-run connection
    expect(server.runCalls()).toHaveLength(1);
    // and the snapshot really came from the mission read routes
    expect(server.missionCalls().some((c) => c.url.includes("/v1/missions/m-live"))).toBe(true);
    expect(result.current.workspace.workspace.objective).toBe("یک API بساز");
  });

  it("keeps two missions apart: another mission's events never touch this workspace", async () => {
    const server = stubServer({
      storedRows: { "m-1": [eventRow({ id: 1, event_id: "ev-1" })] },
    });
    let push: ((event: MissionStreamEvent) => void) | null = null;
    const subscribe = vi.fn((onEvent: (event: MissionStreamEvent) => void) => {
      push = onEvent;
      return () => {};
    });

    const { result } = renderHook(() => useMissionWorkspace({ missionId: "m-1", subscribe }));
    await waitFor(() => expect(result.current.workspace.events).toHaveLength(1));

    act(() => {
      push!({ type: "task_completed", event_id: "other", run_id: "r-other", seq: 1, task_id: null, data: { mission_id: "m-2" } });
    });
    expect(result.current.workspace.events.map((e) => e.event_id)).toEqual(["ev-1"]);

    act(() => {
      push!({ type: "task_completed", event_id: "mine", run_id: "r-1", seq: 2, task_id: null, data: { mission_id: "m-1" } });
    });
    expect(result.current.workspace.events.map((e) => e.event_id)).toEqual(["ev-1", "mine"]);
    // events without mission_id from a run bound to m-2 are not credited to m-1 either
    act(() => {
      push!({ type: "task_completed", event_id: "nameless-other", run_id: "r-other", seq: 3, task_id: null, data: {} });
    });
    expect(result.current.workspace.events.map((e) => e.event_id)).toEqual(["ev-1", "mine"]);
    expect(server.missionCalls().every((c) => c.url.includes("/missions/m-1"))).toBe(true);
  });

  it("merges a resumed run whose seq restarts, without duplicating or reordering", async () => {
    stubServer({ storedRows: { "m-1": [] } });
    let push: ((event: MissionStreamEvent) => void) | null = null;
    const subscribe = vi.fn((onEvent: (event: MissionStreamEvent) => void) => {
      push = onEvent;
      return () => {};
    });
    const { result } = renderHook(() => useMissionWorkspace({ missionId: "m-1", subscribe }));
    await waitFor(() => expect(result.current.loading).toBe(false));

    act(() => {
      push!({ type: "mission_started", event_id: "a-1", run_id: "r-1", seq: 1, task_id: null, timestamp: "2026-11-28T04:00:01.000Z", data: { mission_id: "m-1" } });
      push!({ type: "task_completed", event_id: "a-2", run_id: "r-1", seq: 2, task_id: "t-1", timestamp: "2026-11-28T04:00:02.000Z", data: { mission_id: "m-1" } });
    });
    act(() => {
      // resumed run: same mission, a new run_id and seq starting again at 1
      push!({ type: "mission_started", event_id: "b-1", run_id: "r-2", seq: 1, task_id: null, timestamp: "2026-11-28T04:00:03.000Z", data: { mission_id: "m-1" } });
      push!({ type: "task_completed", event_id: "b-2", run_id: "r-2", seq: 2, task_id: "t-2", timestamp: "2026-11-28T04:00:04.000Z", data: { mission_id: "m-1" } });
    });

    const ids = result.current.workspace.events.map((e) => e.event_id);
    expect(ids).toEqual(["a-1", "a-2", "b-1", "b-2"]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("backfills from the API when the run ends, keeping live events already merged", async () => {
    const server = stubServer({ storedRows: { "m-1": [eventRow({ id: 1, event_id: "ev-1" })] } });
    let push: ((event: MissionStreamEvent) => void) | null = null;
    let end: ((info: { run_id: string | null; reason: "finished" | "cancelled" | "dropped" }) => void) | null = null;
    const subscribe = vi.fn((onEvent: (event: MissionStreamEvent) => void, _onError: (e: unknown) => void, onEnd?: typeof end) => {
      push = onEvent;
      end = onEnd ?? null;
      return () => {};
    });

    const { result } = renderHook(() => useMissionWorkspace({ missionId: "m-1", subscribe }));
    await waitFor(() => expect(result.current.workspace.events).toHaveLength(1));

    act(() => {
      push!({ type: "task_progress", event_id: "ev-live", run_id: "r-9", seq: 1, task_id: "t-1", timestamp: "2026-11-28T04:00:50.000Z", data: { mission_id: "m-1", percent: 40 } });
    });
    const before = server.missionCalls().length;

    act(() => end!({ run_id: "r-9", reason: "finished" }));

    await waitFor(() => expect(server.missionCalls().length).toBeGreaterThan(before));
    await waitFor(() => expect(result.current.connected).toBe(true));
    // stored row + the live event, each once
    expect(result.current.workspace.events.map((e) => e.event_id).sort()).toEqual(["ev-1", "ev-live"]);
  });

  it("never merges the same event twice", async () => {
    stubServer({ storedRows: { "m-1": [] } });
    let push: ((event: MissionStreamEvent) => void) | null = null;
    const subscribe = vi.fn((onEvent: (event: MissionStreamEvent) => void) => {
      push = onEvent;
      return () => {};
    });
    const { result } = renderHook(() => useMissionWorkspace({ missionId: "m-1", subscribe }));
    await waitFor(() => expect(result.current.loading).toBe(false));

    const event: MissionStreamEvent = {
      type: "task_completed",
      event_id: "dup-1",
      run_id: "r-1",
      seq: 1,
      task_id: "t-1",
      timestamp: "2026-11-28T04:00:05.000Z",
      data: { mission_id: "m-1" },
    };
    act(() => {
      push!(event);
      push!({ ...event });
    });

    expect(result.current.workspace.events.map((e) => e.event_id)).toEqual(["dup-1"]);
  });

  it("cancels the old mission's requests, clears state and detaches on unmount", async () => {
    const server = stubServer({});
    const { result, rerender, unmount } = renderHook(
      ({ missionId }: { missionId: string }) => useMissionWorkspace({ missionId }),
      { initialProps: { missionId: "m-1" } },
    );
    await waitFor(() => expect(result.current.workspace.mission_id).toBe("m-1"));

    rerender({ missionId: "m-2" });
    await waitFor(() => expect(result.current.workspace.mission_id).toBe("m-2"));

    const abortedForFirst = server
      .missionCalls()
      .filter((c) => c.url.includes("/missions/m-1"))
      .some((c) => c.signal?.aborted === true);
    expect(abortedForFirst).toBe(true);

    const listenersBefore = missionStreamListenerCount();
    const callsBefore = server.calls.length;
    unmount();
    expect(missionStreamListenerCount()).toBe(listenersBefore - 1);
    await new Promise((r) => setTimeout(r, 20));
    expect(server.calls.length).toBe(callsBefore);
  });

  it("treats a cancelled run as an end: one backfill, no leaked listener", async () => {
    const calls: string[] = [];
    let stopStream: (() => void) | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push(url);
        if (url.includes("/v1/team/run")) {
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              const encoder = new TextEncoder();
              const push = (event: unknown) =>
                controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
              push({ type: "mission_started", run_id: "r-1", seq: 1, event_id: "c-1", data: { mission_id: "m-1" } });
              stopStream = () => controller.error(new DOMException("aborted", "AbortError"));
              init?.signal?.addEventListener("abort", () => stopStream?.());
            },
          });
          return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
        }
        if (url.includes("/events")) return jsonResponse(eventPage("m-1", []));
        if (url.includes("/v1/missions/m-1")) return jsonResponse(snapshotBody("m-1"));
        throw new Error(`unexpected request: ${url}`);
      }),
    );

    const { result, unmount } = renderHook(() => ({
      chat: useChatEngine(),
      workspace: useMissionWorkspace({ missionId: null }),
    }));
    act(() => result.current.chat.send("یک API بساز", true, "m-1"));
    await waitFor(() => expect(result.current.workspace.missionId).toBe("m-1"));

    const before = calls.filter((u) => u.includes("/v1/missions")).length;
    act(() => result.current.chat.stop());

    await waitFor(() => expect(calls.filter((u) => u.includes("/v1/missions")).length).toBeGreaterThan(before));
    expect(result.current.workspace.workspace.mission_id).toBe("m-1");

    const listeners = missionStreamListenerCount();
    unmount();
    expect(missionStreamListenerCount()).toBe(listeners - 1);
  });

  it("stays empty for a normal chat and for a legacy run without mission_id", async () => {
    const server = stubServer({});
    const { result } = renderHook(() => ({
      chat: useChatEngine(),
      workspace: useMissionWorkspace({ missionId: null }),
    }));

    // A legacy (mission:false) run reaches the same tap but names no mission.
    act(() => {
      publishMissionStreamEvent({ type: "run_started", run_id: "r-legacy", seq: 1, event_id: "l-1", data: {} });
      publishMissionStreamEvent({ type: "task_assigned", run_id: "r-legacy", seq: 2, event_id: "l-2", data: { task_id: "t-1" } });
      publishMissionStreamEvent({ type: "run_final", run_id: "r-legacy", seq: 3, event_id: "l-3", data: finalResult });
    });

    expect(result.current.workspace.missionId).toBeNull();
    expect(result.current.workspace.workspace.events).toEqual([]);
    expect(server.missionCalls()).toHaveLength(0);
    expect(result.current.chat.running).toBe(false);
  });
});
