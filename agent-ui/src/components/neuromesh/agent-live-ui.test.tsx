// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { NeuromeshEvent, NeuromeshMission, NeuromeshMissionStatus } from "../../api/neuromesh";
import type { NeuromeshController } from "../../hooks/useNeuromeshMission";
import { AgentActivityDock } from "./AgentActivityDock";
import { NeuromeshConversation } from "./NeuromeshConversation";

afterEach(() => cleanup());

const T0 = Date.parse("2026-12-08T03:00:00.000Z");
const iso = (offsetMs: number) => new Date(T0 + offsetMs).toISOString();

const PLAN = {
  version: 1,
  teams: [
    {
      team_id: "team_analysis",
      tasks: [
        { task_id: "t1", agent_id: "nod_a", domain: "analysis", action: "نیازمندی‌ها را استخراج کن", capability_id: "requirements" },
        { task_id: "t2", agent_id: "nod_b", domain: "research", action: "مراجع را جمع‌آوری کن", capability_id: "sources", depends_on: ["t1"], delivery: true },
      ],
    },
  ],
};

function mission(overrides: Partial<NeuromeshMission> = {}): NeuromeshMission {
  return {
    object: "neuromesh.mission",
    id: "msn_live_1",
    status: "running" as NeuromeshMissionStatus,
    mode: "pro",
    objective: "یک صفحه فرود با فرم معتبر بساز",
    model_route: "freepi:particle",
    domains: ["analysis", "research"],
    plan: PLAN,
    brief: null,
    execution: { mode: "pro", configuration: { policy: "manual" }, resolution: { roles: {} } },
    pause_requested: false,
    cancellation_requested: false,
    error: null,
    review: null,
    created_at: iso(0),
    started_at: iso(0),
    updated_at: iso(0),
    finished_at: null,
    links: {},
    ...overrides,
  };
}

function event(seq: number, kind: string, payload: Record<string, unknown>, offsetMs: number): NeuromeshEvent {
  return { mission_id: "msn_live_1", seq, kind, payload, created_at: iso(offsetMs) };
}

const started = (seq: number, taskId: string, offsetMs: number) =>
  event(seq, "task.started", { task_id: taskId, started_at: iso(offsetMs), route: "freepi:particle", attempt: 1 }, offsetMs);

const produced = (seq: number, taskId: string, offsetMs: number, body: string, extra: Record<string, unknown> = {}) =>
  event(
    seq,
    "artifact.produced",
    {
      task_id: taskId,
      artifact: body,
      storage_path: `artifacts/${taskId}.md`,
      produced_at: iso(offsetMs),
      observed: "success",
      model_id: "freepi:particle",
      ...extra,
    },
    offsetMs,
  );

function controller(overrides: Partial<NeuromeshController> = {}): NeuromeshController {
  return {
    mission: mission(),
    events: [started(1, "t1", 0), started(2, "t2", 5_000)],
    hierarchy: null,
    catalog: null,
    result: null,
    connection: "streaming",
    error: null,
    busy: false,
    stopState: "idle",
    start: async () => {},
    pause: async () => {},
    resume: async () => {},
    cancel: async () => {},
    approval: { pending: null, state: "idle", error: null },
    grantApproval: async () => {},
    rejectApproval: async () => {},
    reconfigure: async () => {},
    refreshHierarchy: async () => {},
    forget: () => {},
    missions: [],
    openMission: async () => {},
    ...overrides,
  };
}

const noop = () => {};

