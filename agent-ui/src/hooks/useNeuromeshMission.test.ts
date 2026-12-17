// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACTIVE_MISSION_KEY, useNeuromeshMission } from "./useNeuromeshMission";

const baseMission = {
  object: "neuromesh.mission",
  id: "msn_1",
  status: "queued",
  mode: "pro",
  objective: "build the thing",
  model_route: "freepi:particle",
  domains: [],
  plan: null,
  brief: null,
  execution: { mode: "pro", configuration: { policy: "manual" }, resolution: { roles: {} } },
  pause_requested: false,
  cancellation_requested: false,
  error: null,
  created_at: "2026-12-07T00:00:00Z",
  updated_at: "2026-12-07T00:00:00Z",
  finished_at: null,
  links: {},
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function sse(events: { seq: number; kind: string }[]): Response {
  const encoder = new TextEncoder();
  const text =
    'retry: 1000\n\n' +
    events.map((event) => `id: ${event.seq}\nevent: ${event.kind}\ndata: ${JSON.stringify({ ...event, mission_id: "msn_1", payload: {}, created_at: "2026-12-07T00:00:01Z" })}\n\n`).join("");
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(text));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

interface Call {
  path: string;
  search: string;
  method: string;
}

interface HostOptions {
  /** The status the row reports once the stream has closed; null = the mission keeps running. */
  finishedStatus?: string | null;
  storedEvents?: unknown[];
  /** Reply of the control route: `cancelled` acknowledges at once, `running` needs polling, `error` fails. */
  cancelReply?: "cancelled" | "running" | "error";
  /** Snapshot reads after a `running` control reply before the row reports cancelled. */
  cancelSettlesAfter?: number;
  /** Every snapshot after the control call keeps reporting `running` (a stale row). */
  staleAfterCancel?: boolean;
  /** Delay the create reply so a stop can be pressed while the id is unknown. */
  createDelay?: number;
  /** Keep the SSE stream open until the test closes it. */
  holdStream?: boolean;
}

/**
 * A host that behaves like the Worker: a running mission stays `running` until
 * its execution loop observes the cancel flag, and only a finished mission
 * answers `cancelled`. Nothing here settles a mission the hook merely stops
 * reading.
 */
function stubHost(options: HostOptions = {}) {
  const calls: Call[] = [];
  let streamEnded = false;
  let cancelSeen = false;
  let pollsAfterCancel = 0;
  let streamCount = 0;
  const openStreams: ReadableStreamDefaultController<Uint8Array>[] = [];

  const finishStatus = options.finishedStatus === undefined ? "completed" : options.finishedStatus;

  const statusNow = (): string => {
    if (cancelSeen && options.cancelReply !== "error") {
      if (options.cancelReply === "cancelled") return "cancelled";
      if (options.staleAfterCancel) return "running";
      return pollsAfterCancel > (options.cancelSettlesAfter ?? 1) ? "cancelled" : "running";
    }
    if (finishStatus === null) return "running";
    return streamEnded ? finishStatus : "running";
  };

  const row = () => {
    const status = statusNow();
    return {
      ...baseMission,
      status,
      cancellation_requested: cancelSeen && status !== "cancelled",
      finished_at: status === "completed" || status === "failed" || status === "cancelled" ? "2026-12-07T00:00:05Z" : null,
    };
  };

  const fetchMock = vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, "http://local");
    const method = (init.method ?? "GET").toUpperCase();
    calls.push({ path: url.pathname, search: url.search, method });

    if (url.pathname === "/v1/neuromesh/catalog") {
      return json({
        object: "neuromesh.catalog",
        modes: [{ mode: "pro", endpoint: "/v1/neuromesh/missions" }],
        roles: ["central_brain", "specialist", "verifier"],
        analysis_levels: [{ level: "LOW", token_budget: 512, verification_samples: 0 }],
        routes: ["freepi:particle"],
        providers: [],
      });
    }
    if (url.pathname === "/v1/neuromesh/missions" && method === "POST") {
      if (options.createDelay) await new Promise((resolve) => setTimeout(resolve, options.createDelay));
      return json({ mission: baseMission }, 202);
    }
    if (url.pathname === "/v1/neuromesh/missions/msn_1/control" && method === "POST") {
      calls.push({ path: url.pathname, search: url.search, method: "CONTROL" });
      const body = JSON.parse(String(init.body)) as { action?: string };
      if (body.action !== "cancel") return json({ error: { code: "invalid_action", message: "no" } }, 400);
      if (options.cancelReply === "error") return json({ error: { code: "bridge_offline", message: "bridge down" } }, 503);
      cancelSeen = true;
      return json({ mission: row() });
    }
    if (url.pathname === "/v1/neuromesh/missions/msn_1") {
      if (cancelSeen) pollsAfterCancel += 1;
      return json({ mission: row() });
    }
    if (url.pathname === "/v1/neuromesh/missions/msn_1/result") {
      return json({ mission: row(), result: { summary: "result of the mission" } });
    }
    if (url.pathname === "/v1/neuromesh/missions/msn_1/events") {
      return json({ data: options.storedEvents ?? [] });
    }
    if (url.pathname === "/v1/neuromesh/missions/msn_1/hierarchy") {
      return json({ mission: row(), stages: [], teams: [] });
    }
    if (url.pathname.endsWith("/stream")) {
      streamCount += 1;
      if (options.holdStream) {
        const encoder = new TextEncoder();
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            openStreams.push(controller);
            controller.enqueue(encoder.encode('retry: 1000\n\nid: 1\nevent: mission_created\ndata: {"seq":1,"kind":"mission_created","mission_id":"msn_1","payload":{},"created_at":"2026-12-07T00:00:01Z"}\n\n'));
            controller.enqueue(encoder.encode('id: 2\nevent: plan.committed\ndata: {"seq":2,"kind":"plan.committed","mission_id":"msn_1","payload":{},"created_at":"2026-12-07T00:00:02Z"}\n\n'));
          },
        });
        return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      streamEnded = true;
      return sse([
        { seq: 1, kind: "mission_created" },
        { seq: 2, kind: "task.started" },
      ]);
    }
    return json({ error: { code: "not_found", message: url.pathname } }, 404);
  });

  vi.stubGlobal("fetch", fetchMock);

  return {
    calls,
    fetchMock,
    streamCount: () => streamCount,
    closeStream: () => {
      streamEnded = true;
      for (const controller of openStreams.splice(0)) {
        try {
          controller.close();
        } catch {
          // already closed
        }
      }
    },
  };
}

