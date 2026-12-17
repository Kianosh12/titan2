import { describe, expect, it } from "vitest";
import type { MissionDocument, MissionProgress, MissionTaskState } from "../../api/missions";
import type { MissionTaskView, MissionWorkspace } from "../../hooks/mission-workspace";
import { emptyWorkspace } from "../../hooks/mission-workspace";
import {
  activityTimeline,
  buildTaskGraph,
  eventDetail,
  formatDuration,
  lifecycleLabel,
  lifecycleStatus,
  missionElapsedMs,
  parsePlanTasks,
  pauseObservedAt,
  progressPercent,
  recoveryReasons,
  runLabel,
  runStatus,
  statusTone,
  taskDurationMs,
  verificationReasons,
} from "./mission-view";

function planDoc(tasks: unknown[], version = 2): MissionDocument<unknown> {
  return {
    kind: "plan",
    version,
    reason: null,
    created_at: "2026-11-28T10:00:00.000Z",
    payload: {
      plan: {
        objective: "ساخت",
        mode: "mission",
        direct_response: null,
        tasks,
        synthesis_agent: "lead",
      },
      validation: null,
    },
  };
}

function planTask(task_id: string, depends_on: string[] = []) {
  return {
    task_id,
    agent_id: "web-dev",
    objective: `هدف ${task_id}`,
    expected_output: "فایل",
    depends_on,
    acceptance_criteria: [`${task_id} کار می‌کند`],
    required_tools: ["write_file"],
    requirement_ids: ["R1"],
  };
}

function taskView(task_id: string, patch: Partial<MissionTaskView> = {}): MissionTaskView {
  return {
    plan_version: 2,
    task_id,
    agent_id: "web-dev",
    assigned_agent: "web-dev",
    status: "completed",
    attempts: 1,
    tools_used: ["write_file"],
    content_chars: 10,
    execution_status: "executed",
    error: null,
    started_at: "2026-11-28T10:00:00.000Z",
    finished_at: "2026-11-28T10:00:30.000Z",
    updated_at: "2026-11-28T10:00:30.000Z",
    attempt_details: [],
    version: "2026-11-28T10:00:30.000Z",
    ...patch,
  };
}

describe("Phase G3 — plan reading", () => {
  it("keeps the stored dependencies and acceptance criteria", () => {
    const tasks = parsePlanTasks(planDoc([planTask("T1"), planTask("T2", ["T1"])]));
    expect(tasks).toHaveLength(2);
    expect(tasks[1]?.depends_on).toEqual(["T1"]);
    expect(tasks[1]?.acceptance_criteria).toEqual(["T2 کار می‌کند"]);
    expect(tasks[1]?.required_tools).toEqual(["write_file"]);
  });

  it("drops malformed entries instead of inventing their fields", () => {
    const tasks = parsePlanTasks(
      planDoc([{ objective: "بدون شناسه" }, { task_id: "T1", depends_on: "T0" }, null]),
    );
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.depends_on).toEqual([]);
    expect(tasks[0]?.acceptance_criteria).toEqual([]);
    expect(tasks[0]?.agent_id).toBe("");
  });

  it("returns nothing when no plan was stored", () => {
    expect(parsePlanTasks(null)).toEqual([]);
  });
});

