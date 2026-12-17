/**
 * CLI readiness through the bridge runtime channel.
 *
 * The menu's `available` flag is only as honest as this path: a failed probe
 * used to collapse into `null`, which the catalog rendered as "unavailable"
 * with no cause. These tests pin that every failure keeps a typed code, that
 * `ready` needs a real successful probe (not a connected socket), and that no
 * token can ride out inside a message.
 */
import { describe, expect, it } from "vitest";
import { probeCliReadiness, redactDetail, runtimeForward } from "../src/worker.js";

function envWith(fetchImpl: (url: string, init?: RequestInit) => Promise<Response>) {
  const namespace = {
    idFromName: (name: string) => name,
    get: () => ({ fetch: fetchImpl }),
  };
  return { FREEPI_BRIDGE_HUB: namespace as unknown as DurableObjectNamespace, FREEPI_BRIDGE_TOKEN: "test-token" };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("runtimeForward", () => {
  it("returns the bridge's result unchanged on success", async () => {
    const env = envWith(async () => json(200, { ok: true, result: { ready: true, tmux_session: true, cli_running: true } }));
    const out = await runtimeForward(env, "cli_probe", {}, 1_000);
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.result).toMatchObject({ ready: true, tmux_session: true, cli_running: true });
  });

  it("keeps the hub's runtime_offline error instead of returning null", async () => {
    const env = envWith(async () => json(503, { error: { code: "runtime_offline", message: "No Storm runtime agent is connected" } }));
    const out = await runtimeForward(env, "cli_probe", {}, 1_000);
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error.code).toBe("runtime_offline");
      expect(out.error.status).toBe(503);
      expect(out.error.message).toContain("No Storm runtime agent is connected");
      expect(out.error.retryable).toBe(true);
    }
  });

  it("keeps the hub's bridge_error text (a bridge-side timeout is diagnosable)", async () => {
    const env = envWith(async () => json(502, { error: { code: "bridge_error", message: "runtime operation timed out" } }));
    const out = await runtimeForward(env, "cli_probe", {}, 1_000);
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error.code).toBe("bridge_error");
      expect(out.error.message).toBe("runtime operation timed out");
    }
  });

  it("reports a transport failure as network_error", async () => {
    const env = envWith(async () => {
      throw new Error("Network connection lost");
    });
    const out = await runtimeForward(env, "cli_probe", {}, 1_000);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe("network_error");
  });

  it("reports its own bound as timeout, not as a hung request", async () => {
    const env = envWith(() => new Promise<Response>(() => {}));
    const out = await runtimeForward(env, "cli_probe", {}, 25);
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error.code).toBe("timeout");
      expect(out.error.elapsed_ms).toBeGreaterThanOrEqual(20);
    }
  });

  it("reports a missing hub binding as not_configured and non-retryable", async () => {
    const out = await runtimeForward({}, "cli_probe", {}, 1_000);
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error.code).toBe("not_configured");
      expect(out.error.retryable).toBe(false);
    }
  });

  it("keeps the bridge's rejection reason and error_code (unknown op is diagnosable)", async () => {
    const env = envWith(async () => json(200, { ok: false, error: "unknown runtime op 'cli_probe'", error_code: "invalid_args" }));
    const out = await runtimeForward(env, "cli_probe", {}, 1_000);
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error.code).toBe("bridge_error");
      expect(out.error.message).toContain("unknown runtime op 'cli_probe'");
      expect(out.error.message).toContain("invalid_args");
    }
  });

  it("reports a non-JSON response as invalid_response", async () => {
    const env = envWith(async () => new Response("<html>bad gateway</html>", { status: 200 }));
    const out = await runtimeForward(env, "cli_probe", {}, 1_000);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe("invalid_response");
  });

  it("scrubs tokens out of forwarded messages", async () => {
    const env = envWith(async () =>
      json(502, { error: { code: "bridge_error", message: "ws closed: wss://host/bridge?token=abc123secret Authorization: Bearer xyz.789" } }),
    );
    const out = await runtimeForward(env, "cli_probe", {}, 1_000);
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error.message).not.toContain("abc123secret");
      expect(out.error.message).not.toContain("xyz.789");
      expect(out.error.message).toContain("[redacted]");
    }
  });
});

describe("redactDetail", () => {
  it("keeps ordinary diagnostics readable", () => {
    expect(redactDetail("tmux session 'fpe2e' is missing")).toBe("tmux session 'fpe2e' is missing");
  });
});

describe("probeCliReadiness", () => {
  const probeReturning = (body: unknown, status = 200) => envWith(async () => json(status, body));

  it("is ready only for a real successful probe", async () => {
    const env = probeReturning({ ok: true, result: { session: "fpe2e", tmux_session: true, cli_running: true, ready: true } });
    const readiness = await probeCliReadiness(env);
    expect(readiness).toMatchObject({ ready: true, cli_running: true, tmux_session: true, status: "ready" });
    expect(readiness.diagnostic).toBeUndefined();
    expect(typeof readiness.checked_at).toBe("string");
  });

  it("does not trust the ready flag when tmux did not confirm the session", async () => {
    const env = probeReturning({ ok: true, result: { session: "fpe2e", tmux_session: false, cli_running: false, ready: true } });
    const readiness = await probeCliReadiness(env);
    expect(readiness.ready).toBe(false);
    expect(readiness.status).toBe("session_missing");
    expect(readiness.diagnostic?.code).toBe("tmux_session_missing");
    expect(readiness.diagnostic?.message).toContain("fpe2e");
  });

  it("distinguishes a dead CLI inside a live session", async () => {
    const env = probeReturning({ ok: true, result: { session: "fpe2e", tmux_session: true, cli_running: false, ready: false } });
    const readiness = await probeCliReadiness(env);
    expect(readiness).toMatchObject({ ready: false, tmux_session: true, status: "cli_unavailable" });
    expect(readiness.diagnostic?.code).toBe("cli_not_ready");
  });

  it("turns a bridge-side timeout into probe_timeout", async () => {
    const env = probeReturning({ error: { code: "bridge_error", message: "runtime operation timed out" } }, 502);
    const readiness = await probeCliReadiness(env);
    expect(readiness.status).toBe("probe_timeout");
    expect(readiness.diagnostic?.retryable).toBe(true);
  });

  it("turns an offline runtime into bridge_offline (connected socket is not readiness)", async () => {
    const env = probeReturning({ error: { code: "runtime_offline", message: "No Storm runtime agent is connected" } }, 503);
    const readiness = await probeCliReadiness(env);
    expect(readiness).toMatchObject({ ready: false, status: "bridge_offline" });
  });
});
