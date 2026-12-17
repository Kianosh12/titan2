// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MissionEvidence, MissionVerification } from "../../api/missions";
import type { MissionTaskView, MissionWorkspace } from "../../hooks/mission-workspace";
import { emptyWorkspace } from "../../hooks/mission-workspace";
import { useMissionWorkspace } from "../../hooks/useMissionWorkspace";
import { MarkdownText } from "./MarkdownText";
import { revealStep } from "./reveal";
import { MissionWorkspacePanel, StatusPill } from "./MissionWorkspacePanel";

vi.mock("../../hooks/useMissionWorkspace", () => ({
  useMissionWorkspace: vi.fn(),
}));

const mockedHook = vi.mocked(useMissionWorkspace);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  mockedHook.mockReset();
});

function planTask(task_id: string, depends_on: string[] = []) {
  return {
    task_id,
    agent_id: "web-dev",
    objective: `هدف ${task_id}`,
    expected_output: "فایل خروجی",
    depends_on,
    acceptance_criteria: [`${task_id} آزمون را پاس می‌کند`],
    required_tools: ["write_file"],
    requirement_ids: ["R1"],
  };
}

function taskView(task_id: string, patch: Partial<MissionTaskView> = {}): MissionTaskView {
  return {
    plan_version: 1,
    task_id,
    agent_id: "web-dev",
    assigned_agent: "web-dev",
    status: "completed",
    attempts: 1,
    tools_used: ["write_file"],
    content_chars: 12,
    execution_status: "executed_and_verified",
    error: null,
    started_at: "2026-11-28T10:00:00.000Z",
    finished_at: "2026-11-28T10:00:30.000Z",
    updated_at: "2026-11-28T10:00:30.000Z",
    attempt_details: [],
    version: "v1",
    ...patch,
  };
}

function workspaceFixture(): MissionWorkspace {
  const verification: MissionVerification = {
    ok: false,
    mission_id: "m-77",
    plan_valid: true,
    required_task_ids: ["T1", "T2"],
    optional_task_ids: [],
    missing_required_tasks: ["T2"],
    failed_tasks: [],
    missing_deliverables: [],
    uncovered_requirements: ["R2"],
    uncovered_must_requirements: ["R2"],
    criteria: [],
    unverified_criteria: [],
    review_verdict: null,
    evidence: [],
    reasons: ["T2 هنوز تحویل نشده"],
  };
  const evidence: MissionEvidence[] = [
    {
      id: 1,
      plan_version: 1,
      criterion_id: "C1",
      task_id: "T1",
      kind: "tool_execution",
      tool_id: "write_file",
      tool_call_id: null,
      artifact_path: null,
      detail: "exit 0",
      created_at: "2026-11-28T10:00:31.000Z",
    },
  ];
  return {
    ...emptyWorkspace(),
    mission_id: "m-77",
    objective: "ساخت صفحهٔ ورود",
    status: "running",
    run_status: "approval_required",
    created_at: "2026-11-28T10:00:00.000Z",
    updated_at: "2026-11-28T10:01:00.000Z",
    runtime: {
      mission_id: "m-77",
      run_id: "r-1",
      lifecycle_status: "recovering",
      legacy_status: null,
      objective: "ساخت صفحهٔ ورود",
      degraded: false,
      degraded_reason: null,
      pause_reason: null,
      failure_reason: null,
      recovery: { action: "retry", decisions: [], reasons: ["T2 ناموفق"] },
      verification,
      progress: null,
      history: [],
      revision: 1,
      started_at: "2026-11-28T10:00:00.000Z",
      paused_at: null,
      finished_at: null,
      created_at: "2026-11-28T10:00:00.000Z",
      updated_at: "2026-11-28T10:01:00.000Z",
    },
    plan: {
      kind: "plan",
      version: 1,
      reason: null,
      created_at: "2026-11-28T10:00:05.000Z",
      payload: {
        plan: {
          objective: "ساخت صفحهٔ ورود",
          mode: "mission",
          direct_response: null,
          tasks: [planTask("T1"), planTask("T2", ["T1"])],
          synthesis_agent: "lead",
        },
        validation: null,
      },
    },
    brief: {
      kind: "brief",
      version: 1,
      reason: null,
      created_at: "2026-11-28T10:00:01.000Z",
      payload: { goal: "صفحهٔ ورود با آزمون" },
    },
    specification: null,
    tasks: [taskView("T1"), taskView("T2", { status: "running", finished_at: null, attempts: 2 })],
    evidence,
    events: [
      {
        key: "row:1",
        id: 1,
        event_id: "ev-1",
        run_id: "r-1",
        seq: 1,
        type: "task_started",
        task_id: "T2",
        agent_id: "web-dev",
        timestamp: "2026-11-28T10:00:40.000Z",
        data: { status: "running" },
      },
    ],
    event_keys: ["row:1"],
    verification,
    verification_event: null,
    recovery: { action: "retry", decisions: [], reasons: ["T2 ناموفق"] },
    recovery_event: null,
    progress: null,
    counts: { tasks: 2, attempts: 3, evidence: 1, events: 1 },
    hydrated_at: "2026-11-28T10:01:00.000Z",
  };
}

