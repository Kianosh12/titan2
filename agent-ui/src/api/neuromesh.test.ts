// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  NeuromeshApiError,
  createMission,
  getMission,
  parseSseBlock,
  streamMission,
  type StreamFrame,
} from "./neuromesh";

const mission = {
  object: "neuromesh.mission" as const,
  id: "msn_1",
  status: "queued" as const,
  mode: "pro" as const,
  objective: "ship it",
  model_route: "freepi:particle",
  domains: [],
  plan: null,
  brief: null,
  execution: { mode: "pro", configuration: null, resolution: null },
  pause_requested: false,
  cancellation_requested: false,
  error: null,
  created_at: "2026-12-07T00:00:00Z",
  updated_at: "2026-12-07T00:00:00Z",
  finished_at: null,
  links: {},
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("parseSseBlock", () => {
  it("reads id, event and data", () => {
    const frame = parseSseBlock('id: 7\nevent: mission_created\ndata: {"seq":7}');
    expect(frame).toEqual({ type: "event", id: 7, event: "mission_created", data: '{"seq":7}' });
  });

  it("treats a comment-only block as a heartbeat", () => {
    expect(parseSseBlock(": keep-alive")).toEqual({ type: "heartbeat" });
  });

  it("treats retry as its own frame", () => {
    expect(parseSseBlock("retry: 1000")).toEqual({ type: "retry", ms: 1000 });
  });

  it("returns null for an empty block", () => {
    expect(parseSseBlock("  ")).toBeNull();
  });
});

describe("createMission", () => {
  it("posts mode pro with the caller's configuration", async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      expect(body.mode).toBe("pro");
      expect(body.execution).toEqual({ policy: "manual", default_analysis_level: "HIGH" });
      return new Response(JSON.stringify({ mission }), { status: 202, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    const created = await createMission({ objective: "ship it", execution: { policy: "manual", default_analysis_level: "HIGH" } });
    expect(created.id).toBe("msn_1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("unwraps the snapshot envelope the host returns for a mission read", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({ object: "neuromesh.mission.snapshot", mission, stages: [], events: [] }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );

    const read = await getMission("msn_1");
    expect(read.id).toBe("msn_1");
    expect(read.execution).toEqual({ mode: "pro", configuration: null, resolution: null });
  });

  it("surfaces the host's error envelope instead of a success shape", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ error: { code: "provider_unavailable", message: "bridge down" } }), {
          status: 503,
          headers: { "content-type": "application/json" },
        }),
      ),
    );

    await expect(createMission({ objective: "x" })).rejects.toMatchObject({
      name: "NeuromeshApiError",
      status: 503,
      code: "provider_unavailable",
    });
    await expect(createMission({ objective: "x" })).rejects.toBeInstanceOf(NeuromeshApiError);
  });
});

describe("streamMission", () => {
  it("emits stored frames across chunk boundaries and stops at end of body", async () => {
    const encoder = new TextEncoder();
    const chunks = [
      'retry: 1000\n\nid: 1\nevent: mission_created\ndata: {"seq":1,"kind":"mission_created"}\n',
      '\nid: 2\nevent: plan.committed\ndata: {"seq":2,"kind":"plan.committed"}\n\n',
    ];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toContain("/v1/neuromesh/missions/msn_1/stream?after=0");
      expect((init.headers as Record<string, string>)["last-event-id"]).toBe("0");
      expect((init.headers as Record<string, string>).accept).toBe("text/event-stream");
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    const frames: StreamFrame[] = [];
    await streamMission("msn_1", { after: 0, signal: new AbortController().signal, onFrame: (frame) => frames.push(frame) });

    expect(frames).toEqual([
      { type: "retry", ms: 1000 },
      { type: "event", id: 1, event: "mission_created", data: '{"seq":1,"kind":"mission_created"}' },
      { type: "event", id: 2, event: "plan.committed", data: '{"seq":2,"kind":"plan.committed"}' },
    ]);
  });

  it("reports a non-200 stream as a structured error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ error: { code: "not_found", message: "no mission" } }), {
          status: 404,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    await expect(
      streamMission("missing", { signal: new AbortController().signal, onFrame: () => undefined }),
    ).rejects.toMatchObject({ status: 404, code: "not_found" });
  });
});
