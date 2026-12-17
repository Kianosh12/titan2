// @vitest-environment jsdom
/**
 * The model catalog the composer shows.
 *
 * `/v1/models` is the deployment's real list (D1 rows, FreePi routes included),
 * and the composer must show it even when the mission host is not deployed.
 * These tests stub the transport and assert what the client and hook expose.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listModels, ModelsApiError } from "./models";
import { useNeuromeshOrganization } from "../hooks/useNeuromeshOrganization";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const catalogBody = {
  object: "list",
  data: [
    { id: "freepi:particle", object: "model", owned_by: "freemodel", display_name: "Particle" },
    { id: "gpt-oss-120b", object: "model", owned_by: "cerebras", display_name: "GPT-OSS 120B" },
    { id: "freepi:particle", object: "model", owned_by: "freemodel", display_name: "Particle" },
    { object: "model" },
  ],
};

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("listModels", () => {
  it("reads the D1 catalog shape, keeps one row per id and fills missing names", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json({
          object: "list",
          data: [
            ...catalogBody.data.slice(0, 3),
            { id: "no-name-model", object: "model", owned_by: "groq" },
          ],
        }),
      ),
    );
    const models = await listModels();
    expect(models).toEqual([
      { id: "freepi:particle", provider: "freemodel", display_name: "Particle" },
      { id: "gpt-oss-120b", provider: "cerebras", display_name: "GPT-OSS 120B" },
      { id: "no-name-model", provider: "groq", display_name: "no-name-model" },
    ]);
  });

  it("carries the API's own message on a failure", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ error: { code: "d1_down", message: "catalog unavailable" } }, 503)));
    await expect(listModels()).rejects.toBeInstanceOf(ModelsApiError);
    await expect(listModels()).rejects.toMatchObject({ status: 503, message: "catalog unavailable" });
  });
});

function RouteHarness() {
  const controller = useNeuromeshOrganization();
  return (
    <div>
      <span data-testid="routes">{controller.routes.join(",")}</span>
      <span data-testid="source">{controller.routeSource}</span>
      <span data-testid="models">
        {controller.models.map((model) => `${model.display_name}:${model.provider}`).join(",")}
      </span>
      <span data-testid="selected">{controller.preferredRoute ?? "none"}</span>
      <span data-testid="error">{controller.error ?? ""}</span>
      <button onClick={() => void controller.setDefaultRoute("gpt-oss-120b")}>pick</button>
    </div>
  );
}

describe("useNeuromeshOrganization without a mission host", () => {
  it("falls back to the D1 model catalog and shows FreePi routes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes("/v1/models")
          ? json(catalogBody)
          : json({ error: { code: "not_found", message: "no route" } }, 404),
      ),
    );
    render(<RouteHarness />);
    await waitFor(() => expect(screen.getByTestId("source").textContent).toBe("catalog"));
    expect(screen.getByTestId("routes").textContent).toBe("freepi:particle,gpt-oss-120b");
    expect(screen.getByTestId("models").textContent).toBe("Particle:freemodel,GPT-OSS 120B:cerebras");
    expect(screen.getByTestId("error").textContent).toBe("");
  });

  it("persists the pick locally when there is no organization document", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes("/v1/models")
          ? json(catalogBody)
          : json({ error: { code: "not_found", message: "no route" } }, 404),
      ),
    );
    render(<RouteHarness />);
    await waitFor(() => expect(screen.getByTestId("source").textContent).toBe("catalog"));
    screen.getByText("pick").click();
    await waitFor(() => expect(screen.getByTestId("selected").textContent).toBe("gpt-oss-120b"));
    expect(localStorage.getItem("agent-ui.model")).toBe("gpt-oss-120b");
  });

  it("tells an empty catalog apart from a failed one", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes("/v1/models")
          ? json({ object: "list", data: [] })
          : json({ error: { code: "not_found", message: "no route" } }, 404),
      ),
    );
    render(<RouteHarness />);
    await waitFor(() => expect(screen.getByTestId("error").textContent).toBe("کاتالوگ مدل‌ها خالی است"));
    expect(screen.getByTestId("source").textContent).toBe("none");
    expect(screen.getByTestId("routes").textContent).toBe("");
  });

  it("reports both failures when the catalog itself is unreachable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes("/v1/models")
          ? json({ error: { code: "d1_down", message: "catalog unavailable" } }, 503)
          : json({ error: { code: "not_found", message: "no route" } }, 404),
      ),
    );
    render(<RouteHarness />);
    await waitFor(() => expect(screen.getByTestId("error").textContent).toContain("catalog unavailable"));
    expect(screen.getByTestId("source").textContent).toBe("none");
  });
});