function mountPanel(workspace: MissionWorkspace) {
  mockedHook.mockReturnValue({
    workspace,
    loading: false,
    error: null,
    connected: true,
    refresh: vi.fn(async () => {}),
  } as unknown as ReturnType<typeof useMissionWorkspace>);
  return render(<MissionWorkspacePanel missionId={workspace.mission_id ?? "m-77"} />);
}

describe("Phase G3 — mission workspace rendering", () => {
  it("shows lifecycle and run status separately and keeps approval_required", () => {
    mountPanel(workspaceFixture());
    expect(screen.getByText("در حال بازیابی")).toBeTruthy();
    expect(screen.getByText("نیازمند تأیید")).toBeTruthy();
    expect(screen.queryByText("مسدود")).toBeNull();
    expect(screen.queryByText("ناموفق")).toBeNull();
    expect(screen.getByText("ساخت صفحهٔ ورود")).toBeTruthy();
  });

  it("keeps the whole mission id readable when the row truncates it", () => {
    const workspace = workspaceFixture();
    const { container } = mountPanel(workspace);
    const id = container.querySelector(".mission-id");
    expect(id?.textContent).toBe(workspace.mission_id);
    expect(id?.getAttribute("title")).toBe(workspace.mission_id);
  });

  it("renders the task graph edges and the stored dependencies", () => {
    const { container } = mountPanel(workspaceFixture());
    expect(container.querySelectorAll("[data-edge]")).toHaveLength(1);
    expect(container.querySelector('[data-edge="T1->T2"]')).toBeTruthy();
    expect(container.querySelector('[data-task="T2"]')?.getAttribute("data-status")).toBe("running");
    expect(screen.getByText("منتظر:")).toBeTruthy();
  });

  it("shows real evidence, verification reasons and recovery action", () => {
    mountPanel(workspaceFixture());
    expect(screen.getByText("exit 0")).toBeTruthy();
    expect(screen.getByText("T2 هنوز تحویل نشده")).toBeTruthy();
    const mustList = screen.getByText("الزامات الزامی بدون پوشش").closest(".mission-doc-list");
    expect(mustList).not.toBeNull();
    expect(within(mustList as HTMLElement).getByText("R2")).toBeTruthy();
    expect(screen.getByText("retry")).toBeTruthy();
  });

  it("says a section was not stored instead of inventing it", () => {
    const workspace = { ...workspaceFixture(), verification: null, recovery: null, runtime: null };
    mountPanel(workspace);
    expect(screen.getByText("نتیجهٔ بررسی ذخیره نشده است.")).toBeTruthy();
    expect(screen.getByText("بازیابی‌ای ثبت نشده است.")).toBeTruthy();
    expect(screen.queryByText("تأیید‌شده")).toBeNull();
  });

  it("does not keep a timer after unmount", () => {
    vi.useFakeTimers();
    const { unmount } = mountPanel(workspaceFixture());
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("Phase G3 — markdown and typewriter", () => {
  it("renders Persian RTL text with LTR islands for code and links", () => {
    const { container } = render(
      <MarkdownText content={"## عنوان\n\n- آیتم یک\n- آیتم دو\n\n```js\nconst a = 1;\n```\n\n[پیوند](https://example.com)"} />,
    );
    expect(container.querySelector("h2")?.textContent).toBe("عنوان");
    expect(container.querySelectorAll("li")).toHaveLength(2);
    const root = container.querySelector(".md");
    expect(root?.getAttribute("dir")).toBe("auto");
    expect(container.querySelector("pre")?.getAttribute("dir")).toBe("ltr");
    expect(container.querySelector("a")?.getAttribute("dir")).toBe("ltr");
    expect(container.querySelector("a")?.getAttribute("href")).toBe("https://example.com");
  });

  it("reveals streamed text progressively and settles on the full text", () => {
    vi.useFakeTimers();
    const content = "۱۲۳۴۵۶۷۸۹۰۱۲۳۴۵۶۷۸۹۰";
    const { container, rerender } = render(<MarkdownText content={content} streaming reducedMotion={false} />);
    const first = container.querySelector(".md")?.textContent ?? "";
    expect(first.length).toBeLessThan(content.length);
    for (let step = 0; step < 40; step += 1) {
      act(() => {
        vi.advanceTimersByTime(50);
      });
    }
    expect(container.querySelector(".md")?.textContent).toBe(content);
    rerender(<MarkdownText content={content} streaming={false} reducedMotion={false} />);
    expect(container.querySelector(".md")?.textContent).toBe(content);
  });

  it("shows everything at once when reduced motion is requested", () => {
    const content = "متن کامل بدون افکت";
    const { container } = render(<MarkdownText content={content} streaming reducedMotion />);
    expect(container.querySelector(".md")?.textContent).toBe(content);
  });

  it("keeps received text when a stream stops early", () => {
    const partial = "پاسخ نیمه‌تمام";
    const { container, rerender } = render(<MarkdownText content={partial} streaming reducedMotion={false} />);
    rerender(<MarkdownText content={partial} streaming={false} reducedMotion={false} />);
    expect(container.querySelector(".md")?.textContent).toBe(partial);
  });

  it("resumes from the revealed prefix when streamed text grows", () => {
    vi.useFakeTimers();
    const first = "بخش اول";
    const { container, rerender } = render(<MarkdownText content={first} streaming reducedMotion={false} />);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    const grown = `${first} و ادامه`;
    rerender(<MarkdownText content={grown} streaming reducedMotion={false} />);
    const revealed = container.querySelector(".md")?.textContent ?? "";
    expect(grown.startsWith(revealed)).toBe(true);
    for (let step = 0; step < 40; step += 1) {
      act(() => {
        vi.advanceTimersByTime(50);
      });
    }
    expect(container.querySelector(".md")?.textContent).toBe(grown);
  });

  it("cancels cleanly when unmounted mid-reveal", () => {
    vi.useFakeTimers();
    const content = "متنی که هرگز کامل نمایش داده نمی‌شود پیش از unmount";
    const { container, unmount } = render(<MarkdownText content={content} streaming reducedMotion={false} />);
    expect(container.querySelector(".md")?.textContent).not.toBe(content);
    expect(() => unmount()).not.toThrow();
    act(() => {
      vi.advanceTimersByTime(2000);
    });
  });

  it("sizes the reveal step so long answers still finish", () => {
    expect(revealStep(30)).toBe(3);
    expect(revealStep(6000)).toBe(20);
  });
});

describe("Phase G4 — status flash", () => {
  it("marks the pill for a replayable flash only when the key is set", () => {
    const { rerender } = render(<StatusPill label="در حال اجرا" tone="ok" />);
    const plain = document.querySelector(".status-pill");
    expect(plain?.className).not.toContain("status-flash");
    rerender(<StatusPill label="متوقف‌شده" tone="warn" flashKey={1} />);
    const flashed = document.querySelector(".status-pill");
    expect(flashed?.className).toContain("status-flash");
    expect(flashed?.getAttribute("data-flash")).toBe("1");
  });
});
