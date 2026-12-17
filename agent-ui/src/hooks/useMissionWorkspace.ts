import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  fetchMissionEvents,
  fetchMissionSnapshot,
  type MissionApiError,
  type MissionEventRecord,
} from "../api/missions";
import {
  applyEvent,
  applyStoredEvents,
  emptyWorkspace,
  mergeSnapshot,
  type MissionStreamEvent,
  type MissionWorkspace,
} from "./mission-workspace";
import { missionStream, type MissionEventSource } from "./mission-stream";
import { createDeferredAbort } from "./deferred-abort";

export interface UseMissionWorkspaceOptions {
  /** Mission to load; `null` follows the mission the live stream reports. */
  missionId: string | null;
  /**
   * While `missionId` is null, adopt the `mission_id` carried by the live
   * team-run events (default true). Set false to stay empty until a mission is chosen.
   */
  followStream?: boolean;
  /**
   * Live event source. Defaults to the tap on the existing /v1/team/run SSE
   * reader (`mission-stream.ts`): one stream, fanned out — never a second one.
   */
  subscribe?: MissionEventSource["subscribe"];
  /** Backfill page size for GET /events (backend default/cap apply server-side). */
  eventLimit?: number;
  /** Wait before re-syncing from the API after the stream drops. */
  reconnectDelayMs?: number;
}

export interface UseMissionWorkspaceResult {
  workspace: MissionWorkspace;
  /** Mission the workspace currently follows (explicit selection or stream-reported). */
  missionId: string | null;
  loading: boolean;
  error: Error | MissionApiError | null;
  /** False after the live stream dropped, until the next successful sync. */
  connected: boolean;
  /** Re-read the snapshot and event log (also used after a reconnect). */
  refresh: () => Promise<void>;
}

/** The mission an event names: `data.mission_id` first, then a top-level field. */
function missionOfEvent(event: MissionStreamEvent): string | null {
  const data = (event.data ?? {}) as Record<string, unknown>;
  if (typeof data.mission_id === "string" && data.mission_id) return data.mission_id;
  const top = (event as { mission_id?: unknown }).mission_id;
  return typeof top === "string" && top ? top : null;
}

/**
 * Phase G2 — one Mission model for the workspace UI: the D1 snapshot is the
 * source of truth after a refresh, the live stream is merged into the same
 * state through the pure reducers in `mission-workspace.ts`.
 *
 * Phase G2.5 — the live stream is the one `useChatEngine` already reads:
 * events arrive through `mission-stream.ts`, the mission is chosen from the
 * events themselves, and an event is only merged into the mission it belongs
 * to (an event without `mission_id` is attributed through its own run, never
 * to another mission).
 */
