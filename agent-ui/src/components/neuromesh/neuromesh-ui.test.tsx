// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NeuromeshConversation } from "./NeuromeshConversation";
import { MissionExplorer } from "./MissionExplorer";
import type { NeuromeshController } from "../../hooks/useNeuromeshMission";
import type { NeuromeshCatalog, NeuromeshHierarchy, NeuromeshMission } from "../../api/neuromesh";

const mission: NeuromeshMission = {
  object: "neuromesh.mission",
  id: "msn_9",
  status: "running",
  mode: "pro",
  objective: "ساخت گزارش",
  model_route: "freepi:particle",
  domains: ["backend"],
  plan: null,
  brief: null,
  execution: {
    mode: "pro",
    configuration: { policy: "manual" },
    resolution: {
      roles: {
        central_brain: {
          route: "freepi:particle",
          route_source: "pin",
          analysis_level: "HIGH",
          analysis: { unsupported: ["max_tokens"] },
        },
      },
    },
  },
  pause_requested: false,
  cancellation_requested: false,
  error: null,
  created_at: "2026-12-07T00:00:00Z",
  updated_at: "2026-12-07T00:00:00Z",
  finished_at: null,
  links: {},
};

const catalog: NeuromeshCatalog = {
  object: "neuromesh.catalog",
  modes: [{ mode: "pro", endpoint: "/v1/neuromesh/missions" }],
  roles: ["central_brain", "specialist", "verifier"],
  analysis_levels: [
    { level: "LOW", token_budget: 512, verification_samples: 0 },
    { level: "HIGH", token_budget: 2048, verification_samples: 3 },
  ],
  routes: ["freepi:particle"],
  providers: [{ id: "freepi", name: "FreePi", integration: "bridge", lifecycle: "ready", models: [], models_known: false }],
};

const hierarchy: NeuromeshHierarchy = {
  object: "neuromesh.hierarchy",
  mission_id: "msn_9",
  status: "running",
  mode: "pro",
  policy: "manual",
  capabilities: { max_tokens: true, reasoning: false },
  nodes: [
    { id: "central", kind: "central_brain", label: "مغز مرکزی", parent_id: null, domain: null, role: "central_brain", route: "freepi:particle", route_source: "pin", analysis_level: "HIGH", analysis_applied: ["prompt"], analysis_unsupported: [], state: "running", tasks: [] },
    { id: "team:backend", kind: "team_brain", label: "تیم بک‌اند", parent_id: "central", domain: "backend", role: "specialist", route: "freepi:particle", route_source: "default", analysis_level: "MEDIUM", analysis_applied: ["prompt"], analysis_unsupported: [], state: "planned", tasks: [] },
    { id: "agent:backend:1", kind: "specialist", label: "متخصص بک‌اند", parent_id: "team:backend", domain: "backend", role: "specialist", route: null, route_source: null, analysis_level: null, analysis_applied: [], analysis_unsupported: [], state: "planned", tasks: [] },
  ],
  edges: [
    { from: "central", to: "team:backend" },
    { from: "team:backend", to: "agent:backend:1" },
  ],
};

function controller(overrides: Partial<NeuromeshController> = {}): NeuromeshController {
  const noop = vi.fn(async () => undefined);
  return {
    mission: null,
    events: [],
    hierarchy: null,
    result: null,
    catalog,
    connection: "idle",
    error: null,
    busy: false,
    stopState: "idle",
    start: noop,
    pause: noop,
    resume: noop,
    cancel: noop,
    approval: { pending: null, state: "idle", error: null },
    grantApproval: noop,
    rejectApproval: noop,
    reconfigure: noop,
    refreshHierarchy: noop,
    forget: vi.fn(),
    missions: [],
    openMission: async () => {},
    ...overrides,
  };
}

afterEach(cleanup);

