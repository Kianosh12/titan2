import { describe, it, expect } from "vitest";
import type { MissionEventRecord, MissionRuntime, MissionSnapshot, MissionTask } from "../api/missions";
import {
  APPROVAL_REQUIRED,
  applyEvent,
  applyStoredEvents,
  emptyWorkspace,
  mergeSnapshot,
  type MissionStreamEvent,
  type MissionWorkspace,
} from "./mission-workspace";

const T0 = "2026-11-28T04:00:00.000Z";

function task(overrides: Partial<MissionTask> = {}): MissionTask {
  return {
    plan_version: 1,
    task_id: "t-1",
    agent_id: "backend",
    assigned_agent: "backend",
    status: "pending",
    attempts: 0,
    tools_used: [],
    content_chars: 0,
    execution_status: null,
    error: null,
    result: null,
    started_at: null,
    finished_at: null,
    updated_at: "2026-11-28T04:00:05.000Z",
    attempt_details: [],
    ...overrides,
  };
}

function runtime(overrides: Partial<MissionRuntime> = {}): MissionRuntime {
  return {
    mission_id: "m-1",
    run_id: "r-1",
    lifecycle_status: "running",
    legacy_status: null,
    objective: "یک API بساز",
    degraded: false,
    degraded_reason: null,
    pause_reason: null,
    failure_reason: null,
    recovery: null,
    verification: null,
    progress: null,
    history: [{ from: "created", to: "running", reason: "plan validated", at: "2026-11-28T04:00:05.000Z" }],
    revision: 3,
    started_at: "2026-11-28T04:00:05.000Z",
    paused_at: null,
    finished_at: null,
    created_at: T0,
    updated_at: "2026-11-28T04:00:10.000Z",
    ...overrides,
  };
}

function snapshot(overrides: Partial<MissionSnapshot> = {}): MissionSnapshot {
  return {
    object: "mission",
    mission_id: "m-1",
    objective: "یک API بساز",
    status: "running",
    revision: 1,
    created_at: T0,
    updated_at: "2026-11-28T04:00:10.000Z",
    current_versions: { brief: 1, specification: 1, plan: 1 },
    cli_session_id: null,
    turn_token_budget: 10000,
    runtime: runtime(),
    brief: {
      kind: "brief",
      version: 1,
      reason: null,
      created_at: T0,
      payload: {
        mission_id: "m-1",
        version: 1,
        goal: "یک API بساز",
        constraints: [],
        non_goals: [],
        success_signals: ["GET /healthz پاسخ ۲۰۰ می‌دهد"],
        created_at: T0,
      },
    },
    specification: {
      kind: "specification",
      version: 1,
      reason: null,
      created_at: T0,
      payload: { mission_id: "m-1", version: 1, requirements: [], created_at: T0 },
    },
    plan: {
      kind: "plan",
      version: 1,
      reason: null,
      created_at: T0,
      payload: {
        plan: { objective: "یک API بساز", mode: "team", direct_response: null, tasks: [], synthesis_agent: "synthesis" },
        validation: null,
      },
    },
    tasks: [task()],
    evidence: [],
    counts: { tasks: 1, attempts: 0, evidence: 0, events: 0 },
    ...overrides,
  };
}

function stored(overrides: Partial<MissionEventRecord> = {}): MissionEventRecord {
  return {
    id: 1,
    event_id: "ev-1",
    run_id: "r-1",
    seq: 1,
    type: "mission_started",
    task_id: null,
    agent_id: null,
    plan_version: 1,
    timestamp: "2026-11-28T04:00:01.000Z",
    created_at: "2026-11-28T04:00:01.000Z",
    data: { mission_id: "m-1", objective: "یک API بساز" },
    ...overrides,
  };
}

function live(overrides: Partial<MissionStreamEvent> = {}): MissionStreamEvent {
  return { type: "task_started", event_id: "ev-2", run_id: "r-1", seq: 2, task_id: "t-1", timestamp: "2026-11-28T04:00:20.000Z", data: {}, ...overrides };
}

function hydrated(): MissionWorkspace {
  return mergeSnapshot(emptyWorkspace(), snapshot());
}

