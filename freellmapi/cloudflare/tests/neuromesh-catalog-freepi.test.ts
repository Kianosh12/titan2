/**
 * The FreePi provider group in the mission catalog.
 *
 * The composer builds its menu from these facts, so what is pinned here is the
 * contract the correction asked for: the provider is named exactly "FreePi",
 * it carries exactly the three CLI models with their display labels, no other
 * provider's model leaks into it, and a disconnected CLI is reported as
 * unavailable — never as a provider without models, and never as runnable.
 * An HTTP provider with no usable key is reported the same way (listed, not
 * selectable), so the menu never offers a route the Worker will refuse.
 */
import { describe, expect, it } from "vitest";
import { loadModelFacts } from "../src/neuromesh/catalog.js";
import { FREEPI_COMPOSER_MODELS } from "../src/providers/freepi.js";

type Row = { platform: string; model_id: string; display_name: string };

function fakeDb(rows: Row[] | Error = [], usable: string[] = ["groq"]): D1Database {
  const answer = (sql: string) => {
    if (rows instanceof Error) throw rows;
    if (sql.includes("api_keys")) return { results: usable.map((platform) => ({ platform })) };
    return { results: rows };
  };
  return {
    prepare: (sql: string) => ({
      bind: () => ({ all: async () => answer(sql) }),
      all: async () => answer(sql),
    }),
  } as unknown as D1Database;
}

const rows: Row[] = [
  { platform: "groq", model_id: "gpt-oss-120b", display_name: "GPT-OSS 120B" },
  { platform: "groq", model_id: "gpt-oss-20b", display_name: "GPT-OSS 20B" },
];

const expectedRoutes = ["freepi:particle", "freepi:deepseek-v4.1-flash", "freepi:glm-5.3-flash"];

const readyCli = { ready: true, cli_running: true, tmux_session: true };

