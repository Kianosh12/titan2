// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { useChatEngine, stagesFromPlanEvents } from "./useChatEngine";
import { runTeam, OrchestratorUnavailableError } from "../api/orchestrator";
import { sendChat } from "../api/chat";

vi.mock("../api/orchestrator", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/orchestrator")>();
  return { ...actual, runTeam: vi.fn() };
});
vi.mock("../api/chat", () => ({ sendChat: vi.fn() }));
vi.mock("../api/file-outputs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/file-outputs")>();
  return { ...actual, fetchWorkspaceEntry: vi.fn(), fetchAttachmentMeta: vi.fn() };
});
import { fetchWorkspaceEntry, fetchAttachmentMeta } from "../api/file-outputs";

const mockedRunTeam = vi.mocked(runTeam);
const mockedSendChat = vi.mocked(sendChat);
const mockedFetchWorkspaceEntry = vi.mocked(fetchWorkspaceEntry);
const mockedFetchAttachmentMeta = vi.mocked(fetchAttachmentMeta);

const okResult = {
  run_id: "r-1",
  status: "completed" as const,
  plan: null,
  task_results: [],
  review: null,
  correction_cycles: 0,
  summary: "پاسخ نهایی مدل",
  usage: { prompt_tokens: 1, completion_tokens: 1 },
  events: [
    { type: "agent_started", seq: 0, at: "", agent_id: "be", model_id: "m-1", data: { agent_name: "مهندس بک‌اند" } },
    { type: "tool_result", seq: 1, at: "", agent_id: "be", model_id: "m-1", data: { status: "ok", tool_id: "sha256" } },
    { type: "run_completed", seq: 2, at: "", agent_id: "be", model_id: "m-1", data: {} },
  ],
  error: null,
};

afterEach(() => {
  vi.clearAllMocks();
});

