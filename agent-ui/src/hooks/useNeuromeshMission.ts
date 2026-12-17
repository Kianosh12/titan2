/**
 * Owns one NeuroMesh mission in the UI.
 *
 * The mission lives outside the chat/light views, so switching modes never
 * aborts its stream or drops its state. The mission id is persisted so a page
 * reload attaches to the same mission and replays its stored events; when the
 * stored mission is gone the hook forgets it instead of inventing one.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  NeuromeshApiError,
  TERMINAL_STATUSES,
  approveMission,
  configureMission,
  controlMission,
  createMission,
  getCatalog,
  getHierarchy,
  getMission,
  getMissionResult,
  listEvents,
  missionIsTerminal,
  streamMission,
  type CreateMissionInput,
  type NeuromeshCatalog,
  type NeuromeshEvent,
  type NeuromeshExecutionConfiguration,
  type NeuromeshHierarchy,
  type NeuromeshMission,
  type NeuromeshPendingApproval,
} from "../api/neuromesh";

export const ACTIVE_MISSION_KEY = "neuromesh.active_mission";
/** Agent Pro's own history: the missions this browser started, newest first. */
export const MISSION_HISTORY_KEY = "neuromesh.mission_history";

export interface MissionHistoryEntry {
  id: string;
  title: string;
  at: number;
}

const MAX_HISTORY = 40;

/** A broken or foreign value must not take the sidebar down; an empty list does. */
function loadMissionHistory(): MissionHistoryEntry[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(MISSION_HISTORY_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is MissionHistoryEntry =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as MissionHistoryEntry).id === "string" &&
        typeof (entry as MissionHistoryEntry).title === "string",
    );
  } catch {
    return [];
  }
}

export type NeuromeshConnection = "idle" | "creating" | "streaming" | "reconnecting" | "error";

/** Cancellation lifecycle: requested → resolved by the terminal row, or failed when the API refuses. */
export type NeuromeshStopState = "idle" | "requested" | "failed";

const MAX_EVENTS = 500;

/**
 * A cleanly closed stream (Worker cap or a proxy timeout) is re-opened, but only
 * a bounded number of times in a row: an endpoint that keeps closing instantly
 * must surface as an error instead of spinning forever. A stream that stayed
 * open for a while resets the budget, so long missions reconnect indefinitely.
 */
const MAX_RECONNECTS = 6;
const STREAM_HEALTHY_MS = 10_000;
/** Failed stream opens before the run switches to reading its stored events. */
const MAX_STREAM_FAILURES_BEFORE_POLL = 2;
const POLL_INTERVAL_MS = 2_000;

/** Cancellation acknowledgement polling: bounded, and never after a terminal row. */
const CANCEL_POLL_MS = 500;
// A FreePi model turn is not abortable mid-flight, so the row can stay `running`
// for the length of one turn before the run observes the flag (measured 104 s).
// The UI keeps "در حال توقف…" for longer than a whole turn instead of giving up.
const CANCEL_POLL_ATTEMPTS = 900;

/** Events after which the mission row itself (plan/status/finish time) changed. */
const STRUCTURAL_EVENTS = new Set([
  "plan.committed",
  "plan.revised",
  "mission.paused",
  "mission_paused",
  "mission.resumed",
  "mission_completed",
  "mission_failed",
  "mission_cancelled",
]);