describe("mission workspace merge", () => {
  it("1. hydrates from the initial snapshot with stored values only", () => {
    const ws = hydrated();
    expect(ws.mission_id).toBe("m-1");
    expect(ws.status).toBe("running");
    expect(ws.revision).toBe(1);
    expect(ws.hydrated_at).toBe("2026-11-28T04:00:10.000Z");
    expect(ws.current_versions).toEqual({ brief: 1, specification: 1, plan: 1 });
    expect(ws.brief?.payload).toMatchObject({ goal: "یک API بساز" });
    expect(ws.tasks.map((t) => [t.task_id, t.status])).toEqual([["t-1", "pending"]]);
    // Nothing was filled in locally: no evidence, no verification, no recovery.
    expect(ws.evidence).toEqual([]);
    expect(ws.verification).toBeNull();
    expect(ws.recovery).toBeNull();
  });

  it("2. merges a live event into the snapshot state", () => {
    const ws = applyEvent(hydrated(), live({ type: "task_started" }));
    expect(ws.tasks[0]!.status).toBe("running");
    expect(ws.tasks[0]!.started_at).toBe("2026-11-28T04:00:20.000Z");
    expect(ws.events).toHaveLength(1);
    const withStatus = applyEvent(
      ws,
      live({ event_id: "ev-2b", type: "mission_status_changed", seq: 3, timestamp: "2026-11-28T04:00:21.000Z", data: { from: "running", to: "waiting", reason: "approval" } }),
    );
    expect(withStatus.status).toBe("waiting");
    expect(withStatus.history).toHaveLength(2);
  });

  it("3. refresh/recovery replaces documents and evidence, keeps the event log", () => {
    const live1 = applyEvent(hydrated(), live({ type: "task_completed", seq: 2, timestamp: "2026-11-28T04:00:30.000Z", data: { agent_id: "backend" } }));
    const refreshed = snapshot({
      revision: 2,
      updated_at: "2026-11-28T04:00:31.000Z",
      current_versions: { brief: 1, specification: 2, plan: 2 },
      runtime: runtime({ revision: 4, updated_at: "2026-11-28T04:00:31.000Z" }),
      tasks: [task({ status: "completed", updated_at: "2026-11-28T04:00:30.000Z", finished_at: "2026-11-28T04:00:30.000Z" })],
      evidence: [
        { id: 7, plan_version: 2, criterion_id: "R1.AC-1", task_id: "t-1", kind: "tool_execution", tool_id: "api-test", tool_call_id: "c-1", artifact_path: null, detail: "GET /healthz -> 200", created_at: "2026-11-28T04:00:30.000Z" },
      ],
      counts: { tasks: 1, attempts: 1, evidence: 1, events: 3 },
    });
    const ws = mergeSnapshot(live1, refreshed);
    expect(ws.revision).toBe(2);
    expect(ws.current_versions.plan).toBe(2);
    expect(ws.tasks[0]!.status).toBe("completed");
    expect(ws.evidence).toHaveLength(1);
    expect(ws.events).toHaveLength(1); // the live event was not dropped
    expect(ws.hydrated_at).toBe("2026-11-28T04:00:10.000Z"); // first hydration, not "now"
  });

  it("4. resume/multi-run keeps every run's events; seq restarting at 1 does not collapse them", () => {
    let ws = hydrated();
    ws = applyEvent(ws, live({ event_id: "run1-1", run_id: "r-1", seq: 1, type: "task_started" }));
    ws = applyEvent(ws, live({ event_id: "run1-2", run_id: "r-1", seq: 2, type: "task_completed", timestamp: "2026-11-28T04:01:00.000Z" }));
    // Resume is a new run: seq starts again at 1.
    ws = applyEvent(ws, live({ event_id: "run2-1", run_id: "r-2", seq: 1, type: "task_started", timestamp: "2026-11-28T04:02:00.000Z" }));
    ws = applyEvent(ws, live({ event_id: "run2-2", run_id: "r-2", seq: 2, type: "task_completed", timestamp: "2026-11-28T04:02:30.000Z" }));
    expect(ws.events.map((e) => e.key)).toEqual(["id:run1-1", "id:run1-2", "id:run2-1", "id:run2-2"]);
    expect(ws.tasks[0]!.status).toBe("completed");
    expect(ws.tasks[0]!.finished_at).toBe("2026-11-28T04:02:30.000Z");
  });

  it("5. a duplicate event changes nothing", () => {
    const first = applyEvent(hydrated(), live());
    const second = applyEvent(first, live());
    expect(second).toBe(first);
    expect(second.events).toHaveLength(1);
    // A stored row for the same event is the same event.
    const backfilled = applyStoredEvents(first, [stored({ id: 9, event_id: "ev-2", seq: 2, type: "task_started", task_id: "t-1", timestamp: "2026-11-28T04:00:20.000Z" })]);
    expect(backfilled.events).toHaveLength(1);
    expect(backfilled.tasks[0]!.version).toBe("2026-11-28T04:00:20.000Z");
  });

  it("6. an out-of-order event cannot roll state back", () => {
    const completedFirst = applyEvent(hydrated(), live({ type: "task_completed", timestamp: "2026-11-28T04:00:40.000Z" }));
    const late = applyEvent(completedFirst, live({ event_id: "ev-3", seq: 3, type: "task_started", timestamp: "2026-11-28T04:00:20.000Z" }));
    expect(late.tasks[0]!.status).toBe("completed");
    expect(late.tasks[0]!.version).toBe("2026-11-28T04:00:40.000Z");
    // The event itself is still recorded, ordered by when it happened.
    expect(late.events.map((e) => e.event_id)).toEqual(["ev-3", "ev-2"]);

    const finished = applyEvent(late, live({ event_id: "ev-4", seq: 4, type: "mission_status_changed", timestamp: "2026-11-28T04:00:50.000Z", data: { from: "running", to: "completed", reason: "settled" } }));
    const older = applyEvent(finished, live({ event_id: "ev-5", seq: 5, type: "mission_status_changed", timestamp: "2026-11-28T04:00:30.000Z", data: { from: "running", to: "waiting", reason: "late" } }));
    expect(older.status).toBe("completed");
  });

  it("7. a concurrent snapshot never overwrites a newer live event", () => {
    // The event lands while the refresh response is on its way.
    const withLive = applyEvent(hydrated(), live({ type: "task_completed", timestamp: "2026-11-28T04:00:40.000Z" }));
    // The snapshot was read before that event: revision 2, older task row.
    const stale = snapshot({
      revision: 2,
      updated_at: "2026-11-28T04:00:15.000Z",
      runtime: runtime({ revision: 4, history: [{ from: "created", to: "running", reason: "plan validated", at: "2026-11-28T04:00:05.000Z" }] }),
      tasks: [task({ status: "running", updated_at: "2026-11-28T04:00:20.000Z" })],
    });
    const ws = mergeSnapshot(withLive, stale);
    expect(ws.revision).toBe(2);
    expect(ws.status).toBe("running");
    expect(ws.tasks[0]!.status).toBe("completed");
    expect(ws.events).toHaveLength(1);
    // A snapshot older than the applied revision is ignored outright.
    expect(mergeSnapshot(ws, snapshot({ revision: 1 }))).toBe(ws);
  });

  it("8. disconnect/reconnect backfill loses nothing and duplicates nothing", () => {
    let ws = hydrated();
    ws = applyEvent(ws, live({ event_id: "ev-2", seq: 2 }));
    // Stream drops; events 3 and 4 happened while we were away.
    const backfill = [
      stored({ id: 11, event_id: "ev-2", seq: 2, type: "task_completed", task_id: "t-1", timestamp: "2026-11-28T04:00:40.000Z" }),
      stored({ id: 12, event_id: "ev-3", seq: 3, type: "task_completed", task_id: "t-1", timestamp: "2026-11-28T04:00:40.000Z", data: {} }),
      stored({ id: 13, event_id: "ev-4", seq: 4, type: "mission_status_changed", timestamp: "2026-11-28T04:00:41.000Z", data: { from: "running", to: "completed", reason: "settled" } }),
    ];
    const afterReconnect = applyStoredEvents(ws, backfill);
    expect(afterReconnect.events.map((e) => e.event_id)).toEqual(["ev-2", "ev-3", "ev-4"]);
    expect(afterReconnect.status).toBe("completed");
    // Re-reading the same page is a no-op.
    expect(applyStoredEvents(afterReconnect, backfill)).toBe(afterReconnect);
  });

  it("9. null and incomplete data stays null and never throws", () => {
    const bare = snapshot({
      runtime: null,
      brief: null,
      specification: null,
      plan: null,
      tasks: [],
      evidence: [],
    });
    const ws = mergeSnapshot(emptyWorkspace(), bare);
    expect(ws.runtime).toBeNull();
    expect(ws.brief).toBeNull();
    expect(ws.plan).toBeNull();
    expect(ws.verification).toBeNull();
    expect(ws.progress).toBeNull();
    expect(ws.tasks).toEqual([]);
    const withNullData = applyEvent(ws, { type: "task_failed", event_id: "ev-x", timestamp: "2026-11-28T05:00:00.000Z", task_id: "t-9", data: null });
    expect(withNullData.tasks).toHaveLength(1);
    expect(withNullData.tasks[0]).toMatchObject({ task_id: "t-9", status: "failed", attempts: 0, tools_used: [] });
    expect(withNullData.tasks[0]!.agent_id).toBeNull();
    expect(withNullData.verification).toBeNull();
  });

  it("preserves approval_required verbatim instead of coercing it to blocked", () => {
    const ws = applyEvent(hydrated(), live({ event_id: "ev-a", seq: 5, type: "mission_failed", timestamp: "2026-11-28T04:00:50.000Z", data: { reasons: ["sensitive tool needs approval"], run_status: APPROVAL_REQUIRED } }));
    expect(ws.run_status).toBe("approval_required");
    expect(ws.run_status).not.toBe("blocked");
    const failed = applyEvent(hydrated(), live({ event_id: "ev-b", seq: 6, type: "mission_failed", data: { reasons: ["x"] } }));
    expect(failed.run_status).toBe("failed");
  });
});