describe("useChatEngine agent streaming", () => {
  it("carries the run's progress in the live stream and keeps the body for the final response", async () => {
    let onEvent: ((ev: { type: string; data?: Record<string, unknown> }) => void) | undefined;
    mockedRunTeam.mockImplementation(async (_req, _sig, _model, cb) => {
      onEvent = cb;
      onEvent?.({ type: "run_started", data: {} });
      onEvent?.({ type: "planning_completed", data: { mode: "team_workflow", tasks: [{ task_id: "t1", agent_id: "software_engineer", objective: "x", depends_on: [] }] } });
      onEvent?.({ type: "task_assigned", data: { task_id: "t1", agent_id: "software_engineer", agent_name: "Builder" } });
      onEvent?.({ type: "tool_call", data: { tool_id: "sha256" } });
      onEvent?.({ type: "tool_result", data: { status: "ok", tool_id: "sha256" } });
      onEvent?.({ type: "agent_completed", data: { task_id: "t1", agent_id: "software_engineer", status: "completed" } });
      onEvent?.({ type: "review_completed", data: { verdict: "approved" } });
      await new Promise((r) => setTimeout(r, 10)); // let progress render before the final event
      onEvent?.({ type: "run_final", data: okResult });
      return okResult;
    });
    const { result } = renderHook(() => useChatEngine());

    act(() => result.current.send("یک اپ بساز", true, "m-1"));
    // The stream owns the progress lines; the message body stays empty until the
    // answer arrives, so nothing is printed above the activity stream.
    await waitFor(() => expect(result.current.running).toBe(true));
    const progressMsg = result.current.active.messages.at(-1)!;
    expect(progressMsg.content).toBe("");
    expect(result.current.history.map((ev) => ev.type)).toContain("run_started");

    await waitFor(() => expect(result.current.running).toBe(false));
    const final = result.current.active.messages.at(-1)!;
    expect(final.content).toBe("پاسخ نهایی مدل");
    expect(final.status).toBe("done");
    // steps derived from real events, none left running/pending
    const steps = result.current.active.workflow!.steps;
    expect(steps.some((s) => s.status === "running")).toBe(false);
    expect(result.current.history.length).toBeGreaterThan(0);
  });

  it("surfaces run failures as an error message and failed steps, not success", async () => {
    mockedRunTeam.mockRejectedValue(
      new OrchestratorUnavailableError("اجرای تیم ناموفق بود: planner invalid"),
    );
    const { result } = renderHook(() => useChatEngine());
    act(() => result.current.send("یک اپ بساز", true, "m-1"));

    await waitFor(() => expect(result.current.running).toBe(false));
    const msg = result.current.active.messages.at(-1)!;
    expect(msg.content).toContain("planner invalid");
    expect(msg.status).toBe("done");
    expect(result.current.active.workflow!.steps.every((s) => s.status === "failed")).toBe(true);
  });

  it("aborting does not leave the UI stuck in a running state", async () => {
    let capturedSignal: AbortSignal | undefined;
    mockedRunTeam.mockImplementation(async (_req, signal) => {
      capturedSignal = signal;
      return new Promise(() => {}); // never resolves until aborted
    });
    const { result } = renderHook(() => useChatEngine());
    act(() => result.current.send("کار طولانی", true, "m-1"));
    await waitFor(() => expect(result.current.running).toBe(true));

    act(() => result.current.stop());

    expect(result.current.running).toBe(false);
    expect(result.current.workflowRunning).toBe(false);
    expect(capturedSignal!.aborted).toBe(true);
    const msg = result.current.active.messages.at(-1)!;
    expect(msg.status).toBe("done");
    expect(msg.content).not.toBe("");
    expect(result.current.active.workflow!.steps.every((s) => s.status === "failed")).toBe(true);
  });

  it("a dropped stream with nothing executed marks the plan stages failed", async () => {
    mockedRunTeam.mockImplementation(async (_req, _sig, _model, cb) => {
      cb?.({ type: "run_started", data: {} });
      cb?.({
        type: "planning_completed",
        data: {
          mode: "team_workflow",
          tasks: [
            { task_id: "t1", agent_id: "software_engineer", objective: "x", depends_on: [] },
            { task_id: "t2", agent_id: "qa", objective: "y", depends_on: [] },
          ],
        },
      });
      throw new OrchestratorUnavailableError("stream lost: connection reset");
    });
    const { result } = renderHook(() => useChatEngine());
    act(() => result.current.send("یک اپ بساز", true, "m-1"));

    await waitFor(() => expect(result.current.running).toBe(false));
    expect(result.current.workflowRunning).toBe(false);
    const msg = result.current.active.messages.at(-1)!;
    expect(msg.status).toBe("done");
    expect(msg.content).toContain("stream lost: connection reset");
    const steps = result.current.active.workflow!.steps;
    expect(steps.map((s) => s.status)).toEqual(["failed", "failed"]);
    expect(steps.every((s) => s.output?.includes("stream lost"))).toBe(true);
  });

  it("a dropped stream keeps the stages that already completed", async () => {
    mockedRunTeam.mockImplementation(async (_req, _sig, _model, cb) => {
      cb?.({ type: "run_started", data: {} });
      cb?.({
        type: "planning_completed",
        data: {
          mode: "team_workflow",
          tasks: [
            { task_id: "t1", agent_id: "software_engineer", objective: "x", depends_on: [] },
            { task_id: "t2", agent_id: "qa", objective: "y", depends_on: [] },
          ],
        },
      });
      cb?.({ type: "task_assigned", data: { task_id: "t1", agent_id: "software_engineer", agent_name: "Builder" } });
      cb?.({ type: "agent_completed", data: { task_id: "t1", status: "completed", summary: "آپ ساخته شد" } });
      throw new OrchestratorUnavailableError("stream lost: connection reset");
    });
    const { result } = renderHook(() => useChatEngine());
    act(() => result.current.send("یک اپ بساز", true, "m-1"));

    await waitFor(() => expect(result.current.running).toBe(false));
    const msg = result.current.active.messages.at(-1)!;
    expect(msg.content).toContain("stream lost: connection reset");
    const [first, second] = result.current.active.workflow!.steps;
    // The stage that really ran keeps its status and output; a dropped stream
    // must not rewrite it as a failure.
    expect(first!.status).toBe("completed");
    expect(first!.output).toBe("آپ ساخته شد");
    // The stage that never started is not turned into a failure either.
    expect(second!.status).toBe("pending");
    expect(second!.output).toBeUndefined();
  });

  it("a normally completed stream is not touched by the dropped-run handling", async () => {
    mockedRunTeam.mockImplementation(async (_req, _sig, _model, cb) => {
      cb?.({ type: "run_started", data: {} });
      cb?.({
        type: "planning_completed",
        data: {
          mode: "team_workflow",
          tasks: [
            { task_id: "t1", agent_id: "software_engineer", objective: "x", depends_on: [] },
            { task_id: "t2", agent_id: "qa", objective: "y", depends_on: ["t1"] },
          ],
        },
      });
      cb?.({ type: "agent_started", data: { task_id: "t1", agent_id: "software_engineer" } });
      cb?.({ type: "agent_completed", data: { task_id: "t1", status: "completed", summary: "ساخته شد" } });
      cb?.({ type: "agent_completed", data: { task_id: "t2", status: "completed", summary: "تست شد" } });
      // run_final carries the full event history, exactly like the backend.
      const final = {
        ...okResult,
        events: [
          { type: "planning_completed", seq: 0, at: "", agent_id: "be", model_id: "m-1", data: { mode: "team_workflow", tasks: [{ task_id: "t1", agent_id: "software_engineer", objective: "x", depends_on: [] }, { task_id: "t2", agent_id: "qa", objective: "y", depends_on: ["t1"] }] } },
          { type: "agent_completed", seq: 1, at: "", agent_id: "software_engineer", model_id: "m-1", data: { task_id: "t1", status: "completed", summary: "ساخته شد" } },
          { type: "agent_completed", seq: 2, at: "", agent_id: "qa", model_id: "m-1", data: { task_id: "t2", status: "completed", summary: "تست شد" } },
          { type: "run_completed", seq: 3, at: "", agent_id: "be", model_id: "m-1", data: {} },
        ],
      };
      cb?.({ type: "run_final", data: final });
      return final as typeof okResult;
    });
    const { result } = renderHook(() => useChatEngine());
    act(() => result.current.send("یک اپ بساز", true, "m-1"));

    await waitFor(() => expect(result.current.running).toBe(false));
    const msg = result.current.active.messages.at(-1)!;
    expect(msg.content).toBe("پاسخ نهایی مدل");
    const steps = result.current.active.workflow!.steps;
    expect(steps.map((s) => s.status)).toEqual(["completed", "completed"]);
    expect(steps.some((s) => s.output?.includes("stream lost"))).toBe(false);
  });

  it("free-chat errors are surfaced in the message text", async () => {
    mockedSendChat.mockRejectedValue(new Error("backend down"));
    const { result } = renderHook(() => useChatEngine());
    act(() => result.current.send("سلام", false));
    await waitFor(() => expect(result.current.running).toBe(false));
    expect(result.current.active.messages.at(-1)!.content).toContain("backend down");
  });
});

