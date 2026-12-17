import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const repoRoot = path.resolve(fileURLToPath(new URL(import.meta.url)), "../../../..");
// The Worker lives in a separate checkout; without it this contract suite has
// nothing to compare, so it is reported as skipped instead of crashing at load.
const backendRoot = path.join(repoRoot, "freellmapi/cloudflare");
const backendPresent = existsSync(path.join(backendRoot, "src/tools/protocol.ts"));
const readBackend = (relative: string): string =>
  backendPresent ? readFileSync(path.join(backendRoot, relative), "utf8") : "";

const protocolSrc = readBackend("src/tools/protocol.ts");
const orchestratorSrc = readBackend("src/agents/orchestrator.ts");
const teamOrchestratorSrc = readBackend("src/agent-core/team-orchestrator.ts");
const openapi = readBackend("openapi.yaml");

function unionTypes(src: string): string[] {
  const m = src.match(/export type ToolEventType =([\s\S]*?);/);
  if (!m) throw new Error("ToolEventType union not found");
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
}

function typeUnion(src: string, name: string): string[] {
  const m = src.match(new RegExp(`export type ${name} =([\\s\\S]*?);`));
  if (!m) throw new Error(`${name} union not found`);
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
}

// Scoped to one schema block: its body runs from the header until the next key at
// the same (or lower) indentation, so a `status` inside another schema or a
// `lifecycle_status:` key can never satisfy the lookup.
function schemaBody(schemaName: string, src: string): string {
  const lines = src.split("\n");
  const start = lines.findIndex((l) => new RegExp(`^ {4}${schemaName}:$`).test(l));
  if (start === -1) throw new Error(`${schemaName} schema not found in openapi.yaml`);
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^ {0,4}[^\s#]/.test(line)) break;
    body.push(line);
  }
  return body.join("\n");
}

function yamlEnum(schemaName: string, src: string): string[] {
  const body = schemaBody(schemaName, src);
  const block = body.match(/enum:\n((?:\s+- .+\n?)+)/);
  if (block) return block[1].split("\n").filter(Boolean).map((l) => l.replace(/.*- /, "").trim());
  const flow = body.match(/enum: \[([^\]]+)\]/);
  if (flow) return flow[1].split(",").map((s) => s.trim());
  throw new Error(`${schemaName} enum not found in openapi.yaml`);
}

describe.skipIf(!backendPresent)("openapi.yaml contract vs implementation", () => {
  it("documented SSE event types match the backend OrchestratorEvent union", () => {
    const code = unionTypes(protocolSrc);
    expect(code.length).toBeGreaterThan(5);
    expect(yamlEnum("ToolEventType", openapi)).toEqual(code);
  });

  it("documented run statuses match the backend TeamRunStatus union", () => {
    const code = typeUnion(teamOrchestratorSrc, "TeamRunStatus");
    expect(code.length).toBeGreaterThan(3);
    // The legacy 3-value union on MultiAgentRunResult must still exist upstream.
    const legacy = orchestratorSrc.match(
      /status:\s*'completed'\s*\|\s*'failed'\s*\|\s*'budget_exceeded'/,
    );
    expect(legacy).not.toBeNull();
    expect(yamlEnum("TeamRunResult", openapi)).toEqual(code);
  });

  it("documented result fields match the backend MultiAgentRunResult interface", () => {
    const iface = orchestratorSrc.match(
      /export interface MultiAgentRunResult \{([\s\S]*?)\n\}/,
    );
    expect(iface).not.toBeNull();
    for (const field of ["run_id", "status", "plan", "task_results", "summary", "usage", "events", "error"]) {
      expect(iface![1]).toContain(field);
    }
  });
});
