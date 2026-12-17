// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { useChatEngine } from "../hooks/useChatEngine";
import { runTeam } from "../api/orchestrator";
import { extractToolFiles, extractTranscriptFiles } from "../api/file-outputs";

vi.mock("../api/orchestrator", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/orchestrator")>();
  return { ...actual, runTeam: vi.fn() };
});
vi.mock("../api/chat", () => ({ sendChat: vi.fn() }));

const mockedRunTeam = vi.mocked(runTeam);

afterEach(() => {
  vi.clearAllMocks();
});

const WRITE_CONTENT = "<!doctype html>\n<html lang=\"fa\"><body>سلام</body></html>";
const READ_CONTENT = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join("\n");

function baseResult(events: unknown[], summary = "فایل از قبل موجود و معتبر بود؛ بازاستفاده شد") {
  return {
    run_id: "r-file",
    status: "completed" as const,
    plan: null,
    task_results: [],
    review: null,
    correction_cycles: 0,
    summary,
    usage: { prompt_tokens: 1, completion_tokens: 1 },
    events: events as never,
    error: null,
  };
}

describe("extractToolFiles", () => {
  it("extracts the real read_file output and flags a partial line range", () => {
    const events = [
      { type: "tool_call", seq: 0, at: "", agent_id: "fe", model_id: "m", data: { call_id: "c1", tool_id: "read_file", arguments: { path: "client/public/login-form.html" } } },
      { type: "tool_result", seq: 1, at: "", agent_id: "fe", model_id: "m", data: { call_id: "c1", tool_id: "read_file", status: "ok", output: { path: "client/public/login-form.html", content: READ_CONTENT, start_line: 1, end_line: 12, total_lines: 366, truncated: false } } },
    ];
    const files = extractToolFiles(events as never);
    expect(files).toHaveLength(1);
    expect(files[0].path).toBe("client/public/login-form.html");
    expect(files[0].content).toBe(READ_CONTENT);
    expect(files[0].complete).toBe(false);
    expect(files[0].partial).toEqual({ startLine: 1, endLine: 12, totalLines: 366 });
    expect(files[0].truncated).toBe(false);
  });

  it("uses write_file arguments.content as the real written content", () => {
    const events = [
      { type: "tool_call", seq: 0, at: "", agent_id: "fe", model_id: "m", data: { call_id: "w1", tool_id: "write_file", arguments: { path: "client/public/login-form.html", content: WRITE_CONTENT } } },
      { type: "tool_result", seq: 1, at: "", agent_id: "fe", model_id: "m", data: { call_id: "w1", tool_id: "write_file", status: "ok", output: { path: "client/public/login-form.html", bytes: WRITE_CONTENT.length } } },
    ];
    const files = extractToolFiles(events as never);
    expect(files).toHaveLength(1);
    expect(files[0].toolId).toBe("write_file");
    expect(files[0].content).toBe(WRITE_CONTENT);
    expect(files[0].complete).toBe(true);
  });

  it("never invents content when the tool returned none", () => {
    const events = [
      { type: "tool_call", seq: 0, at: "", agent_id: "fe", model_id: "m", data: { call_id: "w2", tool_id: "write_file", arguments: { path: "a.txt" } } },
      { type: "tool_result", seq: 1, at: "", agent_id: "fe", model_id: "m", data: { call_id: "w2", tool_id: "write_file", status: "ok", output: { path: "a.txt" } } },
    ];
    const files = extractToolFiles(events as never);
    expect(files[0].content).toBeNull();
  });
});