describe("Phase G3 — task graph", () => {
  it("places tasks on the longest dependency chain and joins their rows", () => {
    const nodes = buildTaskGraph(
      parsePlanTasks(planDoc([planTask("T1"), planTask("T2", ["T1"]), planTask("T3", ["T2", "T1"])])),
      [taskView("T1"), taskView("T2", { status: "running", finished_at: null })],
    );
    expect(nodes.map((node) => [node.task_id, node.level])).toEqual([
      ["T1", 0],
      ["T2", 1],
      ["T3", 2],
    ]);
    expect(nodes[0]?.view?.status).toBe("completed");
    expect(nodes[1]?.view?.status).toBe("running");
    expect(nodes[2]?.view).toBeNull();
  });

  it("ignores dependencies that name an unknown task", () => {
    const nodes = buildTaskGraph(parsePlanTasks(planDoc([planTask("T1", ["GHOST"])])), []);
    expect(nodes[0]?.level).toBe(0);
    expect(nodes[0]?.depends_on).toEqual(["GHOST"]);
  });

  it("does not hang on a cycle in the stored plan", () => {
    const nodes = buildTaskGraph(
      parsePlanTasks(planDoc([planTask("A", ["B"]), planTask("B", ["A"])])),
      [],
    );
    expect(nodes).toHaveLength(2);
    // A cycle must terminate with real, bounded levels: no Infinity, no negative
    // or fractional depth, and never deeper than the number of tasks.
    for (const node of nodes) {
      expect(Number.isInteger(node.level)).toBe(true);
      expect(node.level).toBeGreaterThanOrEqual(0);
      expect(node.level).toBeLessThanOrEqual(nodes.length);
    }
  });

  it("joins rows of the latest plan version only", () => {
    const nodes = buildTaskGraph(parsePlanTasks(planDoc([planTask("T1")])), [
      taskView("T1", { plan_version: 1, status: "failed" }),
      taskView("T1", { plan_version: 2, status: "completed" }),
    ]);
    expect(nodes[0]?.view?.status).toBe("completed");
  });
});

describe("Phase G3 — timings", () => {
  it("computes a task duration only from its own timestamps", () => {
    expect(taskDurationMs(taskView("T1"))).toBe(30000);
    expect(taskDurationMs(taskView("T1", { started_at: null }))).toBeNull();
    expect(taskDurationMs(null)).toBeNull();
  });

  it("measures the whole mission from the stored start to the stored finish", () => {
    const workspace: MissionWorkspace = {
      ...emptyWorkspace(),
      mission_id: "m1",
      created_at: "2026-11-28T10:00:00.000Z",
      runtime: {
        ...runtime({}),
        started_at: "2026-11-28T10:00:05.000Z",
        finished_at: "2026-11-28T10:02:05.000Z",
      },
    };
    expect(missionElapsedMs(workspace, Date.parse("2026-11-28T11:00:00.000Z"))).toBe(120000);
  });

  const timerWorkspace = (patch: Partial<NonNullable<MissionWorkspace["runtime"]>>): MissionWorkspace => ({
    ...emptyWorkspace(),
    mission_id: "m1",
    created_at: "2026-11-28T10:00:00.000Z",
    runtime: { ...runtime({}), started_at: "2026-11-28T10:00:05.000Z", ...patch },
  });

  it("freezes a paused mission at its pause timestamp, whatever now is", () => {
    const workspace = timerWorkspace({ lifecycle_status: "paused", paused_at: "2026-11-28T10:03:05.000Z", pause_reason: "awaiting sensitive-tool approval" });
    const early = missionElapsedMs(workspace, Date.parse("2026-11-28T10:10:00.000Z"));
    const late = missionElapsedMs(workspace, Date.parse("2026-11-28T18:00:00.000Z"));
    expect(early).toBe(180000);
    expect(late).toBe(early);
  });

  it("lets a running mission's timer advance with now", () => {
    const workspace = timerWorkspace({ lifecycle_status: "running" });
    expect(missionElapsedMs(workspace, Date.parse("2026-11-28T10:01:05.000Z"))).toBe(60000);
    expect(missionElapsedMs(workspace, Date.parse("2026-11-28T10:02:05.000Z"))).toBe(120000);
  });

  it("ends completed, failed and cancelled missions at their stored finish", () => {
    for (const lifecycle_status of ["completed", "failed", "cancelled"]) {
      const workspace = timerWorkspace({ lifecycle_status, finished_at: "2026-11-28T10:04:05.000Z" });
      expect(missionElapsedMs(workspace, Date.parse("2026-11-28T12:00:00.000Z"))).toBe(240000);
    }
  });

  it("returns null when the timestamp a stopped mission needs is missing", () => {
    const paused = timerWorkspace({ lifecycle_status: "paused", paused_at: null });
    const finished = timerWorkspace({ lifecycle_status: "completed", finished_at: null });
    expect(missionElapsedMs(paused, Date.parse("2026-11-28T12:00:00.000Z"))).toBeNull();
    expect(missionElapsedMs(finished, Date.parse("2026-11-28T12:00:00.000Z"))).toBeNull();
  });

  it("falls back to the pause time the status history recorded", () => {
    const workspace: MissionWorkspace = {
      ...timerWorkspace({ lifecycle_status: "paused", paused_at: null, pause_reason: "awaiting sensitive-tool approval" }),
      history: [
        { from: "running", to: "recovering", reason: "recovery", at: "2026-11-28T10:02:35.000Z" },
        { from: "recovering", to: "paused", reason: "awaiting sensitive-tool approval", at: "2026-11-28T10:03:05.000Z" },
      ],
    };
    const early = missionElapsedMs(workspace, Date.parse("2026-11-28T10:10:00.000Z"));
    expect(early).toBe(180000);
    expect(missionElapsedMs(workspace, Date.parse("2026-11-28T18:00:00.000Z"))).toBe(early);
  });

  it("keeps a stored paused_at ahead of the history fallback", () => {
    const workspace: MissionWorkspace = {
      ...timerWorkspace({ lifecycle_status: "paused", paused_at: "2026-11-28T10:03:05.000Z" }),
      history: [{ from: "running", to: "paused", reason: "pause", at: "2026-11-28T11:00:00.000Z" }],
    };
    expect(missionElapsedMs(workspace, Date.parse("2026-11-28T18:00:00.000Z"))).toBe(180000);
  });

  it("ignores a pause entry the mission already moved on from", () => {
    const workspace: MissionWorkspace = {
      ...timerWorkspace({ lifecycle_status: "paused", paused_at: null }),
      history: [
        { from: "running", to: "paused", reason: "pause", at: "2026-11-28T10:03:05.000Z" },
        { from: "paused", to: "running", reason: "resumed", at: "2026-11-28T10:05:05.000Z" },
      ],
    };
    expect(missionElapsedMs(workspace, Date.parse("2026-11-28T18:00:00.000Z"))).toBeNull();
  });

  it("ignores pause entries without a usable timestamp", () => {
    expect(pauseObservedAt([])).toBeNull();
    expect(pauseObservedAt([{ from: "running", to: "paused", reason: "pause", at: "" }])).toBeNull();
    expect(pauseObservedAt([{ from: "running", to: "paused", reason: "pause", at: "not-a-date" }])).toBeNull();
    const workspace: MissionWorkspace = {
      ...timerWorkspace({ lifecycle_status: "paused", paused_at: null }),
      history: [{ from: "running", to: "paused", reason: "pause", at: "not-a-date" }],
    };
    expect(missionElapsedMs(workspace, Date.parse("2026-11-28T18:00:00.000Z"))).toBeNull();
  });

  it("leaves the elapsed time null when the mission never started", () => {
    const workspace: MissionWorkspace = { ...emptyWorkspace(), mission_id: "m1", created_at: null };
    expect(missionElapsedMs(workspace, Date.now())).toBeNull();
  });

  it("formats durations without inventing precision", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(65000)).toBe("1:05");
    expect(formatDuration(3723000)).toBe("1:02:03");
    expect(formatDuration(null)).toBeNull();
  });
});

