import { describe, expect, it } from "vitest";
import { isWorkspacePath, pathWithoutLine, splitFileMentions } from "./fileLinks";

describe("isWorkspacePath", () => {
  it("accepts project files a model names in an answer", () => {
    expect(isWorkspacePath("src/App.tsx")).toBe(true);
    expect(isWorkspacePath("agent-ui/src/App.css")).toBe(true);
    expect(isWorkspacePath("freellmapi/bridge/bridge.mjs")).toBe(true);
    expect(isWorkspacePath("package.json")).toBe(true);
    expect(isWorkspacePath("src/App.tsx:42")).toBe(true);
    expect(isWorkspacePath("`src/lib/fileLinks.ts`")).toBe(true);
  });

  it("rejects sentences, URLs, versions and emails", () => {
    expect(isWorkspacePath("v1.2.3")).toBe(false);
    expect(isWorkspacePath("Node 24.22.1")).toBe(false);
    expect(isWorkspacePath("https://example.com/a.ts")).toBe(false);
    expect(isWorkspacePath("someone@example.com")).toBe(false);
    expect(isWorkspacePath("src/App.tsx and more")).toBe(false);
    expect(isWorkspacePath("/etc/hosts")).toBe(false);
    expect(isWorkspacePath("src")).toBe(false);
  });
});

describe("pathWithoutLine", () => {
  it("drops the line and column suffix", () => {
    expect(pathWithoutLine("src/App.tsx:42:7")).toBe("src/App.tsx");
    expect(pathWithoutLine("src/App.tsx")).toBe("src/App.tsx");
  });
});

describe("splitFileMentions", () => {
  it("finds every path inside a Persian sentence", () => {
    const segments = splitFileMentions("فایل src/App.tsx را خواندم و agent-ui/src/App.css را ویرایش کردم.");
    expect(segments.filter((s) => s.path).map((s) => s.path)).toEqual(["src/App.tsx", "agent-ui/src/App.css"]);
    expect(segments.map((s) => s.text).join("")).toBe("فایل src/App.tsx را خواندم و agent-ui/src/App.css را ویرایش کردم.");
  });

  it("leaves plain prose and versions alone", () => {
    const segments = splitFileMentions("نسخه 1.2.3 نصب شد و همه‌چیز خوب است.");
    expect(segments.some((s) => s.path)).toBe(false);
    expect(segments.map((s) => s.text).join("")).toBe("نسخه 1.2.3 نصب شد و همه‌چیز خوب است.");
  });

  it("does not cut a path out of a URL", () => {
    const segments = splitFileMentions("https://github.com/x/y/blob/main/src/App.tsx");
    expect(segments.some((s) => s.path)).toBe(false);
  });
});
