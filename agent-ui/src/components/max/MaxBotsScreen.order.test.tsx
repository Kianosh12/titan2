// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface SavedBotFixture {
  id: string;
  displayName: string;
  description: string;
  color: string;
  shape: { kind: string; rotate?: number };
  eyes: { x: number; y: number; rot: number; gap: number; long: number };
  isDefault: boolean;
  createdAt: string;
}

const savedBots = vi.hoisted(() => ({
  list: [] as SavedBotFixture[],
  make: (id: string, displayName: string, createdAt: string): SavedBotFixture => ({
    id,
    displayName,
    description: "Backend personal bot",
    color: "#7c5cff",
    shape: { kind: "squircle", rotate: 0 },
    eyes: { x: 30, y: 30, rot: 0, gap: 12, long: 22 },
    isDefault: false,
    createdAt,
  }),
}));

vi.mock("../../lib/bots/botClient", () => ({
  botClient: () => ({
    ensureDefaultBot: async () => ({}),
    listBots: async () => savedBots.list,
  }),
  NoraApiError: class NoraApiError extends Error {
    status = 0;
  },
}));

vi.mock("./BotMark", () => ({
  BotMark: () => null,
}));

import { MaxBotsScreen } from "./MaxBotsScreen";

function rowNames(): string[] {
  return Array.from(document.querySelectorAll(".bots__list li button .bots__name")).map(
    (element) => element.textContent ?? "",
  );
}

function rowButton(name: string): HTMLButtonElement {
  const button = Array.from(document.querySelectorAll<HTMLButtonElement>(".bots__list li button")).find(
    (candidate) => candidate.querySelector(".bots__name")?.textContent === name,
  );
  if (button === undefined) throw new Error(`row "${name}" not found`);
  return button;
}

describe("MaxBotsScreen vertical order", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.useFakeTimers();
    savedBots.list = [savedBots.make("bot_saved_new", "Saved Fresh", "2019-01-01T00:00:00.000Z")];
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("puts a newly created bot at the top of the vertical column", async () => {
    savedBots.list = [
      savedBots.make("bot_saved_fresh", "Saved Fresh", "2019-01-01T00:00:00.000Z"),
      savedBots.make("bot_saved_new", "Brand New Bot", "2040-01-01T00:00:00.000Z"),
      savedBots.make("bot_saved_old", "Older Backend", "2020-01-01T00:00:00.000Z"),
    ];
    window.localStorage.setItem(
      "agentmax:groups",
      JSON.stringify([
        {
          id: "grp_new",
          name: "Brand New Group",
          memberIds: [],
          adminIds: [],
          mutedIds: [],
          supervisorId: null,
          modelId: "freepi:particle",
          modelLevel: "medium",
          memberModels: {},
          settings: { muteNotifications: false, onlyAdminsAdd: false },
          createdAt: "2041-01-01T00:00:00.000Z",
        },
      ]),
    );

    render(<MaxBotsScreen dark={false} onToggleTheme={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
    });

    const names = rowNames();
    expect(names[0]).toBe("Brand New Group");
    expect(names[1]).toBe("Brand New Bot");
    expect(names[2]).toBe("Older Backend");
    expect(names[3]).toBe("Saved Fresh");
    expect(names).not.toContain("Sales Outbound");
    expect(names.indexOf("Brand New Bot")).toBeLessThan(names.indexOf("Older Backend"));
  });

  it("moves a row up or down after a one-second press while still holding and keeps the order", async () => {
    savedBots.list = [
      savedBots.make("bot_saved_a", "Alpha Bot", "2026-02-01T00:00:00.000Z"),
      savedBots.make("bot_saved_b", "Beta Bot", "2026-01-01T00:00:00.000Z"),
    ];
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const item = this.closest(".bots__list > li");
      const list = this.closest(".bots__list");
      if (item !== null && list !== null) {
        const index = Array.from(list.children).indexOf(item);
        const top = index * 60;
        return {
          top,
          bottom: top + 50,
          height: 50,
          left: 0,
          right: 400,
          width: 400,
          x: 0,
          y: top,
          toJSON: () => ({}),
        } as DOMRect;
      }
      return {
        top: 0,
        bottom: 0,
        height: 0,
        left: 0,
        right: 0,
        width: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect;
    });

    render(<MaxBotsScreen dark={false} onToggleTheme={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(rowNames().slice(0, 2)).toEqual(["Alpha Bot", "Beta Bot"]);

    const alpha = rowButton("Alpha Bot");
    fireEvent.pointerDown(alpha, { pointerId: 1, pointerType: "mouse", button: 0, clientX: 20, clientY: 20 });
    act(() => {
      vi.advanceTimersByTime(999);
    });
    expect(alpha.className).not.toContain("bots__row--selected");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(alpha.className).toContain("bots__row--selected");
    expect(alpha.className).toContain("bots__row--dragging");

    fireEvent.pointerMove(window, { pointerId: 1, clientY: 100 });
    expect(rowNames().slice(0, 2)).toEqual(["Beta Bot", "Alpha Bot"]);

    fireEvent.pointerUp(window, { pointerId: 1 });
    const stored = JSON.parse(window.localStorage.getItem("agentmax:bot-order") ?? "[]") as string[];
    expect(stored.slice(0, 2)).toEqual(["bot:bot_saved_b", "bot:bot_saved_a"]);

    cleanup();
    render(<MaxBotsScreen dark={false} onToggleTheme={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(rowNames().slice(0, 2)).toEqual(["Beta Bot", "Alpha Bot"]);
  });

  it("keeps a row selected after a one-second press and moves it by clicking another row", async () => {
    savedBots.list = [
      savedBots.make("bot_saved_a", "Alpha Bot", "2026-02-01T00:00:00.000Z"),
      savedBots.make("bot_saved_b", "Beta Bot", "2026-01-01T00:00:00.000Z"),
    ];

    render(<MaxBotsScreen dark={false} onToggleTheme={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
    });

    const alpha = rowButton("Alpha Bot");
    fireEvent.pointerDown(alpha, { pointerId: 1, pointerType: "touch", clientX: 20, clientY: 20 });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(alpha.className).toContain("bots__row--selected");
    fireEvent.pointerUp(window, { pointerId: 1 });
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(rowButton("Alpha Bot").className).toContain("bots__row--selected");

    fireEvent.click(rowButton("Beta Bot"));
    expect(rowNames().slice(0, 2)).toEqual(["Beta Bot", "Alpha Bot"]);
    expect(rowButton("Alpha Bot").className).toContain("bots__row--selected");

    fireEvent.click(rowButton("Alpha Bot"));
    expect(rowButton("Alpha Bot").className).not.toContain("bots__row--selected");
  });
});