describe("run_final is the run's own outcome", () => {
  it("backfills run_final with approval_required and keeps it after a later snapshot", () => {
    const ws = mergeSnapshot(
      applyStoredEvents(
        hydrated(),
        [stored({ id: 24, event_id: "ev-final", seq: 24, type: "run_final", timestamp: "2026-11-28T04:01:00.000Z", data: { status: APPROVAL_REQUIRED } })],
      ),
      snapshot({ revision: 2, runtime: runtime({ lifecycle_status: "paused", legacy_status: "running", pause_reason: "awaiting sensitive-tool approval", revision: 4 }) }),
    );
    expect(ws.run_status).toBe("approval_required");
  });

  it("never lets the runtime's legacy_status replace a real run outcome", () => {
    const ws = mergeSnapshot(hydrated(), snapshot({ runtime: runtime({ lifecycle_status: "paused", legacy_status: "running" }) }));
    expect(ws.run_status).toBeNull();
    const finished = mergeSnapshot(hydrated(), snapshot({ runtime: runtime({ lifecycle_status: "completed", legacy_status: "completed" }) }));
    expect(finished.run_status).toBe("completed");
  });

  it("keeps the previous run status when run_final carries no status", () => {
    const ws = applyEvent(hydrated(), live({ event_id: "ev-c", seq: 7, type: "mission_failed", timestamp: "2026-11-28T04:01:00.000Z", data: { run_status: "blocked" } }));
    expect(ws.run_status).toBe("blocked");
    const payloads = [null, {}, { status: "" }, { status: 42 }] as (Record<string, unknown> | null)[];
    payloads.forEach((data, index) => {
      const after = applyEvent(ws, live({ event_id: `ev-empty-${index}`, seq: 8 + index, type: "run_final", timestamp: "2026-11-28T04:01:05.000Z", data }));
      expect(after.run_status).toBe("blocked");
    });
  });

  it("keeps every real run_final status verbatim", () => {
    for (const status of ["approval_required", "blocked", "failed", "completed", "cancelled"]) {
      const ws = applyEvent(hydrated(), live({ event_id: `ev-${status}`, seq: 9, type: "run_final", data: { status } }));
      expect(ws.run_status).toBe(status);
    }
  });
});