export function useMissionWorkspace(options: UseMissionWorkspaceOptions): UseMissionWorkspaceResult {
  const { missionId, followStream = true, eventLimit = 200, reconnectDelayMs = 3000 } = options;
  const subscribe = options.subscribe ?? missionStream.subscribe;
  const [workspace, setWorkspace] = useState<MissionWorkspace>(emptyWorkspace);
  const [followedId, setFollowedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | MissionApiError | null>(null);
  const [connected, setConnected] = useState(true);

  const effectiveId = missionId ?? (followStream ? followedId : null);
  /** Latest committed values for the callbacks the stream/effects invoke later. */
  const latest = useRef({ workspace, effectiveId, missionId, followedId, followStream });

  useEffect(() => {
    latest.current = { workspace, effectiveId, missionId, followedId, followStream };
  }, [workspace, effectiveId, missionId, followedId, followStream]);

  const inFlight = useRef<{ missionId: string; controller: AbortController } | null>(null);
  /** Aborts an in-flight request once nothing re-runs the loading effect. */
  const unmountAbort = useMemo(
    () =>
      createDeferredAbort(() => {
        const current = inFlight.current;
        if (!current) return;
        current.controller.abort();
        inFlight.current = null;
      }),
    [],
  );
  /** `run_id` → `mission_id`, learned from events that name their mission. */
  const runMissions = useRef(new Map<string, string>());

  const sync = useCallback(
    async (targetId: string, signal: AbortSignal) => {
      setLoading(true);
      try {
        const snapshot = await fetchMissionSnapshot(targetId, signal);
        if (signal.aborted) return;
        setWorkspace((current) => mergeSnapshot(current, snapshot));
        const after = latest.current.workspace.events.reduce<number | null>(
          (max, event) => (event.id !== null && (max === null || event.id > max) ? event.id : max),
          null,
        );
        // No snapshot scoping here: events merge into the current state, so one
        // that arrived while the request was in flight is kept, not replayed.
        const page = await fetchMissionEvents(
          targetId,
          { after: after ?? undefined, limit: eventLimit },
          signal,
        );
        if (signal.aborted) return;
        const rows = page.data.filter((row: MissionEventRecord) => row && typeof row.event_id === "string");
        setWorkspace((current) => applyStoredEvents(current, rows));
        setError(null);
        setConnected(true);
      } catch (err) {
        if (signal.aborted || (err instanceof Error && err.name === "AbortError")) return;
        setError(err instanceof Error ? err : new Error(String(err)));
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    },
    [eventLimit],
  );

  const refresh = useCallback(async () => {
    const target = latest.current.effectiveId;
    if (!target) return;
    inFlight.current?.controller.abort();
    const controller = new AbortController();
    inFlight.current = { missionId: target, controller };
    await sync(target, controller.signal);
  }, [sync]);

  // A different mission prop is a different workspace: nothing carries over and
  // any request for the previous mission is cancelled. StrictMode re-runs every
  // effect on remount with unchanged props, so the reset (and its abort) is
  // keyed to an actual change of missionId.
  const resetFor = useRef<string | null>(null);
  useEffect(() => {
    if (resetFor.current === missionId) return;
    resetFor.current = missionId;
    setWorkspace(emptyWorkspace());
    setFollowedId(null);
    latest.current.followedId = null;
    runMissions.current.clear();
    setError(null);
    setConnected(true);
    inFlight.current?.controller.abort();
    inFlight.current = null;
  }, [missionId]);

  // Load and backfill from the API whenever the effective mission changes
  // (initial selection, stream adoption, resume after a restart).
  useEffect(() => {
    if (!effectiveId) return;
    // This effect re-running means the mission is still wanted: cancel the
    // unmount abort the previous cleanup scheduled. That is exactly what
    // StrictMode's dev-only mount → cleanup → mount cycle does, so the valid
    // request survives it and no second GET pair is issued.
    unmountAbort.cancel();
    const existing = inFlight.current;
    if (!(existing && existing.missionId === effectiveId)) {
      existing?.controller.abort();
      const controller = new AbortController();
      inFlight.current = { missionId: effectiveId, controller };
      void sync(effectiveId, controller.signal);
    }
    // A real unmount is only distinguishable one tick later: if this effect is
    // not re-run, nothing wants the response any more, so the in-flight request
    // is aborted and the hook stops touching its state. A mission change still
    // aborts immediately (reset effect + the branch above).
    return () => unmountAbort.schedule();
  }, [effectiveId, sync, unmountAbort]);

  // Live events: subscribe once per mission/source, both the initial pass and
  // the drop/reconnect path keep merging through the same reducers.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onEvent = (event: MissionStreamEvent) => {
      const explicit = missionOfEvent(event);
      const runId = typeof event.run_id === "string" ? event.run_id : null;
      if (explicit && runId) runMissions.current.set(runId, explicit);

      const live = latest.current;
      const selected = live.missionId ?? (live.followStream ? live.followedId : null);
      if (explicit) {
        if (selected === null) {
          // Nothing selected yet: the stream itself names the mission, but only
          // in follow mode (otherwise this run is not the caller's mission).
          if (!live.followStream) return;
          latest.current.followedId = explicit;
          setFollowedId(explicit);
        } else if (selected !== explicit) {
          return; // another mission's event never touches this workspace
        }
      } else {
        if (selected === null) return; // nameless event with no mission to credit
        // A nameless event is credited only through its own run; a run that is
        // known to serve another mission is dropped here.
        const bound = runId ? runMissions.current.get(runId) : undefined;
        if (bound !== undefined && bound !== selected) return;
      }

      setWorkspace((current) => applyEvent(current, event));
      setConnected(true);
    };
    const onError = () => {
      setConnected(false);
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        void refresh();
      }, reconnectDelayMs);
    };
    const onEnd = () => {
      // The run stopped (finished, cancelled or dropped): read back the stored
      // state so the last events are neither missing nor duplicated.
      setConnected(false);
      void refresh();
    };
    const unsubscribe = subscribe(onEvent, onError, onEnd);
    return () => {
      if (timer) clearTimeout(timer);
      timer = null;
      unsubscribe();
    };
  }, [subscribe, refresh, reconnectDelayMs]);

  return { workspace, missionId: effectiveId, loading, error, connected, refresh };
}