describe("NeuromeshConversation — live stream", () => {
  it("renders one operational step per specialist with the real task, role and state", () => {
    render(<NeuromeshConversation controller={controller()} onOpenExplorer={noop} />);

    expect(screen.getByText("Analysis Specialist")).toBeTruthy();
    expect(screen.getByText("Research Specialist")).toBeTruthy();
    expect(screen.getByText(/نیازمندی‌ها را استخراج کن/)).toBeTruthy();
    expect(screen.getAllByText("در حال انجام").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Analysis Specialist" })).toBeTruthy();
    expect(screen.queryByText("NeuroMesh", { selector: "pre" })).toBeNull();
  });

  it("keeps one live event per running section and reveals the earlier ones on demand", () => {
    const events = [
      started(1, "t1", 0),
      event(3, "tool_call", { task_id: "t1", call_id: "c1", tool_id: "read_file", arguments: { path: "src/app.ts" } }, 1_000),
      event(4, "tool_call", { task_id: "t1", call_id: "c2", tool_id: "terminal_exec", arguments: { command: "npm test" } }, 2_000),
    ];
    render(<NeuromeshConversation controller={controller({ events })} onOpenExplorer={noop} />);

    const step = screen.getByRole("button", { name: "Analysis Specialist" }).closest("li") as HTMLElement;
    const live = step.querySelectorAll(".stream__live");
    expect(live.length).toBe(1);
    expect(within(step).getByText("اجرای دستور «npm test»")).toBeTruthy();
    expect(within(step).queryByText("خواندن فایل «app.ts»")).toBeNull();
    expect(live[0].querySelector("svg")).toBeTruthy();

    fireEvent.click(within(step).getByRole("button", { name: /نمایش جزئیات/ }));

    expect(within(step).getByText("خواندن فایل «app.ts»")).toBeTruthy();
    expect(step.querySelectorAll(".stream__line--tool").length).toBe(2);
    expect(step.querySelectorAll(".stream__live").length).toBe(0);
  });

  it("keeps an opened details panel open while the mission keeps polling", () => {
    const first = [
      started(1, "t1", 0),
      event(3, "tool_call", { task_id: "t1", call_id: "c1", tool_id: "read_file", arguments: { path: "src/app.ts" } }, 1_000),
    ];
    const { rerender } = render(<NeuromeshConversation controller={controller({ events: first })} onOpenExplorer={noop} />);
    const step = () => screen.getByRole("button", { name: "Analysis Specialist" }).closest("li") as HTMLElement;
    fireEvent.click(within(step()).getByRole("button", { name: /نمایش جزئیات/ }));
    expect(within(step()).getByText("خواندن فایل «app.ts»")).toBeTruthy();

    const polled = [
      ...first,
      event(4, "agent.turn", { task_id: "t1", agent_id: "nod_a", attempt: 1, turn: 2, phase: "tool", tools: ["write_file"] }, 2_000),
    ];
    rerender(<NeuromeshConversation controller={controller({ events: polled })} onOpenExplorer={noop} />);

    expect(within(step()).getByText("خواندن فایل «app.ts»")).toBeTruthy();
    expect(step().querySelectorAll(".stream__live").length).toBe(0);
  });

  it("swaps the live line in place: the new event enters while the previous one leaves", () => {
    const first = [
      started(1, "t1", 0),
      event(3, "tool_call", { task_id: "t1", call_id: "c1", tool_id: "read_file", arguments: { path: "src/app.ts" } }, 1_000),
    ];
    const { rerender } = render(<NeuromeshConversation controller={controller({ events: first })} onOpenExplorer={noop} />);
    const step = () => screen.getByRole("button", { name: "Analysis Specialist" }).closest("li") as HTMLElement;
    expect(step().querySelectorAll(".stream__live-item").length).toBe(1);

    const next = [...first, event(4, "tool_call", { task_id: "t1", call_id: "c2", tool_id: "terminal_exec", arguments: { command: "npm test" } }, 2_000)];
    rerender(<NeuromeshConversation controller={controller({ events: next })} onOpenExplorer={noop} />);

    const items = step().querySelectorAll(".stream__live-item");
    expect(items.length).toBe(2);
    expect(items[0]!.classList.contains("stream__live-item--out")).toBe(true);
    expect(items[0]!.textContent).toContain("خواندن فایل");
    expect(items[1]!.textContent).toContain("اجرای دستور");
  });

  it("shows each step once after a reconnect replays the same log", () => {
    const events = [started(1, "t1", 0), started(2, "t2", 5_000)];
    render(<NeuromeshConversation controller={controller({ events })} onOpenExplorer={noop} />);
    const before = screen.getAllByRole("listitem").length;

    cleanup();
    render(<NeuromeshConversation controller={controller({ events: [...events, ...events] })} onOpenExplorer={noop} />);
    const after = screen.getAllByRole("listitem").length;

    expect(before).toBeGreaterThan(0);
    expect(after).toBe(before);
  });

  it("shows the real delivered file on the delivery step and opens it", () => {
    const events = [
      started(1, "t1", 0),
      started(2, "t2", 5_000),
      produced(3, "t1", 42_000, "## تحلیل", { latency_ms: 42_000 }),
      produced(4, "t2", 72_000, "# گزارش نهایی", { latency_ms: 67_000 }),
      event(5, "mission_completed", {}, 90_000),
    ];
    render(
      <NeuromeshConversation
        controller={controller({
          mission: mission({ status: "completed", finished_at: iso(90_000) }),
          events,
        })}
        onOpenExplorer={noop}
      />,
    );

    expect(screen.getByText("تحویل نهایی")).toBeTruthy();
    expect(screen.getAllByText("t2.md").length).toBeGreaterThan(0);

    fireEvent.click(screen.getAllByRole("button", { name: /t2\.md/ })[0]);
    const dialog = screen.getByRole("dialog", { name: /خروجی t2/ });
    expect(within(dialog).getByText("# گزارش نهایی")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "دانلود خروجی" })).toBeTruthy();
    expect(within(dialog).getByText("artifacts/t2.md")).toBeTruthy();
  });

  it("previews HTML in a sandboxed frame and renders code as escaped text", () => {
    const html = '<!doctype html><html><body><h1>سلام</h1><script>window.__pwned = true;</script></body></html>';
    const events = [started(1, "t1", 0), produced(2, "t1", 10_000, html, { artifact: html, storage_path: "artifacts/t1.html" })];
    render(<NeuromeshConversation controller={controller({ events })} onOpenExplorer={noop} />);

    fireEvent.click(screen.getByRole("button", { name: /t1\.html/ }));
    const dialog = screen.getByRole("dialog");
    const frame = within(dialog).getByTitle(/پیش‌نمایش/);
    expect(frame.getAttribute("sandbox")).toBe("");
    expect((window as unknown as { __pwned?: boolean }).__pwned).toBeUndefined();

    fireEvent.click(within(dialog).getByRole("tab", { name: /کد/ }));
    const code = within(dialog).getByLabelText("محتوای خروجی");
    expect(code.textContent).toContain("<script>");
    expect(code.querySelector("script")).toBeNull();
  });

  it("keeps blocked and failed tasks visible with the host's reason after settle", () => {
    const events = [
      started(1, "t1", 0),
      produced(2, "t1", 10_000, "خروجی نامعتبر", { observed: "failure", error_code: "provider_timeout" }),
      event(3, "mission_failed", { error_message: "provider_timeout" }, 12_000),
    ];
    render(
      <NeuromeshConversation
        controller={controller({
          mission: mission({ status: "failed", finished_at: iso(12_000) }),
          events,
          result: { tasks: [{ task_id: "t2", status: "blocked", failure_reason: "وابستگی شکست خورد" }] },
        })}
        onOpenExplorer={noop}
      />,
    );

    expect(screen.getAllByText("ناموفق").length).toBeGreaterThan(0);
    expect(screen.getByText(/provider_timeout/)).toBeTruthy();
  });
});