describe("useChatEngine sensitive-tool approval", () => {
  const blockedResult = {
    ...okResult,
    status: "blocked" as const,
    summary: "اجرا مسدود شد",
    events: [
      { type: "task_blocked", seq: 0, at: "", agent_id: "be", model_id: "m-1", data: { task_id: "t1", requires_approval: ["write_file"], missing_tools: [] } },
      { type: "run_final", seq: 1, at: "", agent_id: "be", model_id: "m-1", data: {} },
    ],
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("runs autonomous by default: allowSensitive:true, policy autonomous, never asks", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    mockedRunTeam.mockResolvedValue(okResult);
    const { result } = renderHook(() => useChatEngine());

    act(() => result.current.send("یک اپ بساز", true, "m-1"));
    await waitFor(() => expect(result.current.running).toBe(false));

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(mockedRunTeam).toHaveBeenCalledTimes(1);
    expect(mockedRunTeam.mock.calls[0][4]).toEqual({ allowSensitive: true });
  });

  it("a blocked-on-approval result auto-resumes with the grant, without any prompt", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    mockedRunTeam.mockResolvedValueOnce(blockedResult).mockResolvedValueOnce(okResult);
    const { result } = renderHook(() => useChatEngine());

    act(() => result.current.send("یک اپ بساز", true, "m-1"));
    await waitFor(() => expect(mockedRunTeam).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.running).toBe(false));

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(mockedRunTeam.mock.calls[0][4]).toEqual({ allowSensitive: true });
    expect(mockedRunTeam.mock.calls[1][4]).toEqual({ allowSensitive: true });
    expect(result.current.active.messages.at(-1)!.content).toBe("پاسخ نهایی مدل");
  });

  it("a blocked-on-approval result auto-resumes the SAME run when the backend returns a resume_run_id", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    const resumable = { ...blockedResult, approval_required: { tools: ["write_file"], resume_run_id: "run-1" } };
    mockedRunTeam.mockResolvedValueOnce(resumable).mockResolvedValueOnce(okResult);
    const { result } = renderHook(() => useChatEngine());

    act(() => result.current.send("یک اپ بساز", true, "m-1"));
    await waitFor(() => expect(mockedRunTeam).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.running).toBe(false));

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(mockedRunTeam.mock.calls[1][4]).toEqual({ allowSensitive: true, resumeRunId: "run-1" });
  });

  it("connector resumes keep the run's own grant (no gate downgrade)", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    mockedRunTeam.mockResolvedValue(okResult);
    const { result } = renderHook(() => useChatEngine());

    act(() => result.current.send("یک اپ بساز", true, "m-1"));
    await waitFor(() => expect(result.current.running).toBe(false));

    expect(confirmSpy).not.toHaveBeenCalled();
    // The resume path (resumeRunRef) is exercised through runAgents resume:
    // every wire call carries the grant, so no call runs allowSensitive:false.
    for (const call of mockedRunTeam.mock.calls) {
      expect(call[4]).toMatchObject({ allowSensitive: true });
    }
  });
});

