import { describe, expect, it } from "vitest";
import type { NeuromeshEvent, NeuromeshMission, NeuromeshMissionStatus } from "../api/neuromesh";
import { buildMissionTimeline } from "./missionTimeline";

const T0 = Date.parse("2026-12-08T03:00:00.000Z");
const iso = (offsetMs: number) => new Date(T0 + offsetMs).toISOString();

const PLAN = {
  version: 1,
  teams: [
    {
      team_id: "team_analysis",
      tasks: [
        { task_id: "t1", agent_id: "nod_a", domain: "analysis", action: "نیازمندی‌ها و معیار پذیرش را استخراج کن", capability_id: "requirements" },
        { task_id: "t2", agent_id: "nod_b", domain: "research", action: "مراجع و پیشینه را جمع‌آوری کن", capability_id: "sources", depends_on: ["t1"], delivery: true },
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

const start = (seq: number, taskId: string, offsetMs: number, extra: Record<string, unknown> = {}) =>
  event(seq, "task.started", { task_id: taskId, started_at: iso(offsetMs), route: "freepi:particle", attempt: 1, ...extra }, offsetMs);

const artifact = (seq: number, taskId: string, offsetMs: number, extra: Record<string, unknown> = {}) =>
  event(
    seq,
    "artifact.produced",
    {
      task_id: taskId,
      artifact: "## نتیجه\n\nمتن تحویل",
      storage_path: `artifacts/${taskId}.md`,
      storage_chars: 30,
      produced_at: iso(offsetMs),
      observed: "success",
      model_id: "freepi:particle",
      route: "freepi:particle",
      ...extra,
    },
    offsetMs,
  );

describe("buildMissionTimeline — live execution", () => {
  it("shows two specialists running in parallel with real start times and no invented percentage", () => {
    const events = [start(1, "t1", 0), start(2, "t2", 5_000)];
    const timeline = buildMissionTimeline({ mission: mission(), events, now: T0 + 30_000 });

    expect(timeline.activeTasks.map((task) => task.taskId)).toEqual(["t1", "t2"]);
    expect(timeline.tasks.map((task) => task.status)).toEqual(["running", "running"]);
    expect(timeline.tasks[0]!.startedAt).toBe(T0);
    expect(timeline.tasks[1]!.startedAt).toBe(T0 + 5_000);
    expect(timeline.tasks[0]!.durationMs).toBe(30_000);
    expect(timeline.tasks[1]!.durationMs).toBe(25_000);
    expect(timeline.tasks.every((task) => task.progress === null)).toBe(true);
    expect(timeline.progress).toBe(0);
    expect(timeline.elapsedMs).toBe(30_000);

    const specialistMessages = timeline.messages.filter((message) => message.speaker === "specialist");
    expect(specialistMessages).toHaveLength(2);
    expect(specialistMessages[0]!.author).toBe("Analysis Specialist");
    expect(specialistMessages[1]!.author).toBe("Research Specialist");
    expect(specialistMessages[0]!.status).toBe("running");
    expect(specialistMessages[0]!.taskId).toBe("t1");
    expect(specialistMessages[0]!.at).toBe(T0);
  });

  it("freezes each duration on completion and delivers the persisted file", () => {
    const events = [
      start(1, "t1", 0),
      start(2, "t2", 5_000),
      artifact(3, "t1", 42_000, { latency_ms: 42_000 }),
      artifact(4, "t2", 72_000, { latency_ms: 67_000 }),
      event(5, "mission_completed", {}, 90_000),
    ];
    const timeline = buildMissionTimeline({
      mission: mission({ status: "completed", finished_at: iso(90_000) }),
      events,
      now: T0 + 5_000_000,
    });

    expect(timeline.tasks.map((task) => task.status)).toEqual(["completed", "completed"]);
    expect(timeline.tasks.map((task) => task.durationMs)).toEqual([42_000, 67_000]);
    expect(timeline.progress).toBe(100);
    expect(timeline.elapsedMs).toBe(90_000);
    expect(timeline.delivery.state).toBe("delivered");
    expect(timeline.delivery.artifact?.filename).toBe("t2.md");
    expect(timeline.artifacts).toHaveLength(2);
  });

  it("marks a failed task with the host's own failure reason", () => {
    const events = [
      start(1, "t1", 0),
      artifact(2, "t1", 10_000, { observed: "failure", error_code: "provider_timeout" }),
      event(3, "mission_failed", { error_message: "provider_timeout" }, 12_000),
    ];
    const timeline = buildMissionTimeline({
      mission: mission({ status: "failed", finished_at: iso(12_000), error: { code: "provider_timeout", message: "timed out" } }),
      events,
      now: T0 + 60_000,
    });

    expect(timeline.tasks[0]!.status).toBe("failed");
    expect(timeline.tasks[0]!.failureReason).toBe("provider_timeout");
    expect(timeline.failedCount).toBe(1);
    expect(timeline.messages.some((message) => message.speaker === "supervisor" && message.status === "failed")).toBe(true);
  });

  it("reads blocked tasks from the result document only once the mission settled", () => {
    const events = [start(1, "t1", 0), artifact(2, "t1", 10_000), event(3, "mission_failed", {}, 20_000)];
    const result = {
      status: "failed",
      tasks: [
        { task_id: "t1", status: "succeeded" },
        { task_id: "t2", status: "blocked", failure_reason: "وابستگی به شکست خورد" },
      ],
    };
    const timeline = buildMissionTimeline({
      mission: mission({ status: "failed", finished_at: iso(20_000) }),
      events,
      result,
      now: T0 + 60_000,
    });

    const blocked = timeline.tasks.find((task) => task.taskId === "t2")!;
    expect(blocked.status).toBe("blocked");
    expect(blocked.failureReason).toBe("وابستگی به شکست خورد");
    expect(timeline.blockedCount).toBe(1);
    expect(timeline.tasks[0]!.status).toBe("completed");
  });
});

describe("buildMissionTimeline — reconnect and replay", () => {
  it("deduplicates replayed events by sequence so no message is shown twice", () => {
    const events = [start(1, "t1", 0), start(2, "t2", 5_000), artifact(3, "t1", 20_000)];
    const once = buildMissionTimeline({ mission: mission(), events, now: T0 + 30_000 });
    const replayed = buildMissionTimeline({ mission: mission(), events: [...events, ...events], now: T0 + 30_000 });

    expect(replayed.messages).toHaveLength(once.messages.length);
    const ids = replayed.messages.map((message) => message.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(replayed.tasks).toHaveLength(once.tasks.length);
  });

  it("keeps the original started_at after a reload so the timer continues instead of restarting", () => {
    const events = [start(1, "t1", 0)];
    const early = buildMissionTimeline({ mission: mission(), events, now: T0 + 10_000 });
    const later = buildMissionTimeline({ mission: mission(), events, now: T0 + 70_000 });

    expect(later.tasks[0]!.startedAt).toBe(early.tasks[0]!.startedAt);
    expect(early.tasks[0]!.durationMs).toBe(10_000);
    expect(later.tasks[0]!.durationMs).toBe(70_000);
  });
});

describe("buildMissionTimeline — artifacts and delivery", () => {
  const kinds: [string, string, string][] = [
    ["t_html", "```html\n<!doctype html><h1>سلام</h1>\n```", "html"],
    ["t_js", "```js\nconst answer = 42;\n```", "javascript"],
    ["t_text", "گزارش متنی بدون بلوک کد", "markdown"],
  ];

  it("derives the artifact kind from the real file content", () => {
    const planWithArtifacts = {
      version: 1,
      teams: [
        {
          team_id: "team_analysis",
          tasks: kinds.map(([taskId], index) => ({
            task_id: taskId,
            agent_id: `nod_${index}`,
            domain: "analysis",
            action: `خروجی ${taskId}`,
          })),
        },
      ],
    };
    const events = kinds.map(([taskId, body], index) => artifact(index + 1, taskId, index * 1_000, { artifact: body }));
    const timeline = buildMissionTimeline({
      mission: mission({ plan: planWithArtifacts }),
      events,
      now: T0 + 10_000,
    });

    const byTask = new Map(timeline.artifacts.map((item) => [item.taskId, item]));
    for (const [taskId, , kind] of kinds) {
      expect(byTask.get(taskId)!.kind).toBe(kind);
    }
    expect(byTask.get("t_html")!.body).toBe("<!doctype html><h1>سلام</h1>\n");
    expect(byTask.get("t_html")!.storagePath).toBe("artifacts/t_html.md");
  });

  it("reports a mission without an artifact as missing, never as delivered", () => {
    const events = [start(1, "t1", 0), event(2, "mission_completed", {}, 10_000)];
    const timeline = buildMissionTimeline({
      mission: mission({ status: "completed", finished_at: iso(10_000) }),
      events,
      now: T0 + 20_000,
    });

    expect(timeline.delivery.state).toBe("missing_artifact");
    expect(timeline.delivery.artifact).toBeNull();
    expect(timeline.artifacts).toHaveLength(0);
  });

  it("names the specialty the runtime selected, on the task and on its messages", () => {
    const events = [
      event(
        1,
        "specialist.selected",
        {
          assignments: [
            { task_id: "t1", agent_id: "nod_a", team_id: "brn_team-backend", specialty: "API Contracts" },
            { task_id: "t2", agent_id: "nod_b", team_id: "brn_team-architecture", specialty: "System Boundaries" },
          ],
        },
        0,
      ),
      start(2, "t1", 100, { specialty: "API Contracts", agent_name: "API Contracts — Lead" }),
      artifact(3, "t1", 1000),
    ];
    const timeline = buildMissionTimeline({ mission: mission(), events, now: T0 + 30_000 });

    expect(timeline.tasks.find((task) => task.taskId === "t1")!.specialty).toBe("API Contracts");
    expect(timeline.tasks.find((task) => task.taskId === "t2")!.specialty).toBe("System Boundaries");
    const selected = timeline.messages.find((message) => message.id === "evt-1")!;
    expect(selected.text).toContain("API Contracts");
    expect(selected.text).toContain("System Boundaries");
    const started = timeline.messages.find((message, index) => index > 0 && message.taskId === "t1")!;
    expect(started.subtitle).toBe("API Contracts");
    expect(timeline.tasks.find((task) => task.taskId === "t2")!.specialty).toBe("System Boundaries");
  });
});
