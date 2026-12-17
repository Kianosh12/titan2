// @vitest-environment jsdom
/**
 * The composer's send button is the single place a running Agent Pro mission is
 * stopped. These tests pin the button contract: Stop during a mission, a
 * visually distinct stopping state, and never a submit while stop mode is on.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { MessageInput } from "./MessageInput";

afterEach(cleanup);

function organization() {
  return {
    organization: null,
    routes: [],
    models: [],
    providers: [],
    modelLabels: {},
    routeSource: "none" as const,
    preferredRoute: null,
    loading: false,
    saving: false,
    error: null,
    reload: async () => {},
    setDefaultRoute: async () => {},
    setUnitEnabled: async () => {},
    setTeamEnabled: async () => {},
    setTeamSettings: async () => {},
  };
}

describe("MessageInput stop button", () => {
  it("turns Send into Stop while a mission runs and cancels instead of submitting", () => {
    const onSend = vi.fn();
    const onStop = vi.fn();
    render(
      <MessageInput running onSend={onSend} onStop={onStop} organization={organization()} pro />,
    );

    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "دستور جدید" } });

    const stop = screen.getByRole("button", { name: "توقف عملیات" });
    fireEvent.click(stop);

    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onSend).not.toHaveBeenCalled();
  });

  it("keeps the stopping state visually distinct and still never submits", () => {
    const onSend = vi.fn();
    const onStop = vi.fn();
    render(
      <MessageInput running stopping onSend={onSend} onStop={onStop} organization={organization()} pro />,
    );

    const button = screen.getByRole("button", { name: "در حال توقف…" });
    expect(button.className).toContain("send-btn--stopping");
    expect(button.getAttribute("aria-busy")).toBe("true");

    fireEvent.click(button);
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onSend).not.toHaveBeenCalled();
  });

  it("does not submit on Enter while a mission is running", () => {
    const onSend = vi.fn();
    const onStop = vi.fn();
    render(
      <MessageInput running onSend={onSend} onStop={onStop} organization={organization()} pro />,
    );

    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "متن نیمه‌کاره" } });
    fireEvent.keyDown(textarea, { key: "Enter", code: "Enter" });

    expect(onSend).not.toHaveBeenCalled();
    expect(onStop).not.toHaveBeenCalled();
  });

  it("restores the Send arrow and submits once the mission is over", () => {
    const onSend = vi.fn();
    const onStop = vi.fn();
    render(
      <MessageInput running={false} onSend={onSend} onStop={onStop} organization={organization()} pro={false} />,
    );

    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "سلام" } });
    fireEvent.click(screen.getByRole("button", { name: "ارسال پیام" }));

    expect(onSend).toHaveBeenCalledWith("سلام", null);
    expect(onStop).not.toHaveBeenCalled();
  });
});
