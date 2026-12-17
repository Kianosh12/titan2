// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { ChatMessages } from "./ChatMessages";
import { WorkspacePanel } from "./WorkspacePanel";
import type { ChatMessage } from "../data/mock";
import type { ToolFileRef } from "../api/file-outputs";

const FILE: ToolFileRef = {
  callId: "call-1",
  toolId: "write_file",
  path: "client/public/login-form.html",
  content: "<form>real content</form>",
  complete: true,
  partial: null,
  truncated: false,
};

const MESSAGES: ChatMessage[] = [
  { id: "m1", role: "assistant", content: "فرم ساخته شد.", time: "06:00", status: "done", fileOutputs: [FILE] },
];

describe("workspace icon box", () => {
  afterEach(cleanup);

  it("shows an icon box (not inline code) that opens the workspace", () => {
    const onOpen = vi.fn();
    render(<ChatMessages messages={MESSAGES} running={false} onOpenWorkspace={onOpen} />);
    expect(screen.queryByText("<form>real content</form>")).toBeNull();
    const box = screen.getByRole("button", { name: "باز کردن ورک‌اسپیس" });
    fireEvent.click(box);
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it("workspace panel shows the real file content, path and copy button", () => {
    render(<WorkspacePanel open onClose={() => {}} files={[FILE]} />);
    expect(screen.getByText("<form>real content</form>")).toBeTruthy();
    expect(screen.getAllByText("client/public/login-form.html").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "کپی کد" })).toBeTruthy();
  });

  it("files without real content say so instead of reconstructing code", () => {
    render(
      <WorkspacePanel
        open
        onClose={() => {}}
        files={[{ ...FILE, content: null }]}
      />,
    );
    expect(screen.queryByText("<form>real content</form>")).toBeNull();
    expect(screen.getByText(/بازسازی نشده/)).toBeTruthy();
  });

  it("icon shows even when extraction failed, with the reason instead of a file count", () => {
    const NOTE = "خروجی واقعی ابزارهای فایل یافت نشد";
    render(
      <ChatMessages
        messages={[{ id: "m2", role: "assistant", content: "تمام شد.", time: "06:01", status: "done", workspaceNote: NOTE }]}
        running={false}
        onOpenWorkspace={() => {}}
      />,
    );
    const box = screen.getByRole("button", { name: "باز کردن ورک‌اسپیس" });
    expect(screen.getByText("خروجی فایل یافت نشد")).toBeTruthy();
    expect(box.getAttribute("title")).toContain(NOTE);
  });

  it("panel with no files shows the reason instead of being hidden", () => {
    render(<WorkspacePanel open onClose={() => {}} files={[]} note="علت: خروجی فایل در رویدادها نبود" />);
    expect(screen.getByText(/هنوز فایلی ساخته یا خوانده نشده/)).toBeTruthy();
    expect(screen.getByText(/علت: خروجی فایل در رویدادها نبود/)).toBeTruthy();
  });
});