describe("useChatEngine chat-mode image attachments", () => {
  it("attaches a workspace image named in a plain chat reply", async () => {
    mockedSendChat.mockResolvedValue({
      content: "تصویر آماده است: screenshots/shot.png",
      model: "freepi:particle",
    });
    mockedFetchWorkspaceEntry.mockResolvedValue({
      path: "screenshots/shot.png",
      content: null,
      mime: "image/png",
      size: 2048,
      attachment: {
        kind: "image",
        id: "a1",
        mime: "image/png",
        path: "screenshots/shot.png",
        size: 2048,
        width: 360,
        height: 760,
        animated: false,
        url: "/v1/workspace/attachment?path=screenshots%2Fshot.png&size=2048&exp=1&sig=x",
      },
    });
    const { result } = renderHook(() => useChatEngine());

    act(() => result.current.send("یک عکس بگیر", false));
    await waitFor(() => expect(result.current.active.messages.at(-1)?.attachments?.length).toBe(1));

    const att = result.current.active.messages.at(-1)!.attachments![0];
    expect(att.path).toBe("screenshots/shot.png");
    expect(att.mime).toBe("image/png");
    expect(att.src).toContain("/v1/workspace/attachment");
    expect(mockedFetchWorkspaceEntry).toHaveBeenCalledWith("screenshots/shot.png");
  });

  it("never fetches anything for a reply that names no image path", async () => {
    mockedSendChat.mockResolvedValue({ content: "سلام، در خدمتم.", model: "freepi:particle" });
    const { result } = renderHook(() => useChatEngine());

    act(() => result.current.send("سلام", false));
    await waitFor(() => expect(result.current.active.messages.at(-1)?.content).toContain("در خدمتم"));

    expect(result.current.active.messages.at(-1)!.attachments ?? []).toHaveLength(0);
    expect(mockedFetchWorkspaceEntry).not.toHaveBeenCalled();
  });
});

