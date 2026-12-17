// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatMessages } from "./ChatMessages";
import type { ChatMessage, Workflow } from "../data/mock";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const ANSWER = "پاسخ فارسی روان برای آزمایش افکت تایپ";
const base = { workflow: undefined, running: false, onOpenWorkspace: () => {} };

function answer(content: string, status: ChatMessage["status"]): ChatMessage {
  return { id: "m1", role: "assistant", content, time: "10:00", status };
}

const mode = (container: HTMLElement) => container.querySelector("[data-typewriter]")?.getAttribute("data-typewriter");

async function ticks(count: number, ms: number) {
  for (let i = 0; i < count; i++) {
    await act(async () => {
      vi.advanceTimersByTime(ms);
    });
  }
}

describe("ChatMessages free-chat typewriter", () => {
  it("types an answer that lands in one piece, with the caret until the end", async () => {
    vi.useFakeTimers();
    const { container, rerender } = render(<ChatMessages messages={[answer("", "streaming")]} {...base} typewriter />);
    rerender(<ChatMessages messages={[answer(ANSWER, "done")]} {...base} typewriter />);

    expect(mode(container)).toBe("typing");
    expect((container.textContent ?? "").length).toBeLessThan(ANSWER.length);
    expect(container.querySelector(".msg__caret")).not.toBeNull();

    await ticks(ANSWER.length * 2, 16);

    expect(container.textContent).toContain(ANSWER);
    expect(mode(container)).toBe("done");
    expect(container.querySelector(".msg__caret")).toBeNull();
  });

  it("keeps stored answers whole when the typewriter is off", () => {
    const { container } = render(<ChatMessages messages={[answer(ANSWER, "done")]} {...base} />);
    expect(container.textContent).toContain(ANSWER);
    expect(mode(container)).toBe("done");
  });

  it("shows the waiting loader until the reply has text", () => {
    const { container, rerender } = render(<ChatMessages messages={[answer("", "streaming")]} {...base} />);
    expect(container.querySelector(".msg__waiting .twin-orbit")).not.toBeNull();

    rerender(<ChatMessages messages={[answer(ANSWER, "done")]} {...base} />);
    expect(container.querySelector(".msg__waiting")).toBeNull();
  });
});

describe("ChatMessages lite run order", () => {
  const workflow: Workflow = {
    id: "wf",
    title: "توسعه پروژه نرم‌افزاری",
    progress: 1,
    steps: [{ id: "s0", title: "backend_engineer", icon: "User", status: "completed" }],
  };
  const lite = (content: string, status: ChatMessage["status"]): ChatMessage => ({
    ...answer(content, status),
    workflowId: "wf",
    fileOutputs: [{ callId: "c1", toolId: "write_file", path: "a.txt", content: "ok", complete: true, partial: null, truncated: false }],
  });

  it("puts the answer and the workspace button under the activity stream", () => {
    const onOpenWorkspace = vi.fn();
    const { container } = render(
      <ChatMessages messages={[lite("پروژه ساخته شد", "done")]} workflow={workflow} history={[]} running={false} onOpenWorkspace={onOpenWorkspace} typewriter={false} />,
    );
    const html = container.innerHTML;
    const streamAt = html.indexOf('class="stream"');
    const answerAt = html.indexOf("پروژه ساخته شد");
    const workspaceAt = html.indexOf('class="ws-open"');
    expect(streamAt).toBeGreaterThanOrEqual(0);
    expect(streamAt).toBeLessThan(answerAt);
    expect(answerAt).toBeLessThan(workspaceAt);

    const button = container.querySelector<HTMLButtonElement>(".ws-open")!;
    button.click();
    expect(onOpenWorkspace).toHaveBeenCalled();
  });
});
