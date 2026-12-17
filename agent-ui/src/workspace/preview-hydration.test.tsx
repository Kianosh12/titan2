// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor, render, screen } from "@testing-library/react";
import { useWorkspaceController } from "./useWorkspaceController";
import { PreviewFrame } from "./PreviewPanel";
import type { PreviewStatus } from "../api/workspace";

const previewCall = vi.fn();

vi.mock("../api/workspace", () => ({
  createDirectory: vi.fn(async () => undefined),
  deleteWorkspaceFile: vi.fn(async () => undefined),
  fetchMeta: vi.fn(async () => ({
    framework: "static",
    package_manager: null,
    ready: true,
    entry: "index.html",
    script: null,
    node_version: null,
  })),
  fetchTree: vi.fn(async () => ({ entries: [] })),
  moveWorkspacePath: vi.fn(async () => undefined),
  previewCall: (...args: unknown[]) => previewCall(...args),
  previewFrameUrl: (p: { state?: string; proxy_path?: string | null } | null) =>
    p && p.state === "ready" ? (p.proxy_path ?? "") : "",
  readWorkspaceFile: vi.fn(async () => ({ path: "", content: "", truncated: false })),
  uploadWorkspaceFile: vi.fn(async () => undefined),
  writeWorkspaceFile: vi.fn(async () => undefined),
}));

function status(id: string, state: PreviewStatus["state"], extra: Record<string, unknown> = {}): PreviewStatus {
  return {
    id,
    project_id: id,
    state,
    logs: [],
    log_seq: 0,
    url: null,
    proxy_path: null,
    ...extra,
  } as PreviewStatus;
}

beforeEach(() => {
  previewCall.mockReset();
  localStorage.clear();
});

describe("preview state is hydrated from the real server", () => {
  it("asks for status on mount for the stored project", async () => {
    localStorage.setItem("wsx.project", JSON.stringify("calculator"));
    previewCall.mockImplementation(async (args: { action: string; cwd: string }) => {
      if (args.action === "status") return status("calculator", "ready", { proxy_path: "/p/calculator/" });
      throw new Error(`unexpected ${args.action}`);
    });

    const { result } = renderHook(() => useWorkspaceController());

    await waitFor(() => expect(result.current.preview?.state).toBe("ready"));
    expect(previewCall).toHaveBeenCalledWith({ action: "status", cwd: "calculator" });
    expect(result.current.preview?.proxy_path).toBe("/p/calculator/");
    expect(result.current.hasProject).toBe(true);
  });

  it("never asks the bridge to run the workspace root and explains why", async () => {
    previewCall.mockImplementation(async () => status("_root", "stopped"));

    const { result } = renderHook(() => useWorkspaceController());
    expect(result.current.hasProject).toBe(false);

    await act(async () => {
      await result.current.startPreview();
    });

    expect(previewCall).not.toHaveBeenCalledWith(expect.objectContaining({ action: "start" }));
    expect(result.current.previewError).toBe("ابتدا یک پروژه انتخاب کنید");
  });

  it("fetches the new project's status on selection and drops the late answer for the old one", async () => {
    localStorage.setItem("wsx.project", JSON.stringify("calculator"));
    let releaseOld: (v: unknown) => void = () => undefined;
    previewCall.mockImplementation(async (args: { action: string; cwd: string }) => {
      if (args.cwd === "calculator") {
        await new Promise((resolve) => {
          releaseOld = resolve;
        });
        return status("calculator", "ready", { proxy_path: "/p/calculator/" });
      }
      return status("login-form-light", "stopped");
    });

    const { result } = renderHook(() => useWorkspaceController());

    act(() => result.current.selectProject("login-form-light"));
    await waitFor(() => expect(previewCall).toHaveBeenCalledWith({ action: "status", cwd: "login-form-light" }));

    // The calculator answer arrives after the switch: it must not paint the panel.
    await act(async () => {
      releaseOld(null);
      await Promise.resolve();
    });

    expect(result.current.preview?.project_id).toBe("login-form-light");
    expect(result.current.preview?.state).toBe("stopped");
    expect(result.current.previewStopped).toBe(false);
  });

  it("marks an evicted server as stopped instead of pretending it never ran", async () => {
    localStorage.setItem("wsx.project", JSON.stringify("calculator"));
    let calls = 0;
    previewCall.mockImplementation(async () => {
      calls += 1;
      return calls === 1
        ? status("calculator", "ready", { proxy_path: "/p/calculator/" })
        : status("calculator", "stopped");
    });

    const { result } = renderHook(() => useWorkspaceController());
    await waitFor(() => expect(result.current.preview?.state).toBe("ready"));

    await act(async () => {
      await result.current.refreshPreview();
    });

    await waitFor(() => expect(result.current.preview?.state).toBe("stopped"));
    expect(result.current.previewStopped).toBe(true);
  });
});

describe("PreviewFrame states match the real server state", () => {
  const base = { device: "desktop" as const, diagnostics: null, reloadToken: 0, onRetry: vi.fn() };

  it("asks for a project instead of running the workspace root", () => {
    render(<PreviewFrame {...base} preview={null} hasProject={false} />);
    expect(screen.getByText("ابتدا یک پروژه انتخاب کنید")).toBeDefined();
    expect(screen.queryByText("اجرای پروژه")).toBeNull();
  });

  it("shows a Restart for a server the bridge dropped, not 'never started'", () => {
    render(<PreviewFrame {...base} preview={status("calculator", "stopped")} stopped />);
    expect(screen.getByText("سرور Preview متوقف شد")).toBeDefined();
    expect(screen.getByText("راه‌اندازی دوباره")).toBeDefined();
    expect(screen.queryByText("سرور اجرا نشده است")).toBeNull();
  });

  it("keeps the plain empty state when nothing ever ran", () => {
    render(<PreviewFrame {...base} preview={status("calculator", "stopped")} />);
    expect(screen.getByText("سرور اجرا نشده است")).toBeDefined();
    expect(screen.getByText("اجرای پروژه")).toBeDefined();
  });
});
