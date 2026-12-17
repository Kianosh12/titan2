// @vitest-environment jsdom
/**
 * The hamburger sidebar is the app's map: quick access to Workspace, services
 * and connectors, and the current path's own message history. These tests pin
 * the wiring, not decoration.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Sidebar } from "./Sidebar";

afterEach(cleanup);

function conversations(count: number) {
  return Array.from({ length: count }, (_, index) => ({ id: `c${index + 1}`, title: `گفتگو ${index + 1}` }));
}

function renderSidebar(overrides: Partial<Parameters<typeof Sidebar>[0]> = {}) {
  const handlers = {
    onClose: vi.fn(),
    onSelect: vi.fn(),
    onOpenConnections: vi.fn(),
    onOpenServices: vi.fn(),
    onOpenWorkspace: vi.fn(),
    onOpenRuntime: vi.fn(),
    onOpenExplorer: vi.fn(),
  };
  render(
    <Sidebar
      open
      dark={false}
      onToggleTheme={vi.fn()}
      conversations={conversations(8)}
      activeId="c1"
      emptyLabel="هنوز گفتگویی در مسیر ایجنت سبک نیست"
      {...handlers}
      {...overrides}
    />,
  );
  return handlers;
}

describe("Sidebar navigation", () => {
  it("opens the Workspace from the hamburger entry and the files button", () => {
    const handlers = renderSidebar();
    fireEvent.click(screen.getByRole("button", { name: "Workspace" }));
    expect(handlers.onOpenWorkspace).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "پرونده‌ها" }));
    expect(handlers.onOpenWorkspace).toHaveBeenCalledTimes(2);
  });

  it("opens services, the connector panel and Runtime from their entries", () => {
    const handlers = renderSidebar();
    fireEvent.click(screen.getByRole("button", { name: "سرویس‌ها" }));
    fireEvent.click(screen.getByRole("button", { name: "پنل اتصالات" }));
    fireEvent.click(screen.getByRole("button", { name: "Runtime" }));
    expect(handlers.onOpenServices).toHaveBeenCalledTimes(1);
    expect(handlers.onOpenConnections).toHaveBeenCalledTimes(1);
    expect(handlers.onOpenRuntime).toHaveBeenCalledTimes(1);
  });

  it("offers no new-chat action of its own; the header keeps that control", () => {
    renderSidebar();
    expect(screen.queryByRole("button", { name: /گفتگوی جدید/ })).toBeNull();
  });
});

describe("Sidebar message history", () => {
  it("pages through the stored conversations and stops at the ends", () => {
    renderSidebar();
    expect(screen.getByText("گفتگو 1")).toBeTruthy();
    expect(screen.queryByText("گفتگو 7")).toBeNull();

    const next = screen.getByRole("button", { name: "صفحه بعد" });
    fireEvent.click(next);
    expect(screen.getByText("گفتگو 7")).toBeTruthy();
    expect(screen.queryByText("گفتگو 1")).toBeNull();
    expect((screen.getByRole("button", { name: "صفحه بعد" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "صفحه قبل" }));
    expect(screen.getByText("گفتگو 1")).toBeTruthy();
    expect((screen.getByRole("button", { name: "صفحه قبل" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("expands to every conversation and collapses back", () => {
    renderSidebar();
    fireEvent.click(screen.getByRole("button", { name: "همه گفتگوها (۸)" }));
    expect(screen.getByText("گفتگو 8")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "نمایش صفحه‌ای" }));
    expect(screen.queryByText("گفتگو 8")).toBeNull();
  });

  it("shows the current path's own empty state instead of another path's history", () => {
    renderSidebar({ conversations: [], emptyLabel: "هنوز مأموریتی در مسیر ایجنت حرفه‌ای نیست" });
    expect(screen.getByText("هنوز مأموریتی در مسیر ایجنت حرفه‌ای نیست")).toBeTruthy();
  });
});