function controlCalls(calls: Call[]): Call[] {
  return calls.filter((call) => call.method === "CONTROL");
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("useNeuromeshMission", () => {
  it("creates a real mission, appends stored events and settles on the host's status", async () => {
    const calls: Call[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init: RequestInit = {}) => {
        const url = new URL(input, "http://local");
        calls.push({ path: url.pathname, search: url.search, method: (init.method ?? "GET").toUpperCase() });
        if (url.pathname === "/v1/neuromesh/catalog") {
          return json({ object: "neuromesh.catalog", modes: [], roles: [], analysis_levels: [], routes: [], providers: [] });
        }
        if (url.pathname === "/v1/neuromesh/missions" && (init.method ?? "GET") === "POST") {
          return json({ mission: baseMission }, 202);
        }
        if (url.pathname === "/v1/neuromesh/missions/msn_1") return json({ mission: { ...baseMission, status: "completed" } });
        if (url.pathname === "/v1/neuromesh/missions/msn_1/events") return json({ data: [] });
        if (url.pathname === "/v1/neuromesh/missions/msn_1/hierarchy") return json({ stages: [] });
        if (url.pathname === "/v1/neuromesh/missions/msn_1/result") return json({ mission: { ...baseMission, status: "completed" }, result: null });
        return sse([
          { seq: 1, kind: "mission_created" },
          { seq: 2, kind: "task.started" },
        ]);
      }),
    );
    const { result } = renderHook(() => useNeuromeshMission());

    await act(async () => {
      await result.current.start({ objective: "build the thing" });
    });

    await waitFor(() => expect(result.current.mission?.status).toBe("completed"));
    expect(result.current.events.map((event) => event.seq)).toEqual([1, 2]);
    expect(localStorage.getItem(ACTIVE_MISSION_KEY)).toBe("msn_1");
    expect(calls.some((call) => call.method === "POST" && call.path === "/v1/neuromesh/missions")).toBe(true);
  });

  it("never fabricates an error as success: a failed create leaves no mission", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = new URL(input, "http://local");
        if (url.pathname === "/v1/neuromesh/missions") {
          return json({ error: { code: "provider_unavailable", message: "bridge down" } }, 503);
        }
        return json({ object: "neuromesh.catalog", modes: [], roles: [], analysis_levels: [], routes: [], providers: [] });
      }),
    );
    const { result } = renderHook(() => useNeuromeshMission());

    await act(async () => {
      await result.current.start({ objective: "x" });
    });

    expect(result.current.mission).toBeNull();
    expect(result.current.connection).toBe("error");
    expect(result.current.error).toContain("provider_unavailable");
    expect(localStorage.getItem(ACTIVE_MISSION_KEY)).toBeNull();
  });

  it("attaches to the stored mission after reload and replays from the last stored seq", async () => {
    localStorage.setItem(ACTIVE_MISSION_KEY, "msn_1");
    const calls = stubHost({
      finishedStatus: "running",
      storedEvents: [
        { mission_id: "msn_1", seq: 5, kind: "mission_snapshot", payload: {}, created_at: "2026-12-07T00:00:00Z" },
      ],
    }).calls;

    const { result, unmount } = renderHook(() => useNeuromeshMission());

    await waitFor(() => expect(result.current.mission?.id).toBe("msn_1"));
    await waitFor(() => expect(result.current.events.some((event) => event.seq === 5)).toBe(true));
    await waitFor(() => expect(calls.some((call) => call.path.endsWith("/stream"))).toBe(true));
    const streamCall = calls.find((call) => call.path.endsWith("/stream"));
    expect(streamCall?.search).toContain("after=5");
    unmount();
  });

  it("a stream that closes while the mission is active reconnects instead of settling", async () => {
    const host = stubHost({ finishedStatus: null });
    const { result, unmount } = renderHook(() => useNeuromeshMission());

    await act(async () => {
      await result.current.start({ objective: "build the thing" });
    });

    await waitFor(() => expect(result.current.mission?.status).toBe("running"));
    await waitFor(() => expect(result.current.connection).toBe("reconnecting"), { timeout: 3_000 });

    // The closed reader is not evidence of completion: the mission is still
    // active and the hook is re-establishing the stream.
    expect(result.current.mission?.status).toBe("running");
    expect(result.current.stopState).toBe("idle");
    await waitFor(() => expect(host.streamCount()).toBeGreaterThan(1));
    unmount();
  });

  it("reconnect attempts are bounded: an endpoint that keeps closing ends in an error", async () => {
    stubHost({ finishedStatus: null });
    const { result, unmount } = renderHook(() => useNeuromeshMission());

    await act(async () => {
      await result.current.start({ objective: "build the thing" });
    });

    await waitFor(() => expect(result.current.connection).toBe("error"), { timeout: 15_000 });
    expect(result.current.error).toContain("reconnecting stopped");
    expect(result.current.mission?.status).toBe("running");
    unmount();
  }, 20_000);

  it("Stop posts one cancellation for the active mission id and restores Send on the terminal row", async () => {
    const host = stubHost({ finishedStatus: "running", cancelReply: "cancelled" });
    const { result } = renderHook(() => useNeuromeshMission());

    await act(async () => {
      await result.current.start({ objective: "build the thing" });
    });
    await waitFor(() => expect(result.current.mission?.status).toBe("running"));

    await act(async () => {
      await result.current.cancel();
    });

    const controls = controlCalls(host.calls);
    expect(controls.length).toBe(1);
    expect(controls[0].path).toBe("/v1/neuromesh/missions/msn_1/control");
    expect(result.current.mission?.status).toBe("cancelled");
    expect(result.current.stopState).toBe("idle");

    // A second press after the terminal row is a no-op, and cancellation never
    // created a new mission from the composer text.
    await act(async () => {
      await result.current.cancel();
    });
    expect(controlCalls(host.calls).length).toBe(1);
    expect(host.calls.filter((call) => call.method === "POST" && call.path === "/v1/neuromesh/missions").length).toBe(1);
  });

  it("stays in stopping while the host still reports running, and resolves on the bounded poll", async () => {
    const host = stubHost({ finishedStatus: "running", cancelReply: "running", cancelSettlesAfter: 1 });
    const { result } = renderHook(() => useNeuromeshMission());

    await act(async () => {
      await result.current.start({ objective: "build the thing" });
    });
    await waitFor(() => expect(result.current.mission?.status).toBe("running"));

    await act(async () => {
      await result.current.cancel();
    });

    expect(controlCalls(host.calls).length).toBe(1);
    // Not falsely stopped: the host row still says running.
    expect(result.current.mission?.status).toBe("running");
    expect(result.current.stopState).toBe("requested");

    // A duplicate Stop while the first one is unacknowledged sends nothing.
    await act(async () => {
      await result.current.cancel();
    });
    expect(controlCalls(host.calls).length).toBe(1);

    await waitFor(() => expect(result.current.mission?.status).toBe("cancelled"), { timeout: 5_000 });
    expect(result.current.stopState).toBe("idle");
  });

  it("a failed cancellation is surfaced, retryable, and never marks the mission cancelled", async () => {
    const host = stubHost({ finishedStatus: "running", cancelReply: "error" });
    const { result } = renderHook(() => useNeuromeshMission());

    await act(async () => {
      await result.current.start({ objective: "build the thing" });
    });
    await waitFor(() => expect(result.current.mission?.status).toBe("running"));

    await act(async () => {
      await result.current.cancel();
    });

    expect(controlCalls(host.calls).length).toBe(1);
    expect(result.current.stopState).toBe("failed");
    expect(result.current.error).toContain("bridge_offline");
    expect(result.current.mission?.status).toBe("running");

    // Failed is retryable: the button stays a Stop, so another press re-sends.
    await act(async () => {
      await result.current.cancel();
    });
    expect(controlCalls(host.calls).length).toBe(2);
  });

  it("a late running row cannot revive a cancelled mission or restart the stream", async () => {
    const host = stubHost({
      finishedStatus: "running",
      cancelReply: "cancelled",
      staleAfterCancel: true,
      holdStream: true,
    });
    const { result } = renderHook(() => useNeuromeshMission());

    await act(async () => {
      await result.current.start({ objective: "build the thing" });
    });
    await waitFor(() => expect(result.current.mission?.status).toBe("running"));

    await act(async () => {
      await result.current.cancel();
    });
    expect(result.current.mission?.status).toBe("cancelled");
    expect(result.current.stopState).toBe("idle");

    const streamsBefore = host.streamCount();
    // The held stream closes late and the next read is a stale running row.
    host.closeStream();
    await waitFor(() => expect(result.current.connection).toBe("idle"), { timeout: 5_000 });
    expect(result.current.mission?.status).toBe("cancelled");
    expect(host.streamCount()).toBe(streamsBefore);
  });

  it("a Stop pressed while the mission is still being created stops the new mission", async () => {
    const host = stubHost({ createDelay: 150, finishedStatus: "running", cancelReply: "cancelled" });
    const { result } = renderHook(() => useNeuromeshMission());

    let starting: Promise<void> | null = null;
    await act(async () => {
      starting = result.current.start({ objective: "build the thing" });
    });
    expect(result.current.busy).toBe(true);

    // The composer is already a Stop button but there is no id yet: the click
    // must not be dropped.
    await act(async () => {
      await result.current.cancel();
    });
    expect(result.current.stopState).toBe("requested");

    await act(async () => {
      await starting;
    });

    await waitFor(() => expect(controlCalls(host.calls).length).toBe(1));
    await waitFor(() => expect(result.current.mission?.status).toBe("cancelled"));
    expect(result.current.stopState).toBe("idle");
  });

  it("stops polling once the terminal row is observed", async () => {
    const host = stubHost({ finishedStatus: "running", cancelReply: "running", cancelSettlesAfter: 1 });
    const { result } = renderHook(() => useNeuromeshMission());

    await act(async () => {
      await result.current.start({ objective: "build the thing" });
    });
    await waitFor(() => expect(result.current.mission?.status).toBe("running"));
    await act(async () => {
      await result.current.cancel();
    });
    await waitFor(() => expect(result.current.mission?.status).toBe("cancelled"), { timeout: 5_000 });
    await waitFor(() => expect(result.current.connection).toBe("idle"), { timeout: 5_000 });

    // Let any in-flight stream iteration finish, then prove nothing polls again.
    await new Promise((resolve) => setTimeout(resolve, 600));
    const readsAtTerminal = host.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(host.calls.length).toBe(readsAtTerminal);
    expect(result.current.connection).toBe("idle");
  });

  it("a mission the host no longer knows stops with the 404 that names the stream, not a retry loop", async () => {
    let streamCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init: RequestInit = {}) => {
        const url = new URL(input, "http://local");
        if (url.pathname === "/v1/neuromesh/catalog") {
          return json({ object: "neuromesh.catalog", modes: [], roles: [], analysis_levels: [], routes: [], providers: [] });
        }
        if (url.pathname === "/v1/neuromesh/missions" && (init.method ?? "GET") === "POST") {
          return json({ mission: { ...baseMission, status: "queued" } }, 202);
        }
        if (url.pathname === "/v1/neuromesh/missions/msn_1") {
          // The mission answers while the run opens, then vanishes from the host.
          if (streamCount === 0) return json({ mission: { ...baseMission, status: "running" } });
          return json({ error: { code: "not_found", message: "unknown mission 'msn_1'" } }, 404);
        }
        if (url.pathname === "/v1/neuromesh/missions/msn_1/events") return json({ data: [] });
        if (url.pathname === "/v1/neuromesh/missions/msn_1/hierarchy") return json({ stages: [] });
        if (url.pathname.endsWith("/stream")) {
          streamCount += 1;
          return new Response("not found", { status: 404 });
        }
        return json({ error: { code: "not_found", message: url.pathname } }, 404);
      }),
    );
    const { result } = renderHook(() => useNeuromeshMission());

    await act(async () => {
      await result.current.start({ objective: "build the thing" });
    });

    await waitFor(() => expect(result.current.error).toContain("mission not found"), { timeout: 5_000 });
    // The message names the endpoint that answered 404, and the run is not retried.
    expect(result.current.error).toContain("/v1/neuromesh/missions/msn_1/stream");
    expect(streamCount).toBe(1);
  });

  it("keeps the run live from stored events when the host will not carry the stream", async () => {
    let streamCount = 0;
    let reads = 0;
    const events = [
      {
        mission_id: "msn_1",
        seq: 1,
        kind: "mission.running",
        payload: { run_id: "run-1" },
        created_at: "2026-12-09T00:00:01.000Z",
      },
      {
        mission_id: "msn_1",
        seq: 2,
        kind: "mission_completed",
        payload: { status: "completed" },
        created_at: "2026-12-09T00:00:02.000Z",
      },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init: RequestInit = {}) => {
        const url = new URL(input, "http://local");
        if (url.pathname === "/v1/neuromesh/catalog") {
          return json({ object: "neuromesh.catalog", modes: [], roles: [], analysis_levels: [], routes: [], providers: [] });
        }
        if (url.pathname === "/v1/neuromesh/missions" && (init.method ?? "GET") === "POST") {
          return json({ mission: { ...baseMission, status: "queued" } }, 202);
        }
        if (url.pathname === "/v1/neuromesh/missions/msn_1/events") {
          return json({ data: events });
        }
        if (url.pathname === "/v1/neuromesh/missions/msn_1/result") {
          return json({ mission: { ...baseMission, status: "completed" }, result: { status: "completed" } });
        }
        if (url.pathname === "/v1/neuromesh/missions/msn_1/hierarchy") return json({ stages: [] });
        if (url.pathname === "/v1/neuromesh/missions/msn_1") {
          reads += 1;
          // The mission settles once its stored events have been read back.
          const status = reads > 2 ? "completed" : "running";
          return json({ mission: { ...baseMission, status } });
        }
        if (url.pathname.endsWith("/stream")) {
          streamCount += 1;
          return new Response("not found", { status: 404 });
        }
        return json({ error: { code: "not_found", message: url.pathname } }, 404);
      }),
    );
    const { result } = renderHook(() => useNeuromeshMission());

    await act(async () => {
      await result.current.start({ objective: "build the thing" });
    });

    await waitFor(() => expect(result.current.mission?.status).toBe("completed"), { timeout: 8_000 });
    expect(result.current.events.map((event) => event.seq)).toEqual([1, 2]);
    expect(result.current.error).toBeNull();
    expect(result.current.connection).toBe("idle");
    // Two stream opens, then the stored-event reader: no endless reconnect loop.
    expect(streamCount).toBe(2);
  });
});
