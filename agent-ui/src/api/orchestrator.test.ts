// @vitest-environment node
import { describe, it, expect, vi, afterEach } from "vitest";
import { runTeam } from "./orchestrator";

const finalResult = {
  run_id: "r-1",
  status: "completed" as const,
  plan: null,
  task_results: [],
  review: null,
  correction_cycles: 0,
  summary: "پاسخ نهایی",
  usage: { prompt_tokens: 0, completion_tokens: 0 },
  events: [],
  error: null,
};

const sseResponse = () =>
  new Response(
    `data: ${JSON.stringify({ type: "run_final", seq: 0, data: finalResult })}\n\n`,
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );

const fetchSpy = vi.fn(async () => sseResponse());

afterEach(() => {
  vi.unstubAllGlobals();
  fetchSpy.mockClear();
});

describe("runTeam allow_sensitive on the wire", () => {
  it("sends allow_sensitive:false by default", async () => {
    vi.stubGlobal("fetch", fetchSpy);
    const res = await runTeam("یک اپ بساز");
    expect(res.summary).toBe("پاسخ نهایی");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.allow_sensitive).toBe(false);
    expect(body.request).toBe("یک اپ بساز");
    expect(body.stream).toBe(true);
  });

  it("sends allow_sensitive:true only when the caller passes an explicit grant", async () => {
    vi.stubGlobal("fetch", fetchSpy);
    await runTeam("یک اپ بساز", undefined, null, undefined, { allowSensitive: true });
    const [, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.allow_sensitive).toBe(true);
  });
});
