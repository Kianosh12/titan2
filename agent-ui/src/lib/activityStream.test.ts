import { describe, expect, it } from "vitest";
import type { NeuromeshEvent, NeuromeshMission, NeuromeshMissionStatus } from "../api/neuromesh";
import { buildMissionTimeline } from "./missionTimeline";
import { buildActivityStream } from "./activityStream";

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

const produced = (seq: number, taskId: string, offsetMs: number, body: string) =>
  event(seq, "artifact.produced", { task_id: taskId, artifact: body, storage_path: `artifacts/${taskId}.md`, produced_at: iso(offsetMs), observed: "success" }, offsetMs);

const streamOf = (events: NeuromeshEvent[], overrides: Partial<Parameters<typeof buildMissionTimeline>[0]> = {}) =>
  buildActivityStream(buildMissionTimeline({ mission: mission(), events, now: T0 + 60_000, ...overrides }), events);

describe("buildActivityStream — steps", () => {
  it("keeps one step per task with a stable key when the log is replayed", () => {
    const events = [started(1, "t1", 0), started(2, "t2", 5_000)];
    const once = streamOf(events);
    const replayed = streamOf([...events, ...events]);

    const taskSteps = once.steps.filter((step) => step.taskId !== null);
    expect(taskSteps.map((step) => step.key)).toEqual(["task:t1", "task:t2"]);
    expect(replayed.steps.map((step) => step.key)).toEqual(once.steps.map((step) => step.key));
    expect(replayed.steps).toHaveLength(once.steps.length);
  });

  it("lands a tool call on the task that ran it and names the real error", () => {
    const events = [
      started(1, "t1", 0),
      event(2, "tool_call", { task_id: "t1", call_id: "c1", tool_id: "read_file", arguments: { path: "src/app.ts" } }, 1_000),
      event(3, "tool_result", { task_id: "t1", call_id: "c1", status: "error", error: "ENOENT: no such file" }, 2_000),
    ];
    const step = streamOf(events).steps.find((item) => item.key === "task:t1")!;

    expect(step.lines[0]!.text).toContain("فراخوان ابزار");
    const call = step.lines.find((line) => line.text === "خواندن فایل «app.ts»");
    expect(call).toBeDefined();
    expect(call?.icon).toBe("file");
    const error = step.lines.find((line) => line.text.startsWith("خطا:"));
    expect(error!.text).toContain("ENOENT");
    expect(error!.tone).toBe("danger");
  });

  it("names a placeholder directory without an empty quote and labels the tool in Persian", () => {
    const events = [
      started(1, "t1", 0),
      event(2, "tool_call", { task_id: "t1", call_id: "c1", tool_id: "dev_server_start", arguments: { cwd: ".", path: "." } }, 1_000),
    ];
    const step = streamOf(events).steps.find((item) => item.key === "task:t1")!;
    const call = step.lines.find((line) => line.icon === "terminal" && line.text.startsWith("راه‌اندازی پیش‌نمایش"));

    expect(call?.text).toBe("راه‌اندازی پیش‌نمایش");
  });

  it("shows the delivered file once on the delivery step, never twice", () => {
    const events = [
      started(1, "t1", 0),
      started(2, "t2", 5_000),
      produced(3, "t1", 42_000, "## تحلیل"),
      produced(4, "t2", 72_000, "# گزارش نهایی"),
      event(5, "mission_completed", {}, 90_000),
    ];
    const stream = streamOf(events, { mission: mission({ status: "completed", finished_at: iso(90_000) }) });
    const delivery = stream.steps.find((step) => step.key === "delivery")!;

    expect(delivery.status).toBe("done");
    expect(delivery.artifacts).toHaveLength(0);
    expect(stream.steps.flatMap((step) => step.artifacts.map((artifact) => artifact.filename))).toEqual(["t1.md", "t2.md"]);
    const delivered = stream.steps.flatMap((step) => step.lines).filter((line) => line.text.includes("فایل تحویل: t2.md"));
    expect(delivered).toHaveLength(1);
  });

  it("turns a failed review gate into a failed step with the host's verdict and reason", () => {
    const events = [
      started(1, "t1", 0),
      event(2, "review.gate_decided", { verdict: "needs_correction", gate_failed: true, reason: "خروجی معیار پذیرش را پوشش نمی‌دهد" }, 10_000),
      event(3, "verification.completed", { task_id: "t1", result: "fail", detail: "بدون آزمون" }, 11_000),
    ];
    const review = streamOf(events).steps.find((step) => step.key === "review")!;

    expect(review.status).toBe("failed");
    expect(review.lines.find((line) => line.id === "verdict")!.text).toBe("نیازمند اصلاح");
    expect(review.lines.some((line) => line.text.includes("معیار ردشده"))).toBe(true);
    expect(review.lines.find((line) => line.id === "reason")!.tone).toBe("danger");
  });

  it("delivers the result body as the artifact when the event carried none", () => {
    const events = [started(1, "t1", 0), started(2, "t2", 5_000), event(3, "mission_completed", {}, 20_000)];
    const stream = streamOf(events, {
      mission: mission({ status: "completed", finished_at: iso(20_000) }),
      result: { status: "completed", tasks: [{ task_id: "t2", status: "completed", content: "# گزارش نهایی" }] },
    });
    const delivery = stream.steps.find((step) => step.key === "delivery")!;

    expect(delivery.status).toBe("done");
    expect(delivery.lines.some((line) => line.text.includes("فایل تحویل: t2.md"))).toBe(true);
    expect(stream.artifacts.map((artifact) => artifact.body)).toContain("# گزارش نهایی");
  });

  it("settles the delivery of a completed single-agent mission that planned no delivery task", () => {
    const solo = {
      version: 1,
      teams: [{ team_id: "solo", tasks: [{ task_id: "t1", agent_id: "frontend_engineer", action: "فرم لاگین را بساز", capability_id: "page" }] }],
    };
    const promised = {
      version: 1,
      teams: [{ team_id: "solo", tasks: [{ task_id: "t1", agent_id: "frontend_engineer", action: "فرم لاگین را بساز", capability_id: "page", delivery: true }] }],
    };
    const events = [started(1, "t1", 0), produced(2, "t1", 15_000, "<form>…</form>"), event(3, "mission_completed", {}, 20_000)];
    const build = (plan: unknown, files: number) =>
      buildActivityStream(
        buildMissionTimeline({ mission: mission({ status: "completed", finished_at: iso(20_000), plan }), events, now: T0 + 20_000 }),
        events,
        files,
      );

    const withFiles = build(solo, 2);
    const delivery = withFiles.steps.find((step) => step.key === "delivery")!;
    expect(withFiles.delivery?.state).toBe("not_delivered");
    expect(delivery.status).toBe("done");
    expect(delivery.subtitle).toBe("۲ خروجی");
    expect(delivery.lines.some((line) => line.text.includes("۲ فایل در کارگاه"))).toBe(true);
    expect(build(solo, 0).steps.find((step) => step.key === "delivery")!.status).toBe("done");

    const promisedWithoutFile = buildActivityStream(
      buildMissionTimeline({ mission: mission({ status: "completed", finished_at: iso(20_000), plan: promised }), events: [started(1, "t1", 0), event(2, "mission_completed", {}, 20_000)], now: T0 + 20_000 }),
      [started(1, "t1", 0), event(2, "mission_completed", {}, 20_000)],
      0,
    ).steps.find((step) => step.key === "delivery")!;
    expect(promisedWithoutFile.status).toBe("failed");
    expect(promisedWithoutFile.lines.some((line) => line.text.includes("برنگرداند"))).toBe(true);
  });

  it("keeps the supervisor's analysis and every team's specialists in one ordered path", () => {
    const flat = {
      version: 1,
      tasks: [
        { task_id: "t1", agent_id: "a1", action: "صفحه را بساز", domain: "analysis" },
        { task_id: "t2", agent_id: "a2", action: "تست کن", domain: "analysis", depends_on: ["t1"] },
      ],
    };
    const events = [
      event(1, "plan.committed", { plan: flat }, 2_000),
      started(2, "t1", 3_000),
      started(3, "t2", 4_000),
    ];
    const stream = streamOf(events, { mission: mission({ plan: flat }) });
    const analysis = stream.steps.find((step) => step.key === "analysis")!;
    const keys = stream.steps.map((step) => step.key);

    expect(analysis.subtitle).toContain("تحلیل کردم");
    expect(keys).toContain("team:analysis");
    expect(keys.indexOf("team:analysis")).toBeGreaterThan(keys.indexOf("plan"));
    expect(keys.indexOf("team:analysis")).toBeLessThan(keys.indexOf("task:t1"));
    expect(keys.indexOf("task:t1")).toBeLessThan(keys.indexOf("task:t2"));
    const team = stream.steps.find((step) => step.key === "team:analysis")!;
    expect(team.subtitle).toBeTruthy();
    expect(team.lines).toHaveLength(2);
  });

  it("keeps a running specialist visibly alive with the turn it is on right now", () => {
    const events = [
      started(1, "t1", 0),
      event(2, "agent.turn", { task_id: "t1", agent_id: "nod_a", attempt: 1, turn: 3, phase: "model_turn", tools: null }, 2_000),
      event(3, "agent.turn", { task_id: "t1", agent_id: "nod_a", attempt: 1, turn: 4, phase: "tool", tools: ["write_file"] }, 4_000),
    ];
    const step = streamOf(events).steps.find((item) => item.key === "task:t1")!;

    expect(step.status).toBe("running");
    expect(step.lines.map((line) => line.text)).toEqual(["تحلیل و تصمیم‌گیری · نوبت ۳", "اجرای ابزار: نوشتن فایل"]);
    expect(step.lines[1]!.icon).toBe("pen");
  });

  it("shows the running member's turn once, on the specialist row and never repeated on the team row", () => {
    const events = [
      started(1, "t1", 0),
      started(2, "t2", 1_000),
      event(3, "agent.turn", { task_id: "t2", agent_id: "nod_b", attempt: 1, turn: 7, phase: "tool", tools: ["terminal_exec"] }, 2_000),
    ];
    const stream = streamOf(events);
    const team = stream.steps.find((step) => step.key.startsWith("team:"))!;
    const specialist = stream.steps.find((step) => step.key === "task:t2")!;
    const live = specialist.lines[specialist.lines.length - 1]!;

    expect(team.status).toBe("running");
    expect(team.lines.some((line) => line.text.includes("اجرای ابزار: اجرای دستور"))).toBe(false);
    expect(live.tone).toBe("current");
    expect(live.text).toContain("اجرای ابزار: اجرای دستور");
    expect(live.icon).toBe("terminal");
    const repeats = stream.steps.flatMap((step) => step.lines).filter((line) => line.text.includes("اجرای ابزار: اجرای دستور"));
    expect(repeats).toHaveLength(1);
  });
});
