/**
 * Client for the NeuroMesh mission host (`/v1/neuromesh/*`).
 *
 * Agent Pro talks only to this surface. Nothing here falls back to the legacy
 * orchestrator: a transport or mission error is surfaced as an error state, so
 * the UI never shows success the host did not report.
 */

import { ORCHESTRATOR_URL, UNIFIED_API_KEY } from "../data/mock";

export type NeuromeshMissionStatus = "queued" | "running" | "paused" | "completed" | "failed" | "cancelled";
/** The authoritative lifecycle: a parked approval is its own status, never `failed`. */
export type NeuromeshLifecycleStatus = NeuromeshMissionStatus | "approval_required";
export type ExecutionMode = "chat" | "light" | "pro";
export type AnalysisLevel = "LOW" | "MEDIUM" | "HIGH" | "XHIGH";
export type AssignmentRole = "central_brain" | "specialist" | "verifier";

export const TERMINAL_STATUSES: ReadonlySet<NeuromeshMissionStatus> = new Set(["completed", "failed", "cancelled"]);

/** The exact approval a mission waits on. Every field comes from the host. */
export interface NeuromeshPendingApproval {
  approval_id: string;
  run_id: string;
  tools: string[];
  reason: string;
  requested_at: string;
  decided: "granted" | "rejected" | null;
  decided_at: string | null;
}

/** The host's lifecycle value; the persisted status is the fallback for older rows. */
export function missionLifecycle(mission: {
  status: NeuromeshMissionStatus;
  lifecycle_status?: NeuromeshLifecycleStatus;
}): NeuromeshLifecycleStatus {
  return mission.lifecycle_status ?? mission.status;
}

/** The host's own terminal answer; an approval park is never terminal. */
export function missionIsTerminal(mission: {
  status: NeuromeshMissionStatus;
  terminal?: boolean;
  lifecycle_status?: NeuromeshLifecycleStatus;
}): boolean {
  if (typeof mission.terminal === "boolean") return mission.terminal;
  return TERMINAL_STATUSES.has(missionLifecycle(mission) as NeuromeshMissionStatus);
}

export interface NeuromeshRoleOverride {
  requested_route?: string;
  analysis_level?: AnalysisLevel;
}

export interface NeuromeshExecutionConfiguration {
  policy?: "manual" | "auto";
  default_analysis_level?: AnalysisLevel;
  auto_candidates?: string[];
  roles?: Partial<Record<AssignmentRole, NeuromeshRoleOverride>>;
}

export interface NeuromeshModelAssignment {
  requested_route?: string;
  critical?: boolean;
  require_exact?: boolean;
  fallback_models?: string[];
  on_mismatch?: "refuse" | "report";
}

export interface NeuromeshExecutionRoleResolution {
  route: string;
  route_source?: string;
  reason?: string;
  analysis_level?: AnalysisLevel;
  analysis_source?: string;
  analysis?: { level?: AnalysisLevel; applied?: string[]; unsupported?: string[] };
  pin_respected?: boolean;
}

export interface NeuromeshExecution {
  mode: ExecutionMode | null;
  configuration: NeuromeshExecutionConfiguration | null;
  resolution: { roles?: Record<string, NeuromeshExecutionRoleResolution>; [key: string]: unknown } | null;
}

export interface NeuromeshMission {
  object: "neuromesh.mission";
  id: string;
  status: NeuromeshMissionStatus;
  /** Derived by the host; `status` is the persisted projection. */
  lifecycle_status?: NeuromeshLifecycleStatus;
  terminal?: boolean;
  resumable?: boolean;
  pending_approval?: NeuromeshPendingApproval | null;
  runner_run_id?: string | null;
  /** Agent Pro: the enforced per-turn token budget (from the backend). */
  turn_token_budget?: number | null;
  /** Agent Pro: the CLI conversation this mission's turns run in. */
  cli_session_id?: string | null;
  mode: ExecutionMode | null;
  objective: string;
  model_route: string;
  domains: string[];
  plan: unknown;
  brief: unknown;
  execution: NeuromeshExecution;
  pause_requested: boolean;
  cancellation_requested: boolean;
  error: { code: string; message: string } | null;
  review?: { advisory_review_failures: number; gate: unknown } | null;
  created_at: string;
  started_at?: string | null;
  updated_at: string;
  finished_at: string | null;
  links: Record<string, string>;
}

export interface NeuromeshEvent {
  mission_id: string;
  seq: number;
  kind: string;
  payload: Record<string, unknown>;
  created_at: string;
}

/**
 * One provider in the mission catalog. FreePi (`id: "freepi"`) always carries
 * its composer models and their labels; `available` is false while the CLI
 * bridge is disconnected, which is not the same as a provider without models.
 */