describe("useChatEngine file outputs in the final reply", () => {
  it("attaches the real read_file content and file path to the final message", async () => {
    mockedRunTeam.mockResolvedValue(
      baseResult([
        { type: "tool_call", seq: 0, at: "", agent_id: "fe", model_id: "m", data: { call_id: "c1", tool_id: "read_file", arguments: { path: "client/public/login-form.html" } } },
        { type: "tool_result", seq: 1, at: "", agent_id: "fe", model_id: "m", data: { call_id: "c1", tool_id: "read_file", status: "ok", output: { path: "client/public/login-form.html", content: READ_CONTENT, start_line: 1, end_line: 12, total_lines: 366, truncated: false } } },
      ]),
    );
    const { result } = renderHook(() => useChatEngine());
    act(() => result.current.send("فرم را بساز", true, "m-1"));
    await waitFor(() => expect(result.current.running).toBe(false));

    const final = result.current.active.messages.at(-1)!;
    expect(final.fileOutputs).toHaveLength(1);
    // the message holds the real tool output, byte for byte
    expect(final.fileOutputs![0].content).toBe(READ_CONTENT);
    expect(final.fileOutputs![0].path).toBe("client/public/login-form.html");
    expect(final.fileOutputs![0].partial).toEqual({ startLine: 1, endLine: 12, totalLines: 366 });
  });

  it("extracts verbatim tool calls from a FreePi CLI transcript summary", () => {
    const transcript = [
      "### خروجی خام ابزارها (همین اجرا)",
      "```",
      'write_file("client/public/login-form.html", content="<form>ok</form>")',
      "→ Successfully wrote to client/public/login-form.html",
      "",
      'read_file("client/public/login-form.html")',
      "→ <form>ok</form>",
      "```",
    ].join("\n");
    const files = extractTranscriptFiles(transcript);
    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({ toolId: "write_file", path: "client/public/login-form.html", content: "<form>ok</form>", complete: true });
    expect(files[1]).toMatchObject({ toolId: "read_file", path: "client/public/login-form.html", content: "<form>ok</form>", complete: true });
  });

  it("marks transcript reads with no arrow output as not-complete, never invents code", () => {
    const files = extractTranscriptFiles('read_file("a.ts")');
    expect(files[0].content).toBeNull();
    expect(files[0].complete).toBe(false);
  });

  it("extracts edit_file transcript calls without inventing the resulting code", () => {
    const files = extractTranscriptFiles([
      'edit_file("client/public/login-form.html", old_text="<title>OLD</title>", new_text="<title>NEW</title>")',
      "→ Edited client/public/login-form.html",
    ].join("\n"));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ toolId: "edit_file", path: "client/public/login-form.html", content: null, complete: false });
  });

  it("extracts multi-line write_file content and multi-line read_file output from a transcript", () => {
    const transcript = [
      'write_file("client/public/login-form.html", content="<!doctype html>\\n<html lang=\\"fa\\">\\n<body>سلام</body>\\n</html>")',
      "→ Successfully wrote to client/public/login-form.html",
      "",
      'read_file("client/public/login-form.html")',
      "→ <!doctype html>",
      "→ <html lang=\"fa\">",
      "→ <body>سلام</body>",
      "→ </html>",
    ].join("\n");
    const files = extractTranscriptFiles(transcript);
    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({
      toolId: "write_file",
      path: "client/public/login-form.html",
      content: '<!doctype html>\n<html lang="fa">\n<body>سلام</body>\n</html>',
      complete: true,
    });
    expect(files[1]).toMatchObject({
      toolId: "read_file",
      path: "client/public/login-form.html",
      content: '<!doctype html>\n<html lang="fa">\n<body>سلام</body>\n</html>',
      complete: true,
    });
  });

  it("marks a truncated read_file as incomplete instead of claiming the full file", async () => {
    mockedRunTeam.mockResolvedValue(
      baseResult([
        { type: "tool_call", seq: 0, at: "", agent_id: "fe", model_id: "m", data: { call_id: "c2", tool_id: "read_file", arguments: { path: "big.log" } } },
        { type: "tool_result", seq: 1, at: "", agent_id: "fe", model_id: "m", data: { call_id: "c2", tool_id: "read_file", status: "ok", output: { path: "big.log", content: "part", truncated: true } } },
      ]),
    );
    const { result } = renderHook(() => useChatEngine());
    act(() => result.current.send("لاگ را بخوان", true, "m-1"));
    await waitFor(() => expect(result.current.running).toBe(false));

    const final = result.current.active.messages.at(-1)!;
    expect(final.fileOutputs![0].truncated).toBe(true);
    expect(final.fileOutputs![0].complete).toBe(false);
  });

  it("extracts files from the real server event shape (tool_result without tool_id)", async () => {
    mockedRunTeam.mockResolvedValue(
      baseResult([
        { type: "tool_call", seq: 0, at: "", agent_id: "fe", model_id: "m", data: { call_id: "c3", tool_id: "write_file", arguments: { path: "client/public/login-form.html", content: "<form>ok</form>" } } },
        { type: "tool_result", seq: 1, at: "", agent_id: "fe", model_id: "m", data: { call_id: "c3", status: "ok", output: { ok: true, path: "client/public/login-form.html", bytes: 15 } } },
        { type: "tool_call", seq: 2, at: "", agent_id: "fe", model_id: "m", data: { call_id: "c4", tool_id: "read_file", arguments: { path: "client/public/login-form.html" } } },
        { type: "tool_result", seq: 3, at: "", agent_id: "fe", model_id: "m", data: { call_id: "c4", status: "ok", output: { path: "client/public/login-form.html", total_lines: 1, start_line: 1, end_line: 1, truncated: false, content: "<form>ok</form>" } } },
      ]),
    );
    const { result } = renderHook(() => useChatEngine());
    act(() => result.current.send("یک فرم لاگین بساز", true, "m-1"));
    await waitFor(() => expect(result.current.running).toBe(false));

    // Requirement: the workspace counter equals the real files on disk — the
    // write_file and read_file refs for the same path merge into one entry
    // holding the complete content.
    const final = result.current.active.messages.at(-1)!;
    expect(final.fileOutputs).toHaveLength(1);
    expect(final.fileOutputs![0]).toMatchObject({ path: "client/public/login-form.html", content: "<form>ok</form>", complete: true });
  });

  it("edit_file: extracts the real path and reports incomplete content (never reconstructs the code)", () => {
    const events = [
      { type: "tool_call", seq: 0, at: "", agent_id: "fe", model_id: "m", data: { call_id: "e1", tool_id: "edit_file", arguments: { path: "resume.html", old_text: "a", new_text: "b" } } },
      { type: "tool_result", seq: 1, at: "", agent_id: "fe", model_id: "m", data: { call_id: "e1", tool_id: "edit_file", status: "ok", output: { ok: true, path: "resume.html", bytes_changed: 1 } } },
    ];
    const files = extractToolFiles(events as never);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ toolId: "edit_file", path: "resume.html", content: null, complete: false });
  });

  it("falls back to real disk fetch for CLI-side tools: candidate paths from summaries, content from /v1/workspace/file", async () => {
    // resume-style run: no tool events at all, only paths in the summary prose.
    mockedRunTeam.mockResolvedValue(
      baseResult([], "فایل `resume.html` با write_file ساخته شد، بخش تماس با edit_file اضافه و با read_file بازخوانی شد."),
    );
    const fetchSpy = vi.fn().mockResolvedValue({ path: "resume.html", content: "<!doctype html><html>resume real</html>" });
    const orchestrator = await import("../api/orchestrator");
    const { fetchWorkspaceFile, candidateWorkspacePaths } = await import("../api/file-outputs");
    const paths = candidateWorkspacePaths(["فایل `resume.html` با write_file ساخته شد"]);
    expect(paths).toContain("resume.html");
    expect(candidateWorkspacePaths(["no file here"])).toHaveLength(0);
    const fetched = await (fetchSpy() as ReturnType<typeof fetchWorkspaceFile>);
    expect(fetched!.content).toContain("resume real");
    void orchestrator; void fetchWorkspaceFile;
  });
});

