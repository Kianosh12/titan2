// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MarkdownText } from "./MarkdownText";

afterEach(cleanup);

describe("file mentions in an answer", () => {
  it("makes a bare path in prose a button that opens that file", () => {
    const onOpenFile = vi.fn();
    const { getByRole } = render(
      <MarkdownText content="فایل src/App.tsx را ویرایش کردم و تمام شد." onOpenFile={onOpenFile} />,
    );
    const button = getByRole("button", { name: "باز کردن src/App.tsx در ورک‌اسپیس" });
    fireEvent.click(button);
    expect(onOpenFile).toHaveBeenCalledWith("src/App.tsx");
  });

  it("makes inline code that is a path clickable, without the line suffix", () => {
    const onOpenFile = vi.fn();
    const { getByRole } = render(<MarkdownText content="تغییر در `agent-ui/src/App.css:42` اعمال شد." onOpenFile={onOpenFile} />);
    fireEvent.click(getByRole("button", { name: "باز کردن agent-ui/src/App.css در ورک‌اسپیس" }));
    expect(onOpenFile).toHaveBeenCalledWith("agent-ui/src/App.css");
  });

  it("leaves versions and URLs as plain text", () => {
    const { queryAllByRole } = render(
      <MarkdownText content="نسخه 1.2.3 و https://example.com/a.ts هیچ‌کدام فایل پروژه نیستند." onOpenFile={() => {}} />,
    );
    expect(queryAllByRole("button")).toHaveLength(0);
  });

  it("stays plain text where no workspace handler exists", () => {
    const { queryAllByRole, container } = render(<MarkdownText content="فایل src/App.tsx خوانده شد." />);
    expect(queryAllByRole("button")).toHaveLength(0);
    expect(container.textContent).toContain("src/App.tsx");
  });

  it("keeps fenced code blocks literal", () => {
    const onOpenFile = vi.fn();
    const { queryAllByRole, container } = render(
      <MarkdownText content={"```\nconst x = \"src/App.tsx\";\n```"} onOpenFile={onOpenFile} />,
    );
    expect(queryAllByRole("button")).toHaveLength(0);
    expect(container.querySelector("pre")?.textContent).toContain("src/App.tsx");
  });
});