function messageOf(error: unknown): string {
  if (error instanceof NeuromeshApiError) return `${error.code}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

/** The host answered that it has no such mission — a fact, not a transport error. */
function isUnknownMission(error: unknown): boolean {
  return error instanceof NeuromeshApiError && error.code === "not_found";
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface NeuromeshController {
  mission: NeuromeshMission | null;
  events: NeuromeshEvent[];
  hierarchy: NeuromeshHierarchy | null;
  catalog: NeuromeshCatalog | null;
  /** Terminal result document (`GET /result`) once the mission settled. */
  result: unknown;
  connection: NeuromeshConnection;
  /** Stop-button state: `requested` keeps the Stop icon until the host confirms the terminal row. */
  stopState: NeuromeshStopState;
  error: string | null;
  busy: boolean;
  start: (input: CreateMissionInput) => Promise<void>;
  pause: () => Promise<void>;
  resume: () => Promise<void>;
  cancel: () => Promise<void>;
  /** The pending sensitive-tool approval, from the host's lifecycle projection. */
  approval: { pending: NeuromeshPendingApproval | null; state: "idle" | "granting" | "rejecting"; error: string | null };
  grantApproval: () => Promise<void>;
  rejectApproval: () => Promise<void>;
  reconfigure: (execution: NeuromeshExecutionConfiguration) => Promise<void>;
  refreshHierarchy: () => Promise<void>;
  /** Agent Pro's own history for the sidebar; Agent Lite keeps its conversations separately. */
  missions: MissionHistoryEntry[];
  openMission: (missionId: string) => Promise<void>;
  forget: () => void;
}

export function useNeuromeshMission(): NeuromeshController {
  const [mission, setMission] = useState<NeuromeshMission | null>(null);
  const [missions, setMissions] = useState<MissionHistoryEntry[]>(loadMissionHistory);

  // Pro history lives with the other Pro state: one browser list, written after
  // every start or reopen so the sidebar shows the missions this path created.
  useEffect(() => {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(MISSION_HISTORY_KEY, JSON.stringify(missions));
  }, [missions]);

  const recordMission = useCallback((next: NeuromeshMission) => {
    setMissions((current) => [
      { id: next.id, title: next.objective || "مأموریت بدون عنوان", at: Date.now() },
      ...current.filter((entry) => entry.id !== next.id),
    ].slice(0, MAX_HISTORY));
  }, []);
  const [events, setEvents] = useState<NeuromeshEvent[]>([]);
  const [hierarchy, setHierarchy] = useState<NeuromeshHierarchy | null>(null);
  const [catalog, setCatalog] = useState<NeuromeshCatalog | null>(null);
  const [result, setResult] = useState<unknown>(null);
  const [connection, setConnection] = useState<NeuromeshConnection>("idle");
  const [stopState, setStopState] = useState<NeuromeshStopState>("idle");
  const [approvalState, setApprovalState] = useState<"idle" | "granting" | "rejecting">("idle");
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const missionRef = useRef<NeuromeshMission | null>(null);
  const stopStateRef = useRef<NeuromeshStopState>("idle");
  const lastSeq = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const hierarchyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const truthTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const creating = useRef(false);
  const cancelPending = useRef(false);
  const controlRef = useRef<((action: "pause" | "resume" | "cancel") => Promise<void>) | null>(null);
  const generation = useRef(0);

  const adopt = useCallback((next: NeuromeshMission) => {
    // Reconcile: a stale poll or late snapshot may still report an older
    // `running` row after the mission reached a terminal state (e.g. an
    // acknowledged cancel). A terminal row is never revived by one.
    if (missionRef.current && missionIsTerminal(missionRef.current) && !missionIsTerminal(next)) return;
    missionRef.current = next;
    setMission(next);
    // A park is not an acknowledgement of a stop request: only a terminal row
    // clears the Stop state.
    if (missionIsTerminal(next) || next.status === "queued") {
      stopStateRef.current = "idle";
      if (cancelTimer.current) {
        clearTimeout(cancelTimer.current);
        cancelTimer.current = null;
      }
    }
    setStopState(stopStateRef.current);
  }, []);

  const scheduleHierarchy = useCallback((missionId: string) => {
    if (hierarchyTimer.current) clearTimeout(hierarchyTimer.current);
    hierarchyTimer.current = setTimeout(() => {
      getHierarchy(missionId)
        .then((next) => setHierarchy(next))
        .catch(() => {
          // The Explorer keeps its last real projection; an error is not a new state.
        });
    }, 600);
  }, []);

  /**
   * The event stream carries facts; the mission row and the terminal result
   * carry the plan and the final statuses. Refresh them when the log says
   * something structural happened, debounced so a burst costs one request.
   */
  const refreshTruth = useCallback(
    (missionId: string) => {
      if (truthTimer.current) clearTimeout(truthTimer.current);
      truthTimer.current = setTimeout(() => {
        getMission(missionId)
          .then(async (fresh) => {
            if (missionRef.current?.id !== missionId) return;
            adopt(fresh);
            if (!TERMINAL_STATUSES.has(fresh.status)) return;
            const payload = await getMissionResult(missionId).catch(() => null);
            if (payload && missionRef.current?.id === missionId) setResult(payload.result);
          })
          .catch(() => {
            // A transient read failure leaves the last real projection in place.
          });
      }, 400);
    },
    [adopt],
  );

  const follow = useCallback(
    async (missionId: string, generationAtStart: number) => {
      if (generation.current !== generationAtStart) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setConnection("streaming");
      let reconnects = 0;
      let streamFailures = 0;

      const applyEvent = (event: NeuromeshEvent) => {
        if (typeof event.seq !== "number") return;
        lastSeq.current = Math.max(lastSeq.current, event.seq);
        setEvents((current) => {
          if (current.some((entry) => entry.seq === event.seq)) return current;
          const next = [...current, event].sort((a, b) => a.seq - b.seq);
          return next.length > MAX_EVENTS ? next.slice(next.length - MAX_EVENTS) : next;
        });
        setError(null);
        // While a stop is requested, in-flight frames may still report running
        // tasks. Appending them to the log is fine, but only a terminal event may
        // trigger projection refreshes, so a stale running event cannot revive the
        // mission in the UI.
        const terminalEvent =
          event.kind === "mission_cancelled" || event.kind === "mission_completed" || event.kind === "mission_failed";
        if (stopStateRef.current === "requested" && !terminalEvent) return;
        scheduleHierarchy(missionId);
        if (STRUCTURAL_EVENTS.has(event.kind)) refreshTruth(missionId);
      };

      // A host that will not carry the SSE stream still serves the mission's
      // stored events, so the run stays live by reading them back on a timer:
      // the same rows and the same status, never invented progress.
      const readStored = async (): Promise<"stop" | "continue"> => {
        const rows = await listEvents(missionId, lastSeq.current).catch(() => null);
        if (generation.current !== generationAtStart) return "stop";
        if (rows) {
          for (const row of rows) applyEvent(row);
          if (rows.length > 0) setConnection("streaming");
        }
        const fresh = await getMission(missionId).catch(() => null);
        if (generation.current !== generationAtStart) return "stop";
        if (!fresh) return "continue";
        adopt(fresh);
        scheduleHierarchy(missionId);
        const effective = missionRef.current;
        const settled = effective !== null && TERMINAL_STATUSES.has(effective.status);
        if (!settled && fresh.status !== "paused") return "continue";
        if (settled) {
          await getMissionResult(missionId)
            .then((payload) => {
              if (generation.current === generationAtStart) setResult(payload.result);
            })
            .catch(() => undefined);
        }
        setConnection("idle");
        return "stop";
      };

      while (!controller.signal.aborted && generation.current === generationAtStart) {
        const openedAt = Date.now();
        try {
          await streamMission(missionId, {
            after: lastSeq.current,
            signal: controller.signal,
            onFrame: (frame) => {
              if (frame.type !== "event") return;
              try {
                const parsed = JSON.parse(frame.data) as NeuromeshEvent;
                if (parsed && typeof parsed.seq === "number") applyEvent(parsed);
              } catch {
                // A frame that is not an event carries nothing to apply.
              }
            },
          });
          if (Date.now() - openedAt >= STREAM_HEALTHY_MS) reconnects = 0;
        } catch (streamError) {
          if (controller.signal.aborted || generation.current !== generationAtStart) return;
          // A broken connection is not proof of anything: ask the host whether the
          // mission still exists before deciding between "gone" and "try again".
          // Only the host's own answer that the mission is unknown ends the run;
          // any other failure is retried like a disconnect.
          const verdict = await getMission(missionId)
            .then(() => "present" as const)
            .catch((error) => (isUnknownMission(error) ? ("missing" as const) : ("unknown" as const)));
          if (controller.signal.aborted || generation.current !== generationAtStart) return;
          if (verdict === "missing") {
            setConnection("error");
            setError(`mission not found: ${messageOf(streamError)}`);
            controller.abort();
            return;
          }
          streamFailures += 1;
          // A stream this host will not carry is not the end of the run: keep the
          // projection live from the stored events instead of reporting a dead
          // connection.
          if (streamFailures >= MAX_STREAM_FAILURES_BEFORE_POLL) {
            setConnection("reconnecting");
            while (!controller.signal.aborted && generation.current === generationAtStart) {
              if ((await readStored()) === "stop") return;
              await delay(POLL_INTERVAL_MS);
            }
            return;
          }
          reconnects += 1;
          setConnection("reconnecting");
          if (reconnects > MAX_RECONNECTS) {
            setConnection("error");
            setError(`stream disconnected: ${messageOf(streamError)}`);
            return;
          }
          await delay(Math.min(5_000, 500 * reconnects));
          continue;
        }

        // The connection ended cleanly (Worker cap or a settled mission): ask the
        // host for the truth rather than assuming what happened.
        const fresh = await getMission(missionId).catch(() => null);
        if (generation.current !== generationAtStart) return;
        if (fresh) {
          adopt(fresh);
          scheduleHierarchy(missionId);
          // The adopted projection is authoritative: a stale `running` read that
          // loses the terminal guard must not restart reconnects after a settled
          // mission.
          const effective = missionRef.current;
          const settled = effective !== null && TERMINAL_STATUSES.has(effective.status);
          if (settled || fresh.status === "paused") {
            if (settled) {
              await getMissionResult(missionId)
                .then((payload) => {
                  if (generation.current === generationAtStart) setResult(payload.result);
                })
                .catch(() => undefined);
            }
            setConnection("idle");
            controller.abort();
            return;
          }
        }
        reconnects += 1;
        if (reconnects > MAX_RECONNECTS) {
          // Bounded lifecycle: an endpoint that closes instantly and reports a
          // live mission is not retried forever. The Explorer keeps the last
          // real projection and the error names what happened.
          setConnection("error");
          setError("stream closed repeatedly while the mission was still active; reconnecting stopped");
          controller.abort();
          return;
        }
        setConnection("reconnecting");
        await delay(Math.min(5_000, 300 * reconnects));
      }
    },
    [adopt, scheduleHierarchy, refreshTruth],
  );

  const attach = useCallback(
    async (missionId: string) => {
      generation.current += 1;
      const current = generation.current;
      const found = await getMission(missionId);
      if (generation.current !== current) return;
      adopt(found);
      recordMission(found);
      setEvents([]);
      setResult(null);
      lastSeq.current = 0;
      const stored = await listEvents(missionId, 0);
      if (generation.current !== current) return;
      if (stored.length > 0) {
        lastSeq.current = stored[stored.length - 1].seq;
        setEvents(stored.slice(-MAX_EVENTS));
      }
      scheduleHierarchy(missionId);
      if (!TERMINAL_STATUSES.has(found.status)) void follow(missionId, current);
      else setConnection("idle");
    },
    [adopt, follow, scheduleHierarchy, recordMission],
  );

  // Catalog and reload recovery once per mount.
  useEffect(() => {
    let cancelled = false;
    getCatalog()
      .then((next) => {
        if (!cancelled) setCatalog(next);
      })
      .catch(() => {
        if (!cancelled) setCatalog(null);
      });
    const storedId = typeof localStorage === "undefined" ? null : localStorage.getItem(ACTIVE_MISSION_KEY);
    if (storedId) {
      attach(storedId).catch((attachError: unknown) => {
        if (typeof localStorage !== "undefined") localStorage.removeItem(ACTIVE_MISSION_KEY);
        if (isUnknownMission(attachError)) return;
        setError(messageOf(attachError));
      });
    }
    return () => {
      cancelled = true;
      generation.current += 1;
      abortRef.current?.abort();
      if (hierarchyTimer.current) clearTimeout(hierarchyTimer.current);
      if (truthTimer.current) clearTimeout(truthTimer.current);
      if (cancelTimer.current) clearTimeout(cancelTimer.current);
    };
  }, [attach]);

  const start = useCallback(
    async (input: CreateMissionInput) => {
      setBusy(true);
      setError(null);
      setConnection("creating");
      creating.current = true;
      generation.current += 1;
      const current = generation.current;
      abortRef.current?.abort();
      try {
        const created = await createMission(input);
        if (generation.current !== current) return;
        adopt(created);
        recordMission(created);
        setEvents([]);
        setResult(null);
        setHierarchy(null);
        lastSeq.current = 0;
        if (typeof localStorage !== "undefined") localStorage.setItem(ACTIVE_MISSION_KEY, created.id);
        void follow(created.id, current);
        if (cancelPending.current) {
          // Stop was pressed while the row was being created: apply it now that
          // the mission has an id, through the same cancel path as any click.
          cancelPending.current = false;
          void controlRef.current?.("cancel");
        }
      } catch (startError) {
        cancelPending.current = false;
        stopStateRef.current = "idle";
        setStopState("idle");
        setConnection("error");
        setError(messageOf(startError));
      } finally {
        creating.current = false;
        setBusy(false);
      }
    },
    [adopt, follow, recordMission],
  );

  const control = useCallback(
    async (action: "pause" | "resume" | "cancel") => {
      const currentMission = missionRef.current;
      if (!currentMission) return;
      if (action === "cancel") {
        // Idempotent: a stop already in flight (or already acknowledged) is not
        // re-sent, so the composer cannot double-submit a cancellation.
        if (stopStateRef.current === "requested") return;
        if (TERMINAL_STATUSES.has(currentMission.status)) return;
        stopStateRef.current = "requested";
        setStopState("requested");
        setError(null);
        const missionId = currentMission.id;

        // The Worker keeps a running mission in `running` until its execution
        // loop observes the control flag, so the terminal row is the only real
        // acknowledgement. Poll it, bounded, and keep the stream open: aborting
        // the local reader would hide the mission without stopping any work.
        const pollUntilTerminal = (attempt: number) => {
          cancelTimer.current = setTimeout(() => {
            cancelTimer.current = null;
            if (missionRef.current?.id !== missionId || stopStateRef.current !== "requested") return;
            getMission(missionId)
              .then(async (fresh) => {
                if (missionRef.current?.id !== missionId) return;
                adopt(fresh);
                if (TERMINAL_STATUSES.has(fresh.status)) {
                  const payload = await getMissionResult(missionId).catch(() => null);
                  if (payload && missionRef.current?.id === missionId) setResult(payload.result);
                  return;
                }
                if (attempt + 1 >= CANCEL_POLL_ATTEMPTS) {
                  // Never confirmed: report it honestly, keep the real status,
                  // and let Stop be pressed again (the route is idempotent).
                  if (stopStateRef.current === "requested") {
                    stopStateRef.current = "failed";
                    setStopState("failed");
                    setError("درخواست لغو ثبت شد ولی میزبان هنوز تأیید نکرده؛ مأموریت ممکن است هنوز در حال اجرا باشد");
                  }
                  return;
                }
                pollUntilTerminal(attempt + 1);
              })
              .catch(() => {
                if (attempt + 1 < CANCEL_POLL_ATTEMPTS) pollUntilTerminal(attempt + 1);
              });
          }, CANCEL_POLL_MS);
        };

        if (cancelTimer.current) clearTimeout(cancelTimer.current);
        try {
          const next = await controlMission(missionId, action);
          adopt(next);
          if (TERMINAL_STATUSES.has(next.status)) {
            const payload = await getMissionResult(missionId).catch(() => null);
            if (payload && missionRef.current?.id === missionId) setResult(payload.result);
          } else {
            pollUntilTerminal(0);
          }
        } catch (controlError) {
          stopStateRef.current = "failed";
          setStopState("failed");
          setError(messageOf(controlError));
        }
        return;
      }
      setBusy(true);
      setError(null);
      try {
        const next = await controlMission(currentMission.id, action);
        adopt(next);
        if (action === "resume") {
          generation.current += 1;
          const current = generation.current;
          void follow(currentMission.id, current);
        }
      } catch (controlError) {
        setError(messageOf(controlError));
      } finally {
        setBusy(false);
      }
    },
    [adopt, follow],
  );

  // Start can be waiting on a create while the composer is already a Stop
  // button; the ref lets that pending stop reuse the one cancel path.
  useEffect(() => {
    controlRef.current = control;
  }, [control]);

  const reconfigure = useCallback(
    async (execution: NeuromeshExecutionConfiguration) => {
      const currentMission = missionRef.current;
      if (!currentMission) return;
      setBusy(true);
      setError(null);
      try {
        const next = await configureMission(currentMission.id, execution);
        adopt(next);
        scheduleHierarchy(currentMission.id);
      } catch (configError) {
        setError(messageOf(configError));
      } finally {
        setBusy(false);
      }
    },
    [adopt, scheduleHierarchy],
  );

  const refreshHierarchy = useCallback(async () => {
    const currentMission = missionRef.current;
    if (!currentMission) return;
    try {
      setHierarchy(await getHierarchy(currentMission.id));
    } catch (hierarchyError) {
      setError(messageOf(hierarchyError));
    }
  }, []);

  const forget = useCallback(() => {
    generation.current += 1;
    abortRef.current?.abort();
    if (cancelTimer.current) {
      clearTimeout(cancelTimer.current);
      cancelTimer.current = null;
    }
    stopStateRef.current = "idle";
    setStopState("idle");
    creating.current = false;
    cancelPending.current = false;
    if (typeof localStorage !== "undefined") localStorage.removeItem(ACTIVE_MISSION_KEY);
    missionRef.current = null;
    lastSeq.current = 0;
    setMission(null);
    setEvents([]);
    setResult(null);
    setHierarchy(null);
    setConnection("idle");
    setError(null);
  }, []);

  /** Reopen one mission from the Pro history; a mission the host no longer has leaves the list. */
  const openMission = useCallback(
    async (missionId: string) => {
      if (typeof localStorage !== "undefined") localStorage.setItem(ACTIVE_MISSION_KEY, missionId);
      try {
        await attach(missionId);
      } catch (attachError) {
        if (isUnknownMission(attachError)) {
          setMissions((current) => current.filter((entry) => entry.id !== missionId));
          if (typeof localStorage !== "undefined") localStorage.removeItem(ACTIVE_MISSION_KEY);
          setError("این مأموریت روی میزبان پیدا نشد و از تاریخچه حذف شد.");
          return;
        }
        setError(messageOf(attachError));
      }
    },
    [attach],
  );

  const cancel = useCallback(async () => {
    if (!missionRef.current) {
      // The composer is a Stop button while the create is still in flight. The
      // id does not exist yet, so remember the intent and apply it as soon as
      // the mission row arrives (start) instead of dropping the click.
      if (!creating.current) return;
      cancelPending.current = true;
      stopStateRef.current = "requested";
      setStopState("requested");
      return;
    }
    await control("cancel");
  }, [control]);

  /**
   * Grant or reject the pending approval. Only the host's own approval id and
   * tool set are sent; after the decision the mission is re-read from the host
   * (the grant resumes the same run) so the surface shows what actually happened.
   */
  const decideApproval = useCallback(
    async (decision: "grant" | "reject") => {
      const current = missionRef.current;
      const pending = current?.pending_approval ?? null;
      if (!current || !pending || approvalState !== "idle") return;
      setApprovalState(decision === "grant" ? "granting" : "rejecting");
      setApprovalError(null);
      try {
        const next = await approveMission(current.id, {
          decision,
          approval_id: pending.approval_id,
          tools: decision === "grant" ? pending.tools : undefined,
        });
        adopt(next);
        // The grant appended a real event and relaunched the run; attach()
        // replays the stored log and follows the resumed stream.
        await attach(current.id);
      } catch (approvalFailure) {
        setApprovalError(messageOf(approvalFailure));
      } finally {
        setApprovalState("idle");
      }
    },
    [adopt, approvalState, attach],
  );

  return {
    mission,
    events,
    hierarchy,
    catalog,
    result,
    connection,
    stopState,
    error,
    busy,
    start,
    pause: () => control("pause"),
    resume: () => control("resume"),
    cancel,
    approval: {
      pending: mission?.pending_approval ?? null,
      state: approvalState,
      error: approvalError,
    },
    grantApproval: () => decideApproval("grant"),
    rejectApproval: () => decideApproval("reject"),
    reconfigure,
    refreshHierarchy,
    missions,
    openMission,
    forget,
  };
}