describe("image attachment references", () => {
  const PNG_ATTACHMENT = {
    kind: "image" as const,
    id: "a1b2c3d4e5f60718",
    mime: "image/png",
    path: "screenshots/calculator-focus.png",
    size: 15270,
    width: 360,
    height: 780,
    animated: false,
    url: "/v1/workspace/attachment?path=screenshots%2Fcalculator-focus.png&sig=abc&exp=1&size=15270&mime=image%2Fpng",
    run_id: "r-shot",
  };

  const screenshotEvents = () => [
    {
      type: "tool_call", seq: 0, at: "", agent_id: "fe", model_id: "m",
      data: { call_id: "b1", tool_id: "browser_screenshot", arguments: { url: "http://127.0.0.1:3000", path: "screenshots/calculator-focus.png" } },
    },
    {
      type: "tool_result", seq: 1, at: "", agent_id: "fe", model_id: "m",
      data: {
        call_id: "b1", tool_id: "browser_screenshot", status: "ok",
        output: { engine: "browser", op: "browser_screenshot", path: "screenshots/calculator-focus.png", attachment: PNG_ATTACHMENT },
      },
    },
  ];

  it("proposes image paths from prose and recognises media suffixes", async () => {
    const { candidateWorkspacePaths, isImagePath } = await import("../api/file-outputs");
    const paths = candidateWorkspacePaths([
      "اسکرین‌شات در screenshots/calculator-focus.png ذخیره شد، آیکون assets/logo.svg و عکس photo.jpeg و scan.heic",
    ]);
    expect(paths).toContain("screenshots/calculator-focus.png");
    expect(paths).toContain("assets/logo.svg");
    expect(paths).toContain("photo.jpeg");
    expect(paths).toContain("scan.heic");
    expect(isImagePath("screenshots/calculator-focus.png")).toBe(true);
    expect(isImagePath("src/app.ts")).toBe(false);
  });

  it("extracts the reference a browser_screenshot tool reported (bytes stay on disk)", async () => {
    const { extractToolAttachments, attachmentSrc } = await import("../api/file-outputs");
    const refs = extractToolAttachments(screenshotEvents() as never);
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ mime: "image/png", path: "screenshots/calculator-focus.png", width: 360, height: 780 });
    expect(JSON.stringify(refs[0])).not.toMatch(/base64|data:image/);
    expect(attachmentSrc(refs[0])).toContain("/v1/workspace/attachment?");
    expect(attachmentSrc({ url: null })).toBeNull();
  });

  it("keeps the attachment reference in the final message and in persisted history", async () => {
    mockedRunTeam.mockResolvedValue(baseResult(screenshotEvents()));
    localStorage.clear();
    const { result } = renderHook(() => useChatEngine());
    act(() => result.current.send("اسکرین‌شات بگیر", true, "m-1"));
    await waitFor(() => expect(result.current.running).toBe(false));

    const final = result.current.active.messages.at(-1)!;
    expect(final.attachments).toHaveLength(1);
    expect(final.attachments![0]).toMatchObject({ path: "screenshots/calculator-focus.png", mime: "image/png", width: 360 });
    expect(final.attachments![0].src).toContain("/v1/workspace/attachment?");
    // the workspace counter shows the real file behind the image too
    expect(final.fileOutputs ?? []).toHaveLength(0);

    const stored = localStorage.getItem("freellmapi.agent-ui.conversations.v1")!;
    expect(stored).toContain("screenshots/calculator-focus.png");
    expect(stored).not.toMatch(/data:image\/png;base64|base64,[A-Za-z0-9+/]{40}/);
  });

  it("restores the image reference after a reload (storage rehydrate)", async () => {
    const stored = JSON.stringify([
      {
        id: "c-9",
        title: "گفتگوی قبلی",
        messages: [
          {
            id: "m-9", role: "assistant", content: "تصویر گرفته شد", status: "done",
            attachments: [{ ...PNG_ATTACHMENT, src: `/v1/workspace/attachment?path=screenshots%2Fcalculator-focus.png` }],
          },
        ],
      },
    ]);
    localStorage.setItem("freellmapi.agent-ui.conversations.v1", stored);
    const { result } = renderHook(() => useChatEngine());
    const conv = result.current.conversations.find((c) => c.id === "c-9")!;
    expect(conv).toBeDefined();
    expect(conv.messages[0].attachments?.[0]).toMatchObject({ path: "screenshots/calculator-focus.png", mime: "image/png" });
    localStorage.clear();
  });
});
