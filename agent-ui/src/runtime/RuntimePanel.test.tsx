// @vitest-environment jsdom
/**
 * Runtime panel tests — fetch is stubbed with payloads in the real Worker
 * shape, and assertions check only what the API returns.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { RuntimePanel } from "./RuntimePanel";
import type { ExecResult, RuntimeStatus } from "../api/runtime";

const onlineStatus: RuntimeStatus = {
  object: "runtime",
  online: true,
  connected: true,
  last_seen_ms: 1200,
  runtime: {
    agent: "storm-runtime-agent",
    version: "1.0.0",
    host: "localhost",
    id: "ub-1234",
    os: "Ubuntu 24.04",
    platform: "linux",
    arch: "aarch64",
    release: "6.1.0",
    node: "v24.0.0",
    uptime_s: 93784,
    workspace_root: "/home/u/storm",
    memory: { total_mb: 7412, free_mb: 2011 },
    disk: { total_gb: 118.2, free_gb: 34.5, path: "/home/u" },
    tools: { git: "2.43.0", node: "v24.0.0", python3: "3.12.3", tmux: "3.3a", curl: "8.5.0" },
    connected_at: "2026-12-01T10:00:00.000Z",
    last_reconnect_at: null,
  },
};

const offlineStatus: RuntimeStatus = { object: "runtime", online: false, connected: false, runtime: null };

function json(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function error(message: string, status = 503, type = "runtime_unavailable") {
  return json({ error: { message, type } }, status);
}

type Route = (url: string, init: RequestInit | undefined) => Response | Promise<Response>;

function stubFetch(route: Route) {
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(String(input), init));
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("RuntimePanel", () => {
  it("renders online status fields and tool chips from the API shape", async () => {
    stubFetch(() => json(onlineStatus));
    render(<RuntimePanel open onClose={() => {}} />);

    expect(await screen.findByText("Ubuntu 24.04")).toBeTruthy();
    expect(screen.getByText("aarch64")).toBeTruthy();
    expect(screen.getByText("6.1.0")).toBeTruthy();
    expect(screen.getByText("localhost")).toBeTruthy();
    expect(screen.getAllByText("v24.0.0").length).toBe(2);
    expect(screen.getByText("آنلاین")).toBeTruthy();
    expect(screen.getByText("۱ روز و ۲ ساعت")).toBeTruthy();

    const tools = document.querySelector<HTMLElement>(".rt-tool-list");
    if (!tools) throw new Error("tool chips not rendered");
    const chips = within(tools);
    expect(chips.getByText("git")).toBeTruthy();
    expect(chips.getByText("2.43.0")).toBeTruthy();
    expect(chips.getByText("python3")).toBeTruthy();
    expect(chips.getByText("3.12.3")).toBeTruthy();
    expect(chips.getByText("tmux")).toBeTruthy();

    expect(screen.getByText(/۳۴٫۵ از ۱۱۸٫۲ گیگابایت/)).toBeTruthy();
  });

  it("shows the bootstrap hint and no fabricated data when offline", async () => {
    stubFetch(() => json(offlineStatus));
    render(<RuntimePanel open onClose={() => {}} />);

    expect(await screen.findByText("Storm Runtime Agent روی گوشی نصب یا متصل نیست")).toBeTruthy();
    expect(screen.getByText("آفلاین")).toBeTruthy();
    expect(screen.queryByText("Ubuntu 24.04")).toBeNull();
    expect(screen.queryByText("aarch64")).toBeNull();
    expect(document.querySelector(".rt-meta")).toBeNull();
  });

  it("runs a command, polls until exited and shows stdout with the exit code", async () => {
    const exited: ExecResult = {
      object: "exec",
      id: "e-abc",
      state: "exited",
      exit_code: 0,
      stdout: "hello from storm\n",
      stderr: "",
      truncated: false,
      started_at: "2026-12-01T10:00:00.000Z",
      duration_ms: 812,
    };
    const fetchMock = stubFetch((url, init) => {
      if (url.includes("/v1/runtime/status")) return json(onlineStatus);
      if (url.endsWith("/v1/runtime/exec") && init?.method === "POST") {
        return json({ object: "exec", id: "e-abc", state: "running" });
      }
      if (url.includes("/v1/runtime/exec/e-abc")) return json(exited);
      return error("unexpected request", 500);
    });

    render(<RuntimePanel open onClose={() => {}} />);
    await screen.findByText("Ubuntu 24.04");

    fireEvent.click(screen.getByRole("tab", { name: "ترمینال" }));
    fireEvent.change(screen.getByLabelText("فرمان"), { target: { value: "echo hello" } });
    fireEvent.click(screen.getByRole("button", { name: /اجرا/ }));

    expect(await screen.findByText("hello from storm", { exact: false })).toBeTruthy();
    expect(screen.getByText("کد خروج: ۰")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "توقف" })).toBeNull();

    const execCall = fetchMock.mock.calls.find(([input]) => String(input).endsWith("/v1/runtime/exec"));
    if (!execCall) throw new Error("exec POST not made");
    expect(JSON.parse(String(execCall[1]?.body)).command).toBe("echo hello");
  });

  it("shows the server error text when exec returns 503", async () => {
    stubFetch((url, init) => {
      if (url.includes("/v1/runtime/status")) return json(onlineStatus);
      if (url.endsWith("/v1/runtime/exec") && init?.method === "POST") {
        return error("runtime agent is offline", 503);
      }
      return error("unexpected request", 500);
    });

    render(<RuntimePanel open onClose={() => {}} />);
    await screen.findByText("Ubuntu 24.04");

    fireEvent.click(screen.getByRole("tab", { name: "ترمینال" }));
    fireEvent.change(screen.getByLabelText("فرمان"), { target: { value: "uname -a" } });
    fireEvent.click(screen.getByRole("button", { name: /اجرا/ }));

    expect(await screen.findByText("runtime agent is offline")).toBeTruthy();
  });
});