describe("AgentActivitySheet dock", () => {
  it("renders nothing when there is no mission, so Agent Light and chat stay unchanged", () => {
    const { container } = render(<AgentActivityDock controller={controller({ mission: null, events: [] })} />);
    expect(container.firstChild).toBeNull();
  });

  it("shows every active specialist, its status and the mission clock while running", () => {
    render(<AgentActivityDock controller={controller()} />);
    const sheet = screen.getByRole("region", { name: "وضعیت زنده اجرای Agent Pro" });

    expect(within(sheet).getByText("Analysis Specialist")).toBeTruthy();
    expect(within(sheet).getByText("Research Specialist")).toBeTruthy();
    expect(within(sheet).getByText("نیازمندی‌ها را استخراج کن")).toBeTruthy();
    expect(within(sheet).getAllByText("در حال انجام").length).toBeGreaterThanOrEqual(2);
    expect(within(sheet).getByText(/^\d{2,}:\d{2}:\d{2}$/)).toBeTruthy();
    expect(within(sheet).queryAllByRole("progressbar")).toHaveLength(0);
  });

  it("opens the task drawer from the sheet with real timestamps and dependencies", () => {
    render(<AgentActivityDock controller={controller()} />);
    const sheet = screen.getByRole("region", { name: "وضعیت زنده اجرای Agent Pro" });
    fireEvent.click(within(sheet).getByText("Research Specialist"));

    const drawer = screen.getByRole("dialog", { name: /جزئیات تسک Research Specialist/ });
    expect(within(drawer).getByText("مراجع را جمع‌آوری کن")).toBeTruthy();
    expect(within(drawer).getByText("دریافت از")).toBeTruthy();
    expect(within(drawer).getByText("Analysis Specialist")).toBeTruthy();
    expect(within(drawer).getAllByText("در حال اجرا").length).toBeGreaterThan(0);
    expect(within(drawer).getByText(/سپری‌شده|مدت/)).toBeTruthy();
  });

  it("shows the finished mission with its settled steps and the real delivered file", () => {
    const events = [
      started(1, "t1", 0),
      started(2, "t2", 5_000),
      produced(3, "t1", 42_000, "تحلیل", { latency_ms: 42_000 }),
      produced(4, "t2", 72_000, "گزارش", { latency_ms: 67_000 }),
      event(5, "mission_completed", {}, 90_000),
    ];
    render(
      <AgentActivityDock
        controller={controller({ mission: mission({ status: "completed", finished_at: iso(90_000) }), events })}
      />,
    );
    const sheet = screen.getByRole("region", { name: "وضعیت زنده اجرای Agent Pro" });
    fireEvent.click(within(sheet).getByRole("button", { name: /Agent Pro/ }));

    expect(within(sheet).getAllByText("تکمیل شد").length).toBeGreaterThan(0);
    expect(within(sheet).getByText("تحویل نهایی")).toBeTruthy();
    expect(within(sheet).getByText("t2.md")).toBeTruthy();
    expect(within(sheet).getAllByText(/^\d{2,}:\d{2}:\d{2}$/).length).toBeGreaterThan(0);
  });
});