describe("Phase G3 — statuses", () => {
  it("reports lifecycle states independently and keeps approval_required as itself", () => {
    const workspace: MissionWorkspace = {
      ...emptyWorkspace(),
      mission_id: "m1",
      status: "running",
      run_status: "approval_required",
      runtime: runtime({ lifecycle_status: "recovering" }),
    };
    expect(lifecycleStatus(workspace)).toBe("recovering");
    expect(lifecycleLabel("recovering")).toBe("در حال بازیابی");
    expect(runStatus(workspace)).toBe("approval_required");
    expect(runLabel("approval_required")).toBe("نیازمند تأیید");
    expect(runLabel("approval_required")).not.toBe(runLabel("blocked"));
    expect(runLabel("approval_required")).not.toBe(runLabel("failed"));
    expect(statusTone("approval_required")).toBe("warn");
    expect(lifecycleLabel("paused")).toBe("متوقف‌شده");
    expect(lifecycleLabel("verifying")).toBe("در حال بررسی");
  });

  it("keeps an unknown status verbatim instead of guessing one", () => {
    expect(lifecycleLabel("quarantined")).toBe("quarantined");
  });

  it("derives the percent from real per-task progress rows", () => {
    const base = { ...emptyWorkspace(), mission_id: "m1" };
    const row = (status: string): MissionTaskState => ({
      task_id: "t1", agent_id: "web-dev", status, attempts: 1, assigned_agent: "web-dev", tools_used: [], content_chars: 0, execution_status: null, error: null,
    });
    expect(progressPercent({ ...base, progress: [row("completed"), row("completed")] })).toBe(100);
    expect(progressPercent({ ...base, progress: [row("completed"), row("cancelled")] })).toBe(50);
    // A still-running plan has no defined percent — never an estimate.
    expect(progressPercent({ ...base, progress: [row("completed"), row("running")] })).toBeNull();
  });

  it("keeps the percent null for anything that is not the per-task array", () => {
    const base = { ...emptyWorkspace(), mission_id: "m1" };
    expect(progressPercent(base)).toBeNull();
    expect(
      progressPercent({ ...base, runtime: runtime({ progress: [] }) }),
    ).toBeNull();
    const legacyShape = { percent: 42, tasks: [] } as unknown as MissionProgress;
    expect(progressPercent({ ...base, progress: legacyShape })).toBeNull();
    expect(progressPercent({ ...base, runtime: runtime({ progress: legacyShape }) })).toBeNull();
  });
});

