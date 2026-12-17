// @vitest-environment jsdom
/**
 * Organization client and hook against a stubbed transport.
 *
 * The hook is the UI's only path to the stored document, so this pins the two
 * behaviours a refresh depends on: it reads the document on mount, and every
 * write sends the whole document with the revision it read.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getOrganization, putOrganization, type NeuromeshOrganization } from "./neuromesh";
import { useNeuromeshOrganization } from "../hooks/useNeuromeshOrganization";

const stored: NeuromeshOrganization = {
  object: "neuromesh.organization",
  revision: 2,
  updated_at: "2026-12-07T00:00:00.000Z",
  default_route: "freepi:particle",
  units: [
    {
      unit_id: "unit-analysis",
      title: "واحد تحلیل",
      enabled: true,
      teams: [{ domain: "analysis", title: "تیم تحلیل", enabled: true, route: null, analysis_level: null }],
    },
  ],
};

const catalog = {
  object: "neuromesh.catalog",
  modes: [],
  roles: [],
  analysis_levels: [],
  routes: ["freepi:particle", "freepi:glm-5.3-flash"],
  providers: [],
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("organization client", () => {
  it("reads the document as the host serves it", async () => {
    const fetchMock = vi.fn(async () => json(stored));
    vi.stubGlobal("fetch", fetchMock);
    const organization = await getOrganization();
    expect(organization.units[0]?.title).toBe("واحد تحلیل");
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain("/v1/neuromesh/organization");
  });

  it("writes the whole document with its revision", async () => {
    const fetchMock = vi.fn(async () => json({ ...stored, revision: 3 }));
    vi.stubGlobal("fetch", fetchMock);
    await putOrganization({ revision: stored.revision, default_route: "freepi:glm-5.3-flash", units: stored.units });
    const init = (fetchMock.mock.calls[0] as unknown[])[1] as RequestInit;
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toMatchObject({
      revision: 2,
      default_route: "freepi:glm-5.3-flash",
      units: [{ unit_id: "unit-analysis", teams: [{ domain: "analysis", route: null, analysis_level: null }] }],
    });
  });
});

function Harness() {
  const controller = useNeuromeshOrganization();
  return (
    <div>
      <span data-testid="route">{controller.organization?.default_route ?? "none"}</span>
      <span data-testid="revision">{controller.organization?.revision ?? -1}</span>
      <span data-testid="routes">{controller.routes.join(",")}</span>
      <span data-testid="error">{controller.error ?? ""}</span>
      <button onClick={() => void controller.setDefaultRoute("freepi:glm-5.3-flash")}>pick</button>
      <button onClick={() => void controller.setTeamEnabled("analysis", false)}>off</button>
    </div>
  );
}

describe("useNeuromeshOrganization", () => {
  it("loads the stored document and the connected routes on mount", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => (String(input).includes("/catalog") ? json(catalog) : json(stored))),
    );
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId("route").textContent).toBe("freepi:particle"));
    expect(screen.getByTestId("routes").textContent).toBe("freepi:particle,freepi:glm-5.3-flash");
    expect(screen.getByTestId("revision").textContent).toBe("2");
  });

  it("sends the picked model with the revision it read and keeps the server answer", async () => {
    const putBodies: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes("/catalog")) return json(catalog);
        if (init?.method === "PUT") {
          putBodies.push(JSON.parse(String(init.body)));
          return json({ ...stored, revision: 3, default_route: "freepi:glm-5.3-flash" });
        }
        return json(stored);
      }),
    );
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId("revision").textContent).toBe("2"));
    screen.getByText("pick").click();
    await waitFor(() => expect(screen.getByTestId("route").textContent).toBe("freepi:glm-5.3-flash"));
    expect(screen.getByTestId("revision").textContent).toBe("3");
    expect(putBodies[0]).toMatchObject({ revision: 2, default_route: "freepi:glm-5.3-flash" });
  });

  it("rolls a failed write back and reports why", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes("/catalog")) return json(catalog);
        if (init?.method === "PUT") return json({ error: { code: "revision_conflict", message: "stale" } }, 409);
        return json(stored);
      }),
    );
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId("revision").textContent).toBe("2"));
    screen.getByText("off").click();
    await waitFor(() => expect(screen.getByTestId("error").textContent).toContain("stale"));
    // The switch did not stay "off" locally: the stored document is the truth.
    expect(screen.getByTestId("route").textContent).toBe("freepi:particle");
  });
});