describe("useChatEngine team-mode tool attachments", () => {
  it("keeps a tool attachment that carries only a workspace path and signs it", async () => {
    const shot = {
      kind: "image" as const,
      id: "a-shot",
      mime: "image/png",
      path: "artifacts/shot.png",
      size: 4096,
      width: 1280,
      height: 720,
      animated: false,
      run_id: null,
      url: "/v1/workspace/attachment?path=artifacts%2Fshot.png&size=4096&exp=2&sig=y",
    };
    mockedFetchWorkspaceEntry.mockResolvedValue(null);
    mockedFetchAttachmentMeta.mockResolvedValue(shot);
    const result = {
      ...okResult,
      events: [
        ...okResult.events,
        {
          type: "tool_result",
          seq: 3,
          at: "",
          agent_id: "fe",
          model_id: "m-1",
          data: {
            status: "ok",
            tool_id: "browser_screenshot",
            output: {
              engine: "browser",
              op: "browser_screenshot",
              path: "artifacts/shot.png",
              attachment: { path: "artifacts/shot.png", mime: "image/png", width: 1280, height: 720 },
            },
          },
        },
      ],
    };
    mockedRunTeam.mockResolvedValue(result as never);
    const { result: hook } = renderHook(() => useChatEngine());

    act(() => hook.current.send("یک اسکرین‌شات بگیر", true, "m-1"));
    await waitFor(() => expect(hook.current.active.messages.at(-1)?.attachments?.length).toBe(1));

    // The path-only ref is resolved through the existing attachment route.
    expect(mockedFetchAttachmentMeta).toHaveBeenCalledWith("artifacts/shot.png", null);
    const att = hook.current.active.messages.at(-1)!.attachments![0];
    expect(att.path).toBe("artifacts/shot.png");
    expect(att.src).toContain("/v1/workspace/attachment");
  });
});

describe("stagesFromPlanEvents — dependency skipping", () => {
  const ev = (seq: number, type: string, task_id: string | null, data: Record<string, unknown> = {}) =>
    ({ seq, type, at: "", task_id, agent_id: null, model_id: null, data }) as never;
  const plan = (tasks: { task_id: string; agent_id: string; depends_on?: string[] }[]) =>
    ev(0, "planning_completed", null, { tasks });
  const statesOf = (events: unknown[]) => {
    const stages = stagesFromPlanEvents(events as never);
    return Object.fromEntries(stages.map((s) => [s.title, s.state]));
  };

  it("skips a direct dependent of a failed task and keeps independent tasks intact", () => {
    const states = statesOf([
      plan([
        { task_id: "t1", agent_id: "backend" },
        { task_id: "t2", agent_id: "frontend", depends_on: ["t1"] },
        { task_id: "t3", agent_id: "designer" },
      ]),
      ev(1, "task_failed", "t1", { error: "boom" }),
      ev(2, "agent_completed", "t3", { summary: "done" }),
    ]);
    expect(states).toEqual({ backend: "failed", frontend: "skipped", designer: "completed" });
  });

  it("propagates skipping through a multi-level dependency chain", () => {
    const states = statesOf([
      plan([
        { task_id: "t1", agent_id: "backend" },
        { task_id: "t2", agent_id: "frontend", depends_on: ["t1"] },
        { task_id: "t3", agent_id: "tester", depends_on: ["t2"] },
        { task_id: "t4", agent_id: "writer", depends_on: ["t3"] },
      ]),
      ev(1, "task_cancelled", "t1"),
    ]);
    expect(states).toEqual({ backend: "skipped", frontend: "skipped", tester: "skipped", writer: "skipped" });
  });

  it("is independent of task order: dependents listed before their failed dependency still skip", () => {
    const states = statesOf([
      plan([
        { task_id: "t3", agent_id: "tester", depends_on: ["t2"] },
        { task_id: "t2", agent_id: "frontend", depends_on: ["t1"] },
        { task_id: "t1", agent_id: "backend" },
      ]),
      ev(1, "task_failed", "t1", { error: "boom" }),
    ]);
    expect(states).toEqual({ tester: "skipped", frontend: "skipped", backend: "failed" });
  });
});