describe("Phase G3 — activity, verification, recovery", () => {
  it("labels real events and keeps only the values they carry", () => {
    const entries = activityTimeline([
      {
        key: "e1",
        id: 1,
        event_id: "ev-1",
        run_id: "r1",
        seq: 1,
        type: "task_started",
        task_id: "T1",
        agent_id: "web-dev",
        timestamp: "2026-11-28T10:00:10.000Z",
        data: { tool_id: "write_file", status: "ok" },
      },
      {
        key: "e2",
        id: 2,
        event_id: "ev-2",
        run_id: "r1",
        seq: 2,
        type: "task_failed",
        task_id: "T1",
        agent_id: "web-dev",
        timestamp: "2026-11-28T10:01:10.000Z",
        data: { error: "exit code 1" },
      },
    ]);
    expect(entries[0]?.label).toBe("شروع تسک");
    expect(entries[0]?.detail).toBe("write_file — ok");
    expect(entries[1]?.label).toBe("شکست تسک");
    expect(entries[1]?.detail).toBe("exit code 1");
    expect(entries[0]?.time).not.toBeNull();
  });

  it("returns no detail when the event carries none", () => {
    expect(
      eventDetail({
        key: "e3",
        id: null,
        event_id: null,
        run_id: null,
        seq: null,
        type: "mission_started",
        task_id: null,
        agent_id: null,
        timestamp: null,
        data: null,
      }),
    ).toBeNull();
  });

  it("reports verification and recovery reasons exactly as stored", () => {
    expect(
      verificationReasons({
        ok: false,
        mission_id: "m1",
        plan_valid: true,
        required_task_ids: [],
        optional_task_ids: [],
        missing_required_tasks: [],
        failed_tasks: [],
        missing_deliverables: [],
        uncovered_requirements: [],
        uncovered_must_requirements: [],
        criteria: [],
        unverified_criteria: [],
        review_verdict: null,
        evidence: [],
        reasons: ["T2 failed", "deliverable missing"],
      }),
    ).toEqual(["T2 failed", "deliverable missing"]);
    expect(recoveryReasons({ action: "stop", decisions: [], reasons: ["attempts exhausted"] })).toEqual([
      "attempts exhausted",
    ]);
    expect(verificationReasons(null)).toEqual([]);
    expect(recoveryReasons(null)).toEqual([]);
  });
});

function runtime(patch: Record<string, unknown>) {
  return {
    mission_id: "m1",
    run_id: "r1",
    lifecycle_status: "running",
    legacy_status: null,
    objective: "هدف",
    degraded: false,
    degraded_reason: null,
    pause_reason: null,
    failure_reason: null,
    recovery: null,
    verification: null,
    progress: null,
    history: [],
    revision: 1,
    started_at: null,
    paused_at: null,
    finished_at: null,
    created_at: "2026-11-28T10:00:00.000Z",
    updated_at: "2026-11-28T10:00:00.000Z",
    ...patch,
  } as MissionWorkspace["runtime"] & Record<string, unknown>;
}
