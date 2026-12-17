import type { OrchestrateStreamEvent } from "../api/orchestrator";
import type { MissionStreamEvent } from "./mission-workspace";

/** How a live team run stopped feeding the tap. */
export type MissionStreamEndReason = "finished" | "cancelled" | "dropped";

export interface MissionStreamEnd {
  /** Run that stopped; null when no run id reached the tap. */
  run_id: string | null;
  reason: MissionStreamEndReason;
}

/**
 * The shape `useMissionWorkspace` consumes: any source that hands over live
 * team-run events, the transport error and (optionally) the run boundary.
 */
export interface MissionEventSource {
  subscribe(
    onEvent: (event: MissionStreamEvent) => void,
    onError: (error: unknown) => void,
    onEnd?: (end: MissionStreamEnd) => void,
  ): () => void;
}

interface Listener {
  onEvent: (event: MissionStreamEvent) => void;
  onError: (error: unknown) => void;
  onEnd?: (end: MissionStreamEnd) => void;
}

// One fan-out over the events `useChatEngine` already receives from
// `runTeam`'s SSE reader. There is no second request and no second stream:
// subscribers only observe events that were parsed once, here.
const listeners = new Set<Listener>();
let activeRunId: string | null = null;

function toStreamEvent(ev: OrchestrateStreamEvent): MissionStreamEvent {
  // The SSE payload carries `timestamp`/`at`; the client type does not declare
  // them, so read them defensively instead of widening the shared contract.
  const raw = ev as { timestamp?: unknown; at?: unknown };
  const stamp = typeof raw.timestamp === "string" ? raw.timestamp : typeof raw.at === "string" ? raw.at : null;
  return {
    type: ev.type,
    ...(typeof ev.event_id === "string" ? { event_id: ev.event_id } : {}),
    ...(typeof ev.run_id === "string" ? { run_id: ev.run_id } : {}),
    ...(typeof ev.seq === "number" ? { seq: ev.seq } : {}),
    task_id: ev.task_id ?? null,
    agent_id: ev.agent_id ?? null,
    ...(stamp ? { timestamp: stamp } : {}),
    data: ev.data ?? null,
  };
}

/** Publish one already-received SSE event to every live subscriber. */
export function publishMissionStreamEvent(ev: OrchestrateStreamEvent): void {
  if (typeof ev.run_id === "string") activeRunId = ev.run_id;
  const event = toStreamEvent(ev);
  for (const listener of [...listeners]) {
    try {
      listener.onEvent(event);
    } catch {
      // A subscriber that throws must not break the transcript that owns the run.
    }
  }
}

/** Publish the end of a run so subscribers can backfill from the API. */
export function publishMissionStreamEnd(reason: MissionStreamEndReason, runId: string | null = activeRunId): void {
  const end: MissionStreamEnd = { run_id: runId, reason };
  if (runId === activeRunId) activeRunId = null;
  for (const listener of [...listeners]) {
    try {
      listener.onEnd?.(end);
    } catch {
      // Same as above: a subscriber failure never reaches the chat.
    }
  }
}

/** Subscribe to the live team-run events; the returned function detaches. */
export const missionStream: MissionEventSource = {
  subscribe(onEvent, onError, onEnd) {
    const listener: Listener = { onEvent, onError, onEnd };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

/** Number of attached subscribers (leak checks in tests). */
export function missionStreamListenerCount(): number {
  return listeners.size;
}