export interface NeuromeshProvider {
  id: string;
  name: string;
  integration: string;
  lifecycle: string;
  models: string[];
  models_known: boolean;
  available?: boolean;
  labels?: Record<string, string>;
}

export interface NeuromeshCatalog {
  object: "neuromesh.catalog";
  modes: { mode: ExecutionMode; endpoint: string }[];
  roles: AssignmentRole[];
  analysis_levels: { level: AnalysisLevel; token_budget: number; verification_samples: number }[];
  routes: string[];
  providers: NeuromeshProvider[];
}

export interface HierarchyTask {
  task_id: string;
  action: string;
  domain: string;
  state: "planned" | "running" | "completed" | "failed" | "blocked";
}

export interface HierarchyNode {
  id: string;
  kind: "central_brain" | "team_brain" | "specialist";
  label: string;
  parent_id: string | null;
  domain: string | null;
  role: AssignmentRole;
  route: string | null;
  route_source: string | null;
  analysis_level: AnalysisLevel | null;
  analysis_applied: string[];
  analysis_unsupported: string[];
  state: "planned" | "running" | "completed" | "failed" | "blocked";
  tasks: HierarchyTask[];
}

export interface NeuromeshHierarchy {
  object: "neuromesh.hierarchy";
  mission_id: string;
  status: NeuromeshMissionStatus;
  mode: ExecutionMode | null;
  policy: string | null;
  capabilities: Record<string, boolean> | null;
  nodes: HierarchyNode[];
  edges: { from: string; to: string }[];
}

export interface CreateMissionInput {
  objective: string;
  outcomes?: string[];
  acceptance_criteria?: string[];
  constraints?: string[];
  domains?: string[];
  model_route?: string;
  mode?: ExecutionMode;
  execution?: NeuromeshExecutionConfiguration;
  model_assignments?: Partial<Record<AssignmentRole, NeuromeshModelAssignment>>;
  max_parallel?: number;
  idempotency_key?: string;
}

export class NeuromeshApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = "NeuromeshApiError";
    this.status = status;
    this.code = code;
  }
}

function headers(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "content-type": "application/json",
    ...(UNIFIED_API_KEY ? { authorization: `Bearer ${UNIFIED_API_KEY}` } : {}),
    ...extra,
  };
}

