// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MissionWorkspacePanel } from "./MissionWorkspacePanel";
import { emptyWorkspace } from "../../hooks/mission-workspace";
import { useMissionWorkspace } from "../../hooks/useMissionWorkspace";
import type { MissionEvidence } from "../../api/missions";

vi.mock("../../hooks/useMissionWorkspace", () => ({
  useMissionWorkspace: vi.fn(),
}));
vi.mock("../../api/file-outputs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/file-outputs")>();
  return { ...actual, fetchAttachmentMeta: vi.fn() };
});
import { fetchAttachmentMeta } from "../../api/file-outputs";

const mockedHook = vi.mocked(useMissionWorkspace);
const mockedMeta = vi.mocked(fetchAttachmentMeta);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const SHOT = "artifacts/shot-2026-11-28.png";

function evidence(patch: Partial<MissionEvidence> = {}): MissionEvidence {
  return {
    id: 7,
    plan_version: 1,
    criterion_id: "REQ-shot.AC-1",
    task_id: "t1",
    kind: "tool_execution",
    tool_id: "browser_screenshot",
    tool_call_id: null,
    artifact_path: SHOT,
    detail: "verified: screenshot exists",
    created_at: "2026-11-28T10:00:31.000Z",
    ...patch,
  };
}

function mount(item: MissionEvidence) {
  mockedHook.mockReturnValue({
    workspace: { ...emptyWorkspace(), mission_id: "m-1", evidence: [item] },
    loading: false,
    error: null,
  } as never);
  return render(<MissionWorkspacePanel missionId="m-1" />);
}

describe("Mission evidence artifacts", () => {
  it("shows the stored workspace path and opens the signed file", async () => {
    mockedMeta.mockResolvedValue({
      kind: "image",
      id: "a1",
      mime: "image/png",
      path: SHOT,
      size: 8192,
      width: 1280,
      height: 720,
      animated: false,
      run_id: null,
      url: "/v1/workspace/attachment?path=artifacts%2Fshot-2026-11-28.png&size=8192&exp=1&sig=x",
    });

    const { container } = mount(evidence());

    // The reference itself is visible without any fetch, so a row stays useful
    // even when the file cannot be signed.
    const link = await waitFor(() => {
      const found = container.querySelector(".mission-artifact a");
      expect(found).not.toBeNull();
      return found as HTMLAnchorElement;
    });
    expect(link.textContent).toBe(SHOT);
    expect(mockedMeta).toHaveBeenCalledWith(SHOT);

    await waitFor(() => expect(link.getAttribute("href")).toContain("/v1/workspace/attachment"));
    expect(container.querySelector(".mission-artifact img")?.getAttribute("src")).toContain(
      "/v1/workspace/attachment",
    );
    expect(screen.getByText(evidence().detail)).toBeTruthy();
  });

  it("renders no artifact block when the row has none", async () => {
    const { container } = mount(evidence({ artifact_path: null }));
    expect(container.querySelector(".mission-artifact")).toBeNull();
    expect(mockedMeta).not.toHaveBeenCalled();
  });

  it("still shows the path when the file cannot be signed", async () => {
    mockedMeta.mockResolvedValue(null);
    const { container } = mount(evidence());
    await waitFor(() => expect(mockedMeta).toHaveBeenCalledWith(SHOT));
    expect(container.querySelector(".mission-artifact a")?.textContent).toBe(SHOT);
    expect(container.querySelector(".mission-artifact img")).toBeNull();
  });
});
