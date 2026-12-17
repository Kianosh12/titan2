// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MarkdownText } from "./MarkdownText";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const ANSWER = "پاسخ فارسی روان برای آزمایش افکت تایپ";

/** Each reveal tick schedules the next one after a render, so ticks run one per act. */
async function ticks(count: number, ms: number) {
  for (let i = 0; i < count; i++) {
    await act(async () => {
      vi.advanceTimersByTime(ms);
    });
  }
}

const length = (container: HTMLElement) => (container.textContent ?? "").length;
const mode = (container: HTMLElement) => container.querySelector("[data-typewriter]")?.getAttribute("data-typewriter");

describe("MarkdownText typewriter", () => {
  it("reveals an answer that arrived whole and reports when it finishes", async () => {
    vi.useFakeTimers();
    const onRevealed = vi.fn();
    const { container } = render(<MarkdownText content={ANSWER} typewriter onRevealed={onRevealed} reducedMotion={false} />);

    expect(mode(container)).toBe("typing");
    expect(length(container)).toBeLessThan(ANSWER.length);
    expect(onRevealed).not.toHaveBeenCalled();

    await ticks(ANSWER.length * 2, 16);

    expect(container.textContent).toContain(ANSWER);
    expect(mode(container)).toBe("done");
    expect(onRevealed).toHaveBeenCalledTimes(1);
  });

  it("types one character per tick for a short answer", async () => {
    vi.useFakeTimers();
    const { container } = render(<MarkdownText content={ANSWER} typewriter reducedMotion={false} />);

    await ticks(1, 16);
    const afterFirst = length(container);
    await ticks(3, 16);
    expect(length(container) - afterFirst).toBe(3);
  });

  it("shows the whole answer at once when motion is reduced", () => {
    const onRevealed = vi.fn();
    const { container } = render(<MarkdownText content={ANSWER} typewriter onRevealed={onRevealed} reducedMotion />);
    expect(container.textContent).toContain(ANSWER);
    expect(mode(container)).toBe("done");
    expect(onRevealed).not.toHaveBeenCalled();
  });

  it("keeps a live stream on the streaming pace and never reports a typewriter end", async () => {
    vi.useFakeTimers();
    const onRevealed = vi.fn();
    const { container } = render(<MarkdownText content={ANSWER} streaming onRevealed={onRevealed} reducedMotion={false} />);
    expect(mode(container)).toBe("typing");

    await ticks(ANSWER.length, 16);

    expect(container.textContent).toContain(ANSWER);
    expect(onRevealed).not.toHaveBeenCalled();
  });
});