describe("NeuromeshConversation", () => {
  it("shows no mission as no mission, never placeholder progress", () => {
    render(<NeuromeshConversation controller={controller()} onOpenExplorer={vi.fn()} />);
    expect(screen.queryByText("بدون مأموریت")).toBeNull();
    expect(screen.queryByText(/هیچ اجرای جایگزینی انجام نمی‌شود/)).toBeNull();
    expect(screen.queryByText("ایجنت حرفه‌ای")).toBeNull();
    expect(screen.queryByText("در حال اجرا")).toBeNull();
    expect((screen.getByRole("button", { name: "کاوشگر NeuroMesh" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("renders the real status, role resolution and stored events", () => {
    render(
      <NeuromeshConversation
        controller={controller({
          mission,
          connection: "streaming",
          events: [
            { mission_id: "msn_9", seq: 1, kind: "mission_created", payload: {}, created_at: "2026-12-07T00:00:01Z" },
            { mission_id: "msn_9", seq: 2, kind: "execution_resolved", payload: { route: "freepi:particle" }, created_at: "2026-12-07T00:00:02Z" },
          ],
        })}
        onOpenExplorer={vi.fn()}
      />,
    );
    // The header no longer repeats the lifecycle and mission id; the explorer
    // button is the mission-scoped control this view still exposes.
    expect(screen.queryByText("msn_9")).toBeNull();
    expect((screen.getByRole("button", { name: "کاوشگر NeuroMesh" }) as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(document.querySelector(".nm-audit > summary") as Element);

    expect(screen.getAllByText("freepi:particle").length).toBeGreaterThan(0);
    expect(screen.getByText("مسیر مدل‌ها تعیین شد")).toBeTruthy();
    expect(screen.getByText("مأموریت ایجاد شد")).toBeTruthy();
    expect(screen.getByText("بدون پشتیبانی: max_tokens")).toBeTruthy();
  });

  it("keeps only the explorer: cancellation lives in the composer, not the header", () => {
    render(<NeuromeshConversation controller={controller({ mission })} onOpenExplorer={vi.fn()} />);
    // The header carries no Stop/Cancel/Resume control any more; the composer's
    // send button is the one place that stops a running mission.
    expect(screen.queryByLabelText("لغو مأموریت")).toBeNull();
    expect(screen.queryByLabelText("توقف عملیات")).toBeNull();
    expect((screen.getByLabelText("کاوشگر NeuroMesh") as HTMLButtonElement).disabled).toBe(false);
    // Team Manager and the execution Settings drawer are gone: the three
    // composer menus own those controls now.
    expect(screen.queryByLabelText("مدیر تیم")).toBeNull();
    expect(screen.queryByLabelText("تنظیمات اجرا")).toBeNull();
  });
});

const approvalPending = {
  approval_id: "apr_1",
  run_id: "run_1",
  tools: ["shell.exec"],
  reason: "ابزار حساس shell.exec روی این اجرا مجاز نیست",
  requested_at: "2026-12-11T00:00:00Z",
  decided: null,
  decided_at: null,
};

describe("NeuromeshConversation — sensitive-tool approval", () => {
  it("shows the park as its own lifecycle status, never as failure", () => {
    render(
      <NeuromeshConversation
        controller={controller({
          approval: { pending: approvalPending, state: "idle", error: null },
          mission: {
            ...mission,
            status: "paused",
            lifecycle_status: "approval_required",
            terminal: false,
            runner_run_id: "run_1",
            pending_approval: approvalPending,
          },
        })}
        onOpenExplorer={vi.fn()}
      />,
    );
    expect(screen.getByText("این اجرا پیش از استفاده از ابزار حساس منتظر تأیید شماست")).toBeTruthy();
    expect(screen.queryByText("ناموفق")).toBeNull();
    expect(screen.getByTestId("nm-approval")).toBeTruthy();
    expect(screen.getByText("shell.exec")).toBeTruthy();
    expect(screen.getByText("apr_1")).toBeTruthy();
    expect(screen.getByText("run_1")).toBeTruthy();
  });

  it("grants and rejects through the controller, disabling while in flight", () => {
    const grantApproval = vi.fn(async () => undefined);
    const rejectApproval = vi.fn(async () => undefined);
    const parked = {
      ...mission,
      status: "paused" as const,
      lifecycle_status: "approval_required" as const,
      terminal: false,
      runner_run_id: "run_1",
      pending_approval: approvalPending,
    };

    const { rerender } = render(
      <NeuromeshConversation
        controller={controller({ mission: parked, approval: { pending: approvalPending, state: "idle", error: null }, grantApproval, rejectApproval })}
        onOpenExplorer={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByText("اجازه بده و همین اجرا را ادامه بده"));
    expect(grantApproval).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("رد کن"));
    expect(rejectApproval).toHaveBeenCalledTimes(1);

    rerender(
      <NeuromeshConversation
        controller={controller({ mission: parked, approval: { pending: approvalPending, state: "granting", error: null }, grantApproval, rejectApproval })}
        onOpenExplorer={vi.fn()}
      />,
    );
    const granting = screen.getByText("در حال ثبت اجازه…") as HTMLButtonElement;
    const rejecting = screen.getByText("رد کن") as HTMLButtonElement;
    expect(granting.disabled).toBe(true);
    expect(rejecting.disabled).toBe(true);
  });
});

describe("MissionExplorer", () => {
  it("shows no invented teams when there is no hierarchy", () => {
    render(<MissionExplorer open onClose={vi.fn()} hierarchy={null} onRefresh={vi.fn()} />);
    expect(screen.getByText(/چیزی برای نمایش وجود ندارد/)).toBeTruthy();
  });

  it("renders the real organization with its live task states", () => {
    render(<MissionExplorer open onClose={vi.fn()} hierarchy={hierarchy} onRefresh={vi.fn()} />);
    expect(screen.getByText("مغز مرکزی")).toBeTruthy();
    expect(screen.getByText("تیم بک‌اند")).toBeTruthy();
    expect(screen.getByText("متخصص بک‌اند")).toBeTruthy();
  });

  it("stays read-only: no team settings, skills or model assignment controls", () => {
    render(<MissionExplorer open onClose={vi.fn()} hierarchy={hierarchy} onRefresh={vi.fn()} />);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByText(/استعداد|تخصص‌ها/)).toBeNull();
  });
});