async function readError(response: Response, path: string): Promise<NeuromeshApiError> {
  let code = "http_error";
  let message = `HTTP ${response.status} at ${path}`;
  try {
    const body = (await response.json()) as { error?: { code?: string; message?: string } };
    if (body.error?.code) code = body.error.code;
    if (body.error?.message) message = body.error.message;
  } catch {
    // Non-JSON error body: keep the status line, which still names the endpoint.
  }
  return new NeuromeshApiError(message, response.status, code);
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${ORCHESTRATOR_URL}${path}`, {
    ...init,
    headers: headers((init.headers as Record<string, string> | undefined) ?? {}),
  });
  if (!response.ok) throw await readError(response, path);
  return (await response.json()) as T;
}

export async function createMission(input: CreateMissionInput): Promise<NeuromeshMission> {
  const body = await request<{ mission: NeuromeshMission }>("/v1/neuromesh/missions", {
    method: "POST",
    body: JSON.stringify({ mode: "pro", ...input }),
  });
  return body.mission;
}

export async function getMission(missionId: string): Promise<NeuromeshMission> {
  const body = await request<{ mission: NeuromeshMission }>(
    `/v1/neuromesh/missions/${encodeURIComponent(missionId)}`,
  );
  return body.mission;
}

export async function getMissionResult(
  missionId: string,
): Promise<{ mission: NeuromeshMission; result: unknown }> {
  return request<{ mission: NeuromeshMission; result: unknown }>(
    `/v1/neuromesh/missions/${encodeURIComponent(missionId)}/result`,
  );
}

export async function listEvents(missionId: string, after = 0): Promise<NeuromeshEvent[]> {
  const body = await request<{ data: NeuromeshEvent[] }>(
    `/v1/neuromesh/missions/${encodeURIComponent(missionId)}/events?after=${after}&limit=500`,
  );
  return body.data;
}

export function getHierarchy(missionId: string): Promise<NeuromeshHierarchy> {
  return request<NeuromeshHierarchy>(`/v1/neuromesh/missions/${encodeURIComponent(missionId)}/hierarchy`);
}

export function getCatalog(): Promise<NeuromeshCatalog> {
  return request<NeuromeshCatalog>("/v1/neuromesh/catalog");
}

/* ------------------------------------------------ organization (composer) */

export interface NeuromeshOrganizationTeam {
  /** Mission domain: the team's stable identity. */
  domain: string;
  title: string;
  /** Effective state; false while the enclosing unit is off. */
  enabled: boolean;
  route: string | null;
  analysis_level: AnalysisLevel | null;
}

export interface NeuromeshOrganizationUnit {
  unit_id: string;
  title: string;
  enabled: boolean;
  teams: NeuromeshOrganizationTeam[];
}

export interface NeuromeshOrganization {
  object: "neuromesh.organization";
  revision: number;
  updated_at: string | null;
  default_route: string | null;
  units: NeuromeshOrganizationUnit[];
}

export function getOrganization(): Promise<NeuromeshOrganization> {
  return request<NeuromeshOrganization>("/v1/neuromesh/organization");
}

export function putOrganization(document: {
  revision: number;
  default_route: string | null;
  units: NeuromeshOrganizationUnit[];
}): Promise<NeuromeshOrganization> {
  return request<NeuromeshOrganization>("/v1/neuromesh/organization", {
    method: "PUT",
    body: JSON.stringify({
      revision: document.revision,
      default_route: document.default_route,
      units: document.units.map((unit) => ({
        unit_id: unit.unit_id,
        title: unit.title,
        enabled: unit.enabled,
        teams: unit.teams.map((team) => ({
          domain: team.domain,
          title: team.title,
          enabled: team.enabled,
          route: team.route,
          analysis_level: team.analysis_level,
        })),
      })),
    }),
  });
}

/**
 * Grant or reject the pending approval this mission waits on. The host validates
 * the approval id against the parked run and refuses anything stale, decided or
 * wider than the requested tool set — the UI passes the host's own values.
 */
export async function approveMission(
  missionId: string,
  input: { decision: "grant" | "reject"; approval_id: string; tools?: string[] },
): Promise<NeuromeshMission> {
  const body = await request<{ mission: NeuromeshMission }>(
    `/v1/neuromesh/missions/${encodeURIComponent(missionId)}/approval`,
    { method: "POST", body: JSON.stringify(input) },
  );
  return body.mission;
}

export async function controlMission(
  missionId: string,
  action: "pause" | "resume" | "cancel",
): Promise<NeuromeshMission> {
  const body = await request<{ mission: NeuromeshMission }>(
    `/v1/neuromesh/missions/${encodeURIComponent(missionId)}/control`,
    { method: "POST", body: JSON.stringify({ action }) },
  );
  return body.mission;
}

export async function configureMission(  missionId: string,
  execution: NeuromeshExecutionConfiguration,
): Promise<NeuromeshMission> {
  const body = await request<{ mission: NeuromeshMission }>(
    `/v1/neuromesh/missions/${encodeURIComponent(missionId)}/configuration`,
    { method: "PUT", body: JSON.stringify({ mode: "pro", execution }) },
  );
  return body.mission;
}

export type StreamFrame =
  | { type: "event"; id: number; event: string; data: string }
  | { type: "heartbeat" }
  | { type: "retry"; ms: number };

/**
 * Parse one SSE block into a frame. Exported for tests; the stream reader keeps
 * incomplete blocks in its buffer until the terminating blank line arrives.
 */
export function parseSseBlock(block: string): StreamFrame | null {
  if (!block.trim()) return null;
  let id = 0;
  let event = "message";
  const data: string[] = [];
  let retry: number | null = null;
  let sawField = false;
  for (const rawLine of block.split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    if (!line || line.startsWith(":")) continue;
    sawField = true;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "id") id = Number(value) || 0;
    else if (field === "event") event = value || "message";
    else if (field === "data") data.push(value);
    else if (field === "retry") retry = Number(value) || null;
  }
  if (!sawField) return { type: "heartbeat" };
  if (retry !== null && data.length === 0 && event === "message") return { type: "retry", ms: retry };
  return { type: "event", id, event, data: data.join("\n") };
}

export interface StreamOptions {
  after?: number;
  signal: AbortSignal;
  onFrame: (frame: StreamFrame) => void;
}

/**
 * Read one SSE connection to exhaustion. The Worker closes it after 30 s by
 * design; the caller reconnects with the last received id. Frames the host did
 * not emit never appear here.
 */
export async function streamMission(missionId: string, options: StreamOptions): Promise<void> {
  const after = options.after ?? 0;
  const path = `/v1/neuromesh/missions/${encodeURIComponent(missionId)}/stream?after=${after}`;
  const response = await fetch(`${ORCHESTRATOR_URL}${path}`, {
    headers: headers({ accept: "text/event-stream", "last-event-id": String(after) }),
    signal: options.signal,
  });
  if (!response.ok) throw await readError(response, path);
  if (!response.body) throw new NeuromeshApiError("the mission stream has no body", 502, "stream_unavailable");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let boundary = buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const frame = parseSseBlock(block);
      if (frame) options.onFrame(frame);
      boundary = buffer.indexOf("\n\n");
    }
  }
  const tail = parseSseBlock(buffer);
  if (tail) options.onFrame(tail);
}
