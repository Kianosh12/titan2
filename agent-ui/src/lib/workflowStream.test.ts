// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { HistoryEvent, Workflow } from "../data/mock";
import { buildWorkflowStream } from "./workflowStream";

const workflow: Workflow = {
  id: "wf",
  title: "توسعه پروژه نرم‌افزاری",
  progress: 0,
  steps: [
    { id: "s0", title: "تحلیل نیازمندی‌ها", icon: "User", status: "completed" },
    { id: "s1", title: "طراحی معماری", icon: "FileText", status: "running" },
    { id: "s2", title: "پیاده‌سازی بک‌اند", icon: "PenLine", status: "pending" },
  ],
};

const event = (seq: number, type: string, data: Record<string, unknown>, taskId: string | null = null): HistoryEvent => ({
  seq,
  type,
  at: "2026-12-14T00:00:00Z",
  task_id: taskId,
  agent_id: null,
  model_id: null,
  data,
});

describe("buildWorkflowStream", () => {
  it("reveals a stage only once the run reaches it", () => {
    const stream = buildWorkflowStream(workflow, [], false);
    expect(stream.steps.map((step) => step.status)).toEqual(["done", "running"]);
    expect(stream.steps.map((step) => step.title)).toEqual(["تحلیل نیازمندی‌ها", "طراحی معماری"]);
    // The plan is still the whole flow: only the rows are withheld.
    expect(stream.taskCount).toBe(3);
    expect(stream.doneCount).toBe(1);
  });

  it("opens the stream with the run's own narration", () => {
    const events = [
      event(1, "run_started", {}),
      event(2, "planning_started", {}),
      event(3, "planning_completed", { tasks: [{ task_id: "t1" }, { task_id: "t2" }, { task_id: "t3" }] }),
    ];
    const stream = buildWorkflowStream(workflow, events, true);
    expect(stream.steps[0].title).toBe("شروع تیم");
    expect(stream.steps[0].status).toBe("done");
    expect(stream.steps[0].lines.map((line) => line.text)).toEqual([
      "شروع اجرای تیم",
      "تحلیل درخواست و برنامه‌ریزی",
      "برنامه اجرا آماده شد · ۳ وظیفه",
    ]);
  });

  it("gives each stage the tool calls of its own task, in plan order", () => {
    const events = [
      event(1, "planning_completed", { tasks: [{ task_id: "t1" }, { task_id: "t2" }, { task_id: "t3" }] }),
      event(2, "tool_call", { tool_id: "read_file" }, "t1"),
      event(3, "tool_call", { tool_id: "write_file" }, "t2"),
      event(4, "agent_started", { agent_id: "t2" }, "t2"),
    ];
    const stream = buildWorkflowStream(workflow, events, true);
    expect(stream.steps.map((step) => step.title)).toEqual(["شروع تیم", "تحلیل نیازمندی‌ها", "طراحی معماری"]);
    expect(stream.steps[1].lines.map((line) => line.text)).toEqual(["خواندن فایل"]);
    expect(stream.steps[1].lines[0].icon).toBe("file");
    expect(stream.steps[2].lines.map((line) => line.text)).toEqual(["نوشتن فایل", "شروع کار t2"]);
    expect(stream.steps[1].taskId).toBe("t1");
    expect(stream.steps[2].taskId).toBe("t2");
  });

  it("puts task-less events in the first section instead of above the stream", () => {
    const events = [
      event(1, "agent_started", {}),
      event(2, "tool_call", { tool_id: "terminal_exec" }),
    ];
    const stream = buildWorkflowStream(workflow, events, true);
    expect(stream.steps[0].title).toBe("شروع تیم");
    expect(stream.steps[0].lines.map((line) => line.text)).toEqual(["شروع کار متخصص", "اجرای دستور"]);
    expect(stream.running).toBe(true);
  });

  it("marks a failed tool result as danger", () => {
    const events = [
      event(1, "planning_completed", { tasks: [{ task_id: "t1" }, { task_id: "t2" }, { task_id: "t3" }] }),
      event(2, "tool_result", { tool_id: "read_file", status: "error", error: "فایل نیست" }, "t1"),
    ];
    const stream = buildWorkflowStream(workflow, events, false);
    expect(stream.steps[1].lines[0]).toMatchObject({ tone: "danger", text: "ناموفق: فایل نیست" });
  });

  it("shows every event of a running stage in order, newest last for the live line", () => {
    const events = [
      event(1, "planning_completed", { tasks: [{ task_id: "t1" }, { task_id: "t2" }, { task_id: "t3" }] }),
      event(2, "agent_started", { agent_id: "frontend_engineer" }, "t1"),
      event(3, "agent_turn", { turn: 1, phase: "model_turn" }, "t1"),
      event(4, "agent_turn", { turn: 2, phase: "tool", tools: ["write_file"] }, "t1"),
      event(5, "tool_call", { tool_id: "write_file" }, "t1"),
      event(6, "agent_turn", { turn: 3, phase: "final" }, "t1"),
    ];
    const stream = buildWorkflowStream(workflow, events, true);
    const stage = stream.steps[1];
    expect(stage.lines.map((line) => line.text)).toEqual([
      "شروع کار frontend_engineer",
      "تحلیل و تصمیم‌گیری · نوبت ۱",
      "اجرای ابزار: نوشتن فایل",
      "نوشتن فایل",
      "نوشتن پاسخ نهایی این تسک",
    ]);
    expect(stage.lines.at(-1)!.text).toBe("نوشتن پاسخ نهایی این تسک");
  });

  it("grows one section per started stage as the run advances", () => {
    const reveal = (statuses: Workflow["steps"][number]["status"][]): Workflow => ({
      ...workflow,
      steps: workflow.steps.map((step, index) => ({ ...step, status: statuses[index] ?? "pending" })),
    });
    const plan = [event(1, "planning_completed", { tasks: [{ task_id: "t1" }, { task_id: "t2" }, { task_id: "t3" }] })];
    const first = buildWorkflowStream(
      reveal(["running", "pending", "pending"]),
      [...plan, event(2, "agent_started", { agent_id: "t1" }, "t1")],
      true,
    );
    expect(first.steps.map((step) => step.title)).toEqual(["شروع تیم", "تحلیل نیازمندی‌ها"]);

    const second = buildWorkflowStream(
      reveal(["running", "running", "pending"]),
      [...plan, event(2, "agent_started", { agent_id: "t1" }, "t1"), event(3, "agent_started", { agent_id: "t2" }, "t2")],
      true,
    );
    expect(second.steps.map((step) => step.title)).toEqual(["شروع تیم", "تحلیل نیازمندی‌ها", "طراحی معماری"]);
  });
});