describe("FreePi provider in GET /v1/neuromesh/catalog", () => {
  it("is degraded when the bridge WebSocket is open but the CLI session is unproven, and its routes are withheld", async () => {
    const { providers, routes } = await loadModelFacts(fakeDb(rows), { connected: true, cli: null });
    const freepi = providers[0]!;
    expect(freepi.lifecycle).toBe("degraded");
    expect(freepi.available).toBe(false);
    // FreePi routes are withheld; keyed HTTP providers keep theirs.
    expect(routes).toEqual(["gpt-oss-120b", "gpt-oss-20b"]);
  });

  it("is unavailable when the bridge itself is disconnected", async () => {
    const { providers } = await loadModelFacts(fakeDb(rows), { connected: false, cli: null });
    expect(providers[0]!.lifecycle).toBe("unavailable");
  });

  it("is named exactly FreePi and is its own CLI provider", async () => {
    const { providers } = await loadModelFacts(fakeDb(rows), { connected: true, cli: { ready: true, cli_running: true, tmux_session: true } });
    const freepi = providers[0]!;
    expect(freepi.name).toBe("FreePi");
    expect(freepi.id).toBe("freepi");
    expect(freepi.integration).toBe("cli");
  });

  it("lists exactly the three CLI models, with their labels and no other model", async () => {
    const { providers } = await loadModelFacts(fakeDb(rows), { connected: true, cli: { ready: true, cli_running: true, tmux_session: true } });
    const freepi = providers[0]!;
    expect(freepi.models).toEqual(expectedRoutes);
    expect(freepi.models).toHaveLength(3);
    expect(freepi.labels).toEqual({
      "freepi:particle": "Particle-1",
      "freepi:deepseek-v4.1-flash": "DeepSeek V4.1 Flash",
      "freepi:glm-5.3-flash": "GLM 5.3 Flash",
    });
    expect(freepi.models.some((model) => rows.some((row) => row.model_id === model))).toBe(false);
    expect(FREEPI_COMPOSER_MODELS.map((model) => model.route)).toEqual(expectedRoutes);
  });

  it("offers the FreePi routes first when the CLI is connected", async () => {
    const { providers, routes } = await loadModelFacts(fakeDb(rows), { connected: true, cli: { ready: true, cli_running: true, tmux_session: true } });
    expect(providers[0]!.available).toBe(true);
    expect(providers[0]!.lifecycle).toBe("ready");
    expect(routes.slice(0, 3)).toEqual(expectedRoutes);
    expect(routes.slice(3)).toEqual(["gpt-oss-120b", "gpt-oss-20b"]);
  });

  it("reports a disconnected CLI as unavailable, keeps its models listed and withholds them from routes", async () => {
    const { providers, routes } = await loadModelFacts(fakeDb(rows), { connected: false });
    const freepi = providers[0]!;
    expect(freepi.name).toBe("FreePi");
    expect(freepi.lifecycle).toBe("unavailable");
    expect(freepi.available).toBe(false);
    expect(freepi.models).toEqual(expectedRoutes);
    expect(freepi.models_known).toBe(true);
    expect(routes).toEqual(["gpt-oss-120b", "gpt-oss-20b"]);
  });

  it("forwards the probe's status, timestamp and diagnostic to the menu", async () => {
    const diagnostic = { code: "tmux_session_missing", message: "tmux session 'fpe2e' is missing", retryable: true, elapsed_ms: 12 };
    const { providers } = await loadModelFacts(fakeDb(rows), {
      connected: true,
      cli: { ready: false, cli_running: false, tmux_session: false, status: "session_missing", checked_at: "2026-12-09T19:00:00.000Z", diagnostic },
    });
    const freepi = providers[0]!;
    expect(freepi.lifecycle).toBe("degraded");
    expect(freepi.available).toBe(false);
    expect(freepi.readiness).toBe("session_missing");
    expect(freepi.checked_at).toBe("2026-12-09T19:00:00.000Z");
    expect(freepi.diagnostic).toEqual(diagnostic);
    expect(freepi.models).toEqual(expectedRoutes);
  });

  it("marks a ready probe as ready and available, with no diagnostic", async () => {
    const { providers } = await loadModelFacts(fakeDb(rows), {
      connected: true,
      cli: { ready: true, cli_running: true, tmux_session: true, status: "ready", checked_at: "2026-12-09T19:00:00.000Z" },
    });
    const freepi = providers[0]!;
    expect(freepi.readiness).toBe("ready");
    expect(freepi.available).toBe(true);
    expect(freepi.diagnostic).toBeNull();
  });

  it("says bridge_offline when the transport is down, whatever the last probe said", async () => {
    const cli = { ready: true, cli_running: true, tmux_session: true, status: "ready", checked_at: "2026-12-09T19:00:00.000Z" };
    const { providers } = await loadModelFacts(fakeDb(rows), { connected: false, cli });
    expect(providers[0]!.readiness).toBe("bridge_offline");
    expect(providers[0]!.available).toBe(false);
  });

  it("keeps the HTTP providers untouched and labelled by their display names", async () => {
    const { providers } = await loadModelFacts(fakeDb(rows), { connected: true, cli: { ready: true, cli_running: true, tmux_session: true } });
    const groq = providers.find((provider) => provider.id === "groq");
    expect(groq?.models).toEqual(["gpt-oss-120b", "gpt-oss-20b"]);
    expect(groq?.labels["gpt-oss-120b"]).toBe("GPT-OSS 120B");
    expect(providers.map((provider) => provider.id)).toEqual(["freepi", "groq"]);
  });

  it("withholds a provider's models from routes when it has no usable key", async () => {
    const { providers, routes } = await loadModelFacts(fakeDb(rows, []), { connected: true, cli: { ready: true, cli_running: true, tmux_session: true } });
    const groq = providers.find((provider) => provider.id === "groq");
    expect(groq?.models).toEqual(["gpt-oss-120b", "gpt-oss-20b"]);
    expect(groq?.available).toBe(false);
    expect(groq?.lifecycle).toBe("unavailable");
    expect(routes).toEqual(expectedRoutes);
  });

  it("reports an unreadable model table as unknown while FreePi stays honest", async () => {
    const { providers } = await loadModelFacts(fakeDb(new Error("no such table")), { connected: true, cli: { ready: true, cli_running: true, tmux_session: true } });
    expect(providers[0]!.id).toBe("freepi");
    expect(providers[0]!.models).toEqual(expectedRoutes);
    const unknown = providers.find((provider) => provider.id === "models");
    expect(unknown?.models_known).toBe(false);
    expect(unknown?.available).toBe(false);
  });
});
